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
