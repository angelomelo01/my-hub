import { timingSafeEqual } from 'node:crypto';

export const readPaths = ['/api/health', '/api/notebook'];

const success = body => ({ status: 200, body });
const error = (status, message) => ({ status, body: { error: message } });

function validKey(configured, supplied) {
  if (supplied.length !== 1) return false;
  const actual = Buffer.from(supplied[0]);
  return actual.length === configured.length && timingSafeEqual(actual, configured);
}

export function notebookTree(items) {
  const tree = [];
  for (const item of items) {
    if (item.kind === 'folder') {
      tree.push({ id: item.id, name: item.title, parentId: item.parent });
    } else if (item.kind === 'note') {
      const row = {
        id: item.id,
        title: item.title,
        folderId: item.parent,
        updatedAt: item.editedAt ? new Date(item.editedAt).toISOString() : null,
      };
      if (Object.hasOwn(item, 'protection')) row.protected = true;
      tree.push(row);
    }
  }
  return tree;
}

export function handleRead(path, rawKeys, configured, repository) {
  if (!configured.length) return error(503, 'API access is not configured.');
  if (!validKey(configured, rawKeys)) return error(401, 'A valid X-API-Key is required.');
  try {
    switch (path) {
      case '/api/health':
        return success({ ok: true });
      case '/api/notebook':
        return success(notebookTree(repository.notebook()));
      default:
        return error(404, 'Endpoint not found.');
    }
  } catch {
    return error(503, path === '/api/notebook'
      ? 'Notebook storage is temporarily unavailable.'
      : 'File storage is temporarily unavailable.');
  }
}
