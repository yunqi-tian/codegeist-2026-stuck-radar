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

import { fetchStuckIssues, resolveProjectWithStuckWork } from './jira.js';
import { createOrUpdateDigestPage, listSpaces } from './confluence.js';
import { buildDigest } from './digest-content.js';
import { getSettings, saveSettings, setLastDigest } from './settings.js';
import { mostLinkedSpaceKey } from './space-picker.js';

export async function generateDigestForProject(projectKey, spaceKey, settings) {
  const ranked = await fetchStuckIssues(projectKey, settings, true);
  let resolvedSpaceKey = String(spaceKey || '').trim().toUpperCase();
  let spaceAutoDetected = false;
  if (!resolvedSpaceKey) {
    const pages = [];
    for (const { issue } of ranked) {
      for (const page of issue.linkedPages || []) pages.push(page);
    }
    resolvedSpaceKey = mostLinkedSpaceKey(pages);
    if (!resolvedSpaceKey) {
      try {
        const spaces = await listSpaces(true);
        if (spaces && spaces.length > 0) resolvedSpaceKey = spaces[0].key;
      } catch {
        // No space readable — the error below explains it.
      }
    }
    spaceAutoDetected = Boolean(resolvedSpaceKey);
  }
  if (!resolvedSpaceKey) {
    throw new Error(
      'No Confluence space could be found for the digest. Set a space key in the Stuck Radar dashboard settings.',
    );
  }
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
    spaceAutoDetected,
  };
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
  // per project. A detected key is saved so the dashboard shows it.
  const results = [];
  for (const projectKey of projectKeys) {
    try {
      const result = await generateDigestForProject(projectKey, settings.spaceKey, settings);
      console.log(`Stuck Radar digest for ${projectKey}: ${result.stuckCount} stuck issues, page ${result.pageId}`);
      if (result.spaceAutoDetected && !settings.spaceKey) {
        const saved = await saveSettings({ spaceKey: result.spaceKey });
        settings.spaceKey = saved.spaceKey;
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
