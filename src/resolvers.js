// Stuck Radar — UI resolvers (called from the dashboard, issue panel, and
// Confluence surfaces via Forge Bridge `invoke`). All reads run as the user,
// so every row is permission-filtered for the person looking at it.

import { makeResolver } from '@forge/resolver';
import { fetchIssueAnalysis, postComment, listProjects, fetchStuckIssues, fetchStuckIssuesLight, resolveProjectWithStuckWork } from './jira.js';
import { listSpaces } from './confluence.js';
import { getGraphContextForIssue } from './teamwork-graph.js';
import { getSettings, saveSettings, getLastDigest, DEFAULT_APP_SETTINGS } from './settings.js';
import { generateDigestForProject, resolveEffectiveDigestSpace, collectLinkedPages } from './digest.js';
import { pickMostStuckProject } from './project-picker.js';
import { withTimeout } from './async-pool.js';

function serializeRow({ issue, result }) {
  return {
    key: issue.key,
    summary: issue.summary,
    status: issue.status,
    issueType: issue.issueType,
    priority: issue.priority,
    assignee: issue.assignee ? issue.assignee.displayName : 'Unassigned',
    updated: issue.updated,
    score: result.score,
    severity: result.severity,
    daysStale: result.daysStale,
    daysOverdue: result.daysOverdue,
    reasons: result.reasons.map((r) => r.text),
    flags: result.flags,
    nextStep: result.nextStep,
  };
}

// makeResolver (named export) instead of constructing Resolver from the
// default import: see the note on the import above. The handler is a plain
// async function; each key below is one `invoke()` entry point.
export const handler = makeResolver({
  getDashboardData: async ({ payload }) => {
    const requestedKey = String((payload && payload.projectKey) || '').trim().toUpperCase();
    const settings = await getSettings();
    const projects = await listProjects();
    const emptyCounts = { total: 0, critical: 0, stuck: 0, atRisk: 0 };
    if (!requestedKey) {
      return { projectKey: null, projects, settings, ranked: [], counts: emptyCounts };
    }
    const resolved = await resolveProjectWithStuckWork(requestedKey, settings);
    const ranked = resolved.ranked;
    const result = {
      projectKey: resolved.projectKey || requestedKey,
      projects,
      settings,
      ranked: ranked.map(serializeRow),
      counts: {
        total: ranked.length,
        critical: ranked.filter(({ result }) => result.severity === 'Critical').length,
        stuck: ranked.filter(({ result }) => result.severity === 'Stuck').length,
        atRisk: ranked.filter(({ result }) => result.severity === 'At risk').length,
      },
      generatedAt: new Date().toISOString(),
      // When the fetch itself failed, say so: a failed load must never
      // render as "0 stuck issues" (see project-picker.js).
      fetchError: resolved.fetchError || null,
    };
    if (resolved.fallback) {
      result.fallback = resolved.fallback;
      result.fallbackNote = `${requestedKey} has no issues, so this dashboard is showing ${resolved.projectKey} (${resolved.fallback.name}), the first project with stuck work.`;
    } else if (resolved.healthy) {
      result.healthy = true;
    } else if (resolved.empty) {
      result.emptyNote = `${requestedKey} has no issues, and no other project with stuck work was found.`;
    }
    return result;
},

  getIssuePanelData: async ({ payload, context }) => {
    const issueKey = String((payload && payload.issueKey) || '').trim().toUpperCase();
    if (!issueKey) return { error: 'No issue key was provided.' };
    const settings = await getSettings();
    const { issue, result } = await fetchIssueAnalysis(issueKey, settings);
    const cloudId = (payload && payload.cloudId) || (context && context.cloudId) || null;
    const issueId = (payload && payload.issueId) || issue.id;
    const graph = await getGraphContextForIssue({
      issueId,
      cloudId,
      assigneeAccountId: issue.assignee ? issue.assignee.accountId : null,
    });
    return {
      issue: {
        key: issue.key,
        summary: issue.summary,
        status: issue.status,
        issueType: issue.issueType,
        priority: issue.priority,
        assignee: issue.assignee ? issue.assignee.displayName : 'Unassigned',
        assigneeActive: issue.assignee ? issue.assignee.active : null,
        reporter: issue.reporter,
        updated: issue.updated,
        created: issue.created,
        duedate: issue.duedate,
        lastCommentAt: issue.lastCommentAt,
        lastCommentAuthor: issue.lastCommentAuthor,
      },
      score: result.score,
      severity: result.severity,
      breakdown: result.breakdown,
      reasons: result.reasons.map((r) => r.text),
      flags: result.flags,
      daysStale: result.daysStale,
      daysOverdue: result.daysOverdue,
      blockers: issue.blockers,
      blockedByResolved: issue.blockedByResolved,
      blocks: issue.blocks,
      linkedConfluencePages: issue.linkedPages,
      graphContext: graph,
      nextStep: result.nextStep,
    };
},

  postNextStepComment: async ({ payload }) => {
    const issueKey = String((payload && payload.issueKey) || '').trim().toUpperCase();
    if (!issueKey) return { error: 'No issue key was provided.' };
    const settings = await getSettings();
    const { result } = await fetchIssueAnalysis(issueKey, settings);
    const comment = await postComment(issueKey, result.nextStep);
    return { ok: true, issueKey, text: result.nextStep, commentId: comment.id };
},

  getSettings: async () => {
    const settings = await getSettings();
    const spaces = await listSpaces();
    const lastDigest = await getLastDigest();
    return { settings, spaces, lastDigest };
},

  saveSettings: async ({ payload }) => {
    // This resolver is only called by the dashboard settings form, i.e.
    // the user deliberately saving a value — so the space key it saves
    // counts as MANUAL and generation will never re-detect over it.
    const saved = await saveSettings({
      projectKeys: payload && payload.projectKeys,
      spaceKey: payload && payload.spaceKey,
      spaceKeySource: 'manual',
      minScore: payload && payload.minScore,
      staleDaysMin: payload && payload.staleDaysMin,
      staleDaysFull: payload && payload.staleDaysFull,
    });
    return { settings: saved };
},

  generateDigestNow: async ({ payload }) => {
    const settings = await getSettings();
    const requestedKey = String((payload && payload.projectKey) || '').trim().toUpperCase();
    // The space key is the dashboard form's CURRENT value, with NO
    // fallback to the saved setting: the form is pre-filled from settings,
    // so its value normally equals the saved key (which
    // generateDigestForProject then re-validates by provenance), an empty
    // form means "auto-detect", and a different typed value is a fresh
    // manual choice for this generation. Falling back to the saved key
    // here would make a cleared form silently reuse a stale value.
    const spaceKey = String((payload && payload.spaceKey) || '').trim().toUpperCase();
    if (!requestedKey) return { error: 'Pick a project first.' };
    const resolved = await resolveProjectWithStuckWork(requestedKey, settings);
    if (!resolved.projectKey) return { error: `${requestedKey} has no issues, and no other project with stuck work was found.` };
    if (resolved.fetchError) return { error: `Could not load ${resolved.projectKey}: ${resolved.fetchError}` };
    // No space key required from the caller: generateDigestForProject
    // auto-detects one (linked space, else first space) and re-validates
    // a stale auto-detected saved key against the project's linked pages.
    // A detected or corrected key is saved so the dashboard settings and
    // the weekly trigger use it.
    let result;
    try {
      result = await generateDigestForProject(resolved.projectKey, spaceKey, settings);
    } catch (e) {
      return { error: String((e && e.message) || e) };
    }
    if (result.spaceKeyChanged && result.spaceKey) {
      const saved = await saveSettings({ spaceKey: result.spaceKey, spaceKeySource: 'auto' });
      result.settings = saved;
    }
    if (resolved.fallback) {
      result.fallback = resolved.fallback;
      result.fallbackNote = `${requestedKey} has no issues, so this digest covers ${resolved.projectKey} (${resolved.fallback.name}) instead.`;
    }
    return { ok: true, ...result };
},

  getDigestPreview: async () => {
    console.log('Stuck Radar getDigestPreview: start');
    // The ENTIRE preview — including the settings reads — runs inside the
    // bound. In v2.3.0 the two KVS reads sat outside withTimeout, so a hang
    // there left the digest global page spinning with no error state at
    // all, and the frontend watchdog never produced an error either
    // (2026-12-06 re-test: 90s + 45s of spinner, no content, no error).
    // 15s is well inside the UI invoke budget, so a timeout returns a
    // real error state instead. Breadcrumbs go to `forge logs` so a
    // future hang can be placed exactly.
    const work = (async () => {
      const settings = await getSettings();
      const lastDigest = await getLastDigest();
      const requestedKey = (settings.projectKeys && settings.projectKeys[0]) || null;
      console.log(`Stuck Radar getDigestPreview: settings loaded (digest projects: ${(settings.projectKeys || []).join(',') || 'none'})`);
      if (requestedKey) {
        const resolved = await resolveProjectWithStuckWork(requestedKey, settings);
        if (!resolved.projectKey) {
          console.log(`Stuck Radar getDigestPreview: ${requestedKey} has no issues and no fallback project; returning unconfigured`);
          return { configured: false, settings, lastDigest, ranked: [] };
        }
        // The Confluence install's settings store is separate from the
        // Jira dashboard's, so a saved space key here is usually empty —
        // resolve the space from this project's linked pages the same way
        // the generator does, instead of showing "(no space set)".
        const space = await resolveEffectiveDigestSpace({
          requestedKey: '',
          savedKey: settings.spaceKey,
          savedSource: settings.spaceKeySource,
          pages: collectLinkedPages(resolved.ranked),
          useApp: false,
        });
        const result = {
          configured: true,
          projectKey: resolved.projectKey,
          settings,
          lastDigest,
          ranked: resolved.ranked.slice(0, 10).map(serializeRow),
          fetchError: resolved.fetchError || null,
          spaceKey: space.spaceKey,
          spaceMethod: space.method,
          spaceAutoDetected: space.autoDetected,
        };
        if (resolved.fallback) {
          result.fallback = resolved.fallback;
          result.fallbackNote = `${requestedKey} has no issues, so this digest shows ${resolved.projectKey} (${resolved.fallback.name}), the first project with stuck work.`;
        }
        console.log(`Stuck Radar getDigestPreview: returning ${result.projectKey} (${result.ranked.length} rows), space ${space.spaceKey || 'none'} (via ${space.method})`);
        return result;
      }
      // No digest project configured: scan with a CHEAP light fetch (one
      // JQL call per project, no per-issue Confluence lookups), then run
      // the full fetch once on the winner, so every row shown is
      // accurate. Scanning with the full fetch could take minutes across
      // 10 projects and never resolve. The winner is the project with the
      // MOST stuck work, not the first in list order: this page has no
      // project context, and list order is arbitrary — it put a small
      // project first while the site's real stuck project sat further
      // down (2026-12-06 re-test). The dashboard / Rovo "first project
      // with stuck work" rule is unchanged.
      const projects = await listProjects();
      const counts = [];
      for (const project of (projects || []).slice(0, 10)) {
        if (!project || !project.key) continue;
        try {
          const light = await fetchStuckIssuesLight(project.key, settings);
          counts.push({ key: project.key, name: project.name || project.key, count: Array.isArray(light) ? light.length : 0 });
        } catch {
          // A project we cannot read is skipped, not fatal.
        }
      }
      const winner = pickMostStuckProject(counts);
      if (!winner) {
        console.log('Stuck Radar getDigestPreview: no project with stuck work found; returning unconfigured');
        return { configured: false, settings, lastDigest, ranked: [] };
      }
      console.log(`Stuck Radar getDigestPreview: scan winner ${winner.key} (${winner.count} stuck in light scan, most of ${counts.length} scanned); running full fetch`);
      const ranked = await fetchStuckIssues(winner.key, settings);
      const space = await resolveEffectiveDigestSpace({
        requestedKey: '',
        savedKey: settings.spaceKey,
        savedSource: settings.spaceKeySource,
        pages: collectLinkedPages(ranked),
        useApp: false,
      });
      console.log(`Stuck Radar getDigestPreview: returning ${winner.key} (${ranked.length} rows), space ${space.spaceKey || 'none'} (via ${space.method})`);
      return {
        configured: true,
        projectKey: winner.key,
        settings,
        lastDigest,
        ranked: ranked.slice(0, 10).map(serializeRow),
        fetchError: null,
        spaceKey: space.spaceKey,
        spaceMethod: space.method,
        spaceAutoDetected: space.autoDetected,
        fallback: { from: null, to: winner.key, name: winner.name, reason: 'no-key-given' },
        fallbackNote: `No digest project is configured, so this digest shows ${winner.key} (${winner.name}), the project with the most stuck work (${ranked.length} issue(s) at or above score ${settings.minScore}).`,
      };
    })();
    try {
      return await withTimeout(work, 15000, 'Loading the digest took too long (over 15 seconds) while scanning projects for stuck work. Try again, or open the Stuck Radar dashboard in Jira and set a digest project.');
    } catch (e) {
      // The settings reads themselves may have been the slow part, so the
      // fallback carries defaults instead of the (possibly unread) settings.
      console.log(`Stuck Radar getDigestPreview: bound hit or failed: ${String((e && e.message) || e)}`);
      return { configured: false, settings: { ...DEFAULT_APP_SETTINGS }, lastDigest: null, ranked: [], fetchError: String((e && e.message) || e) };
    }
},
});
