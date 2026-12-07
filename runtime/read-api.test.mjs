import { deepStrictEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';

import { handleRead, readPaths } from './read-api.mjs';
import { forwardedHeaders } from './proxy.mjs';

const testKey = Buffer.from('preview-key');
const notes = [
  { kind: 'folder', id: 'folder', title: 'Folder', parent: null },
  { kind: 'note', id: 'note', title: 'Title', parent: 'folder', text: 'Private', editedAt: '2026-11-27T12:00:00.000+00:00' },
  { kind: 'note', id: 'locked', title: 'Protected note', parent: null, protection: { ciphertext: 'hidden' } },
  { kind: 'reminder', id: 'reminder', title: 'Private reminder' },
];
const files = [{ id: 'file', name: 'Example', tags: ['reference'], folderId: null, share: null }];
const folders = [{ id: 'file-folder', name: 'Files', parentId: null }];
const repository = { notebook: () => notes, files: () => files, folders: () => folders };
const read = path => handleRead(path, ['preview-key'], testKey, repository);

test('read routes require exactly one configured key', () => {
  const path = '/api/notebook';
  for (const keys of [[], ['incorrect'], ['preview-key', 'preview-key']]) {
    equal(handleRead(path, keys, testKey, repository).status, 401);
  }
  equal(handleRead(path, [], Buffer.alloc(0), repository).status, 503);
});

test('Notebook rows keep the agent shape and exclude bodies and ciphertext', () => {
  deepStrictEqual(read('/api/notebook'), {
    status: 200,
    body: [
      { id: 'folder', name: 'Folder', parentId: null },
      { id: 'note', title: 'Title', folderId: 'folder', updatedAt: '2026-11-27T12:00:00.000Z' },
      { id: 'locked', title: 'Protected note', folderId: null, updatedAt: null, protected: true },
    ],
  });
});

test('file reads are excluded from native routes to use Python folder authorization', () => {
  deepStrictEqual(read('/api/health').body, { ok: true });
  equal(readPaths.includes('/api/files'), false);
  equal(readPaths.includes('/api/files/folders'), false);
  equal(read('/api/files').status, 404);
  equal(read('/api/files/folders').status, 404);
});

test('upstream headers retain sessions, encodings, and attachment behavior', () => {
  const headers = {
    connection: 'keep-alive, x-hop', 'x-hop': 'internal', 'keep-alive': 'timeout=4',
    'transfer-encoding': 'chunked', 'content-disposition': 'attachment',
    'content-length': '10', 'set-cookie': ['session=first', 'other=second'],
    cookie: 'session=old', 'x-api-key': 'preview-key',
  };
  deepStrictEqual(forwardedHeaders(headers), {
    'content-disposition': 'attachment', 'content-length': '10',
    'set-cookie': ['session=first', 'other=second'], cookie: 'session=old', 'x-api-key': 'preview-key',
  });
});
