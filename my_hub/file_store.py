"""Private file storage shared by the portal and connected agents."""
import base64
import hashlib
import html
import hmac
import json
import mimetypes
import re
import secrets
import sqlite3
import time
from contextlib import closing
from datetime import datetime, timezone
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote
from uuid import uuid4

from .hub_config import public_origin
from .agent_api import ApiError, json_response, utc_string
from . import password_store
from . import file_protection



MAX_FILE_BYTES = 25 * 1024 * 1024
MAX_STORE_BYTES = 5 * 1024 * 1024 * 1024
MAX_FILES = 2000
MAX_JSON_BYTES = 4 * ((MAX_FILE_BYTES + 2) // 3) + 16384
SHARE_COOKIE_AGE = 8 * 60 * 60
SHARE_FAILURES = {}
SHARE_TOKEN = re.compile(r"[A-Za-z0-9_-]{32,128}\Z")
OBJECT_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def database_for(notebook_path):
    return Path(notebook_path).with_suffix(".files.sqlite3")


def attach_for_atomic_write(db, notebook_path):
    db.execute("ATTACH DATABASE ? AS files_store", (str(database_for(notebook_path)),))
    for schema in ("main", "files_store"):
        if db.execute(f"PRAGMA {schema}.journal_mode").fetchone()[0] not in {"delete", "truncate", "persist"}:
            raise ApiError(503, "Atomic file uploads are temporarily unavailable.")


def initialize(path):
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS files (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            size INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            content BLOB NOT NULL
        )""")
        columns = {row[1] for row in db.execute("PRAGMA table_info(files)")}
        if "folder_id" not in columns:
            db.execute("ALTER TABLE files ADD COLUMN folder_id TEXT")
        if "tags" not in columns:
            db.execute("ALTER TABLE files ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'")
        db.execute("""CREATE TABLE IF NOT EXISTS agent_message_uploads (
            id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, name TEXT NOT NULL,
            size INTEGER NOT NULL, expires_at INTEGER NOT NULL, content BLOB NOT NULL
        )""")
        db.execute("CREATE INDEX IF NOT EXISTS agent_message_uploads_by_draft ON agent_message_uploads(draft_id)")
        db.execute("DELETE FROM agent_message_uploads WHERE expires_at <= ?", (int(time.time()),))
        db.execute("""CREATE TABLE IF NOT EXISTS folders (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, parent_id TEXT
        )""")
        db.execute("""CREATE TABLE IF NOT EXISTS folder_protection (
            folder_id TEXT PRIMARY KEY, version INTEGER NOT NULL,
            salt BLOB NOT NULL, digest BLOB NOT NULL
        )""")
        db.execute("""CREATE TABLE IF NOT EXISTS file_shares (
            file_id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE,
            password_version INTEGER, password_salt BLOB, password_digest BLOB,
            created_at TEXT NOT NULL
        )""")
        db.execute("""CREATE TABLE IF NOT EXISTS share_config (
            id INTEGER PRIMARY KEY CHECK (id = 1), cookie_key BLOB NOT NULL
        )""")
        db.execute("INSERT OR IGNORE INTO share_config VALUES (1, ?)", (secrets.token_bytes(32),))


def share_value(row):
    if not row or not row[0]:
        return None
    token, version, salt, digest = row
    return {"url": public_origin() + "/s/" + token,
            "passwordProtected": digest is not None}


def share_for_file(db, file_id):
    return share_value(db.execute(
        "SELECT token, password_version, password_salt, password_digest FROM file_shares WHERE file_id=?",
        (file_id,)
    ).fetchone())


def details(row, share=None):
    file_id, name, size, created_at, folder_id, tags = row
    return {"id": file_id, "name": name, "size": size, "createdAt": created_at,
            "folderId": folder_id, "tags": json.loads(tags), "share": share}


def read_body(handler, limit):
    length = handler.headers.get("Content-Length")
    if length is None:
        raise ApiError(411, "Content-Length is required.")
    size = int(length)
    if size < 0:
        raise ApiError(400, "Invalid Content-Length.")
    if size > limit:
        raise ApiError(413, "The request exceeds its size limit.")
    body = handler.rfile.read(size)
    if len(body) != size:
        raise ApiError(400, "The request ended early.")
    return body


def read_json(handler, allowed, required=()):
    if handler.headers.get_content_type() != "application/json":
        raise ApiError(415, "Send a JSON request body.")
    record = json.loads(read_body(handler, MAX_JSON_BYTES if "contentBase64" in allowed else 8192))
    if (not isinstance(record, dict) or not set(required) <= record.keys() <= set(allowed)):
        raise ApiError(400, "Missing or unrecognized fields.")
    return record


def plain_name(name, kind):
    if (not isinstance(name, str) or not name.strip() or name in (".", "..")
            or any(ord(char) < 32 or ord(char) == 127 or char in "/\\" for char in name)
            or len(name.encode("utf-8")) > 255):
        raise ApiError(400, f"Supply a plain {kind} name of up to 255 UTF-8 bytes.")
    return name


def clean_tags(tags):
    if not isinstance(tags, list) or len(tags) > 12:
        raise ApiError(400, "Supply up to 12 tags.")
    result = {}
    for tag in tags:
        if not isinstance(tag, str):
            raise ApiError(400, "Tags must be text.")
        tag = tag.strip()
        if not 0 < len(tag) <= 40 or any(ord(char) < 32 or ord(char) == 127 for char in tag):
            raise ApiError(400, "Tags must contain 1 to 40 characters.")
        tag.encode("utf-8")
        result.setdefault(tag.casefold(), tag)
    return list(result.values())


def check_folder(db, folder_id, *, attached=False):
    if folder_id is None:
        return
    if not isinstance(folder_id, str) or not OBJECT_ID.fullmatch(folder_id):
        raise ApiError(400, "Supply a valid folder ID or null.")
    table = "files_store.folders" if attached else "folders"
    if db.execute(f"SELECT 1 FROM {table} WHERE id = ?", (folder_id,)).fetchone() is None:
        raise ApiError(400, "The destination folder does not exist.")


def upload_body(handler):
    mime = handler.headers.get_content_type()
    if mime == "application/json":
        record = read_json(handler, ("name", "contentBase64", "folderId", "tags"), ("name", "contentBase64"))
        if not isinstance(record["contentBase64"], str):
            raise ApiError(400, "Supply contentBase64 as text.")
        name = record["name"]
        folder_id = record.get("folderId")
        tags = clean_tags(record.get("tags", []))
        body = base64.b64decode(record["contentBase64"], validate=True)
    elif mime == "application/octet-stream":
        name = unquote(handler.headers.get("X-File-Name", ""), errors="strict")
        folder_id = handler.headers.get("X-Folder-Id")
        tags = []
        body = read_body(handler, MAX_FILE_BYTES)
    else:
        raise ApiError(415, "Upload as JSON or application/octet-stream.")
    return make_upload(name, body, folder_id, tags)


def make_upload(name, body, folder_id=None, tags=()):
    name = plain_name(name, "file")
    if len(body) > MAX_FILE_BYTES:
        raise ApiError(413, "Files can be up to 25 MiB.")
    return (str(uuid4()), name, len(body), utc_string(datetime.now(timezone.utc)), folder_id, json.dumps(tags), body)


def save_file(db, upload, *, attached=False, access=None):
    check_folder(db, upload[4], attached=attached)
    (access or file_protection.Access(db, attached=attached)).require(upload[4])
    check_capacity(db, 1, upload[2], attached=attached)
    table = "files_store.files" if attached else "files"
    db.execute(f"INSERT INTO {table} (id, name, size, created_at, folder_id, tags, content) VALUES (?, ?, ?, ?, ?, ?, ?)", upload)
    return details(upload[:6])


def check_capacity(db, added_count, added_size, *, attached=False):
    table = "files_store.files" if attached else "files"
    count, size = db.execute(f"SELECT count(*), coalesce(sum(size), 0) FROM {table}").fetchone()
    if count + added_count > MAX_FILES or size + added_size > MAX_STORE_BYTES:
        raise ApiError(507, "The file store is full.")


def update_file(db, file_id, changes, access=None):
    access = access or file_protection.Access(db)
    access.require_file(db, file_id)
    row = db.execute("SELECT id, name, size, created_at, folder_id, tags FROM files WHERE id = ?", (file_id,)).fetchone()
    if row is None:
        raise ApiError(404, "File not found.")
    result = details(row)
    result["share"] = share_for_file(db, file_id)
    if "name" in changes:
        result["name"] = plain_name(changes["name"], "file")
    if "folderId" in changes:
        check_folder(db, changes["folderId"])
        access.require(changes["folderId"])
        result["folderId"] = changes["folderId"]
    if "tags" in changes:
        result["tags"] = clean_tags(changes["tags"])
    db.execute("UPDATE files SET name = ?, folder_id = ?, tags = ? WHERE id = ?",
               (result["name"], result["folderId"], json.dumps(result["tags"]), file_id))
    if access.protected(result["folderId"]):
        db.execute("DELETE FROM file_shares WHERE file_id=?", (file_id,))
        result["share"] = None
    return result


def password_verifier(value):
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        raise ApiError(400, "Password must be text.")
    try:
        password = value.encode("utf-8")
    except UnicodeError:
        raise ApiError(400, "Password must be valid Unicode text.") from None
    if len(password) > 1024:
        raise ApiError(400, "Share passwords can be up to 1024 UTF-8 bytes.")
    return password_store.Credential.from_password(password)


def share_dispatch(handler, prefix, file_id):
    method = handler.command
    if method not in ("POST", "PUT", "DELETE"):
        raise ApiError(405, "Method not allowed.")
    password = None
    if method in ("POST", "PUT"):
        changes = read_json(handler, ("password",), ())
        password = password_verifier(changes.get("password"))
    with closing(sqlite3.connect(database_for(handler.server.database))) as db, db:
        db.execute("BEGIN IMMEDIATE")
        access = file_protection.Access(db, handler)
        folder = access.require_file(db, file_id)
        if method != "DELETE" and access.protected(folder):
            raise ApiError(423, "Files in password-protected folders cannot have public links.")
        existing = db.execute("SELECT token FROM file_shares WHERE file_id=?", (file_id,)).fetchone()
        if method == "DELETE":
            if existing is None:
                raise ApiError(404, "Share link not found.")
            db.execute("DELETE FROM file_shares WHERE file_id=?", (file_id,))
            result = {"ok": True}
        elif method == "POST":
            token = secrets.token_urlsafe(32)
            created = utc_string(datetime.now(timezone.utc))
            db.execute("""INSERT INTO file_shares
                (file_id, token, password_version, password_salt, password_digest, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(file_id) DO UPDATE SET token=excluded.token,
                    password_version=excluded.password_version, password_salt=excluded.password_salt,
                    password_digest=excluded.password_digest, created_at=excluded.created_at""",
                (file_id, token, password_store.VERSION if password else None,
                 password.salt if password else None, password.digest if password else None, created))
            result = {"url": public_origin() + "/s/" + token,
                      "passwordProtected": password is not None}
        else:
            if existing is None:
                raise ApiError(404, "Share link not found.")
            db.execute("""UPDATE file_shares SET password_version=?, password_salt=?, password_digest=?
                          WHERE file_id=?""",
                       (password_store.VERSION if password else None, password.salt if password else None,
                        password.digest if password else None, file_id))
            result = {"url": public_origin() + "/s/" + existing[0],
                      "passwordProtected": password is not None}
    json_response(handler, 200, result)


def share_cookie_name(token):
    return "my-hub_share_" + token


def share_cookie_value(key, token, salt):
    payload = b"my-hub-public-share\0" + token.encode("ascii") + b"\0" + (salt or b"")
    return hmac.new(key, payload, hashlib.sha256).hexdigest()


def share_cookie(handler, token):
    try:
        cookies = SimpleCookie(handler.headers.get("Cookie", ""))
        return cookies.get(share_cookie_name(token))
    except CookieError:
        return None


def public_share(handler, token, unlocked=False, extra_headers=()):
    if not SHARE_TOKEN.fullmatch(token):
        handler.respond(404)
        return
    try:
        with closing(sqlite3.connect(database_for(handler.server.database))) as db:
            db.execute("BEGIN")
            row = db.execute("""SELECT f.name, f.content, s.password_version, s.password_salt,
                s.password_digest, c.cookie_key, f.folder_id FROM file_shares s
                JOIN files f ON f.id=s.file_id CROSS JOIN share_config c
                WHERE s.token=? AND c.id=1""", (token,)).fetchone()
            if row and file_protection.Access(db).protected(row[-1]):
                row = None
            if row:
                row = row[:-1]
    except (sqlite3.Error, ApiError):
        handler.respond(503)
        return
    if row is None:
        handler.respond(404)
        return
    name, content, version, salt, digest, cookie_key = row
    if digest is not None:
        expected = share_cookie_value(cookie_key, token, salt)
        cookie = share_cookie(handler, token)
        if not unlocked and (not cookie or not hmac.compare_digest(cookie.value, expected)):
            show_share_password(handler, token, name)
            return
    mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
    headers = [("Content-Disposition", "inline; filename*=UTF-8''" + quote(name, safe=""))]
    if (name.lower().endswith((".html", ".htm", ".xhtml", ".svg"))
            or mime in ("text/html", "application/xhtml+xml", "image/svg+xml")):
        headers.append(("Content-Security-Policy", "sandbox"))
    handler.respond(200, content, mime, (*headers, *extra_headers))


def show_share_password(handler, token, name, failed=False):
    safe_name = html.escape(name, quote=True)
    safe_token = html.escape(token, quote=True)
    notice = '<p class="error" role="alert">That password did not match. Try again.</p>' if failed else ""
    access_css = (Path(__file__).resolve().parent.parent / "web/templates/access.css").read_text(encoding="utf-8")
    document = f'''<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Open shared file</title>
<style>{access_css}</style>
<main><h1>Password required</h1><p>Enter the password to open <strong>{safe_name}</strong>.</p>{notice}
<form method="post" action="/s/{safe_token}"><label>Password<input type="password" name="password" autocomplete="current-password" required autofocus></label><button type="submit">Open file</button></form></main></html>'''.encode()
    handler.respond(401 if failed else 200, document, "text/html; charset=utf-8", (
        ("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"),
    ))


def submit_share_password(handler, token):
    if not SHARE_TOKEN.fullmatch(token):
        handler.respond(404)
        return
    try:
        length = int(handler.headers.get("Content-Length", ""))
        if not 0 < length <= 8192 or handler.headers.get_content_type() != "application/x-www-form-urlencoded":
            handler.respond(400)
            return
        form = parse_qs(handler.rfile.read(length).decode("utf-8"), keep_blank_values=True, max_num_fields=2)
        supplied = form.get("password", [""])[0].encode("utf-8")
    except (ValueError, UnicodeDecodeError):
        handler.respond(400)
        return
    client = handler.headers.get("CF-Connecting-IP", "unknown")
    key = hashlib.sha256((client + "\0" + token).encode()).hexdigest()
    now = time.monotonic()
    failures = SHARE_FAILURES.get(key)
    if failures and failures[1] and failures[1] <= now:
        SHARE_FAILURES.pop(key, None)
        failures = None
    if failures and failures[1] > now:
        handler.respond(429, b"Too many attempts. Try again later.", "text/plain; charset=utf-8",
                        (("Retry-After", str(int(failures[1] - now))),))
        return
    try:
        with closing(sqlite3.connect(database_for(handler.server.database))) as db:
            db.execute("BEGIN")
            row = db.execute("""SELECT f.name, s.file_id, s.password_version, s.password_salt,
                s.password_digest, c.cookie_key, f.folder_id FROM file_shares s
                JOIN files f ON f.id=s.file_id CROSS JOIN share_config c
                WHERE s.token=? AND c.id=1""", (token,)).fetchone()
            if row and file_protection.Access(db).protected(row[-1]):
                row = None
            if row:
                row = row[:-1]
    except (sqlite3.Error, ApiError):
        handler.respond(503)
        return
    if row is None or row[4] is None:
        handler.respond(404)
        return
    name, file_id, version, salt, digest, cookie_key = row
    credential = password_store.Credential(salt, digest)
    if version != password_store.VERSION or len(salt) != 16 or len(digest) != 32 or not credential.matches(supplied):
        count = (failures[0] if failures else 0) + 1
        SHARE_FAILURES[key] = (count, now + 15 * 60 if count >= 5 else 0)
        show_share_password(handler, token, name, failed=True)
        return
    SHARE_FAILURES.pop(key, None)
    cookie = f"{share_cookie_name(token)}={share_cookie_value(cookie_key, token, salt)}; Path=/s/{token}; Max-Age={SHARE_COOKIE_AGE}; HttpOnly; SameSite=Strict"
    scheme = handler.headers.get("X-Forwarded-Proto", "").lower()
    host = handler.headers.get("Host", "").partition(":")[0]
    if scheme == "https" or host not in ("127.0.0.1", "localhost"):
        cookie += "; Secure"
    public_share(handler, token, unlocked=True, extra_headers=(("Set-Cookie", cookie),))


def write_folder(db, folder_id, method, changes, access=None):
    access = access or file_protection.Access(db)
    parents = dict(access.parents)
    if folder_id is None:
        if len(parents) >= MAX_FILES:
            raise ApiError(507, "The folder limit has been reached.")
        folder_id = str(uuid4())
        name, parent = changes["name"], changes.get("parentId")
    else:
        row = db.execute("SELECT name, parent_id FROM folders WHERE id = ?", (folder_id,)).fetchone()
        if row is None:
            raise ApiError(404, "Folder not found.")
        access.require(folder_id)
        if method == "DELETE":
            if folder_id in parents.values() or db.execute("SELECT 1 FROM files WHERE folder_id = ?", (folder_id,)).fetchone():
                raise ApiError(409, "Move the files and subfolders out before deleting this folder.")
            db.execute("DELETE FROM folder_protection WHERE folder_id=?", (folder_id,))
            db.execute("DELETE FROM folders WHERE id = ?", (folder_id,))
            return {"ok": True}
        name, parent = changes.get("name", row[0]), changes.get("parentId", row[1])
    name = plain_name(name, "folder")
    check_folder(db, parent)
    access.require(parent)
    moving = folder_id in parents and parent != parents[folder_id]
    if moving:
        for descendant in access.subtree(folder_id):
            access.require(descendant)
    parents[folder_id] = parent
    for candidate in parents:
        seen = set()
        while candidate is not None:
            if candidate in seen or len(seen) >= 24:
                raise ApiError(400, "Folders cannot contain themselves or exceed 24 levels.")
            seen.add(candidate)
            candidate = parents[candidate]
    if method == "POST":
        db.execute("INSERT INTO folders VALUES (?, ?, ?)", (folder_id, name, parent))
    else:
        db.execute("UPDATE folders SET name = ?, parent_id = ? WHERE id = ?", (name, parent, folder_id))
    if moving and access.protected(parent):
        file_protection.revoke_subtree_shares(db, folder_id)
    access.parents[folder_id] = parent
    return access.folder((folder_id, name, parent))


def route(path, prefix, method):
    suffix = path[len(prefix):].strip("/")
    folders = suffix == "folders" or suffix.startswith("folders/")
    file_id = suffix.removeprefix("folders").removeprefix("/") if folders else suffix
    if file_id and not OBJECT_ID.fullmatch(file_id):
        raise ApiError(404, "File or folder not found.")
    methods = ("GET", "HEAD", "POST") if not file_id else ("PUT", "DELETE") if folders else ("GET", "HEAD", "PUT", "DELETE")
    if method not in methods:
        raise ApiError(405, "Method not allowed.")
    return folders, file_id or None


# Select the response type from the bytes so renaming a file does not break notes.
def image_type(content):
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if content.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if content.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if content.startswith(b"RIFF") and content[8:12] == b"WEBP":
        return "image/webp"
    if content.startswith(b"BM"):
        return "image/bmp"
    if content.startswith((b"II*\x00", b"MM\x00*")):
        return "image/tiff"
    if content[4:8] == b"ftyp":
        brand = content[8:12]
        if brand in (b"avif", b"avis"):
            return "image/avif"
        if brand in (b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1"):
            return "image/heic"
    return None


def inline_image(handler, file_id):
    if handler.command not in ("GET", "HEAD"):
        raise ApiError(405, "Method not allowed.")
    with closing(sqlite3.connect(database_for(handler.server.database))) as db:
        db.execute("BEGIN")
        file_protection.Access(db, handler).require_file(db, file_id)
        row = db.execute("SELECT content FROM files WHERE id = ?", (file_id,)).fetchone()
    if row is None:
        raise ApiError(404, "File not found.")
    content = row[0]
    mime = image_type(content)
    if mime is None:
        raise ApiError(415, "This file is not a supported image.")
    handler.respond(200, content, mime, headers=(
        ("Content-Disposition", "inline"),
        ("Content-Security-Policy", "sandbox; default-src 'none'"),
        ("Cross-Origin-Resource-Policy", "same-origin"),
    ))


def place_notebook_image(db, upload):
    if upload[4] is not None:
        raise ApiError(400, "Notebook images use the Images folder automatically.")
    if image_type(upload[6]) is None:
        raise ApiError(415, "This file is not a supported image.")
    folder = db.execute("""
        SELECT id FROM folders WHERE parent_id IS NULL AND name = 'Images' COLLATE NOCASE
        ORDER BY (name = 'Images') DESC, id LIMIT 1
    """).fetchone()
    folder_id = folder[0] if folder else write_folder(db, None, "POST", {"name": "Images"})["id"]
    return (*upload[:4], folder_id, *upload[5:])


def dispatch(handler, prefix):
    path = handler.path.partition("?")[0]
    method = handler.command
    try:
        protection = re.fullmatch(re.escape(prefix) + r"/folders/(" + OBJECT_ID.pattern + r")/(protection|unlock|lock)", path)
        if protection:
            if prefix != "/internal/files":
                raise ApiError(423, "Folder passwords and unlocks are available only in the signed-in Hub.")
            folder_id, action = protection.groups()
            if method not in (("PUT", "DELETE") if action == "protection" else ("POST",)):
                raise ApiError(405, "Method not allowed.")
            if action == "lock":
                changes = {}
            elif action == "unlock":
                changes = read_json(handler, ("password",), ("password",))
            elif method == "DELETE":
                changes = read_json(handler, ("currentPassword",), ("currentPassword",))
            else:
                changes = read_json(handler, ("password", "currentPassword"), ("password",))
            with handler.server.folder_password_lock:
                with closing(sqlite3.connect(database_for(handler.server.database))) as db, db:
                    db.execute("BEGIN IMMEDIATE")
                    result = file_protection.manage(db, handler, folder_id, action, changes)
            json_response(handler, 200, result)
            return
        if prefix == "/internal/files" and path.endswith("/image"):
            file_id = path[len(prefix) + 1:-len("/image")]
            if not OBJECT_ID.fullmatch(file_id):
                raise ApiError(404, "File not found.")
            inline_image(handler, file_id)
            return
        share_match = re.fullmatch(re.escape(prefix) + r"/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/share", path)
        if share_match:
            share_dispatch(handler, prefix, share_match.group(1))
            return
        folders, file_id = route(path, prefix, method)
        upload, changes = None, {}
        if folders and method in ("POST", "PUT"):
            changes = read_json(handler, ("name", "parentId"), ("name",) if method == "POST" else ())
        elif method == "POST":
            upload = upload_body(handler)
        elif method == "PUT":
            changes = read_json(handler, ("name", "folderId", "tags"))
        with closing(sqlite3.connect(database_for(handler.server.database))) as db, db:
            if method in ("POST", "PUT", "DELETE"):
                db.execute("BEGIN IMMEDIATE")
            else:
                db.execute("BEGIN")
            access = file_protection.Access(db, handler)
            if folders:
                if method in ("GET", "HEAD"):
                    rows = db.execute("SELECT id, name, parent_id FROM folders ORDER BY name COLLATE NOCASE, id")
                    result = [access.folder(row) for row in rows if not access.locked(row[2])]
                else:
                    result = write_folder(db, file_id, method, changes, access)
            elif upload is not None:
                if prefix == "/internal/files" and handler.headers.get("X-Notebook-Image") == "1":
                    upload = place_notebook_image(db, upload)
                access = file_protection.Access(db, handler)
                result = save_file(db, upload, access=access)
            elif file_id is None:
                rows = db.execute("""SELECT f.id, f.name, f.size, f.created_at, f.folder_id, f.tags,
                    s.token, s.password_version, s.password_salt, s.password_digest
                    FROM files f LEFT JOIN file_shares s ON s.file_id=f.id
                    ORDER BY f.created_at DESC, f.id""")
                result = [details(row[:6], share_value(row[6:10])) for row in rows if not access.locked(row[4])]
            elif method == "PUT":
                result = update_file(db, file_id, changes, access)
            elif method == "DELETE":
                access.require_file(db, file_id)
                db.execute("DELETE FROM file_shares WHERE file_id = ?", (file_id,))
                if not db.execute("DELETE FROM files WHERE id = ?", (file_id,)).rowcount:
                    raise ApiError(404, "File not found.")
                result = {"ok": True}
            else:
                access.require_file(db, file_id)
                row = db.execute("SELECT name, content FROM files WHERE id = ?", (file_id,)).fetchone()
                if row is None:
                    raise ApiError(404, "File not found.")
                name, content = row
                disposition = "attachment; filename=\"download\"; filename*=UTF-8''" + quote(name, safe="")
                handler.respond(200, content, "application/octet-stream",
                                headers=(("Content-Disposition", disposition), ("Content-Security-Policy", "sandbox")))
                return
        json_response(handler, 201 if method == "POST" else 200, result)
    except ApiError as error:
        json_response(handler, error.status, {"error": str(error)})
    except (ValueError, OverflowError, RecursionError):
        json_response(handler, 400, {"error": "Invalid filename, JSON, or Base64."})
    except sqlite3.Error as error:
        full = getattr(error, "sqlite_errorcode", None) == sqlite3.SQLITE_FULL
        json_response(handler, 507 if full else 503, {
            "error": "The disk is full." if full else "File storage is temporarily unavailable."
        })
    except TimeoutError:
        json_response(handler, 408, {"error": "The upload timed out."})
