// Stuck Radar — unit tests for src/project-picker.js (pure, no Forge imports).
// The picker decides which project to report on when the requested key is
// missing, empty, or healthy, so the Rovo agent never has to guess a key.

import test from 'node:test';
import assert from 'node:assert/strict';
import { findFirstProjectWithStuckIssues, resolveProjectWithStuckWork, pickMostStuckProject, findMostStuckProject } from '../src/project-picker.js';

const ranked = (keys) => keys.map((key) => ({ issue: { key }, result: { score: 80 } }));

function depsFor({ projects, stuckByKey = {}, hasIssuesByKey = {}, throwFor = [] }) {
  return {
    listProjects: async () => projects.map((key) => ({ key, name: `${key} project` })),
    fetchStuckIssues: async (key) => {
      if (throwFor.includes(key)) throw new Error(`JQL failed for ${key}`);
      return ranked(stuckByKey[key] || []);
    },
    projectHasIssues: async (key) => Boolean(hasIssuesByKey[key]),
  };
}

test('requested project with stuck work is used as-is, no fallback', async () => {
  const deps = depsFor({ projects: ['MOBL', 'TD'], stuckByKey: { MOBL: ['MOBL-1'] }, hasIssuesByKey: { MOBL: true } });
  const r = await resolveProjectWithStuckWork('MOBL', {}, deps);
  assert.equal(r.projectKey, 'MOBL');
  assert.equal(r.ranked.length, 1);
  assert.equal(r.fallback, null);
  assert.equal(r.healthy, false);
});

test('requested project exists but is healthy: reported honestly, no fallback', async () => {
  const deps = depsFor({ projects: ['MOBL', 'TD'], stuckByKey: {}, hasIssuesByKey: { TD: true } });
  const r = await resolveProjectWithStuckWork('TD', {}, deps);
  assert.equal(r.projectKey, 'TD');
  assert.equal(r.ranked.length, 0);
  assert.equal(r.fallback, null);
  assert.equal(r.healthy, true);
});

test('requested project has no issues at all: falls back to first project with stuck work', async () => {
  const deps = depsFor({
    projects: ['MOBL', 'TD'],
    stuckByKey: { MOBL: ['MOBL-5', 'MOBL-9'] },
    hasIssuesByKey: { MOBL: true, PROJ: false },
  });
  const r = await resolveProjectWithStuckWork('PROJ', {}, deps);
  assert.equal(r.projectKey, 'MOBL');
  assert.equal(r.ranked.length, 2);
  assert.deepEqual(r.fallback, { from: 'PROJ', to: 'MOBL', name: 'MOBL project', reason: 'no-issues' });
});

test('requested project fetch fails but it has issues: fetchError surfaced, not healthy', async () => {
  const deps = depsFor({
    projects: ['MOBL'],
    stuckByKey: {},
    hasIssuesByKey: { MOBL: true },
    throwFor: ['MOBL'],
  });
  const r = await resolveProjectWithStuckWork('MOBL', {}, deps);
  assert.equal(r.projectKey, 'MOBL');
  assert.equal(r.ranked.length, 0);
  assert.equal(r.healthy, false);
  assert.equal(r.fetchError, 'JQL failed for MOBL');
  assert.equal(r.fallback, null);
});

test('requested project fetch fails and it has no issues: falls back', async () => {
  const deps = depsFor({
    projects: ['MOBL'],
    stuckByKey: { MOBL: ['MOBL-1'] },
    hasIssuesByKey: { MOBL: true },
    throwFor: ['NOPE'],
  });
  const r = await resolveProjectWithStuckWork('NOPE', {}, deps);
  assert.equal(r.projectKey, 'MOBL');
  assert.equal(r.fallback.reason, 'no-issues');
  assert.equal(r.fetchError, null);
});

test('requested project errors on fetch and has no issues: falls back', async () => {
  const deps = depsFor({
    projects: ['MOBL'],
    stuckByKey: { MOBL: ['MOBL-1'] },
    hasIssuesByKey: { MOBL: true },
    throwFor: ['NOPE'],
  });
  const r = await resolveProjectWithStuckWork('NOPE', {}, deps);
  assert.equal(r.projectKey, 'MOBL');
  assert.equal(r.fallback.reason, 'no-issues');
});

test('no key given: uses the first project with stuck work', async () => {
  const deps = depsFor({ projects: ['AAA', 'MOBL'], stuckByKey: { MOBL: ['MOBL-1'] }, hasIssuesByKey: { MOBL: true } });
  const r = await resolveProjectWithStuckWork('', {}, deps);
  assert.equal(r.projectKey, 'MOBL');
  assert.equal(r.fallback.reason, 'no-key-given');
  assert.equal(r.fallback.from, null);
});

test('no key given and no project has stuck work: empty, no fallback', async () => {
  const deps = depsFor({ projects: ['AAA'], stuckByKey: {}, hasIssuesByKey: { AAA: true } });
  const r = await resolveProjectWithStuckWork(null, {}, deps);
  assert.equal(r.projectKey, null);
  assert.equal(r.empty, true);
  assert.equal(r.fallback, null);
});

test('requested key has no issues and no fallback exists: keeps the requested key, empty', async () => {
  const deps = depsFor({ projects: ['AAA'], stuckByKey: {}, hasIssuesByKey: { AAA: true } });
  const r = await resolveProjectWithStuckWork('PROJ', {}, deps);
  assert.equal(r.projectKey, 'PROJ');
  assert.equal(r.empty, true);
  assert.equal(r.fallback, null);
});

test('findFirstProjectWithStuckIssues skips unreadable projects and respects the cap', async () => {
  const deps = depsFor({
    projects: ['BAD', 'MOBL', 'TD'],
    stuckByKey: { MOBL: ['MOBL-1'] },
    throwFor: ['BAD'],
  });
  const found = await findFirstProjectWithStuckIssues({}, deps);
  assert.equal(found.key, 'MOBL');
  const capped = await findFirstProjectWithStuckIssues({}, { ...deps, maxProjects: 1 });
  assert.equal(capped, null);
});

test('findFirstProjectWithStuckIssues returns null when the project list fails', async () => {
  const found = await findFirstProjectWithStuckIssues({}, {
    listProjects: async () => { throw new Error('no permission'); },
    fetchStuckIssues: async () => [],
  });
  assert.equal(found, null);
});

// pickMostStuckProject — the unconfigured digest page's default (2026-12-06
// re-test: list order put a small project first while the site's real stuck
// project sat further down, so the page must pick by stuck count, not order).

test('pickMostStuckProject picks the highest count, not the first entry', () => {
  assert.deepEqual(
    pickMostStuckProject([
      { key: 'CLSD', name: 'Commercial Legal Service Desk', count: 5 },
      { key: 'MOBL', name: 'Mobile Dev', count: 50 },
      { key: 'TD', name: 'Tally Dev', count: 0 },
    ]),
    { key: 'MOBL', name: 'Mobile Dev', count: 50 },
  );
});

test('pickMostStuckProject keeps the earliest entry on a tie and returns null when nothing is stuck', () => {
  assert.deepEqual(
    pickMostStuckProject([
      { key: 'A', name: 'A project', count: 10 },
      { key: 'B', name: 'B project', count: 10 },
    ]),
    { key: 'A', name: 'A project', count: 10 },
  );
  assert.equal(pickMostStuckProject([{ key: 'TD', name: 'Tally Dev', count: 0 }]), null);
  assert.equal(pickMostStuckProject([]), null);
  assert.equal(pickMostStuckProject(null), null);
});

// findMostStuckProject — the unconfigured digest page's scan (2026-12-06
// re-test on v3.1.0: the page showed ITO (31 stuck) instead of MOBL (50),
// even though the light scan is an upper bound of the full fetch — so the
// scan must never have seen MOBL at all. `forge logs` proved it: "scan
// winner ITO (31 stuck in light scan, most of 10 scanned)". The old scan
// sliced the project list to its first 10 entries, and MOBL sits past
// position 10 in the demo site's project order. The scan must therefore
// cover EVERY listed project, not an arbitrary first-N slice.

function lightDepsFor({ projects, lightByKey = {}, throwFor = [] }) {
  const seen = [];
  return {
    seen,
    deps: {
      listProjects: async () => projects.map((key) => ({ key, name: `${key} project` })),
      fetchStuckIssuesLight: async (key) => {
        seen.push(key);
        if (throwFor.includes(key)) throw new Error(`JQL failed for ${key}`);
        return ranked(lightByKey[key] || []);
      },
    },
  };
}

test('findMostStuckProject scans past the first 10 projects: MOBL (11th, 50) beats ITO (2nd, 31)', async () => {
  const projects = ['CLSD', 'ITO', 'AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH', 'MOBL', 'TD'];
  const { seen, deps } = lightDepsFor({
    projects,
    lightByKey: { ITO: Array.from({ length: 31 }, (_, i) => `ITO-${i + 1}`), MOBL: Array.from({ length: 50 }, (_, i) => `MOBL-${i + 1}`) },
  });
  const winner = await findMostStuckProject({}, deps);
  assert.equal(winner.key, 'MOBL');
  assert.equal(winner.count, 50);
  // Every listed project was scanned — no first-N slice may hide a later one.
  assert.deepEqual(seen.sort(), [...projects].sort());
});

test('findMostStuckProject keeps the earliest entry on a tie, skips unreadable projects, and returns null when nothing is stuck', async () => {
  const tie = await findMostStuckProject({}, lightDepsFor({
    projects: ['AAA', 'BBB'],
    lightByKey: { AAA: ['AAA-1', 'AAA-2'], BBB: ['BBB-1', 'BBB-2'] },
  }).deps);
  assert.equal(tie.key, 'AAA');
  assert.equal(tie.count, 2);
  const skipped = await findMostStuckProject({}, lightDepsFor({
    projects: ['BAD', 'MOBL'],
    lightByKey: { MOBL: ['MOBL-1'] },
    throwFor: ['BAD'],
  }).deps);
  assert.equal(skipped.key, 'MOBL');
  assert.equal(skipped.count, 1);
  const none = await findMostStuckProject({}, lightDepsFor({ projects: ['TD'], lightByKey: {} }).deps);
  assert.equal(none, null);
  const noList = await findMostStuckProject({}, {
    listProjects: async () => { throw new Error('no permission'); },
    fetchStuckIssuesLight: async () => [],
  });
  assert.equal(noList, null);
});
