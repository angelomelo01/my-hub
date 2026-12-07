import { DatabaseSync } from 'node:sqlite';
import { extname } from 'node:path';

export function openRepository(path) {
  const notebook = new DatabaseSync(path, { readOnly: true });
  const authPath = path.slice(0, path.length - extname(path).length) + '.auth.sqlite3';
  let auth;
  try {
    auth = new DatabaseSync(authPath);
    auth.exec(`CREATE TABLE IF NOT EXISTS app_password (
      app_id TEXT PRIMARY KEY, version INTEGER NOT NULL, salt BLOB NOT NULL,
      digest BLOB NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_data (
      app_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL
    );`);
    const notebookRow = notebook.prepare('SELECT data FROM notebook WHERE id = 1');
    // File reads are forwarded to Python so every route shares folder access checks.
    return {
      notebook: () => JSON.parse(notebookRow.get().data),
      getAppPassword: appId => auth.prepare(
        'SELECT version, salt, digest FROM app_password WHERE app_id = ?'
      ).get(appId),
      getAppData: appId => auth.prepare(
        'SELECT data, updated_at AS updatedAt FROM app_data WHERE app_id = ?'
      ).get(appId),
      putAppData: (appId, data, updatedAt) => auth.prepare(
        `INSERT INTO app_data (app_id, data, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(app_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`
      ).run(appId, data, updatedAt),
      deleteAppData: appId => auth.prepare('DELETE FROM app_data WHERE app_id = ?').run(appId),
      close() {
        auth.close();
        notebook.close();
      },
    };
  } catch (error) {
    auth?.close();
    notebook.close();
    throw error;
  }
}
