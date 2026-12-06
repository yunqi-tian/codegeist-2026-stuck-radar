// Stuck Radar — Confluence data access (Forge backend).
// Creates/updates the weekly digest page and lists spaces for settings.

import api, { route } from '@forge/api';

async function confluenceJson(res, what) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Confluence ${what} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return res.json();
}

export async function listSpaces(useApp = false) {
  const client = useApp ? api.asApp() : api.asUser();
  const res = await client.requestConfluence(route`/wiki/rest/api/space?limit=100`);
  const data = await confluenceJson(res, 'space list');
  return (data.results || []).map((s) => ({ key: s.key, name: s.name }));
}

/** Confluence space keys are uppercase alphanumerics. Personal spaces
 * (`~accountid…`) and empty keys are NOT valid here: putting one into a
 * CQL `space = …` clause makes Confluence reject the whole query with a
 * 400 "Could not parse cql" (2026-12-06 re-test — "Generate digest now"
 * failed twice with exactly that error). */
export function isValidSpaceKey(key) {
  return typeof key === 'string' && /^[A-Z0-9]+$/.test(key);
}

/** Space key of a Confluence page by its numeric content id, or null.
 * Used to resolve the space of a linked page whose URL carries no space
 * key (e.g. `/wiki/pages/viewpage.action?pageId=123`). Never throws. */
export async function getPageSpaceKey(pageId, useApp = false) {
  const id = String(pageId || '').trim();
  if (!/^\d+$/.test(id)) return null;
  try {
    const client = useApp ? api.asApp() : api.asUser();
    const res = await client.requestConfluence(route`/wiki/rest/api/content/${id}?expand=space`);
    if (!res.ok) return null;
    const data = await res.json();
    const key = data && data.space && data.space.key;
    return isValidSpaceKey(key) ? key : null;
  } catch {
    return null;
  }
}

/** Find a page by exact title in a space. Returns null when it does not exist.
 * Uses the direct content endpoint (`spaceKey` + `title` query params),
 * not a CQL search: a CQL `title = "…"` lookup broke on the digest title
 * and an empty/invalid space key turns the whole query into an
 * unparseable 400, while this endpoint rejects a bad key with a clear
 * error instead. Throws a clear error for an invalid space key — never
 * sends a request that cannot succeed. */
export async function findPageByTitle(spaceKey, title, useApp = false) {
  if (!isValidSpaceKey(spaceKey)) {
    throw new Error(
      `No usable Confluence space key for the digest page lookup (got ${JSON.stringify(spaceKey)}). ` +
        'Set a space key in the Stuck Radar dashboard settings, or link a Confluence page from one of the project’s issues so the space can be auto-detected.',
    );
  }
  const client = useApp ? api.asApp() : api.asUser();
  const res = await client.requestConfluence(
    route`/wiki/rest/api/content?spaceKey=${spaceKey}&title=${encodeURIComponent(title)}&type=page&expand=version`,
  );
  const data = await confluenceJson(res, 'page lookup');
  if (!data.results || data.results.length === 0) return null;
  const page = data.results[0];
  const base = (data._links && data._links.base) || '';
  const webui = (page._links && page._links.webui) || '';
  return { id: page.id, version: (page.version && page.version.number) || 1, url: webui ? `${base}${webui}` : '' };
}

/** Create the digest page, or update it in place when a page with the same title exists. */
export async function createOrUpdateDigestPage(spaceKey, title, storageBody, useApp = false) {
  if (!isValidSpaceKey(spaceKey)) {
    throw new Error(
      `Cannot create the digest page: no usable Confluence space key (got ${JSON.stringify(spaceKey)}). ` +
        'Set a space key in the Stuck Radar dashboard settings, or link a Confluence page from one of the project’s issues so the space can be auto-detected.',
    );
  }
  const client = useApp ? api.asApp() : api.asUser();
  const existing = await findPageByTitle(spaceKey, title, useApp);
  if (existing) {
    const res = await client.requestConfluence(route`/wiki/rest/api/content/${existing.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        id: existing.id,
        type: 'page',
        title,
        space: { key: spaceKey },
        version: { number: existing.version + 1 },
        body: { storage: { value: storageBody, representation: 'storage' } },
      }),
    });
    const data = await confluenceJson(res, 'digest page update');
    return { id: data.id, url: existing.url, updated: true };
  }
  const res = await client.requestConfluence(route`/wiki/rest/api/content`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      type: 'page',
      title,
      space: { key: spaceKey },
      body: { storage: { value: storageBody, representation: 'storage' } },
    }),
  });
  const data = await confluenceJson(res, 'digest page create');
  const webui = (data._links && data._links.webui) || '';
  const base = (data._links && data._links.base) || '';
  return { id: data.id, url: webui ? `${base}${webui}` : '', updated: false };
}
