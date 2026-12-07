"""Saved HTTPS links shared by the portal and connected agents."""
import json
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from urllib.parse import urlsplit
from uuid import uuid4

from .file_store import OBJECT_ID
from .agent_api import ApiError, json_response, request_body, utc_string

FIELDS = "id, title, url, description, tags, created_at, updated_at"
ATTRIBUTES = ("title", "url", "description", "tags")


def initialize(database):
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS links (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL,
            description TEXT NOT NULL, tags TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )""")


def validate_url(value):
    if (not isinstance(value, str) or any(char.isspace() or ord(char) < 32
                                          or ord(char) == 127 or char == "\\" for char in value)):
        raise ApiError(400, "Use a valid https:// URL.")
    try:
        url = urlsplit(value)
        host = url.hostname
        port = url.port
        authority = url.netloc.rsplit("@", 1)[-1]
        if (url.scheme != "https" or not host or url.netloc.endswith(":")
                or (authority.startswith("[") and not re.fullmatch(r"\[[^\]]+\](?::[0-9]+)?", authority))
                or re.search(r"%(?![0-9a-fA-F]{2})", value)
                or (":" not in host and not re.fullmatch(r"[a-zA-Z0-9._-]+", host.encode("idna").decode("ascii")))):
            raise ValueError
        value.encode()
    except (ValueError, UnicodeError):
        raise ApiError(400, "Use a valid https:// URL.") from None


def row_value(row):
    item_id, title, url, description, tags, created_at, updated_at = row
    return {"id": item_id, "title": title, "url": url, "description": description,
            "tags": json.loads(tags), "createdAt": created_at, "updatedAt": updated_at}


def get_item(db, item_id):
    row = db.execute(f"SELECT {FIELDS} FROM links WHERE id = ?", (item_id,)).fetchone()
    if row is None:
        raise ApiError(404, "Link not found.")
    return row_value(row)


def write_item(db, item_id, changes):
    original = get_item(db, item_id) if item_id else None
    current = dict(original or {"description": "", "tags": []})
    current.update(changes)
    title, url, description, tags = (current[key] for key in ATTRIBUTES)
    if not isinstance(title, str) or not 0 < len(title.strip()) <= 160:
        raise ApiError(400, "Use a title of 1 to 160 characters.")
    validate_url(url)
    if not isinstance(description, str) or len(description) > 500:
        raise ApiError(400, "Use a description of up to 500 characters.")
    if not isinstance(tags, list) or any(not isinstance(tag, str) for tag in tags):
        raise ApiError(400, "Tags must be an array of strings.")
    title = title.strip()
    for text in (title, description, *tags):
        text.encode()
    now = utc_string(datetime.now(timezone.utc))
    if original:
        if (title, url, description, tags) == tuple(original[key] for key in ATTRIBUTES):
            return original
        db.execute("UPDATE links SET title=?, url=?, description=?, tags=?, updated_at=? WHERE id=?",
                   (title, url, description, json.dumps(tags), now, item_id))
    else:
        item_id = str(uuid4())
        db.execute("INSERT INTO links VALUES (?, ?, ?, ?, ?, ?, ?)",
                   (item_id, title, url, description, json.dumps(tags), now, now))
    return get_item(db, item_id)


def dispatch(handler, prefix):
    path = handler.path.partition("?")[0]
    method = handler.command
    try:
        item_id = None if path == prefix else path.removeprefix(prefix + "/")
        if item_id is not None and not OBJECT_ID.fullmatch(item_id):
            raise ApiError(404, "Link endpoint not found.")
        methods = ("GET", "HEAD", "PUT", "DELETE") if item_id else ("GET", "HEAD", "POST")
        if method not in methods:
            raise ApiError(405, "Method not allowed.")
        if method == "POST":
            changes = request_body(handler, ("title", "url"), ("description", "tags"))
        elif method == "PUT":
            changes = request_body(handler, (), ATTRIBUTES)
        with closing(sqlite3.connect(handler.server.database)) as db, db:
            if method in ("POST", "PUT", "DELETE"):
                db.execute("BEGIN IMMEDIATE")
            if method in ("GET", "HEAD"):
                if item_id:
                    result = get_item(db, item_id)
                else:
                    result = [row_value(row) for row in db.execute(
                        f"SELECT {FIELDS} FROM links ORDER BY created_at DESC, id"
                    )]
            elif method == "DELETE":
                if not db.execute("DELETE FROM links WHERE id = ?", (item_id,)).rowcount:
                    raise ApiError(404, "Link not found.")
                result = {"ok": True}
            else:
                result = write_item(db, item_id, changes)
        json_response(handler, 201 if method == "POST" else 200, result)
    except ApiError as error:
        json_response(handler, error.status, {"error": str(error)})
    except (ValueError, RecursionError):
        json_response(handler, 400, {"error": "Invalid JSON or link field."})
    except sqlite3.Error:
        json_response(handler, 503, {"error": "Link storage is temporarily unavailable."})
