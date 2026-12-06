// Stuck Radar — Jira data access (Forge backend).
// All calls go through the Forge product APIs; nothing leaves Atlassian.
// `asUser` is used for interactive surfaces (dashboard, panel, Rovo actions)
// so every row is permission-filtered for the person looking at it.
// `asApp` is used only by the scheduled digest trigger, which has no user.

import api, { route } from '@forge/api';
import { normalizeIssue, attachLinkedPages, scoreIssue, buildNextStep, applyBlockerAssignees, DEFAULT_SETTINGS } from './scoring.js';
import { findFirstProjectWithStuckIssues as findFallbackPure, resolveProjectWithStuckWork as resolvePure } from './project-picker.js';
import { mapWithConcurrency } from './async-pool.js';

const SEARCH_FIELDS = [
  'summary', 'status', 'assignee', 'reporter', 'updated', 'created',
  'duedate', 'issuelinks', 'priority', 'issuetype', 'comment',
];

async function jiraJson(res, what) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Jira ${what} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return res.json();
}

export async function searchIssues(jql, maxResults = 100, useApp = false) {
  const client = useApp ? api.asApp() : api.asUser();
  const res = await client.requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql, fields: SEARCH_FIELDS, maxResults }),
  });
  const data = await jiraJson(res, 'issue search');
  return Array.isArray(data.issues) ? data.issues : [];
}

export async function getIssue(issueKey, useApp = false) {
  const client = useApp ? api.asApp() : api.asUser();
  const res = await client.requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=${SEARCH_FIELDS.join(',')}`,
  );
  return jiraJson(res, `get issue ${issueKey}`);
}

export async function listProjects(useApp = false) {
  const client = useApp ? api.asApp() : api.asUser();
  const res = await client.requestJira(route`/rest/api/3/project/search?maxResults=100`);
  const data = await jiraJson(res, 'project list');
  return (data.values || []).map((p) => ({ key: p.key, name: p.name, id: p.id }));
}

/**
 * Find Confluence pages related to an issue, from three sources:
 *  1. remote links on the issue whose URL looks like a Confluence page,
 *  2. issue links whose type mentions Confluence / wiki / page,
 *  3. Confluence CQL search for pages whose text mentions the issue key.
 * Sources 1–2 are direct links; source 3 is "mentioned in". All degrade
 * gracefully — a failure in one source never fails the whole lookup.
 */
export async function getLinkedConfluencePages(issueKey, normalized) {
  const pages = [];
  const seen = new Set();
  const add = (title, url, source) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    pages.push({ title: title || url, url, source });
  };

  // 1. Remote links.
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`);
    if (res.ok) {
      for (const link of await res.json()) {
        const obj = link.object || {};
        if (obj.url && /\/wiki\/|\/display\/|\/pages\//i.test(obj.url)) {
          add(obj.title, obj.url, 'linked');
        }
      }
    }
  } catch {
    // Remote links are best-effort; continue with the other sources.
  }

  // 2. Issue links whose type mentions Confluence / wiki / page.
  for (const link of (normalized && normalized.rawLinks) || []) {
    const name = String((link.type && link.type.name) || '');
    if (/confluence|wiki|page|decision|spec/i.test(name)) {
      add(name, '', 'linked');
    }
  }

  // 3. Confluence CQL search for pages mentioning the issue key.
  // Guarded: an empty key would send an empty CQL query, which Confluence
  // rejects with a 400 ("Could not parse cql").
  if (issueKey) {
    try {
      const cql = `type = page AND text ~ "${issueKey}"`;
      const res = await api.asUser().requestConfluence(
        route`/wiki/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=5`,
      );
      if (res.ok) {
        const data = await res.json();
        const base = (data._links && data._links.base) || '';
        for (const page of data.results || []) {
          const webui = (page._links && page._links.webui) || '';
          add(page.title, webui ? `${base}${webui}` : '', 'mentioned');
        }
      }
    } catch {
      // Confluence search is best-effort.
    }
  }

  return pages.filter((p) => p.url);
}

/**
 * Fill in the real assignee of every blocker on the given normalised
 * issues, with ONE batched JQL call (`key in (...)`) — Jira search does
 * not expand the assignee of a linked issue, so without this the panel,
 * the next step, Rovo and the digest all report blockers as unassigned
 * when they are not (2026-12-06 re-test: MOBL-12 is assigned to Alana
 * Grant). Never throws: on any failure the issues are left as-is and the
 * next step simply makes no assignee claim (see buildNextStep).
 */
export async function enrichBlockerAssignees(issues, useApp = false) {
  const keys = [...new Set(
    (issues || [])
      .flatMap((issue) => [...(issue.blockers || []), ...(issue.blockedByResolved || [])])
      .map((b) => b && b.key)
      .filter(Boolean),
  )];
  if (keys.length === 0) return issues;
  try {
    const found = await searchIssues(`key in (${keys.join(', ')})`, keys.length, useApp);
    const byKey = {};
    for (const raw of found) {
      const fields = raw.fields || {};
      byKey[raw.key] = {
        assignee: fields.assignee ? fields.assignee.displayName || null : null,
        status: (fields.status && fields.status.name) || '',
      };
    }
    applyBlockerAssignees(issues, byKey);
  } catch {
    // Enrichment is best-effort; the load must not fail over it.
  }
  return issues;
}

/** Fetch, score, and rank the stuck issues of one project. */
export async function fetchStuckIssues(projectKey, settings = DEFAULT_SETTINGS, useApp = false) {
  const jql = `project = ${projectKey} AND statusCategory != Done ORDER BY updated ASC`;
  const rawIssues = await searchIssues(jql, 100, useApp);
  const now = new Date();
  // Each issue needs up to 2 Confluence lookups (remote links + CQL search).
  // Running those one-by-one made a 50+ issue project take 20s+ and risk
  // the Forge invoke timeout — the dashboard then showed an empty list.
  // A pool of 8 in flight keeps the load to a few seconds; scoring itself
  // stays sequential and deterministic.
  const scored = await mapWithConcurrency(rawIssues, 8, async (raw) => {
    const normalized = normalizeIssue(raw);
    const pages = await getLinkedConfluencePages(normalized.key, { rawLinks: (raw.fields && raw.fields.issuelinks) || [] });
    const withPages = attachLinkedPages(normalized, pages);
    const result = scoreIssue(withPages, now, settings);
    return { issue: withPages, result };
  });
  // Blockers' real assignees come from one batched lookup, BEFORE any
  // next step is built — otherwise "Chase X … It has no assignee." is
  // wrong for assigned blockers.
  await enrichBlockerAssignees(scored.map((s) => s.issue), useApp);
  const minScore = settings.minScore ?? DEFAULT_SETTINGS.minScore;
  return scored
    .map(({ issue, result }) => ({ issue, result: { ...result, nextStep: buildNextStep(issue, result) } }))
    .filter(({ result }) => result.score >= minScore)
    .sort((a, b) => b.result.score - a.result.score || b.result.daysStale - a.result.daysStale);
}

/**
 * Cheap stuck-work check for one project: same JQL + scoring as
 * fetchStuckIssues, but WITHOUT the per-issue Confluence lookups (no
 * linked pages, so the no-spec 10 points apply to every row — scores
 * here are an upper bound, used only to decide "does this project have
 * stuck work?" while scanning). One Jira call per project, so the
 * digest page can scan up to 10 projects in seconds instead of timing
 * out on the full fetch. The winning project is always re-fetched with
 * fetchStuckIssues afterwards, so every row the user sees is accurate.
 * `rawLinks` is stashed on each issue so a later enrichment can reuse it.
 */
export async function fetchStuckIssuesLight(projectKey, settings = DEFAULT_SETTINGS, useApp = false) {
  const jql = `project = ${projectKey} AND statusCategory != Done ORDER BY updated ASC`;
  const rawIssues = await searchIssues(jql, 100, useApp);
  const now = new Date();
  const minScore = settings.minScore ?? DEFAULT_SETTINGS.minScore;
  return rawIssues
    .map((raw) => {
      const normalized = normalizeIssue(raw);
      normalized.rawLinks = (raw.fields && raw.fields.issuelinks) || [];
      const result = scoreIssue(normalized, now, settings);
      return { issue: normalized, result: { ...result, nextStep: buildNextStep(normalized, result) } };
    })
    .filter(({ result }) => result.score >= minScore)
    .sort((a, b) => b.result.score - a.result.score || b.result.daysStale - a.result.daysStale);
}

/** Does a project have any issues at all? False when the project does not exist or is empty. Never throws. */
export async function projectHasIssues(projectKey, useApp = false) {
  try {
    const issues = await searchIssues(`project = ${projectKey}`, 1, useApp);
    return Array.isArray(issues) && issues.length > 0;
  } catch {
    return false;
  }
}

/** First project with stuck work (see src/project-picker.js). Never throws. */
export async function findFirstProjectWithStuckIssues(settings, useApp = false) {
  return findFallbackPure(settings, {
    listProjects: () => listProjects(useApp),
    fetchStuckIssues: (key, s) => fetchStuckIssues(key, s, useApp),
  });
}

/**
 * Resolve the project to report on (see src/project-picker.js): the
 * requested key when it has stuck work, the first project with stuck work
 * when the requested key has no issues at all or no key was given, and the
 * requested key itself when it exists but is healthy.
 */
export async function resolveProjectWithStuckWork(requestedKey, settings, useApp = false) {
  return resolvePure(requestedKey, settings, {
    fetchStuckIssues: (key, s) => fetchStuckIssues(key, s, useApp),
    projectHasIssues: (key) => projectHasIssues(key, useApp),
    listProjects: () => listProjects(useApp),
  });
}

/** Full analysis of one issue: score breakdown, blockers, linked pages, next step. */
export async function fetchIssueAnalysis(issueKey, settings = DEFAULT_SETTINGS) {
  const raw = await getIssue(issueKey);
  const normalized = normalizeIssue(raw);
  const pages = await getLinkedConfluencePages(issueKey, { rawLinks: (raw.fields && raw.fields.issuelinks) || [] });
  const withPages = attachLinkedPages(normalized, pages);
  const result = scoreIssue(withPages, new Date(), settings);
  // Real blocker assignees before the next step is built (see
  // enrichBlockerAssignees): the panel, the comment text and the Rovo
  // actions all share this next step.
  await enrichBlockerAssignees([withPages]);
  return {
    issue: withPages,
    result: { ...result, nextStep: buildNextStep(withPages, result) },
  };
}

/** Post a comment on an issue as the current user. Returns the created comment. */
export async function postComment(issueKey, text) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      body: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: `[Stuck Radar] ${text}` }],
          },
        ],
      },
    }),
  });
  return jiraJson(res, `comment on ${issueKey}`);
}
