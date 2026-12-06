// Stuck Radar — unit tests for src/space-picker.js (pure, no Forge imports).
// The digest space is auto-detected from linked Confluence page URLs, so
// these parsers must understand both Confluence URL shapes and never
// invent a key from an unrelated URL.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spaceKeyFromPageUrl, pageIdFromPageUrl, pageIdsFromPages, mostLinkedSpaceKey } from '../src/space-picker.js';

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

test('pageIdFromPageUrl reads the classic viewpage.action shape (no space key in URL)', () => {
  assert.equal(
    pageIdFromPageUrl('https://one-atlas-cjmk.atlassian.net/wiki/pages/viewpage.action?pageId=123456'),
    '123456',
  );
  assert.equal(pageIdFromPageUrl('/wiki/pages/viewpage.action?pageId=99&foo=bar'), '99');
});

test('pageIdFromPageUrl reads the numeric id from /wiki/spaces/<KEY>/pages/<id>/ URLs', () => {
  assert.equal(
    pageIdFromPageUrl('https://one-atlas-cjmk.atlassian.net/wiki/spaces/MD/pages/123456/Mobile+spec'),
    '123456',
  );
  assert.equal(pageIdFromPageUrl('/wiki/pages/777'), '777');
});

test('pageIdFromPageUrl returns null when there is no content id', () => {
  assert.equal(pageIdFromPageUrl('https://example.atlassian.net/wiki/spaces/MD/pages/abc/x'), null);
  assert.equal(pageIdFromPageUrl('https://example.com/some/page'), null);
  assert.equal(pageIdFromPageUrl(''), null);
  assert.equal(pageIdFromPageUrl(null), null);
});

test('pageIdsFromPages collects ids only from pages whose URL names no space', () => {
  assert.deepEqual(
    pageIdsFromPages([
      { url: 'https://x.atlassian.net/wiki/spaces/MD/pages/111/a' },
      { url: 'https://x.atlassian.net/wiki/pages/viewpage.action?pageId=222' },
      { url: 'https://x.atlassian.net/wiki/pages/viewpage.action?pageId=222' },
      { url: 'https://x.atlassian.net/wiki/pages/viewpage.action?pageId=333' },
      { url: 'https://example.com/nope' },
    ]),
    ['222', '333'],
  );
});
