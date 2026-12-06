// Offline manifest + wiring validation for Stuck Radar.
//
// `forge lint` requires an Atlassian login, which is unavailable in this
// environment, so this script checks everything lint checks locally:
// YAML parses, every module/action/trigger references a declared function,
// every function handler points at a real file and export, every resource
// key exists, and every action referenced by the Rovo agent and the MCP
// module is declared.
//
// Handler exports are checked from source text (not by importing the
// modules) because Forge runtime packages cannot be imported in plain Node.
// `npm run validate:backend` separately proves the backend files bundle
// cleanly with esbuild, which resolves all imports.
//
// Run: npm run validate:manifest
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { parse } from 'yaml';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url)) + '/..';
const failures = [];
const check = (ok, message) => {
  console.log(`${ok ? '  ok' : 'FAIL'}  ${message}`);
  if (!ok) failures.push(message);
};

const manifest = parse(readFileSync(path.join(root, 'manifest.yml'), 'utf8'));
check(Boolean(manifest.modules), 'manifest has modules');
check(Boolean(manifest.app?.runtime?.name), `runtime declared (${manifest.app?.runtime?.name})`);
check(/^ari:cloud:ecosystem::app\/[0-9a-f-]{36}$/.test(manifest.app?.id || ''), `app id is a well-formed ARI (${manifest.app?.id})`);

const functions = new Map((manifest.modules.function || []).map((f) => [f.key, f.handler]));
const actions = new Map((manifest.modules.action || []).map((a) => [a.key, a]));
const resources = new Set((manifest.resources || []).map((r) => r.key));

for (const [key, handler] of functions) {
  const [file, exportName] = handler.split('.');
  const filePath = path.join(root, 'src', `${file}.js`);
  check(existsSync(filePath), `function ${key}: handler file src/${file}.js exists`);
  if (existsSync(filePath)) {
    // Static export check: Forge runtime packages (@forge/api, @forge/kvs,
    // @forge/resolver) cannot be imported in plain Node — they assume the
    // Forge sandbox — so exports are verified from source text here, and
    // `npm run validate:backend` separately proves the files bundle cleanly.
    const source = readFileSync(filePath, 'utf8');
    const exported = new RegExp(`export\\s+(const|async function|function)\\s+${exportName}\\b`).test(source);
    check(exported, `function ${key}: export ${exportName} exists in src/${file}.js`);
  }
}

// Every module that names a function must name a declared one.
const functionUsers = [];
for (const [moduleName, entries] of Object.entries(manifest.modules)) {
  if (!Array.isArray(entries)) continue;
  for (const entry of entries) {
    if (entry.function) functionUsers.push([`${moduleName}:${entry.key}`, entry.function]);
    if (entry.resolver?.function) functionUsers.push([`${moduleName}:${entry.key} resolver`, entry.resolver.function]);
    if (entry.resource) check(resources.has(entry.resource), `${moduleName}:${entry.key} resource "${entry.resource}" is declared`);
  }
}
for (const [where, fn] of functionUsers) {
  check(functions.has(fn), `${where} references declared function "${fn}"`);
}

// Actions referenced by the agent and the MCP module must be declared.
const agent = (manifest.modules['rovo:agent'] || [])[0];
for (const key of agent?.actions || []) {
  check(actions.has(key), `rovo:agent references declared action "${key}"`);
}
const mcp = (manifest.modules['rovo:mcp'] || [])[0];
for (const key of mcp?.tools || []) {
  check(actions.has(key), `rovo:mcp exposes declared action "${key}"`);
}
// Every action references a declared function and has the required fields.
for (const [key, action] of actions) {
  check(functions.has(action.function), `action ${key} references declared function "${action.function}"`);
  check(['GET', 'CREATE', 'UPDATE', 'DELETE', 'TRIGGER'].includes(action.actionVerb), `action ${key} has a valid actionVerb (${action.actionVerb})`);
  check(Boolean(action.name && action.description), `action ${key} has name and description`);
  // Forge caps Rovo action descriptions at 255 chars (manifest schema
  // maxLength). Longer descriptions fail `forge lint` with a confusing
  // "missing required properties" error, so enforce the limit here.
  check(typeof action.description === 'string' && action.description.length <= 255, `action ${key} description is <= 255 chars (${(action.description || '').length})`);
  for (const [inputName, input] of Object.entries(action.inputs || {})) {
    check(Boolean(input.title && input.type && typeof input.required === 'boolean'), `action ${key} input ${inputName} has title, type, required`);
  }
}
// The Confluence macro module is `macro`, not `confluence:macro` (the latter
// fails `forge lint` with valid-module-required).
check(!('confluence:macro' in manifest.modules), 'no deprecated confluence:macro module');
check(Array.isArray(manifest.modules.macro), 'macro module declared');
// The scheduled trigger uses a real interval value.
for (const trigger of manifest.modules.scheduledTrigger || []) {
  check(['hour', 'day', 'week'].includes(trigger.interval), `scheduledTrigger ${trigger.key} interval "${trigger.interval}" is valid`);
  check(functions.has(trigger.function), `scheduledTrigger ${trigger.key} references declared function "${trigger.function}"`);
}
// The UI resolver must use makeResolver (named export), not
// `new Resolver()` on the default import: in the deployed webpack bundle the
// default import binds to the module namespace object and `new` throws
// "out_namespaceObject is not a constructor" at load time (forge logs,
// 2026-12-06 — every UI surface failed while Rovo actions worked).
const resolverSource = readFileSync(path.join(root, 'src', 'resolvers.js'), 'utf8');
check(!/new\s+Resolver\s*\(/.test(resolverSource), 'resolvers.js does not construct Resolver from the default import');
check(/makeResolver\s*\(/.test(resolverSource), 'resolvers.js builds the handler with makeResolver');
// The digest preview must resolve in bounded time: the 2026-12-06 re-test
// showed the Confluence global page spinning ~80s with no content and no
// error while the resolver scanned projects, and the v2.3.0 re-test showed
// it STILL spinning 90s+ with no error despite the resolver bound and the
// frontend watchdog. Two gaps were closed in v2.4.0: (1) the settings
// reads sat OUTSIDE withTimeout, so a hang there bypassed the bound
// entirely — the whole preview, settings included, is now inside a 15s
// bound; (2) the frontend now also has a standalone hard timer that sets
// the error state directly (not via Promise.race), a loading UI that
// proves the bundle mounted (heading + elapsed-seconds ticker + Retry),
// and a .catch() on the effect's load() so no unhandled rejection can
// leave the page on a bare spinner.
check(/withTimeout\s*\(\s*work,\s*15000/.test(resolverSource), 'resolvers.js bounds the whole getDigestPreview (settings included) with withTimeout at 15s');
check(/getSettings\(\)/.test(resolverSource.split('const work = (async')[1] || ''), 'resolvers.js reads settings inside the bounded preview work');
const digestSource = readFileSync(path.join(root, 'src', 'frontend', 'digest.jsx'), 'utf8');
check(/Promise\.race/.test(digestSource) && /load-timeout/.test(digestSource), 'frontend/digest.jsx races the preview invoke against a load watchdog');
check(/hardTimer/.test(digestSource) && /setTimeout\(\(\) => \{\s*\n?\s*if \(seq !== loadSeq\.current\) return;/.test(digestSource), 'frontend/digest.jsx has a standalone hard timer that sets the error state directly');
check(/load\(\)\.catch\(/.test(digestSource), 'frontend/digest.jsx catches a load() rejection from the mount effect');
check(/setInterval\(\(\) => setElapsed/.test(digestSource), 'frontend/digest.jsx shows an elapsed-seconds ticker while loading');
// The digest page lookup must use the Confluence REST API v2: the v1
// "Get content" list endpoint started returning 410 Gone on 2026-12-06
// ("GoneException: This deprecated endpoint ..."), which broke
// "Generate digest now" with `Confluence page lookup failed (410)`.
// v2 identifies spaces by numeric id: page-by-id gives spaceId, the
// space list maps id -> key, find-by-title filters on space-id + title,
// create/update go through /wiki/api/v2/pages. No v1 content or space
// endpoint may remain in the digest path. (The only v1 Confluence call
// left anywhere is the CQL search in src/jira.js: v2 has no search
// endpoint and neither CQL search endpoint has an announced deprecation.)
const confluenceSource = readFileSync(path.join(root, 'src', 'confluence.js'), 'utf8');
check(/\/wiki\/api\/v2\/pages/.test(confluenceSource), 'confluence.js uses the v2 pages API');
check(/\/wiki\/api\/v2\/spaces/.test(confluenceSource), 'confluence.js uses the v2 spaces API');
// (Comments name the deprecated v1 paths for the record, so strip them
// before checking that no v1 endpoint is actually called.)
const confluenceCode = confluenceSource.replace(/\/\/.*$/gm, '');
check(!/rest\/api\/content/.test(confluenceCode), 'confluence.js uses no v1 content endpoint (410 Gone)');
check(!/rest\/api\/space/.test(confluenceCode), 'confluence.js uses no v1 space endpoint');
check(/isValidSpaceKey\(spaceKey\)/.test(confluenceSource), 'confluence.js validates the space key before the page lookup');
check(/getPageSpaceId/.test(confluenceSource), 'confluence.js resolves a page id to a v2 space id');
// The digest space auto-detect must understand classic remote-link URLs
// (`/wiki/pages/viewpage.action?pageId=…` carries no space key) and
// resolve their space by content id, or detection silently finds nothing
// even when the project has linked pages.
const spacePickerSource = readFileSync(path.join(root, 'src', 'space-picker.js'), 'utf8');
check(/pageIdFromPageUrl/.test(spacePickerSource), 'space-picker.js extracts a page id from viewpage.action URLs');
check(/getPageSpaceId/.test(readFileSync(path.join(root, 'src', 'digest.js'), 'utf8')), 'digest.js resolves linked-page spaces by content id (v2 space id)');
// A blocker whose assignee was never fetched must never be reported as
// unassigned (2026-12-06 re-test: MOBL-12 is assigned to Alana Grant,
// but the suggestion claimed "It has no assignee."). The claim is only
// made when assigneeKnown, and the real assignee is fetched in one
// batched lookup before any next step is built.
const scoringSource = readFileSync(path.join(root, 'src', 'scoring.js'), 'utf8');
check(/b\.assigneeKnown \? ' It has no assignee\.'/.test(scoringSource), 'scoring.js claims "no assignee" only when the blocker assignee is known');
check(/assigneeKnown/.test(scoringSource), 'scoring.js tracks whether a blocker assignee is known');
const jiraSource = readFileSync(path.join(root, 'src', 'jira.js'), 'utf8');
check(/enrichBlockerAssignees\(/.test(jiraSource), 'jira.js enriches blocker assignees before building next steps');
check(/fetchStuckIssuesLight/.test(jiraSource), 'jira.js has a cheap light fetch for the digest project scan');
// The digest space routing must not trust a saved key blindly (2026-12-06
// re-test: a stale auto-detected first-space value kept routing the digest
// to the wrong space while the project's own pages link a different one).
// Settings record the key's provenance; a manual key always wins, an auto
// or legacy key is re-validated against linked evidence, and the success
// notice always names the space so a wrong landing is visible at once.
const settingsSource = readFileSync(path.join(root, 'src', 'settings.js'), 'utf8');
check(/spaceKeySource/.test(settingsSource), 'settings.js records space key provenance (spaceKeySource)');
check(/spaceKeySource:\s*''/.test(settingsSource), 'settings.js defaults spaceKeySource to legacy empty');
check(/if \(!next\.spaceKey\) \{\s*\n?\s*next\.spaceKeySource = ''/.test(settingsSource), 'settings.js clears provenance when the space key is cleared');
check(/pickEffectiveSpaceKey/.test(spacePickerSource), 'space-picker.js decides the effective space from saved key + detection');
check(/'linked'/.test(spacePickerSource) && /'page-id'/.test(spacePickerSource), 'space-picker.js treats linked/page-id evidence as strong enough to override an auto key');
check(/'manual'/.test(spacePickerSource), 'space-picker.js never overrides a manual saved key');
const digestBackendSource = readFileSync(path.join(root, 'src', 'digest.js'), 'utf8');
check(/resolveEffectiveDigestSpace/.test(digestBackendSource), 'digest.js resolves the effective space through one shared rule');
check(/collectLinkedPages/.test(digestBackendSource), 'digest.js collects linked pages for space resolution');
check(/spaceKeyChanged/.test(digestBackendSource), 'digest.js reports when the effective space differs from the saved one');
check(/pickMostStuckProject/.test(readFileSync(path.join(root, 'src', 'project-picker.js'), 'utf8')), 'project-picker.js picks the project with the most stuck work for the unconfigured digest page');
check(/export async function findMostStuckProject/.test(readFileSync(path.join(root, 'src', 'project-picker.js'), 'utf8')), 'project-picker.js scans every project for the most-stuck winner (findMostStuckProject)');
check(/findMostStuckProject\(settings,/.test(resolverSource), 'resolvers.js scans all projects for the most-stuck preview (no first-10 slice)');
check(!/for \(const project of \(projects/.test(resolverSource), 'resolvers.js has no first-10 project slice in the digest preview scan (2026-12-06 re-test: the slice never saw MOBL, past position 10, so ITO at 31 beat MOBL at 50)');
check(/mapWithConcurrency\(projects,/.test(readFileSync(path.join(root, 'src', 'project-picker.js'), 'utf8')), 'project-picker.js runs the light scan in a concurrency pool so scanning every project stays fast');
check(/spaceKeySource: 'manual'/.test(resolverSource), 'resolvers.js marks a form-saved space key as manual');
check(/spaceKeyChanged/.test(resolverSource), 'resolvers.js persists the space when generation corrects it');
check(/findMostStuckProject\(settings,/.test(resolverSource), 'resolvers.js picks the most-stuck project for the unconfigured digest preview (findMostStuckProject scans every project)');
check(/resolveEffectiveDigestSpace\(\{/.test(resolverSource), 'resolvers.js resolves the digest space in the preview (Confluence store is separate from the Jira dashboard store)');
const dashboardSource = readFileSync(path.join(root, 'src', 'frontend', 'dashboard.jsx'), 'utf8');
check(/in space \$\{result\.spaceKey/.test(dashboardSource), 'frontend/dashboard.jsx names the space in the digest success notice');
check(/in space \$\{result\.spaceKey/.test(digestSource), 'frontend/digest.jsx names the space in the digest success notice');
check(/data\.spaceKey \|\| data\.settings\.spaceKey/.test(digestSource), 'frontend/digest.jsx shows the resolved space, not just the saved setting');
// No demo-site space key may be hardcoded anywhere in src: the space rules
// are generic (linked → page-id → first space) and must stay that way.
// (Comments are stripped first; project keys such as MOBL in example text
// are not space keys and are not checked here.)
const stripComments = (s) => s.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
const walkSrc = (dir) => {
  let files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) files = files.concat(walkSrc(p));
    else if (/\.(js|jsx)$/.test(entry.name)) files.push(p);
  }
  return files;
};
for (const file of walkSrc(path.join(root, 'src'))) {
  const code = stripComments(readFileSync(file, 'utf8'));
  check(!/['"](EO|MD|CLSD)['"]/.test(code), `${path.relative(root, file)}: no hardcoded demo-site space key`);
}
// UI Kit has no lowercase HTML tags: `<strong>` (and friends) are unknown
// components and the whole surface fails at render time with
// "encountered unknown component strong" (2026-12-06 re-test — dashboard
// and digest page crashed as soon as rows loaded, panel without <strong>
// worked). Bold text is the `Strong` component from @forge/react.
for (const file of readdirSync(path.join(root, 'src', 'frontend')).filter((f) => f.endsWith('.jsx'))) {
  const source = readFileSync(path.join(root, 'src', 'frontend', file), 'utf8');
  for (const tag of ['strong', 'b', 'em', 'i', 'u']) {
    check(!new RegExp(`<${tag}[\\s>]`).test(source), `frontend/${file}: no raw <${tag}> HTML tag (use the UI Kit component)`);
  }
  if (/<Strong[\s>]/.test(source)) {
    check(/Strong/.test(source.split('from \'@forge/react\'')[0]) || /import[\s\S]*?Strong[\s\S]*?from '@forge\/react'/.test(source), `frontend/${file}: Strong is imported from @forge/react`);
  }
}
// Resources point at real files.
for (const resource of manifest.resources || []) {
  check(existsSync(path.join(root, resource.path)), `resource ${resource.key} path ${resource.path} exists`);
}
// Required scopes are present. The v2 Confluence calls need the granular
// scopes (added by `forge lint --fix` in v2.4.0); the classic scopes stay
// for the CQL search in src/jira.js and the v1 label endpoint.
const scopes = manifest.permissions?.scopes || [];
for (const scope of ['read:jira-work', 'write:jira-work', 'read:jira-user', 'read:confluence-content.summary', 'write:confluence-content', 'read:page:confluence', 'write:page:confluence', 'read:space:confluence', 'storage:app', 'read:graph:issue:jira']) {
  check(scopes.includes(scope), `scope ${scope} declared`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll manifest checks passed.');
