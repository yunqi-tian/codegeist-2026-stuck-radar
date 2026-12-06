// Stuck Radar — unit tests for src/async-pool.js (pure, no Forge imports).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mapWithConcurrency, withTimeout } from '../src/async-pool.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('mapWithConcurrency preserves input order', async () => {
  const out = await mapWithConcurrency([3, 1, 2], 2, async (n) => {
    await sleep(10 - n);
    return n * 2;
  });
  assert.deepEqual(out, [6, 2, 4]);
});

test('mapWithConcurrency never exceeds the limit in flight', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await sleep(5);
    inFlight--;
    return n;
  });
  assert.equal(maxInFlight, 2);
});

test('mapWithConcurrency handles empty input and a limit above the size', async () => {
  assert.deepEqual(await mapWithConcurrency([], 8, async (n) => n), []);
  assert.deepEqual(await mapWithConcurrency([1], 8, async (n) => n + 1), [2]);
});

test('mapWithConcurrency rejects when a worker throws', async () => {
  await assert.rejects(
    mapWithConcurrency([1, 2], 2, async (n) => {
      if (n === 2) throw new Error('boom');
      return n;
    }),
    /boom/,
  );
});

test('withTimeout resolves with the value when the promise settles first', async () => {
  assert.equal(await withTimeout(sleep(5).then(() => 'done'), 100, 'too slow'), 'done');
});

test('withTimeout rejects with the message when the timer wins', async () => {
  await assert.rejects(
    withTimeout(sleep(100).then(() => 'late'), 5, 'Loading took too long'),
    /Loading took too long/,
  );
});

test('withTimeout passes through the promise rejection when it settles first', async () => {
  await assert.rejects(
    withTimeout(Promise.reject(new Error('inner boom')), 100, 'too slow'),
    /inner boom/,
  );
});

test('withTimeout rejects when the wrapped promise never settles at all', async () => {
  // The digest page spin (2026-12-06 re-test): the resolver's work must
  // be cut off even when the underlying promise hangs forever, not just
  // when it is slow. A promise that never settles must still lose the race.
  const never = new Promise(() => {});
  await assert.rejects(
    withTimeout(never, 10, 'Loading took too long'),
    /Loading took too long/,
  );
});
