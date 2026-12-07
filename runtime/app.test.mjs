import { deepStrictEqual, equal } from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createApp } from './app.mjs';
import { DatabaseSync } from 'node:sqlite';
import { openRepository } from './repository.mjs';

test('Fastify reads copied SQLite data and preserves the Python route boundary', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'my-hub-node-test-'));
  const database = join(directory, 'notes.sqlite3');
  try {
    const notes = new DatabaseSync(database);
    try {
      notes.exec('CREATE TABLE notebook (id INTEGER PRIMARY KEY, data TEXT)');
      notes.prepare('INSERT INTO notebook VALUES (1, ?)').run(JSON.stringify([
        { id: 'note', kind: 'note', parent: null, title: 'Test note', text: 'private body' },
        { id: 'locked', kind: 'note', parent: null, title: 'Protected note', protection: { ciphertext: 'private' } },
      ]));
    } finally {
      notes.close();
    }

    const fileStorage = new DatabaseSync(join(directory, 'notes.files.sqlite3'));
    try {
      fileStorage.exec('CREATE TABLE files (id TEXT, name TEXT, size INTEGER, created_at TEXT, folder_id TEXT, tags TEXT);');
      fileStorage.exec('CREATE TABLE folders (id TEXT, name TEXT, parent_id TEXT);');
      fileStorage.exec('CREATE TABLE file_shares (file_id TEXT PRIMARY KEY, token TEXT, password_version INTEGER, password_salt BLOB, password_digest BLOB, created_at TEXT);');
      fileStorage.prepare('INSERT INTO folders VALUES (?, ?, ?)').run('folder', 'Reports', null);
      fileStorage.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?)').run(
        'file', 'report.md', 17, '2026-11-27T01:00:00.000Z', 'folder', '["report"]'
      );
    } finally {
      fileStorage.close();
    }

    const app = createApp(openRepository(database), Buffer.from('preview-key'), (request, reply, gateway) => {
      equal(gateway, undefined);
      reply.header('X-Test-Upstream', 'python').send({ forwarded: request.url });
    });

    try {
      const headers = { 'X-API-Key': 'preview-key' };
      equal((await app.inject({ url: '/api/health' })).statusCode, 401);
      deepStrictEqual((await app.inject({ url: '/api/health', headers })).json(), { ok: true });
      const duplicate = await app.inject({ url: '/api/health', headers: { 'x-api-key': ['preview-key', 'preview-key'] } });
      equal(duplicate.statusCode, 401);
      const head = await app.inject({ url: '/api/health', method: 'HEAD', headers });
      equal(head.statusCode, 200);
      equal(head.body, '');
      const tree = await app.inject({ url: '/api/notebook', headers });
      equal(tree.headers['cache-control'], 'no-store');
      equal(tree.headers['x-my-hub-backend'], 'fastify');
      deepStrictEqual(tree.json(), [
        { id: 'note', title: 'Test note', folderId: null, updatedAt: null },
        { id: 'locked', title: 'Protected note', folderId: null, updatedAt: null, protected: true },
      ]);
      for (const [method, url] of [
        ['GET', '/api/files'], ['GET', '/api/files/folders'], ['HEAD', '/api/files'],
        ['GET', '/'], ['GET', '/sw.js'], ['GET', '/api/reminders'], ['POST', '/api/files'],
        ['GET', '/api/todos'], ['POST', '/api/todos'], ['POST', '/api/reminders/example/complete'],
        ['GET', '/api/links'], ['POST', '/api/links'],
        ['GET', '/settings.html'], ['POST', '/internal/settings/password'],
      ]) {
        const result = await app.inject({ url, method, headers });
        equal(result.headers['x-test-upstream'], 'python');
        if (method === 'HEAD') equal(result.body, '');
        else equal(result.json().forwarded, url);
      }
    } finally {
      await app.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
