"""Versioned, salted password verifiers for the portal account."""
import hashlib
import hmac
import secrets
import sqlite3
from contextlib import closing
from dataclasses import dataclass

VERSION = 1


def database_for(notebook_path):
    return notebook_path.with_suffix(".auth.sqlite3")


def derive(password, salt):
    return hashlib.scrypt(password, salt=salt, n=2**15, r=8, p=3,
                          dklen=32, maxmem=64 * 1024 * 1024)


@dataclass(frozen=True)
class Credential:
    salt: bytes
    digest: bytes

    @classmethod
    def from_password(cls, password):
        salt = secrets.token_bytes(16)
        return cls(salt, derive(password, salt))

    def matches(self, password):
        return hmac.compare_digest(derive(password, self.salt), self.digest)


def load(notebook_path, bootstrap):
    with closing(sqlite3.connect(database_for(notebook_path))) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS portal_password (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            version INTEGER NOT NULL,
            salt BLOB NOT NULL,
            digest BLOB NOT NULL
        )""")
        row = db.execute("SELECT version, salt, digest FROM portal_password WHERE id = 1").fetchone()
    if row:
        version, salt, digest = row
        if version != VERSION or not isinstance(salt, bytes) or len(salt) != 16 or not isinstance(digest, bytes) or len(digest) != 32:
            raise ValueError("Invalid stored portal password record.")
        return Credential(salt, digest)
    return Credential.from_password(bootstrap) if bootstrap else None


def save(notebook_path, credential):
    with closing(sqlite3.connect(database_for(notebook_path))) as db, db:
        db.execute("""INSERT INTO portal_password (id, version, salt, digest) VALUES (1, ?, ?, ?)
                      ON CONFLICT(id) DO UPDATE SET
                          version=excluded.version, salt=excluded.salt, digest=excluded.digest""",
                   (VERSION, credential.salt, credential.digest))


def save_app_password(notebook_path, app_id, password):
    """Store a per-app verifier using the same scrypt format as the portal."""
    credential = Credential.from_password(password)
    with closing(sqlite3.connect(database_for(notebook_path))) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS app_password (
            app_id TEXT PRIMARY KEY,
            version INTEGER NOT NULL,
            salt BLOB NOT NULL,
            digest BLOB NOT NULL,
            updated_at TEXT NOT NULL
        )""")
        db.execute("""INSERT INTO app_password (app_id, version, salt, digest, updated_at)
                      VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                      ON CONFLICT(app_id) DO UPDATE SET version=excluded.version,
                          salt=excluded.salt, digest=excluded.digest, updated_at=excluded.updated_at""",
                   (app_id, VERSION, credential.salt, credential.digest))
