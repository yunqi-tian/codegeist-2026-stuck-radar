// Stuck Radar — unit tests for src/confluence-shapes.js (pure, no Forge imports).
// Covers the v2 API shape mapping the digest path depends on: space keys
// and numeric ids, exact title lookup, and digest page URLs.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidSpaceKey,
  spaceByKey,
  spaceKeyById,
  isWritableSpace,
  findExactTitlePage,
  pageUrlFromV2,
} from '../src/confluence-shapes.js';

test('isValidSpaceKey accepts uppercase alphanumerics only', () => {
  assert.equal(isValidSpaceKey('MD'), true);
  assert.equal(isValidSpaceKey('TEAM42'), true);
  assert.equal(isValidSpaceKey('~557058123456'), false); // personal space
  assert.equal(isValidSpaceKey('md'), false); // lowercase
  assert.equal(isValidSpaceKey('TEAM-1'), false); // dash
  assert.equal(isValidSpaceKey(''), false);
  assert.equal(isValidSpaceKey(null), false);
  assert.equal(isValidSpaceKey(undefined), false);
});

test('spaceByKey matches case-insensitively and returns null when absent', () => {
  const spaces = [
    { id: '111', key: 'MD', name: 'Mobile Development', type: 'global' },
    { id: '222', key: 'TEAM', name: 'Team', type: 'global' },
  ];
  assert.equal(spaceByKey(spaces, 'md').id, '111');
  assert.equal(spaceByKey(spaces, 'MD').id, '111');
  assert.equal(spaceByKey(spaces, 'NOPE'), null);
  assert.equal(spaceByKey(spaces, '~bad'), null);
  assert.equal(spaceByKey([], 'MD'), null);
});

test('spaceKeyById matches numeric ids as strings or numbers', () => {
  const spaces = [
    { id: '111', key: 'MD', name: 'Mobile Development', type: 'global' },
    { id: 222, key: 'TEAM', name: 'Team', type: 'global' },
  ];
  assert.equal(spaceKeyById(spaces, '111'), 'MD');
  assert.equal(spaceKeyById(spaces, 111), 'MD');
  assert.equal(spaceKeyById(spaces, '222'), 'TEAM');
  assert.equal(spaceKeyById(spaces, '999'), null);
  assert.equal(spaceKeyById(spaces, null), null);
});

test('isWritableSpace excludes personal spaces and bad keys', () => {
  assert.equal(isWritableSpace({ id: '1', key: 'MD', type: 'global' }), true);
  assert.equal(isWritableSpace({ id: '2', key: 'TEAM', type: undefined }), true);
  assert.equal(isWritableSpace({ id: '3', key: '~557058123456', type: 'personal' }), false);
  assert.equal(isWritableSpace({ id: '4', key: 'MD', type: 'personal' }), false);
  assert.equal(isWritableSpace({ id: '5', key: 'md', type: 'global' }), false);
  assert.equal(isWritableSpace(null), false);
});

test('findExactTitlePage matches exactly, not by prefix or substring', () => {
  const pages = [
    { id: '1', title: 'Stuck Radar — Weekly Digest (MOBL)' },
    { id: '2', title: 'Stuck Radar — Weekly Digest (MOBL) draft' },
    { id: '3', title: 'Other page' },
  ];
  assert.equal(findExactTitlePage(pages, 'Stuck Radar — Weekly Digest (MOBL)').id, '1');
  assert.equal(findExactTitlePage(pages, 'Stuck Radar — Weekly Digest'), null);
  assert.equal(findExactTitlePage(pages, 'stuck radar — weekly digest (mobl)'), null);
  assert.equal(findExactTitlePage([], 'Anything'), null);
});

test('pageUrlFromV2 prefers the API webui link, else builds the canonical URL', () => {
  assert.equal(
    pageUrlFromV2({ base: 'https://x.atlassian.net/wiki', webui: '/spaces/MD/pages/123/Title', spaceKey: 'MD', pageId: '123' }),
    'https://x.atlassian.net/wiki/spaces/MD/pages/123/Title',
  );
  assert.equal(
    pageUrlFromV2({ base: 'https://x.atlassian.net/wiki', webui: '', spaceKey: 'MD', pageId: '123' }),
    'https://x.atlassian.net/wiki/spaces/MD/pages/123',
  );
  assert.equal(
    pageUrlFromV2({ base: '', webui: '', spaceKey: 'MD', pageId: '123' }),
    '',
  );
});
