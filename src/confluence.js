// Stuck Radar — Confluence data access (Forge backend).
// Creates/updates the weekly digest page and lists spaces for settings.
//
// All calls use the Confluence Cloud REST API v2 (/wiki/api/v2/...),
// verified against the official docs 2026-12-06
// (developer.atlassian.com/cloud/confluence/rest/v2/api-group-page and
// api-group-space):
//   - GET /wiki/api/v2/pages?space-id={id}&title={title}&status=current
//     — find a page by title in a space (titles are unique per space).
//   - GET /wiki/api/v2/pages/{id} — one page; carries `spaceId`.
//   - GET /wiki/api/v2/spaces?limit=100 — spaces; each has numeric `id`,
//     `key`, `name`, `type` ("global" | "personal").
//   - POST /wiki/api/v2/pages — create; body { spaceId, status:
//     "current", title, body: { representation: "storage", value } }.
//   - PUT /wiki/api/v2/pages/{id} — update; body { id, status, title,
//     spaceId, parentId?, body, version: { number: current + 1 } }.
// The classic Forge scopes already declared in the manifest cover these
// v2 calls (the official Forge tutorial calls GET /wiki/api/v2/pages/{id}
// with `read:confluence-content.summary` + `write:confluence-content`).
//
// Why v2: the v1 content endpoints (/wiki/rest/api/content,
// /wiki/rest/api/space) are deprecated and being removed
// endpoint-by-endpoint. On 2026-12-06 the v1 "Get content" list endpoint
// started returning 410 Gone ("GoneException: This deprecated endpoint
// ..."), which broke "Generate digest now" with
// `Confluence page lookup failed (410)`. v2 identifies spaces by numeric
// id, not key, so every call that takes a key resolves it to an id first.
// The only v1 Confluence call left in the app is the CQL search in
// src/jira.js: v2 has no search endpoint, and both CQL search endpoints
// (/rest/api/search, /rest/api/content/search) have no announced
// deprecation — and that call is best-effort, never fatal.

import api, { route } from '@forge/api';
import {
  isValidSpaceKey,
  spaceByKey,
  spaceKeyById,
  isWritableSpace,
  findExactTitlePage,
  pageUrlFromV2,
} from './confluence-shapes.js';

export { isValidSpaceKey, spaceKeyById, isWritableSpace };

async function confluenceJson(res, what, endpoint) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Confluence ${what} failed (${res.status}) at ${endpoint}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

/** Spaces visible to the caller: { id (numeric string), key, name, type }.
 * v2 lists by cursor; 100 covers any realistic site for a digest target. */
export async function listSpaces(useApp = false) {
  const client = useApp ? api.asApp() : api.asUser();
  const res = await client.requestConfluence(route`/wiki/api/v2/spaces?limit=100`);
  const data = await confluenceJson(res, 'space list', '/wiki/api/v2/spaces?limit=100');
  return (data.results || []).map((s) => ({
    id: String(s.id),
    key: s.key,
    name: s.name,
    type: s.type || 'global',
  }));
}

/** Space { id, key, name, type } by key, or null when no such space is
 * visible. Never throws. */
export async function getSpaceByKey(spaceKey, useApp = false) {
  const key = typeof spaceKey === 'string' ? spaceKey.toUpperCase() : spaceKey;
  if (!isValidSpaceKey(key)) return null;
  try {
    const spaces = await listSpaces(useApp);
    return spaceByKey(spaces, key);
  } catch {
    return null;
  }
}

/** Numeric space id of a Confluence page by its content id, or null.
 * Used to resolve the space of a linked page whose URL carries no space
 * key (e.g. `/wiki/pages/viewpage.action?pageId=123`). Never throws. */
export async function getPageSpaceId(pageId, useApp = false) {
  const id = String(pageId || '').trim();
  if (!/^\d+$/.test(id)) return null;
  try {
    const client = useApp ? api.asApp() : api.asUser();
    const res = await client.requestConfluence(route`/wiki/api/v2/pages/${id}`);
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.spaceId != null ? String(data.spaceId) : null;
  } catch {
    return null;
  }
}

/** Find a page by exact title in a space. Returns null when it does not exist.
 * Throws a clear error for an invalid space key or an invisible space —
 * never sends a request that cannot succeed. */
export async function findPageByTitle(spaceKey, title, useApp = false) {
  if (!isValidSpaceKey(spaceKey)) {
    throw new Error(
      `No usable Confluence space key for the digest page lookup (got ${JSON.stringify(spaceKey)}). ` +
        'Set a space key in the Stuck Radar dashboard settings, or link a Confluence page from one of the project’s issues so the space can be auto-detected.',
    );
  }
  const space = await getSpaceByKey(spaceKey, useApp);
  if (!space) {
    throw new Error(
      `No Confluence space with key ${spaceKey} is visible to the app. ` +
        'Set a space key in the Stuck Radar dashboard settings, or link a Confluence page from one of the project’s issues so the space can be auto-detected.',
    );
  }
  return findPageByTitleInSpace(space, title, useApp);
}

/** Find a page by exact title in an already-resolved space object
 * ({ id, key, ... }). Shared by findPageByTitle and the create/update
 * path so the space list is fetched once, not twice. */
export async function findPageByTitleInSpace(space, title, useApp = false) {
  const client = useApp ? api.asApp() : api.asUser();
  const endpoint = `/wiki/api/v2/pages?space-id=${space.id}&title=${title}&status=current&limit=5`;
  const res = await client.requestConfluence(
    // `route` URL-encodes each interpolated value exactly once: pass the
    // raw title, never a pre-encoded one (pre-encoding double-encodes and
    // the lookup silently finds nothing).
    route`/wiki/api/v2/pages?space-id=${space.id}&title=${title}&status=current&limit=5`,
  );
  const data = await confluenceJson(res, 'page lookup', endpoint);
  const page = findExactTitlePage(data.results || [], title);
  if (!page) return null;
  const base = (data._links && data._links.base) || '';
  const webui = (page._links && page._links.webui) || '';
  return {
    id: String(page.id),
    version: (page.version && page.version.number) || 1,
    parentId: page.parentId != null ? String(page.parentId) : null,
    url: pageUrlFromV2({ base, webui, spaceKey: space.key, pageId: page.id }),
  };
}

/** Create the digest page, or update it in place when a page with the same title exists. */
export async function createOrUpdateDigestPage(spaceKey, title, storageBody, useApp = false) {
  if (!isValidSpaceKey(spaceKey)) {
    throw new Error(
      `Cannot create the digest page: no usable Confluence space key (got ${JSON.stringify(spaceKey)}). ` +
        'Set a space key in the Stuck Radar dashboard settings, or link a Confluence page from one of the project’s issues so the space can be auto-detected.',
    );
  }
  const space = await getSpaceByKey(spaceKey, useApp);
  if (!space) {
    throw new Error(
      `Cannot create the digest page: no Confluence space with key ${spaceKey} is visible to the app. ` +
        'Set a space key in the Stuck Radar dashboard settings, or link a Confluence page from one of the project’s issues so the space can be auto-detected.',
    );
  }
  const client = useApp ? api.asApp() : api.asUser();
  const existing = await findPageByTitleInSpace(space, title, useApp);
  if (existing) {
    const body = {
      id: String(existing.id),
      status: 'current',
      title,
      spaceId: space.id,
      body: { representation: 'storage', value: storageBody },
      version: { number: existing.version + 1, message: 'Stuck Radar weekly digest update' },
    };
    if (existing.parentId) body.parentId = existing.parentId;
    const res = await client.requestConfluence(route`/wiki/api/v2/pages/${existing.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await confluenceJson(res, 'digest page update', `/wiki/api/v2/pages/${existing.id}`);
    const base = (data._links && data._links.base) || '';
    const webui = (data._links && data._links.webui) || '';
    return {
      id: String(data.id),
      url: pageUrlFromV2({ base, webui, spaceKey: space.key, pageId: data.id }),
      updated: true,
    };
  }
  const res = await client.requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      spaceId: space.id,
      status: 'current',
      title,
      body: { representation: 'storage', value: storageBody },
    }),
  });
  const data = await confluenceJson(res, 'digest page create', '/wiki/api/v2/pages');
  const base = (data._links && data._links.base) || '';
  const webui = (data._links && data._links.webui) || '';
  return {
    id: String(data.id),
    url: pageUrlFromV2({ base, webui, spaceKey: space.key, pageId: data.id }),
    updated: false,
  };
}
