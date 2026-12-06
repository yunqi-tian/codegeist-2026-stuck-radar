// Stuck Radar — Teamwork Graph read layer (Preview API).
//
// Reads the Teamwork Graph through curated GraphQL queries with per-object
// scopes (read:graph:issue:jira, read:graph:issue-status:jira,
// read:graph:issue-comment:jira, read:graph:user:atlassian,
// read:graph:team:atlassian, read:graph:goal:atlassian).
//
// Design rules, learned from the field:
//  - Every query has an operation name: prefix (3+ chars) + operation (4+ chars).
//  - Curated queries cap `first` at 25; page with `after`.
//  - Failures arrive as HTTP 200 with GraphQL errors, so check `errors`, not status.
//  - The client NEVER throws: every failure is reported as { available: false }
//    and the caller falls back to JQL + Confluence REST, so the app works fully
//    on sites where the graph scopes were not approved or Rovo is unavailable.
//  - `requestTeamworkGraph` return shapes differ between @forge/api versions
//    (Response-like vs parsed { data, errors }); both are handled.

import api from '@forge/api';

const OP_PREFIX = 'stuckradar_';
const PAGE_SIZE = 25;
const TRANSIENT = /(rate.?limit|429|502|503|504|timeout|temporar|unavailable)/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const userAri = (accountId) => `ari:cloud:identity::user/${accountId}`;
export const workItemAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

export const Q = {
  assignedWork: `query OP($userId: ID!, $first: Int, $after: String) {
    atlassianUserAssignedJiraWorkItems(userId: $userId, first: $first, after: $after) {
      edges { node { ... on JiraWorkItem { key summary webUrl status { name } } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  workItemComments: `query OP($id: ID!, $since: String!, $first: Int, $after: String) {
    jiraWorkItemComments(id: $id, since: $since, first: $first, after: $after) {
      edges { node { ... on JiraWorkItemComment { createdAt author { name ... on AtlassianUser { accountId } } } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  workItemGoals: `query OP($id: ID!, $first: Int, $after: String) {
    jiraWorkItemGoals(id: $id, first: $first, after: $after) {
      edges { node { ... on AtlassianGoal { name url } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  userTeams: `query OP($userId: ID!, $first: Int, $after: String) {
    atlassianUserInTeams(userId: $userId, first: $first, after: $after) {
      edges { node { ... on AtlassianTeam { id displayName } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
};

/** One GraphQL call as the user, with up to 3 retries on transient errors. Never throws. */
export async function twg(opName, query, variables) {
  const operationName = `${OP_PREFIX}${opName}`;
  const text = query.replace('query OP', `query ${operationName}`);
  const t0 = Date.now();
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let json = null;
    try {
      const res = await api.asUser().requestTeamworkGraph(text, variables, operationName);
      if (res && typeof res.json === 'function') {
        status = res.status || 0;
        json = await res.json().catch(() => null);
      } else {
        // Parsed { data, errors } shape.
        status = 200;
        json = res;
      }
    } catch (e) {
      json = { errors: [{ message: String((e && e.message) || e) }] };
    }
    const errors = Array.isArray(json && json.errors) ? json.errors : [];
    const firstError = errors[0]
      ? `${errors[0].extensions?.classification || errors[0].extensions?.errorType || 'error'}: ${String(errors[0].message).slice(0, 160)}`
      : status >= 400
        ? `http-${status}`
        : null;
    if (!firstError && json && json.data) return { ok: true, data: json.data, ms: Date.now() - t0 };
    if (attempt < 3 && TRANSIENT.test(`${firstError} ${status}`)) {
      await sleep(Math.min(1200, 200 * 2 ** attempt) + Math.floor(Math.random() * 250));
      continue;
    }
    return { ok: false, error: firstError || 'no-data', data: (json && json.data) || null, ms: Date.now() - t0 };
  }
}

/** Read a curated connection page by page. Answers { ok, nodes, complete, error }. */
export async function twgAll(opName, query, variables, field, maxPages = 2) {
  const nodes = [];
  let after = null;
  for (let page = 0; page < maxPages; page++) {
    const r = await twg(opName, query, { ...variables, first: PAGE_SIZE, after });
    if (!r.ok) return { ok: nodes.length > 0, nodes, complete: false, error: r.error };
    const conn = r.data && r.data[field];
    if (!conn || !Array.isArray(conn.edges)) return { ok: false, nodes, complete: false, error: 'no-connection' };
    for (const e of conn.edges) if (e && e.node) nodes.push(e.node);
    if (!conn.pageInfo || !conn.pageInfo.hasNextPage || !conn.pageInfo.endCursor) {
      return { ok: true, nodes, complete: true };
    }
    after = conn.pageInfo.endCursor;
  }
  return { ok: true, nodes, complete: false, error: 'stopped-after-max-pages' };
}

const isOpenStatus = (name) => Boolean(name) && !/^(done|closed|resolved)$/i.test(name);

/**
 * Graph context for one issue: what the assignee is also carrying, who
 * commented recently, which goals the issue feeds, and the assignee's teams.
 * `issueId` is the numeric Jira id (needed for the work-item ARI); `cloudId`
 * comes from the Rovo/resolver context. Returns { available, ... , notes }.
 */
export async function getGraphContextForIssue({ issueId, cloudId, assigneeAccountId }) {
  const notes = [];
  if (!issueId || !cloudId) {
    return { available: false, notes: ['Teamwork Graph needs the issue id and site id, which were not available.'] };
  }
  const ari = workItemAri(cloudId, issueId);
  const [comments, goals] = await Promise.all([
    twgAll('workItemComments', Q.workItemComments, { id: ari, since: 'P90D' }, 'jiraWorkItemComments', 1),
    twgAll('workItemGoals', Q.workItemGoals, { id: ari }, 'jiraWorkItemGoals', 1),
  ]);

  let assigneeWork = { ok: false, nodes: [], complete: true };
  let assigneeTeams = { ok: false, nodes: [], complete: true };
  if (assigneeAccountId) {
    [assigneeWork, assigneeTeams] = await Promise.all([
      twgAll('assignedWork', Q.assignedWork, { userId: userAri(assigneeAccountId) }, 'atlassianUserAssignedJiraWorkItems', 1),
      twgAll('userTeams', Q.userTeams, { userId: userAri(assigneeAccountId) }, 'atlassianUserInTeams', 1),
    ]);
  }

  const anyOk = comments.ok || goals.ok || assigneeWork.ok || assigneeTeams.ok;
  if (!anyOk) {
    const firstError = comments.error || goals.error || assigneeWork.error || assigneeTeams.error || 'unknown';
    return {
      available: false,
      notes: [`Teamwork Graph could not be read (${firstError}). Showing Jira and Confluence data only.`],
    };
  }
  if (!comments.ok) notes.push(`Recent commenters could not be read: ${comments.error}`);
  if (!goals.ok) notes.push(`Linked goals could not be read: ${goals.error}`);
  if (!assigneeWork.ok) notes.push(`Assignee workload could not be read: ${assigneeWork.error}`);
  if (!assigneeTeams.ok) notes.push(`Assignee teams could not be read: ${assigneeTeams.error}`);

  const byAuthor = new Map();
  for (const c of comments.nodes) {
    const name = (c.author && c.author.name) || 'unknown';
    const row = byAuthor.get(name) || { name, comments: 0, lastAt: null };
    row.comments += 1;
    if (!row.lastAt || c.createdAt > row.lastAt) row.lastAt = c.createdAt;
    byAuthor.set(name, row);
  }
  const openWork = assigneeWork.nodes
    .filter((w) => isOpenStatus(w.status && w.status.name))
    .map((w) => ({ key: w.key, summary: w.summary, status: w.status && w.status.name, webUrl: w.webUrl }));

  return {
    available: true,
    assigneeOpenItems: openWork,
    assigneeOpenCount: openWork.length,
    assigneeTeams: assigneeTeams.nodes.map((t) => t.displayName),
    goals: goals.nodes.map((g) => ({ name: g.name, url: g.url })),
    commentersLast90Days: [...byAuthor.values()].sort((a, b) => b.comments - a.comments),
    notes,
  };
}
