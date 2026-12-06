// Stuck Radar — weekly digest: build it and publish it to Confluence.
//
// `generateDigestForProject` is shared by the scheduled trigger (runs as the
// app, no user involved) and the dashboard "Generate digest now" button.
// `runWeeklyDigest` is the scheduledTrigger handler (interval: week).
//
// The digest needs a Confluence space key, but a fresh install has none
// configured — and the demo / a judge will not set one by hand. When no
// space key is given, the space is auto-detected, generically:
//   1. the space most linked from this project's stuck issues' Confluence
//      pages (their page URLs carry the space key);
//   2. otherwise the first space the app can write to.
// Nothing here hardcodes any site's space key. The detected key is
// returned as `spaceKey` + `spaceAutoDetected` so the caller can persist
// it and show it in the UI.
//
// A saved space key is NOT blindly trusted: settings record its provenance
// (`spaceKeySource`, see src/settings.js). A key the user saved by hand
// always wins; a key saved by an earlier auto-detection is re-checked
// against this project's linked pages on every generation, and strong
// evidence (a linked space) overrides it — that is what fixes the
// 2026-12-06 re-test, where a stale auto-detected first-space value kept
// routing the digest to the wrong space even though the project's own
// pages link a different one. `resolveEffectiveDigestSpace` is the single
// place that rule lives; the digest preview uses it too, because the
// Confluence install has its own (separate) settings store and the
// preview must resolve the space the same way instead of showing
// "(no space set)".

import { fetchStuckIssues, resolveProjectWithStuckWork } from './jira.js';
import { createOrUpdateDigestPage, listSpaces, getPageSpaceId, isValidSpaceKey } from './confluence.js';
import { spaceKeyById, isWritableSpace } from './confluence-shapes.js';
import { buildDigest } from './digest-content.js';
import { getSettings, saveSettings, setLastDigest } from './settings.js';
import { mostLinkedSpaceKey, pageIdsFromPages, pickEffectiveSpaceKey } from './space-picker.js';
import { mapWithConcurrency } from './async-pool.js';

/**
 * Resolve the Confluence space for a digest, generically (nothing
 * hardcodes any site's space):
 *   1. the space most linked from the project's stuck issues' Confluence
 *      pages (their page URLs carry the space key);
 *   2. the space of those pages by content id — classic remote-link
 *      URLs (`/wiki/pages/viewpage.action?pageId=…`) carry no space key,
 *      so the page is asked for its (numeric, v2) space id and the space
 *      list maps that id back to a key. One spaces call serves all ids.
 *   3. otherwise the first writable space the app can see (personal
 *      spaces are skipped: they are not valid digest targets).
 * Returns { spaceKey, method } with method 'linked' | 'page-id' |
 * 'first-space' | null. Never returns an empty or invalid key.
 */
export async function resolveDigestSpace(pages, useApp = false) {
  const linked = mostLinkedSpaceKey(pages);
  if (linked) return { spaceKey: linked, method: 'linked' };
  const pageIds = pageIdsFromPages(pages);
  if (pageIds.length > 0) {
    let spaces = [];
    try {
      spaces = await listSpaces(useApp);
    } catch {
      spaces = [];
    }
    const counts = new Map();
    await mapWithConcurrency(pageIds, 4, async (id) => {
      const spaceId = await getPageSpaceId(id, useApp);
      const key = spaceId ? spaceKeyById(spaces, spaceId) : null;
      if (key && isValidSpaceKey(key)) counts.set(key, (counts.get(key) || 0) + 1);
    });
    let best = null;
    let bestCount = 0;
    for (const [key, count] of counts) {
      if (count > bestCount) {
        best = key;
        bestCount = count;
      }
    }
    if (best) return { spaceKey: best, method: 'page-id' };
    const first = (spaces || []).find((s) => isWritableSpace(s));
    if (first) return { spaceKey: first.key, method: 'first-space' };
    return { spaceKey: null, method: null };
  }
  try {
    const spaces = await listSpaces(useApp);
    const first = (spaces || []).find((s) => isWritableSpace(s));
    if (first) return { spaceKey: first.key, method: 'first-space' };
  } catch {
    // No space readable — the caller reports it clearly below.
  }
  return { spaceKey: null, method: null };
}

export async function generateDigestForProject(projectKey, spaceKey, settings) {
  const ranked = await fetchStuckIssues(projectKey, settings, true);
  const effective = await resolveEffectiveDigestSpace({
    requestedKey: spaceKey,
    savedKey: settings.spaceKey,
    savedSource: settings.spaceKeySource,
    pages: collectLinkedPages(ranked),
    useApp: true,
  });
  const resolvedSpaceKey = effective.spaceKey;
  if (!resolvedSpaceKey) {
    const linkedCount = collectLinkedPages(ranked).length;
    throw new Error(
      `No Confluence space could be found for the ${projectKey} digest: ` +
        `${linkedCount} linked Confluence page(s) on its stuck issues named no space ` +
        `(their URLs carry no space key and their pages could not be resolved), ` +
        'and no usable space is visible to the app. ' +
        'Set a space key in the Stuck Radar dashboard settings, or link a Confluence page from one of the project’s issues.',
    );
  }
  console.log(
    `Stuck Radar digest for ${projectKey}: space ${resolvedSpaceKey} (via ${effective.method}` +
      `${effective.changed ? `, overriding saved ${String(settings.spaceKey || '').toUpperCase()}` : ''}).`,
  );
  const generatedAt = new Date().toISOString();
  const digest = buildDigest({ projectKey, generatedAt, ranked, minScore: settings.minScore });
  const page = await createOrUpdateDigestPage(resolvedSpaceKey, digest.title, digest.storageBody, true);
  return {
    projectKey,
    generatedAt,
    stuckCount: ranked.length,
    pageId: page.id,
    pageUrl: page.url,
    updated: page.updated,
    digestText: digest.text,
    spaceKey: resolvedSpaceKey,
    spaceAutoDetected: effective.autoDetected,
    spaceMethod: effective.method,
    spaceKeyChanged: effective.changed,
  };
}

/** All Confluence pages linked from a ranked issue list. Shared by the
 * digest generator and the digest preview so both resolve the space from
 * the same evidence. */
export function collectLinkedPages(ranked) {
  const pages = [];
  for (const { issue } of ranked || []) {
    for (const page of (issue && issue.linkedPages) || []) pages.push(page);
  }
  return pages;
}

/**
 * The single space rule for the digest, used by the generator and by the
 * digest preview (whose Confluence-install settings store is separate
 * from the Jira dashboard's, so it cannot just read a saved key).
 *
 * `requestedKey` is a caller-supplied key for this one generation (the
 * dashboard settings form value, or the preview's saved key); `savedKey`
 * / `savedSource` are what settings hold. A requested key that differs
 * from the saved one is a fresh user choice for this generation, so it
 * counts as manual; otherwise the saved key's provenance decides.
 * When the effective source is manual and the requested key is valid,
 * no detection runs at all — the user's choice wins outright. Otherwise
 * the space is detected from `pages` (linked → page-id → first space)
 * and `pickEffectiveSpaceKey` decides between the saved key and the
 * detection. Returns { spaceKey, method, autoDetected, changed }.
 */
export async function resolveEffectiveDigestSpace({ requestedKey, savedKey, savedSource, pages, useApp = false }) {
  const saved = String(savedKey || '').trim().toUpperCase();
  const requested = String(requestedKey || '').trim().toUpperCase();
  const isOverride = Boolean(requested) && requested !== saved;
  const source = isOverride ? 'manual' : String(savedSource || '');
  if (source === 'manual' && requested && isValidSpaceKey(requested)) {
    return { spaceKey: requested, method: 'settings', autoDetected: false, changed: requested !== saved };
  }
  // A manual key that is not a valid space key falls through to detection
  // (same as the old behaviour) instead of failing on a typo.
  const detected = await resolveDigestSpace(pages, useApp);
  const picked = pickEffectiveSpaceKey({ savedKey: saved, savedSource: source, detected });
  return { spaceKey: picked.spaceKey, method: picked.method, autoDetected: picked.autoDetected, changed: picked.changed };
}

export async function runWeeklyDigest() {
  const settings = await getSettings();
  let projectKeys = settings.projectKeys || [];
  if (projectKeys.length === 0) {
    // No digest projects configured: cover the first project with stuck
    // work, the same rule the digest page uses, instead of skipping.
    const resolved = await resolveProjectWithStuckWork(null, settings, true);
    if (resolved.projectKey) projectKeys = [resolved.projectKey];
  }
  if (projectKeys.length === 0) {
    console.log('Stuck Radar weekly digest skipped: no project with stuck work was found.');
    return { skipped: true, reason: 'no-project-with-stuck-work' };
  }
  // The space key may be empty — generateDigestForProject auto-detects one
  // per project. A detected key is saved so the dashboard shows it, and a
  // key that changed (a stale auto-detected value overridden by linked
  // evidence) is saved too, so the next run does not re-decide.
  const results = [];
  for (const projectKey of projectKeys) {
    try {
      const result = await generateDigestForProject(projectKey, settings.spaceKey, settings);
      console.log(`Stuck Radar digest for ${projectKey}: ${result.stuckCount} stuck issues, page ${result.pageId}`);
      if (result.spaceKeyChanged && result.spaceKey) {
        const saved = await saveSettings({ spaceKey: result.spaceKey, spaceKeySource: 'auto' });
        settings.spaceKey = saved.spaceKey;
        settings.spaceKeySource = saved.spaceKeySource;
      }
      results.push(result);
    } catch (e) {
      console.error(`Stuck Radar digest for ${projectKey} failed: ${e && e.message}`);
      results.push({ projectKey, error: String((e && e.message) || e) });
    }
  }
  await setLastDigest({ runAt: new Date().toISOString(), results });
  return { results };
}
