// Stuck Radar — unit tests for src/space-picker.js (pure, no Forge imports).
// The digest space is auto-detected from linked Confluence page URLs, so
// these parsers must understand both Confluence URL shapes and never
// invent a key from an unrelated URL.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spaceKeyFromPageUrl, mostLinkedSpaceKey } from '../src/space-picker.js';

test('spaceKeyFromPageUrl parses /wiki/spaces/<KEY>/ page URLs', () => {
  assert.equal(
    spaceKeyFromPageUrl('https://one-atlas-cjmk.atlassian.net/wiki/spaces/MD/pages/123456/Mobile+spec'),
    'MD',
  );
  assert.equal(spaceKeyFromPageUrl('/wiki/spaces/team/pages/1/x'), 'TEAM');
});

test('spaceKeyFromPageUrl parses legacy /display/<KEY>/ URLs', () => {
  assert.equal(spaceKeyFromPageUrl('https://example.atlassian.net/display/MOBL/Home'), 'MOBL');
});

test('spaceKeyFromPageUrl returns null for non-Confluence URLs and junk', () => {
  assert.equal(spaceKeyFromPageUrl('https://example.com/some/page'), null);
  assert.equal(spaceKeyFromPageUrl('https://example.atlassian.net/wiki/pages/123'), null);
  assert.equal(spaceKeyFromPageUrl(''), null);
  assert.equal(spaceKeyFromPageUrl(null), null);
  assert.equal(spaceKeyFromPageUrl(undefined), null);
});

test('mostLinkedSpaceKey picks the most frequent space, ignoring unparsable pages', () => {
  const pages = [
    { url: 'https://x.atlassian.net/wiki/spaces/MD/pages/1/a' },
    { url: 'https://x.atlassian.net/wiki/spaces/TEAM/pages/2/b' },
    { url: 'https://x.atlassian.net/wiki/spaces/md/pages/3/c' },
    { url: 'https://example.com/nope' },
    { url: '' },
  ];
  assert.equal(mostLinkedSpaceKey(pages), 'MD');
});

test('mostLinkedSpaceKey returns null when nothing parses', () => {
  assert.equal(mostLinkedSpaceKey([]), null);
  assert.equal(mostLinkedSpaceKey([{ url: 'https://example.com/x' }]), null);
  assert.equal(mostLinkedSpaceKey(null), null);
});
