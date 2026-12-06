// Stuck Radar — app settings and digest history in Forge Storage (KVS).
// Small JSON only; stays far inside the free allowance. No per-issue storage:
// scores are recomputed from live Jira data on every read.

import { kvs } from '@forge/kvs';

const SETTINGS_KEY = 'stuck-radar:settings';
const LAST_DIGEST_KEY = 'stuck-radar:last-digest';

export const DEFAULT_APP_SETTINGS = {
  projectKeys: [],
  spaceKey: '',
  minScore: 25,
  staleDaysMin: 3,
  staleDaysFull: 14,
};

export async function getSettings() {
  try {
    const stored = await kvs.get(SETTINGS_KEY);
    if (!stored) return { ...DEFAULT_APP_SETTINGS };
    return { ...DEFAULT_APP_SETTINGS, ...stored };
  } catch {
    return { ...DEFAULT_APP_SETTINGS };
  }
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  if (Array.isArray(next.projectKeys)) {
    next.projectKeys = [...new Set(next.projectKeys.map((k) => String(k).trim().toUpperCase()).filter(Boolean))];
  }
  next.minScore = Math.min(100, Math.max(0, Number(next.minScore) || DEFAULT_APP_SETTINGS.minScore));
  next.staleDaysMin = Math.min(30, Math.max(0, Number(next.staleDaysMin) || DEFAULT_APP_SETTINGS.staleDaysMin));
  next.staleDaysFull = Math.min(90, Math.max(next.staleDaysMin + 1, Number(next.staleDaysFull) || DEFAULT_APP_SETTINGS.staleDaysFull));
  next.spaceKey = String(next.spaceKey || '').trim().toUpperCase();
  await kvs.set(SETTINGS_KEY, next);
  return next;
}

export async function getLastDigest() {
  try {
    return (await kvs.get(LAST_DIGEST_KEY)) || null;
  } catch {
    return null;
  }
}

export async function setLastDigest(info) {
  await kvs.set(LAST_DIGEST_KEY, info);
  return info;
}
