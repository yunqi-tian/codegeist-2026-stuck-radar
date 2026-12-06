// Stuck Radar — tiny concurrency-limited parallel map (pure, no Forge imports).
//
// `fetchStuckIssues` used to look up each issue's linked Confluence pages
// one by one: up to 2 sequential REST calls per issue, 100 issues per
// dashboard load. On projects with many open issues that took 20s+ and
// could hit the Forge invoke timeout, which the project picker then
// swallowed as an empty list ("0 stuck issues"). Running the lookups in a
// small pool (8 in flight) keeps the load to a few seconds.

export async function mapWithConcurrency(items, limit, fn) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, list.length)) },
    async () => {
      while (next < list.length) {
        const i = next++;
        results[i] = await fn(list[i], i);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

/**
 * Race a promise against a timer: resolves/rejects with the promise when
 * it settles first, rejects with `message` when the timer wins. The
 * losing promise keeps running in the background, but the caller gets an
 * answer in bounded time — a UI invoke must never spin forever because
 * its resolver is still scanning (2026-12-06 re-test: the digest global
 * page spun ~80s with no content and no error).
 */
export function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message || `Timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
