"""Shared To Do list for the authenticated portal and an agent."""
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from urllib.parse import parse_qs
from uuid import uuid4

from .file_store import OBJECT_ID
from .agent_api import ApiError, json_response, request_body, utc_string

FIELDS = "id, title, notes, done, created_at, updated_at"


def initialize(database):
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS todos (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL,
            done INTEGER NOT NULL CHECK (done IN (0, 1)),
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )""")


def row_value(row):
    item_id, title, notes, done, created_at, updated_at = row
    return {"id": item_id, "title": title, "notes": notes, "done": bool(done),
            "createdAt": created_at, "updatedAt": updated_at}


def get_item(db, item_id):
    row = db.execute(f"SELECT {FIELDS} FROM todos WHERE id = ?", (item_id,)).fetchone()
    if row is None:
        raise ApiError(404, "Task not found.")
    return row_value(row)


def list_items(db, query):
    done = parse_qs(query, keep_blank_values=True, max_num_fields=16).get("done", [None])[0]
    if done not in (None, "true", "false"):
        raise ApiError(400, "done must be true or false.")
    where = "WHERE done = ?" if done is not None else ""
    params = (done == "true",) if done is not None else ()
    return [row_value(row) for row in db.execute(
        f"SELECT {FIELDS} FROM todos {where} ORDER BY done, created_at DESC, id", params
    )]


def write_item(db, item_id, changes):
    original = get_item(db, item_id) if item_id else None
    current = dict(original or {"title": "", "notes": "", "done": False})
    current.update(changes)
    title, notes, done = current["title"], current["notes"], current["done"]
    if (not isinstance(title, str) or not 0 < len(title.strip()) <= 160
            or not isinstance(notes, str) or len(notes) > 10000 or type(done) is not bool):
        raise ApiError(400, "Use a title of 1 to 160 characters, notes up to 10,000 characters, and a boolean done value.")
    title = title.strip()
    title.encode()
    notes.encode()
    now = utc_string(datetime.now(timezone.utc))
    if original:
        if (title, notes, done) == (original["title"], original["notes"], original["done"]):
            return original
        db.execute("UPDATE todos SET title=?, notes=?, done=?, updated_at=? WHERE id=?",
                   (title, notes, done, now, item_id))
    else:
        if db.execute("SELECT count(*) FROM todos").fetchone()[0] >= 2000:
            raise ApiError(507, "The To Do list has reached its 2,000-task limit.")
        item_id = str(uuid4())
        db.execute("INSERT INTO todos VALUES (?, ?, ?, ?, ?, ?)", (item_id, title, notes, done, now, now))
    return get_item(db, item_id)


def dispatch(handler, prefix, on_change=None):
    path, _, query = handler.path.partition("?")
    method = handler.command
    try:
        item_id = None if path == prefix else path.removeprefix(prefix + "/")
        if item_id is not None and not OBJECT_ID.fullmatch(item_id):
            raise ApiError(404, "Task endpoint not found.")
        methods = ("GET", "HEAD", "PUT", "DELETE") if item_id else ("GET", "HEAD", "POST")
        if method not in methods:
            raise ApiError(405, "Method not allowed.")
        changes = {}
        if method == "POST":
            changes = request_body(handler, ("title",), ("notes", "done"))
        elif method == "PUT":
            changes = request_body(handler, (), ("title", "notes", "done"))
        with closing(sqlite3.connect(handler.server.database)) as db, db:
            if method in ("POST", "PUT", "DELETE"):
                db.execute("BEGIN IMMEDIATE")
            if method in ("GET", "HEAD"):
                result = get_item(db, item_id) if item_id else list_items(db, query)
            elif method == "DELETE":
                if not db.execute("DELETE FROM todos WHERE id = ?", (item_id,)).rowcount:
                    raise ApiError(404, "Task not found.")
                result = {"ok": True}
            else:
                result = write_item(db, item_id, changes)
        if on_change and method in ("POST", "PUT", "DELETE"):
            on_change()
        json_response(handler, 201 if method == "POST" else 200, result)
    except ApiError as error:
        json_response(handler, error.status, {"error": str(error)})
    except (ValueError, RecursionError):
        json_response(handler, 400, {"error": "Invalid JSON or task field."})
    except sqlite3.Error:
        json_response(handler, 503, {"error": "To Do storage is temporarily unavailable."})
