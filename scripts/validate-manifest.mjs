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
// Required scopes are present.
const scopes = manifest.permissions?.scopes || [];
for (const scope of ['read:jira-work', 'write:jira-work', 'read:jira-user', 'read:confluence-content.summary', 'write:confluence-content', 'storage:app', 'read:graph:issue:jira']) {
  check(scopes.includes(scope), `scope ${scope} declared`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll manifest checks passed.');
