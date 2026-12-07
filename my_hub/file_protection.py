"""Server-side Files folder access checks and per-portal-session unlock grants."""
import time

from .agent_api import ApiError
from . import password_store


class Access:
    def __init__(self, db, handler=None, *, attached=False):
        schema = 'files_store.' if attached else ''
        self.parents = dict(db.execute(f'SELECT id,parent_id FROM {schema}folders'))
        self.protection = {row[0]: row[1:] for row in db.execute(
            f'SELECT folder_id,version,salt,digest FROM {schema}folder_protection')}
        self.grants = {}
        # An API key never inherits a browser's unlocks, even if cookies are sent.
        if handler is not None and not handler.path.startswith('/api/'):
            token = handler.session_token()
            with handler.server.session_lock:
                if handler.server.sessions.get(token, 0) > time.monotonic():
                    self.grants = dict(handler.server.folder_unlocks.get(token, {}))

    def chain(self, folder):
        seen = set()
        while folder is not None:
            if folder in seen or folder not in self.parents:
                raise ApiError(423, 'Folder is locked or unavailable.')
            seen.add(folder)
            yield folder
            folder = self.parents[folder]

    def locked(self, folder):
        return any(item in self.protection and (item not in self.grants or self.grants[item] != self.protection[item][1])
                   for item in self.chain(folder))

    def protected(self, folder):
        return any(item in self.protection for item in self.chain(folder))

    def require(self, folder):
        if self.locked(folder):
            raise ApiError(423, 'Unlock the folder in Files to access its contents.')

    def subtree(self, folder):
        return {item for item in self.parents if folder in self.chain(item)}

    def folder(self, row):
        folder, name, parent = row
        return {'id': folder, 'name': name, 'parentId': parent,
                'protected': folder in self.protection, 'locked': self.locked(folder)}

    def require_file(self, db, file_id):
        row = db.execute('SELECT folder_id FROM files WHERE id=?', (file_id,)).fetchone()
        if row is None:
            raise ApiError(404, 'File not found.')
        self.require(row[0])
        return row[0]


def revoke_subtree_shares(db, folder):
    db.execute("""WITH RECURSIVE subtree(id) AS (
        SELECT ? UNION SELECT folders.id FROM folders JOIN subtree ON folders.parent_id=subtree.id
    ) DELETE FROM file_shares WHERE file_id IN (
        SELECT files.id FROM files JOIN subtree ON files.folder_id=subtree.id
    )""", (folder,))


def invalidate(server, folders, token=None):
    with server.session_lock:
        grants = [server.folder_unlocks.get(token, {})] if token is not None else list(server.folder_unlocks.values())
        for grant in grants:
            for folder in folders:
                grant.pop(folder, None)


def password_bytes(value):
    if not isinstance(value, str):
        raise ApiError(400, 'Supply a password of 1 to 1024 UTF-8 bytes.')
    try:
        result = value.encode('utf-8')
    except UnicodeError:
        raise ApiError(400, 'Password must be valid Unicode text.') from None
    if not 1 <= len(result) <= 1024:
        raise ApiError(400, 'Supply a password of 1 to 1024 UTF-8 bytes.')
    return result


def verify(server, folder, stored, value):
    supplied = password_bytes(value)
    now = time.monotonic()
    count, until = server.folder_failures.get(folder, (0, now + 900))
    if until <= now:
        count, until = 0, now + 900
    if count >= 5:
        raise ApiError(429, 'Too many password attempts. Try again in 15 minutes.')
    version, salt, digest = stored
    if version != password_store.VERSION or not isinstance(salt, bytes) or len(salt) != 16 or not isinstance(digest, bytes) or len(digest) != 32:
        raise ApiError(503, 'Folder protection is temporarily unavailable.')
    if not password_store.Credential(salt, digest).matches(supplied):
        server.folder_failures[folder] = (count + 1, until)
        raise ApiError(403, 'The folder password is incorrect.')
    server.folder_failures.pop(folder, None)


def manage(db, handler, folder, action, changes):
    """Caller holds the password-operation lock and a SQLite write transaction."""
    access = Access(db, handler)
    row = db.execute('SELECT id,name,parent_id FROM folders WHERE id=?', (folder,)).fetchone()
    if row is None:
        raise ApiError(404, 'Folder not found.')
    access.require(row[2])
    stored = access.protection.get(folder)
    affected = access.subtree(folder)
    token = handler.session_token()
    if action == 'lock':
        invalidate(handler.server, affected, token)
    elif action == 'unlock':
        if stored is None:
            raise ApiError(409, 'This folder has no password.')
        verify(handler.server, folder, stored, changes.get('password'))
        with handler.server.session_lock:
            if handler.server.sessions.get(token, 0) <= time.monotonic():
                raise ApiError(401, 'Sign in again to unlock this folder.')
            handler.server.folder_unlocks.setdefault(token, {})[folder] = stored[1]
    else:
        if stored is not None:
            verify(handler.server, folder, stored, changes.get('currentPassword'))
        elif handler.command == 'DELETE':
            raise ApiError(409, 'This folder has no password.')
        if handler.command == 'DELETE':
            db.execute('DELETE FROM folder_protection WHERE folder_id=?', (folder,))
        else:
            credential = password_store.Credential.from_password(password_bytes(changes.get('password')))
            db.execute('''INSERT INTO folder_protection VALUES (?,?,?,?)
                ON CONFLICT(folder_id) DO UPDATE SET version=excluded.version,salt=excluded.salt,digest=excluded.digest''',
                (folder, password_store.VERSION, credential.salt, credential.digest))
            revoke_subtree_shares(db, folder)
        invalidate(handler.server, affected)
    return Access(db, handler).folder(row)
