// Stuck Radar — project resolution.
//
// Pure functions only (no Forge imports): every Jira call arrives through
// `deps`, so this module is unit-testable in plain Node and shared by the
// dashboard, the digest page, the Rovo actions, and the weekly trigger's
// helpers. `src/jira.js` binds the real Jira functions to these signatures.

import { mapWithConcurrency } from './async-pool.js';
//
// The problem it solves: there is no default project. The Rovo action
// examples used to say "for example PROJ", so the agent guessed PROJ — a
// key that does not exist on most sites — and reported "no stuck work".
// Resolution rule:
//   - a key was given and the project has stuck work  -> use it;
//   - a key was given, the project exists but nothing is stuck -> report
//     that honestly (the project is healthy; no fallback);
//   - a key was given but the project has no issues at all (missing or
//     empty) -> fall back to the first project that has stuck work;
//   - no key was given -> use the first project with stuck work.
// The fallback is always reported in the result (`fallback: { from, to,
// name, reason }`) so every surface can say which project it actually used.
// Nothing here hardcodes a project key.

/**
 * First project (in list order) with at least one stuck issue.
 * `deps`: { listProjects: () => Promise<[{key, name}]>,
 *          fetchStuckIssues: (key, settings) => Promise<ranked[]> }.
 * Scans at most `maxProjects` (default 10) and skips projects it cannot
 * read. Returns { key, name, ranked } or null.
 */
export async function findFirstProjectWithStuckIssues(settings, deps = {}) {
  const listProjects = deps.listProjects || (async () => []);
  const fetchStuckIssues = deps.fetchStuckIssues || (async () => []);
  const maxProjects = deps.maxProjects || 10;
  let projects = [];
  try {
    projects = (await listProjects()) || [];
  } catch {
    return null;
  }
  for (const project of projects.slice(0, maxProjects)) {
    if (!project || !project.key) continue;
    try {
      const ranked = await fetchStuckIssues(project.key, settings);
      if (Array.isArray(ranked) && ranked.length > 0) {
        return { key: project.key, name: project.name || project.key, ranked };
      }
    } catch {
      // A project we cannot read is skipped, not fatal.
    }
  }
  return null;
}

/**
 * Resolve the project to report on. `requestedKey` may be null/empty.
 * `deps`: { fetchStuckIssues, projectHasIssues, listProjects, maxProjects? }.
 * Returns { projectKey, ranked, fallback, healthy, empty, fetchError } where
 * `fallback` is null or { from, to, name, reason: 'no-key-given' | 'no-issues' }
 * and `fetchError` is null or the message of the error thrown while fetching
 * the requested project's issues. A fetch error on a project that DOES have
 * issues is reported as `fetchError` — never as "healthy, 0 stuck": the
 * 2026-12-06 re-test showed the dashboard displaying "0 critical 0 stuck
 * 0 at risk" for MOBL while the same project's issues scored fine in the
 * panel and Rovo, because the failed fetch was silently swallowed here.
 */
export async function resolveProjectWithStuckWork(requestedKey, settings, deps = {}) {
  const fetchStuckIssues = deps.fetchStuckIssues || (async () => []);
  const projectHasIssues = deps.projectHasIssues || (async () => false);
  const key = String(requestedKey || '').trim().toUpperCase();

  const fallBack = async (from, reason) => {
    const found = await findFirstProjectWithStuckIssues(settings, deps);
    if (found && found.key !== from) {
      return {
        projectKey: found.key,
        ranked: found.ranked,
        fallback: { from: from || null, to: found.key, name: found.name, reason },
        healthy: false,
        empty: false,
        fetchError: null,
      };
    }
    return { projectKey: from || null, ranked: [], fallback: null, healthy: false, empty: true, fetchError: null };
  };

  if (!key) return fallBack(null, 'no-key-given');

  let ranked = [];
  let fetchError = null;
  try {
    ranked = (await fetchStuckIssues(key, settings)) || [];
  } catch (e) {
    ranked = [];
    fetchError = String((e && e.message) || e);
  }
  if (ranked.length > 0) {
    return { projectKey: key, ranked, fallback: null, healthy: false, empty: false, fetchError: null };
  }
  let hasIssues = false;
  try {
    hasIssues = await projectHasIssues(key);
  } catch {
    hasIssues = false;
  }
  if (hasIssues) {
    if (fetchError) {
      // The project has issues but the fetch failed: surface the failure
      // instead of reporting the project as healthy with zero stuck work.
      return { projectKey: key, ranked, fallback: null, healthy: false, empty: false, fetchError };
    }
    // The project exists and is healthy. Report that; do not silently
    // switch to another project.
    return { projectKey: key, ranked, fallback: null, healthy: true, empty: false, fetchError: null };
  }
  return fallBack(key, 'no-issues');
}

/**
 * The project with the MOST stuck work from a light-scan count list —
 * pure, no Forge imports. `counts` is [{ key, name, count }] (one entry
 * per scanned project; counts are the cheap light-fetch totals, an upper
 * bound used only to rank projects). The winner is always re-fetched
 * with the full fetch afterwards, so the rows shown are accurate.
 * Ties keep the earliest entry; projects with no stuck work (count 0 or
 * missing) never win; null when nothing has stuck work.
 *
 * Used ONLY by the unconfigured Confluence digest page: it has no project
 * context (unlike the Jira dashboard, which sits on a project page, or
 * Rovo, which is asked about a project), so "first project in list
 * order" is arbitrary — list order put a small project first while the
 * site's real stuck project sat further down. "Most stuck work" is the
 * project where a digest is most useful, and it is deterministic data,
 * not list order. The dashboard / Rovo "first project with stuck work"
 * rule above is unchanged.
 */
export function pickMostStuckProject(counts) {
  let best = null;
  for (const entry of counts || []) {
    if (!entry || !entry.key) continue;
    const count = Number(entry.count) || 0;
    if (count <= 0) continue;
    if (!best || count > best.count) {
      best = { key: entry.key, name: entry.name || entry.key, count };
    }
  }
  return best;
}

/**
 * Scan EVERY listed project with the cheap light fetch and return the one
 * with the MOST stuck work — the unconfigured Confluence digest page's
 * default. `deps`: { listProjects, fetchStuckIssuesLight, concurrency? }.
 * Returns { key, name, count, counts } (counts in list order, one entry
 * per scanned project) or null when nothing has stuck work or the list
 * cannot be read. Unreadable projects are skipped, never fatal.
 *
 * No first-N slice: the 2026-12-06 re-test on v3.1.0 showed the digest
 * page picking ITO (31 stuck) over MOBL (50), and `forge logs` proved
 * the scan only ever saw 10 projects ("scan winner ITO (31 stuck in
 * light scan, most of 10 scanned)"). MOBL sits past position 10 in the
 * demo site's project order, so a first-10 slice can never rank it —
 * and the light count is an upper bound of the full count (the light
 * fetch skips the linked-page lookup, so every issue keeps the 10
 * no-spec points; see the scoring test), which means MOBL's light count
 * was at least 50 and it would have won had it been scanned at all.
 * The light fetches run in a small pool (8 in flight, the same width
 * the dashboard uses for per-issue lookups) so scanning every project
 * still finishes in seconds; the resolver's 15s bound remains the
 * backstop. The dashboard / Rovo "first project with stuck work" rule
 * (findFirstProjectWithStuckIssues) is unchanged.
 */
export async function findMostStuckProject(settings, deps = {}) {
  const listProjects = deps.listProjects || (async () => []);
  const fetchLight = deps.fetchStuckIssuesLight || (async () => []);
  const concurrency = deps.concurrency || 8;
  let projects = [];
  try {
    projects = (await listProjects()) || [];
  } catch {
    return null;
  }
  const counts = await mapWithConcurrency(projects, concurrency, async (project) => {
    if (!project || !project.key) return null;
    try {
      const light = await fetchLight(project.key, settings);
      return { key: project.key, name: project.name || project.key, count: Array.isArray(light) ? light.length : 0 };
    } catch {
      // A project we cannot read is skipped, not fatal.
      return null;
    }
  });
  const scanned = counts.filter(Boolean);
  const winner = pickMostStuckProject(scanned);
  if (!winner) return null;
  return { ...winner, counts: scanned };
}
