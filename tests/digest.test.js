// Unit tests for the weekly digest content builder (src/digest-content.js).
// Run: npm test   (node --test, no dependencies, no network, no Forge).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest, digestTitle } from '../src/digest-content.js';
import { buildNextStep, scoreIssue } from '../src/scoring.js';

const GENERATED_AT = '2026-12-07T09:00:00.000Z';

function row(key, score, severity, summary, reasons, nextStep) {
  return {
    issue: { key, summary, assignee: { displayName: 'Ada' } },
    result: {
      score,
      severity,
      reasons: reasons.map((text) => ({ text, points: 10, code: 'x' })),
      nextStep,
    },
  };
}

describe('digestTitle', () => {
  it('includes project and date', () => {
    assert.equal(digestTitle('PROJ', GENERATED_AT), 'Stuck Radar — Weekly Digest — PROJ — 2026-12-07');
  });
});

describe('buildDigest', () => {
  it('builds a storage-format body and a text version with the top issues', () => {
    const ranked = [
      row('PROJ-1', 85, 'Critical', 'Fix login', ['Blocked by PROJ-9 (still open)', 'No update in 20 days'], 'Chase PROJ-9.'),
      row('PROJ-2', 40, 'At risk', 'Update docs', ['No update in 15 days'], 'Post a status update.'),
    ];
    const d = buildDigest({ projectKey: 'PROJ', generatedAt: GENERATED_AT, ranked, minScore: 25 });
    assert.match(d.title, /PROJ — 2026-12-07/);
    assert.match(d.storageBody, /<table>/);
    assert.match(d.storageBody, /PROJ-1/);
    assert.match(d.storageBody, /85 \(Critical\)/);
    assert.match(d.storageBody, /2 stuck issues/);
    assert.match(d.storageBody, /1 critical, 0 stuck, 1 at risk/);
    assert.match(d.text, /1\. PROJ-1 — 85 \(Critical\) — Fix login/);
    assert.match(d.text, /Next step: Chase PROJ-9\./);
  });

  it('handles an empty week gracefully', () => {
    const d = buildDigest({ projectKey: 'PROJ', generatedAt: GENERATED_AT, ranked: [], minScore: 25 });
    assert.match(d.storageBody, /No issues scored at or above the threshold/);
    assert.match(d.storageBody, /0 stuck issues/);
    assert.match(d.text, /0 stuck issue\(s\)/);
  });

  it('lists at most 10 issues and notes the remainder', () => {
    const ranked = Array.from({ length: 12 }, (_, i) =>
      row(`PROJ-${i + 1}`, 90 - i, 'Critical', `Issue ${i + 1}`, ['Blocked by PROJ-9 (still open)'], 'Chase PROJ-9.'),
    );
    const d = buildDigest({ projectKey: 'PROJ', generatedAt: GENERATED_AT, ranked, minScore: 25 });
    assert.match(d.storageBody, /PROJ-10/);
    assert.doesNotMatch(d.storageBody, /PROJ-11/);
    assert.match(d.text, /and 2 more stuck issue/);
  });

  it('escapes HTML in summaries so the storage format stays valid', () => {
    const ranked = [row('PROJ-1', 50, 'Stuck', 'Fix <script> & "quotes"', ['No update in 9 days'], 'Post a status update.')];
    const d = buildDigest({ projectKey: 'PROJ', generatedAt: GENERATED_AT, ranked, minScore: 25 });
    assert.doesNotMatch(d.storageBody, /<script>/);
    assert.match(d.storageBody, /&lt;script&gt; &amp; &quot;quotes&quot;/);
  });

  it('uses the next step produced by the scoring engine', () => {
    const issue = {
      key: 'PROJ-5',
      summary: 'Migrate the cache',
      assignee: null,
      blockers: [],
      linkedPages: [],
      updated: '2026-12-01T00:00:00.000Z',
      lastCommentAt: null,
      duedate: null,
      status: 'In Progress',
      statusCategory: 'indeterminate',
    };
    const result = scoreIssue(issue, new Date('2026-12-06T09:00:00.000Z'));
    const nextStep = buildNextStep(issue, result);
    const d = buildDigest({
      projectKey: 'PROJ',
      generatedAt: GENERATED_AT,
      ranked: [{ issue, result: { ...result, nextStep } }],
      minScore: 25,
    });
    assert.match(d.text, /Assign an owner to PROJ-5/);
  });
});
