// Stuck Radar — unit tests for src/project-picker.js (pure, no Forge imports).
// The picker decides which project to report on when the requested key is
// missing, empty, or healthy, so the Rovo agent never has to guess a key.

import test from 'node:test';
import assert from 'node:assert/strict';
import { findFirstProjectWithStuckIssues, resolveProjectWithStuckWork, pickMostStuckProject } from '../src/project-picker.js';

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
