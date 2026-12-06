// Stuck Radar — weekly digest: build it and publish it to Confluence.
//
// `generateDigestForProject` is shared by the scheduled trigger (runs as the
// app, no user involved) and the dashboard "Generate digest now" button.
// `runWeeklyDigest` is the scheduledTrigger handler (interval: week).

import { fetchStuckIssues } from './jira.js';
import { createOrUpdateDigestPage } from './confluence.js';
import { buildDigest } from './digest-content.js';
import { getSettings, setLastDigest } from './settings.js';

export async function generateDigestForProject(projectKey, spaceKey, settings) {
  const ranked = await fetchStuckIssues(projectKey, settings, true);
  const generatedAt = new Date().toISOString();
  const digest = buildDigest({ projectKey, generatedAt, ranked, minScore: settings.minScore });
  const page = await createOrUpdateDigestPage(spaceKey, digest.title, digest.storageBody, true);
  return {
    projectKey,
    generatedAt,
    stuckCount: ranked.length,
    pageId: page.id,
    pageUrl: page.url,
    updated: page.updated,
    digestText: digest.text,
  };
}

export async function runWeeklyDigest() {
  const settings = await getSettings();
  if (!settings.spaceKey || !settings.projectKeys || settings.projectKeys.length === 0) {
    console.log(
      'Stuck Radar weekly digest skipped: no Confluence space or no projects configured. ' +
        'Set them in the Stuck Radar dashboard settings.',
    );
    return { skipped: true, reason: 'no-space-or-projects-configured' };
  }
  const results = [];
  for (const projectKey of settings.projectKeys) {
    try {
      const result = await generateDigestForProject(projectKey, settings.spaceKey, settings);
      console.log(`Stuck Radar digest for ${projectKey}: ${result.stuckCount} stuck issues, page ${result.pageId}`);
      results.push(result);
    } catch (e) {
      console.error(`Stuck Radar digest for ${projectKey} failed: ${e && e.message}`);
      results.push({ projectKey, error: String((e && e.message) || e) });
    }
  }
  await setLastDigest({ runAt: new Date().toISOString(), results });
  return { results };
}
