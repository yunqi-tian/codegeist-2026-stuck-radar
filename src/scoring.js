// Stuck Radar — deterministic Stuck Score engine.
//
// Pure functions only: no Forge imports, no network, no randomness, no LLM.
// The same code runs in the dashboard, the issue panel, the Rovo actions, the
// MCP tools, and the weekly digest, so every surface agrees on every score.
//
// Scoring model (weights sum to 100):
//   staleness  30  days since the last update, ramping from `staleDaysMin`
//                  (no points below it) to full points at `staleDaysFull`
//   blocked    30  blocked by at least one unresolved issue
//   orphaned   20  no assignee, or the assignee is inactive
//   no-spec    10  no Confluence spec / decision page linked or mentioning it
//   overdue    10  due date has passed (ramps over 7 days)
// Done issues always score 0 — they are not stuck, they are finished.

export const DEFAULT_SETTINGS = {
  staleDaysMin: 3,
  staleDaysFull: 14,
  minScore: 25,
  weights: { staleness: 30, blocked: 30, orphaned: 20, noSpec: 10, overdue: 10 },
};

export const DONE_STATUS_NAMES = ['done', 'closed', 'resolved'];

/** Whole days between two ISO date strings (or Dates). Negative if `later` is earlier. */
export function daysBetween(earlier, later) {
  const a = new Date(earlier).getTime();
  const b = new Date(later).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.floor((b - a) / (24 * 60 * 60 * 1000));
}

function isDoneStatus(statusName, statusCategoryKey) {
  if (statusCategoryKey && String(statusCategoryKey).toLowerCase() === 'done') return true;
  return DONE_STATUS_NAMES.includes(String(statusName || '').trim().toLowerCase());
}

function isBlockerLink(link) {
  if (!link || !link.inwardIssue) return false;
  const type = link.type || {};
  return (
    type.inward === 'is blocked by' ||
    String(type.name || '').toLowerCase() === 'blocks'
  );
}

/**
 * Normalise one raw Jira REST issue into the shape the scorer needs.
 * `linkedPages` is filled in by the caller (issue links + remote links +
 * Confluence search) — see jira.js — and defaults to "none found".
 */
export function normalizeIssue(raw) {
  const fields = raw.fields || {};
  const status = fields.status || {};
  const assignee = fields.assignee || null;
  const links = Array.isArray(fields.issuelinks) ? fields.issuelinks : [];

  const blockers = [];
  const blockedByResolved = [];
  const blocks = [];
  for (const link of links) {
    if (isBlockerLink(link)) {
      const b = link.inwardIssue;
      // Jira search does NOT expand the assignee of a linked issue: the
      // `fields` object of an inward/outward issue usually carries only
      // summary/status/type/priority. So an absent `assignee` property
      // means "unknown", not "unassigned" — claiming "no assignee" from
      // it is wrong (2026-12-06 re-test: MOBL-12's assignee is Alana
      // Grant, but the panel claimed it had none). `assigneeKnown` is
      // true only when the field was actually present; jira.js fills the
      // real assignee in with a batched lookup before any next step is
      // built (see applyBlockerAssignees / enrichBlockerAssignees).
      const fields = b.fields || {};
      const entry = {
        key: b.key,
        summary: (b.fields && b.fields.summary) || '',
        status: (b.fields && b.fields.status && b.fields.status.name) || 'Unknown',
        statusCategory: (b.fields && b.fields.status && b.fields.status.statusCategory && b.fields.status.statusCategory.key) || '',
        assignee: (b.fields && b.fields.assignee && b.fields.assignee.displayName) || null,
        assigneeKnown: 'assignee' in fields,
      };
      if (isDoneStatus(entry.status, entry.statusCategory)) blockedByResolved.push(entry);
      else blockers.push(entry);
    } else if (link.outwardIssue && String((link.type && link.type.name) || '').toLowerCase() === 'blocks') {
      const o = link.outwardIssue;
      blocks.push({
        key: o.key,
        summary: (o.fields && o.fields.summary) || '',
        status: (o.fields && o.fields.status && o.fields.status.name) || 'Unknown',
      });
    }
  }

  const comments = (fields.comment && Array.isArray(fields.comment.comments)) ? fields.comment.comments : [];
  const lastComment = comments.length ? comments[comments.length - 1] : null;

  return {
    id: raw.id || null,
    key: raw.key || '',
    summary: fields.summary || '',
    status: status.name || 'Unknown',
    statusCategory: (status.statusCategory && status.statusCategory.key) || '',
    issueType: (fields.issuetype && fields.issuetype.name) || '',
    priority: (fields.priority && fields.priority.name) || '',
    assignee: assignee
      ? { accountId: assignee.accountId || null, displayName: assignee.displayName || '', active: assignee.active !== false }
      : null,
    reporter: (fields.reporter && fields.reporter.displayName) || null,
    updated: fields.updated || null,
    created: fields.created || null,
    duedate: fields.duedate || null,
    blockers,
    blockedByResolved,
    blocks,
    linkedPages: [],
    lastCommentAt: (lastComment && lastComment.updated) || null,
    lastCommentAuthor: (lastComment && lastComment.author && lastComment.author.displayName) || null,
  };
}

/** Attach Confluence pages found for an issue (direct links and mentions). */
export function attachLinkedPages(issue, pages) {
  return { ...issue, linkedPages: Array.isArray(pages) ? pages : [] };
}

/**
 * Fill in the real assignee (and status) of each blocker from a lookup
 * keyed by issue key, e.g. `{ 'MOBL-12': { assignee: 'Alana Grant', status: 'In Progress' } }`.
 * Pure: `issues` are normalised issues (mutated in place — they are owned
 * by the caller), `fetchedByKey` is the batched lookup result. A blocker
 * that was found gets `assigneeKnown: true` (assignee null then means
 * genuinely unassigned); one that was not found keeps whatever
 * `normalizeIssue` recorded, so no false "no assignee" claim is ever made.
 */
export function applyBlockerAssignees(issues, fetchedByKey) {
  const byKey = fetchedByKey || {};
  for (const issue of issues || []) {
    for (const b of (issue && issue.blockers) || []) {
      const found = byKey[b.key];
      if (!found) continue;
      if (found.assignee !== undefined) b.assignee = found.assignee || null;
      if (found.status) b.status = found.status;
      b.assigneeKnown = true;
    }
    for (const b of (issue && issue.blockedByResolved) || []) {
      const found = byKey[b.key];
      if (!found) continue;
      if (found.assignee !== undefined) b.assignee = found.assignee || null;
      if (found.status) b.status = found.status;
      b.assigneeKnown = true;
    }
  }
  return issues;
}

export function severityOf(score) {
  if (score >= 70) return 'Critical';
  if (score >= 45) return 'Stuck';
  if (score >= 25) return 'At risk';
  return 'OK';
}

/**
 * Score one normalised issue. Returns
 * { score, severity, breakdown: { staleness, blocked, orphaned, noSpec, overdue },
 *   reasons: [{ code, text, points }], flags, daysStale, daysOverdue }.
 * `now` defaults to the current time; pass it in tests for determinism.
 */
export function scoreIssue(issue, now = new Date(), settings = DEFAULT_SETTINGS) {
  const weights = { ...DEFAULT_SETTINGS.weights, ...(settings.weights || {}) };
  const staleDaysMin = settings.staleDaysMin ?? DEFAULT_SETTINGS.staleDaysMin;
  const staleDaysFull = settings.staleDaysFull ?? DEFAULT_SETTINGS.staleDaysFull;
  const breakdown = { staleness: 0, blocked: 0, orphaned: 0, noSpec: 0, overdue: 0 };
  const reasons = [];

  if (isDoneStatus(issue.status, issue.statusCategory)) {
    return { score: 0, severity: 'OK', breakdown, reasons, flags: {}, daysStale: 0, daysOverdue: 0 };
  }

  // Staleness — days since the last update (or the last comment, if later).
  const lastActivity = [issue.updated, issue.lastCommentAt].filter(Boolean).sort().pop() || issue.updated;
  const daysStale = lastActivity ? daysBetween(lastActivity, now) : 0;
  if (daysStale >= staleDaysMin) {
    const ratio = Math.min(1, (daysStale - staleDaysMin + 1) / Math.max(1, staleDaysFull - staleDaysMin + 1));
    breakdown.staleness = Math.round(ratio * weights.staleness);
    reasons.push({
      code: 'stale',
      text: `No update in ${daysStale} day${daysStale === 1 ? '' : 's'}`,
      points: breakdown.staleness,
    });
  }

  // Blocked — at least one unresolved blocker.
  if (issue.blockers && issue.blockers.length > 0) {
    breakdown.blocked = weights.blocked;
    const keys = issue.blockers.map((b) => b.key).join(', ');
    reasons.push({
      code: 'blocked',
      text: `Blocked by ${keys} (still open)`,
      points: breakdown.blocked,
    });
  } else if (issue.blockedByResolved && issue.blockedByResolved.length > 0) {
    // A stale "blocked by" link to a resolved issue is a smell, not a block.
    breakdown.blocked = Math.round(weights.blocked / 3);
    reasons.push({
      code: 'blocked-resolved',
      text: `Still linked as blocked by resolved ${issue.blockedByResolved.map((b) => b.key).join(', ')}`,
      points: breakdown.blocked,
    });
  }

  // Orphaned — no assignee, or the assignee is inactive.
  if (!issue.assignee) {
    breakdown.orphaned = weights.orphaned;
    reasons.push({ code: 'orphaned', text: 'No assignee', points: breakdown.orphaned });
  } else if (issue.assignee.active === false) {
    breakdown.orphaned = weights.orphaned;
    reasons.push({
      code: 'orphaned',
      text: `Assignee ${issue.assignee.displayName || 'unknown'} is inactive`,
      points: breakdown.orphaned,
    });
  }

  // Missing spec — no Confluence page linked or mentioning the issue.
  if (!issue.linkedPages || issue.linkedPages.length === 0) {
    breakdown.noSpec = weights.noSpec;
    reasons.push({
      code: 'no-spec',
      text: 'No Confluence spec or decision page linked',
      points: breakdown.noSpec,
    });
  }

  // Overdue — due date has passed.
  let daysOverdue = 0;
  if (issue.duedate) {
    daysOverdue = daysBetween(issue.duedate, now);
    if (daysOverdue > 0) {
      breakdown.overdue = Math.round(Math.min(1, daysOverdue / 7) * weights.overdue);
      reasons.push({
        code: 'overdue',
        text: `Due date passed ${daysOverdue} day${daysOverdue === 1 ? '' : 's'} ago`,
        points: breakdown.overdue,
      });
    }
  }

  const score = Math.min(100, Object.values(breakdown).reduce((a, b) => a + b, 0));
  const flags = {
    blocked: breakdown.blocked > 0 && issue.blockers && issue.blockers.length > 0,
    stale: breakdown.staleness > 0,
    orphaned: breakdown.orphaned > 0,
    noSpec: breakdown.noSpec > 0,
    overdue: breakdown.overdue > 0,
  };
  return { score, severity: severityOf(score), breakdown, reasons, flags, daysStale, daysOverdue };
}

/** Score a list of normalised issues and return them ranked, highest score first. */
export function rankIssues(issues, now = new Date(), settings = DEFAULT_SETTINGS) {
  const minScore = settings.minScore ?? DEFAULT_SETTINGS.minScore;
  return issues
    .map((issue) => ({ issue, result: scoreIssue(issue, now, settings) }))
    .filter(({ result }) => result.score >= minScore)
    .sort((a, b) => b.result.score - a.result.score || b.result.daysStale - a.result.daysStale);
}

/** Keep only the rows matching one dashboard filter. */
export function filterStuck(ranked, filter) {
  if (!filter || filter === 'all') return ranked;
  const flag = { blocked: 'blocked', stale: 'stale', orphaned: 'orphaned', 'no-spec': 'noSpec', overdue: 'overdue' }[filter];
  if (!flag) return ranked;
  return ranked.filter(({ result }) => result.flags[flag]);
}

/**
 * One concrete next step, chosen deterministically from the score breakdown.
 * Priority: blocked > orphaned > stale > no spec > overdue.
 */
export function buildNextStep(issue, result) {
  const key = issue.key;
  if (result.flags.blocked && issue.blockers && issue.blockers.length > 0) {
    const b = issue.blockers[0];
    const extra = issue.blockers.length > 1 ? ` (+${issue.blockers.length - 1} more)` : '';
    // Only claim "no assignee" when that is confirmed (assigneeKnown):
    // a blocker whose assignee was never fetched must not be reported as
    // unassigned — say nothing about its owner instead.
    const owner = b.assignee ? ` Owner: ${b.assignee}.` : (b.assigneeKnown ? ' It has no assignee.' : '');
    return `Chase ${b.key}${extra} — it has blocked ${key} and is still ${b.status}.${owner}`;
  }
  if (result.flags.orphaned) {
    if (!issue.assignee) {
      return `Assign an owner to ${key} — it has no assignee and has not been updated in ${result.daysStale} day${result.daysStale === 1 ? '' : 's'}.`;
    }
    return `Reassign ${key} — its assignee ${issue.assignee.displayName || 'unknown'} is inactive.`;
  }
  if (result.flags.stale) {
    return `Post a status update on ${key} or move it back to the backlog — no update in ${result.daysStale} day${result.daysStale === 1 ? '' : 's'}.`;
  }
  if (result.flags.noSpec) {
    return `Link the spec or decision page for ${key} — no Confluence page is linked yet.`;
  }
  if (result.flags.overdue) {
    return `Re-plan ${key} — the due date passed ${result.daysOverdue} day${result.daysOverdue === 1 ? '' : 's'} ago.`;
  }
  return `${key} looks fine — no stuck signals right now.`;
}
