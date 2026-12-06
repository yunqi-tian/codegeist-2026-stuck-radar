// Stuck Radar — unit tests for src/async-pool.js (pure, no Forge imports).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mapWithConcurrency } from '../src/async-pool.js';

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
