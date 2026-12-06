// Stuck Radar — app settings and digest history in Forge Storage (KVS).
// Small JSON only; stays far inside the free allowance. No per-issue storage:
// scores are recomputed from live Jira data on every read.
//
// Storage is per product installation: the Jira install and the Confluence
// install of this app on the same site have SEPARATE key-value stores
// (proven 2026-12-06: the Jira dashboard had a space key saved while the
// Confluence global page read "(no space set)" from the same key). Nothing
// here can read the other install's settings — each surface must resolve
// what it needs from its own store, with auto-detection as the fallback.
//
// `spaceKeySource` records WHERE the saved space key came from, because a
// key saved by auto-detection must not outrank fresh evidence forever:
//   - 'manual' — the user typed/saved it in the dashboard settings form.
//     A manual key always wins; generation never re-detects over it.
//   - 'auto' — saved by the app after auto-detection. Before every
//     digest generation it is re-checked against the project's linked
//     pages, and strong evidence (a linked space) overrides it.
//   - '' (legacy) — saved before provenance existed (all saves up to
//     v3.0.0). Treated exactly like 'auto': every pre-v3.1.0 space save
//     came from auto-detection, so a legacy key is re-validated the same
//     way instead of being trusted as a deliberate choice.

import { kvs } from '@forge/kvs';

const SETTINGS_KEY = 'stuck-radar:settings';
const LAST_DIGEST_KEY = 'stuck-radar:last-digest';

export const DEFAULT_APP_SETTINGS = {
  projectKeys: [],
  spaceKey: '',
  spaceKeySource: '',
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
  // Provenance is only meaningful alongside a key: clearing the key
  // clears it, and anything other than 'manual'/'auto' is legacy ''.
  if (!next.spaceKey) {
    next.spaceKeySource = '';
  } else if (next.spaceKeySource !== 'manual' && next.spaceKeySource !== 'auto') {
    next.spaceKeySource = '';
  }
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
