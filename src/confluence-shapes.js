// Stuck Radar — pure helpers for the Confluence Cloud REST API v2.
//
// No Forge imports: unit-testable in plain Node. `src/confluence.js` (the
// real client) uses these; the shapes are the contract with the v2 API
// (developer.atlassian.com/cloud/confluence/rest/v2, checked 2026-12-06):
//   - v2 identifies spaces by NUMERIC id, not key. A page carries
//     `spaceId`; a space carries `id`, `key`, `name`, `type`
//     ("global" for a normal space, "personal" for a personal space).
//   - GET /wiki/api/v2/pages?space-id={id}&title={title}&status=current
//     lists pages; titles are unique per space, so an exact client-side
//     title match is the lookup.
//   - A v2 page's `_links` may carry `webui`; the canonical page URL can
//     always be built as {base}/spaces/{KEY}/pages/{id}.

/** Confluence space keys are uppercase alphanumerics. Personal spaces
 * (`~accountid…`) and empty keys are NOT valid digest targets. */
export function isValidSpaceKey(key) {
  return typeof key === 'string' && /^[A-Z0-9]+$/.test(key);
}

/** Space with this key (case-insensitive — the key is upper-cased before
 * validation, so a lowercase lookup still matches), or null. */
export function spaceByKey(spaces, key) {
  if (typeof key !== 'string') return null;
  const wanted = key.toUpperCase();
  if (!isValidSpaceKey(wanted)) return null;
  for (const space of spaces || []) {
    if (space && typeof space.key === 'string' && space.key.toUpperCase() === wanted) return space;
  }
  return null;
}

/** Key of the space with this numeric id, or null. */
export function spaceKeyById(spaces, spaceId) {
  if (spaceId == null || String(spaceId).trim() === '') return null;
  const wanted = String(spaceId);
  for (const space of spaces || []) {
    if (space && space.id != null && String(space.id) === wanted) return space.key || null;
  }
  return null;
}

/** A space the digest may be written to: a normal (non-personal) space
 * with a usable key. Personal spaces are excluded twice over — by type
 * and by key format — because their `~` keys break lookups. */
export function isWritableSpace(space) {
  return Boolean(space) && space.type !== 'personal' && isValidSpaceKey(space.key);
}

/** The page with this exact title (v2 `title` is a filter, not an exact
 * match, so the caller confirms equality), or null. */
export function findExactTitlePage(pages, title) {
  for (const page of pages || []) {
    if (page && page.title === title) return page;
  }
  return null;
}

/** Canonical URL of a v2 page. Prefers the API's own `webui` link; falls
 * back to the stable {base}/spaces/{KEY}/pages/{id} shape; '' when even
 * the site base is unknown. */
export function pageUrlFromV2({ base, webui, spaceKey, pageId }) {
  if (base && webui) return `${base}${webui}`;
  if (base && spaceKey && pageId != null) return `${base}/spaces/${spaceKey}/pages/${pageId}`;
  return '';
}
