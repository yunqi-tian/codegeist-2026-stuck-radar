// Unit tests for the deterministic Stuck Score engine (src/scoring.js).
// Run: npm test   (node --test, no dependencies, no network, no Forge).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  daysBetween,
  normalizeIssue,
  attachLinkedPages,
  applyBlockerAssignees,
  scoreIssue,
  severityOf,
  rankIssues,
  filterStuck,
  buildNextStep,
} from '../src/scoring.js';

const NOW = new Date('2026-12-06T09:00:00.000Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000).toISOString();

function rawIssue(overrides = {}) {
  const { key, ...fieldOverrides } = overrides;
  return {
    id: '10001',
    key: key || 'PROJ-1',
    fields: {
      summary: 'Fix the flaky login test',
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      issuetype: { name: 'Task' },
      priority: { name: 'Medium' },
      assignee: { accountId: 'abc', displayName: 'Ada', active: true },
      reporter: { displayName: 'Grace' },
      updated: daysAgo(1),
      created: daysAgo(10),
      duedate: null,
      issuelinks: [],
      comment: { comments: [] },
      ...fieldOverrides,
    },
  };
}

describe('daysBetween', () => {
  it('counts whole days', () => {
    assert.equal(daysBetween('2026-12-01T00:00:00.000Z', '2026-12-06T09:00:00.000Z'), 5);
    assert.equal(daysBetween('2026-12-06T09:00:00.000Z', '2026-12-06T09:00:00.000Z'), 0);
  });
  it('returns 0 for invalid dates', () => {
    assert.equal(daysBetween('not-a-date', NOW), 0);
  });
});

describe('normalizeIssue', () => {
  it('extracts blockers from "is blocked by" links and ignores resolved ones', () => {
    const raw = rawIssue({
      issuelinks: [
        {
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          inwardIssue: { key: 'PROJ-9', fields: { summary: 'API outage', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { displayName: 'Bob' } } },
        },
        {
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          inwardIssue: { key: 'PROJ-8', fields: { summary: 'Old dep', status: { name: 'Done', statusCategory: { key: 'done' } } } },
        },
        {
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          outwardIssue: { key: 'PROJ-7', fields: { summary: 'Downstream', status: { name: 'To Do' } } },
        },
      ],
    });
    const n = normalizeIssue(raw);
    assert.deepEqual(n.blockers.map((b) => b.key), ['PROJ-9']);
    assert.deepEqual(n.blockedByResolved.map((b) => b.key), ['PROJ-8']);
    assert.deepEqual(n.blocks.map((b) => b.key), ['PROJ-7']);
  });
  it('handles missing optional fields', () => {
    const n = normalizeIssue({ key: 'X-1', fields: {} });
    assert.equal(n.assignee, null);
    assert.deepEqual(n.blockers, []);
    assert.equal(n.status, 'Unknown');
  });
});

describe('scoreIssue', () => {
  it('scores a fresh, assigned, in-date issue at 0 except the missing-spec points', () => {
    const n = normalizeIssue(rawIssue({ updated: daysAgo(1) }));
    const r = scoreIssue(n, NOW);
    // Only the no-spec component applies (no Confluence page linked).
    assert.equal(r.breakdown.noSpec, 10);
    assert.equal(r.score, 10);
    assert.equal(r.severity, 'OK');
  });

  it('scores 0 when a spec page is linked', () => {
    const n = attachLinkedPages(normalizeIssue(rawIssue({ updated: daysAgo(1) })), [
      { title: 'Spec', url: 'https://example.atlassian.net/wiki/pages/1', source: 'linked' },
    ]);
    const r = scoreIssue(n, NOW);
    assert.equal(r.score, 0);
    assert.equal(r.severity, 'OK');
    assert.deepEqual(r.reasons, []);
  });

  it('light score is an upper bound of the full score: skipping the linked-page lookup can only add the 10 no-spec points', () => {
    // The digest scan's light fetch scores without any Confluence lookup,
    // so every issue gets the no-spec points; the full fetch removes them
    // for issues that do have a linked page. Every other component is
    // identical, so light >= full per issue — the bound the "most stuck"
    // ranking relies on (2026-12-06 re-test: MOBL full = 50, so its light
    // count could not have been below 50 — yet the scan crowned ITO at
    // 31, which proved MOBL was never scanned at all).
    const stale = rawIssue({ updated: daysAgo(20) });
    const light = scoreIssue(normalizeIssue(stale), NOW);
    const full = scoreIssue(
      attachLinkedPages(normalizeIssue(stale), [
        { title: 'Spec', url: 'https://example.atlassian.net/wiki/pages/1', source: 'linked' },
      ]),
      NOW,
    );
    assert.equal(light.score, full.score + 10);
    assert.ok(light.score >= full.score);
    const noPageLight = scoreIssue(normalizeIssue(stale), NOW);
    const noPageFull = scoreIssue(attachLinkedPages(normalizeIssue(stale), []), NOW);
    assert.equal(noPageLight.score, noPageFull.score);
  });

  it('ramps staleness from the minimum to the full threshold', () => {
    const atMin = scoreIssue(normalizeIssue(rawIssue({ updated: daysAgo(3) })), NOW);
    const atFull = scoreIssue(normalizeIssue(rawIssue({ updated: daysAgo(14) })), NOW);
    const belowMin = scoreIssue(normalizeIssue(rawIssue({ updated: daysAgo(2) })), NOW);
    assert.equal(belowMin.breakdown.staleness, 0);
    assert.ok(atMin.breakdown.staleness > 0 && atMin.breakdown.staleness < 30);
    assert.equal(atFull.breakdown.staleness, 30);
  });

  it('gives full blocked points for an unresolved blocker and partial for a resolved one', () => {
    const blocked = normalizeIssue(rawIssue({
      issuelinks: [{
        type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        inwardIssue: { key: 'PROJ-9', fields: { summary: 'x', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } },
      }],
    }));
    assert.equal(scoreIssue(blocked, NOW).breakdown.blocked, 30);
    const staleLink = normalizeIssue(rawIssue({
      issuelinks: [{
        type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        inwardIssue: { key: 'PROJ-8', fields: { summary: 'x', status: { name: 'Done', statusCategory: { key: 'done' } } } },
      }],
    }));
    assert.equal(scoreIssue(staleLink, NOW).breakdown.blocked, 10);
  });

  it('gives full orphaned points with no assignee or an inactive assignee', () => {
    const noAssignee = scoreIssue(normalizeIssue(rawIssue({ assignee: null })), NOW);
    assert.equal(noAssignee.breakdown.orphaned, 20);
    const inactive = scoreIssue(
      normalizeIssue(rawIssue({ assignee: { accountId: 'x', displayName: 'Zed', active: false } })),
      NOW,
    );
    assert.equal(inactive.breakdown.orphaned, 20);
    assert.match(inactive.reasons.map((r) => r.text).join(' '), /inactive/);
  });

  it('ramps overdue points over 7 days', () => {
    const oneDay = scoreIssue(normalizeIssue(rawIssue({ duedate: daysAgo(1).slice(0, 10) })), NOW);
    const tenDays = scoreIssue(normalizeIssue(rawIssue({ duedate: daysAgo(10).slice(0, 10) })), NOW);
    assert.ok(oneDay.breakdown.overdue > 0 && oneDay.breakdown.overdue < 10);
    assert.equal(tenDays.breakdown.overdue, 10);
  });

  it('scores done issues at 0 no matter what else is wrong', () => {
    const done = normalizeIssue(rawIssue({
      status: { name: 'Done', statusCategory: { key: 'done' } },
      assignee: null,
      updated: daysAgo(60),
      duedate: daysAgo(30).slice(0, 10),
    }));
    const r = scoreIssue(done, NOW);
    assert.equal(r.score, 0);
    assert.deepEqual(r.reasons, []);
  });

  it('caps the total at 100', () => {
    const worst = attachLinkedPages(
      normalizeIssue(rawIssue({
        assignee: null,
        updated: daysAgo(90),
        duedate: daysAgo(60).slice(0, 10),
        issuelinks: [{
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          inwardIssue: { key: 'PROJ-9', fields: { summary: 'x', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } },
        }],
      })),
      [],
    );
    const r = scoreIssue(worst, NOW);
    assert.ok(r.score <= 100);
    assert.equal(r.score, 100);
    assert.equal(r.severity, 'Critical');
  });

  it('is deterministic: same input, same score', () => {
    const n = normalizeIssue(rawIssue({ updated: daysAgo(9), assignee: null }));
    assert.deepEqual(scoreIssue(n, NOW), scoreIssue(n, NOW));
  });
});

describe('severityOf', () => {
  it('maps the bands', () => {
    assert.equal(severityOf(100), 'Critical');
    assert.equal(severityOf(70), 'Critical');
    assert.equal(severityOf(69), 'Stuck');
    assert.equal(severityOf(45), 'Stuck');
    assert.equal(severityOf(44), 'At risk');
    assert.equal(severityOf(25), 'At risk');
    assert.equal(severityOf(24), 'OK');
    assert.equal(severityOf(0), 'OK');
  });
});

describe('rankIssues and filterStuck', () => {
  function rankedFixture() {
    const fresh = attachLinkedPages(normalizeIssue(rawIssue({ key: 'PROJ-1', updated: daysAgo(1) })), [{ title: 's', url: 'u' }]);
    const stale = normalizeIssue(rawIssue({ key: 'PROJ-2', updated: daysAgo(20) }));
    const orphaned = normalizeIssue(rawIssue({ key: 'PROJ-3', assignee: null, updated: daysAgo(1) }));
    return rankIssues([fresh, stale, orphaned], NOW, DEFAULT_SETTINGS);
  }

  it('ranks highest score first and drops issues below the threshold', () => {
    const ranked = rankedFixture();
    assert.equal(ranked.length, 2); // fresh scores 0 and is dropped
    assert.equal(ranked[0].issue.key, 'PROJ-2'); // stale 20d: 30 + 10 = 40
    assert.equal(ranked[1].issue.key, 'PROJ-3'); // orphaned: 20 + 10 = 30
  });

  it('filters by flag', () => {
    const ranked = rankedFixture();
    assert.deepEqual(filterStuck(ranked, 'stale').map((r) => r.issue.key), ['PROJ-2']);
    assert.deepEqual(filterStuck(ranked, 'orphaned').map((r) => r.issue.key), ['PROJ-3']);
    assert.deepEqual(filterStuck(ranked, 'blocked').map((r) => r.issue.key), []);
    assert.equal(filterStuck(ranked, 'all').length, 2);
  });
});

describe('buildNextStep', () => {
  it('prioritises chasing the blocker', () => {
    const n = normalizeIssue(rawIssue({
      assignee: null,
      updated: daysAgo(30),
      issuelinks: [{
        type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        inwardIssue: { key: 'PROJ-9', fields: { summary: 'API outage', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { displayName: 'Bob' } } },
      }],
    }));
    const step = buildNextStep(n, scoreIssue(n, NOW));
    assert.match(step, /Chase PROJ-9/);
    assert.match(step, /Bob/);
  });

  it('asks for an owner when orphaned and not blocked', () => {
    const n = normalizeIssue(rawIssue({ assignee: null, updated: daysAgo(5) }));
    assert.match(buildNextStep(n, scoreIssue(n, NOW)), /Assign an owner/);
  });

  it('asks for a status update when only stale', () => {
    const n = attachLinkedPages(normalizeIssue(rawIssue({ updated: daysAgo(20) })), [{ title: 's', url: 'u' }]);
    assert.match(buildNextStep(n, scoreIssue(n, NOW)), /status update/);
  });

  it('asks to link the spec when only the spec is missing', () => {
    const n = normalizeIssue(rawIssue({ updated: daysAgo(1) }));
    assert.match(buildNextStep(n, scoreIssue(n, NOW)), /Link the spec/);
  });

  it('says the issue looks fine when nothing is wrong', () => {
    const n = attachLinkedPages(normalizeIssue(rawIssue({ updated: daysAgo(1) })), [{ title: 's', url: 'u' }]);
    assert.match(buildNextStep(n, scoreIssue(n, NOW)), /looks fine/);
  });
});

describe('blocker assignee accuracy', () => {
  // 2026-12-06 re-test: MOBL-2's suggestion said "Chase MOBL-12 — …
  // It has no assignee." while MOBL-12's assignee is Alana Grant. Jira
  // search does not expand a linked issue's assignee, so an absent
  // assignee in the link fields means "unknown", never "unassigned".
  function blockedIssue(blockerFields) {
    return normalizeIssue(rawIssue({
      assignee: { accountId: 'abc', displayName: 'Ada', active: true },
      updated: daysAgo(30),
      issuelinks: [{
        type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        inwardIssue: { key: 'MOBL-12', fields: { summary: 'API outage', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, ...blockerFields } },
      }],
    }));
  }

  it('marks the blocker assignee unknown when Jira search did not expand it', () => {
    const n = blockedIssue({});
    assert.equal(n.blockers[0].assignee, null);
    assert.equal(n.blockers[0].assigneeKnown, false);
  });

  it('marks the blocker assignee known when the field was present', () => {
    const n = blockedIssue({ assignee: { displayName: 'Alana Grant' } });
    assert.equal(n.blockers[0].assignee, 'Alana Grant');
    assert.equal(n.blockers[0].assigneeKnown, true);
    const unassigned = blockedIssue({ assignee: null });
    assert.equal(unassigned.blockers[0].assignee, null);
    assert.equal(unassigned.blockers[0].assigneeKnown, true);
  });

  it('names the blocker owner after the batched lookup fills it in', () => {
    const n = blockedIssue({});
    applyBlockerAssignees([n], { 'MOBL-12': { assignee: 'Alana Grant', status: 'In Progress' } });
    assert.equal(n.blockers[0].assignee, 'Alana Grant');
    assert.equal(n.blockers[0].assigneeKnown, true);
    const step = buildNextStep(n, scoreIssue(n, NOW));
    assert.match(step, /Chase MOBL-12/);
    assert.match(step, /Owner: Alana Grant/);
    assert.doesNotMatch(step, /no assignee/);
  });

  it('never claims "no assignee" for a blocker whose owner was not fetched', () => {
    const n = blockedIssue({});
    const step = buildNextStep(n, scoreIssue(n, NOW));
    assert.match(step, /Chase MOBL-12/);
    assert.doesNotMatch(step, /no assignee/);
    assert.doesNotMatch(step, /Owner:/);
  });

  it('says "no assignee" only when the blocker is confirmed unassigned', () => {
    const n = blockedIssue({ assignee: null });
    const step = buildNextStep(n, scoreIssue(n, NOW));
    assert.match(step, /It has no assignee\./);
  });

  it('applyBlockerAssignees leaves blockers it did not find untouched', () => {
    const n = blockedIssue({});
    applyBlockerAssignees([n], { 'OTHER-1': { assignee: 'Someone', status: 'To Do' } });
    assert.equal(n.blockers[0].assignee, null);
    assert.equal(n.blockers[0].assigneeKnown, false);
  });
});
