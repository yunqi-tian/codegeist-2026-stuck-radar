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

/** Find a page by exact title in a space. Returns null when it does not exist. */
export async function findPageByTitle(spaceKey, title, useApp = false) {
  const client = useApp ? api.asApp() : api.asUser();
  const cql = `type = page AND space = ${spaceKey} AND title = "${title.replace(/"/g, '')}"`;
  const res = await client.requestConfluence(
    route`/wiki/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=1`,
  );
  const data = await confluenceJson(res, 'page lookup');
  if (!data.results || data.results.length === 0) return null;
  const page = data.results[0];
  const full = await client.requestConfluence(route`/wiki/rest/api/content/${page.id}?expand=version`);
  const fullData = await confluenceJson(full, 'page version lookup');
  const base = (data._links && data._links.base) || '';
  const webui = (page._links && page._links.webui) || '';
  return { id: fullData.id, version: (fullData.version && fullData.version.number) || 1, url: webui ? `${base}${webui}` : '' };
}

/** Create the digest page, or update it in place when a page with the same title exists. */
export async function createOrUpdateDigestPage(spaceKey, title, storageBody, useApp = false) {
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
