"""Private record collections for the agent API."""
import json
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from decimal import Decimal
from urllib.parse import parse_qsl
from uuid import uuid4

from .hub_icons import read_icon, respond_icon
from .agent_api import ApiError, json_response, utc_string
from . import shortcut_schedule

MAX_RECORD = 256 * 1024
# JSON can use six bytes per captured byte when escaping control characters.
MAX_SHORTCUT_RUN_RECORD = 512 * 1024
SHORTCUT_RUNS = "shortcut-runs"
RESERVED = {"id", "createdAt", "updatedAt"}
ROUTE = re.compile(r"/api/collections(?:/([a-z0-9-]{1,48})(?:/(records)(?:/([0-9a-f-]{36}))?)?)?")


def database_for(database):
    return database.with_suffix(".collections.sqlite3")


def initialize(database):
    with closing(sqlite3.connect(database)) as db, db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS collections (
                name TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS collection_icons (
                name TEXT PRIMARY KEY REFERENCES collections(name) ON DELETE CASCADE,
                image BLOB NOT NULL, content_type TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS records (
                id TEXT PRIMARY KEY, name TEXT NOT NULL REFERENCES collections(name) ON DELETE CASCADE,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS shortcut_icons (
                id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
                image BLOB NOT NULL, content_type TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS app_collection_owners (
                name TEXT PRIMARY KEY REFERENCES collections(name) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
                app_id TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS records_by_collection ON records(name, created_at, id);
        """)


def encode(body, *, limit=MAX_RECORD):
    data = json.dumps(body, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if len(data.encode()) > limit:
        raise ApiError(413, f"A record can contain up to {limit // 1024} KiB of JSON.")
    return data


def read_body(handler, *, limit=MAX_RECORD):
    if handler.headers.get_content_type() != "application/json":
        raise ApiError(415, "Send a JSON request body.")
    length = int(handler.headers.get("Content-Length", "0"))
    if length > limit:
        raise ApiError(413, "The JSON request exceeds its size limit.")
    if length <= 0:
        raise ApiError(400, "Send a JSON object.")
    raw = handler.rfile.read(length)
    if len(raw) != length:
        raise ApiError(400, "The request ended early.")
    body = json.loads(raw.decode("utf-8"))
    if not isinstance(body, dict) or RESERVED.intersection(body):
        raise ApiError(400, "Send a JSON object without id, createdAt, or updatedAt.")
    if limit == MAX_RECORD:
        encode(body)
    return body


def describe(db, name=None):
    rows = db.execute("""
        SELECT name, (SELECT count(*) FROM records WHERE records.name = collections.name),
               created_at, updated_at, EXISTS(SELECT 1 FROM collection_icons WHERE name=collections.name)
        FROM collections
        WHERE (? IS NULL OR name = ?) ORDER BY name
    """, (name, name))
    return [dict(name=n, recordCount=count, createdAt=created, updatedAt=updated,
                 iconUrl=icon_url(n) if has_icon else None)
            for n, count, created, updated, has_icon in rows]


def record(row):
    item_id, created, updated, body = row
    return dict(json.loads(body), id=item_id, createdAt=created, updatedAt=updated)


NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]{1,6})?\Z")


def matches(item, key, expected):
    value = item.get(key)
    if expected in ("true", "false"):
        return isinstance(value, bool) and value == (expected == "true")
    if NUMBER.fullmatch(expected):
        return type(value) in (int, float) and Decimal(str(value)) == Decimal(expected)
    return isinstance(value, str) and value == expected


def sort_key(value):
    if value is None:
        return (0, "")
    if isinstance(value, (bool, int, float)):
        return (1, value)
    if isinstance(value, str):
        return (2, value)
    return (3, json.dumps(value, sort_keys=True, separators=(",", ":")))


def list_records(db, name, query, *, include_fields=False):
    options = {"limit": "100", "offset": "0", "sort": "createdAt"}
    filters = []
    seen = set()
    for key, value in parse_qsl(query, keep_blank_values=True):
        if key in options:
            if key in seen:
                raise ApiError(400, f"Use one {key} parameter.")
            seen.add(key)
            options[key] = value
        else:
            filters.append((key, value))
    limit, offset = int(options["limit"]), int(options["offset"])
    order = options["sort"]
    field = order.removeprefix("-")
    if not 1 <= limit <= 500 or offset < 0 or not field:
        raise ApiError(400, "Use limit 1–500, a nonnegative offset and a sort field.")
    keys = []
    fields = set(RESERVED)
    # For ordinary run history queries, decode large responses only for the selected page.
    scan_body = "body"
    if name == SHORTCUT_RUNS and field != "responseBody" and not any(key == "responseBody" for key, _ in filters):
        scan_body = "json_replace(body, '$.responseBody', NULL)"
    for row in db.execute(f"""
        SELECT id, created_at, updated_at, {scan_body} FROM records WHERE name = ? ORDER BY created_at, id
    """, (name,)):
        item = record(row)
        if include_fields:
            fields.update(item)
        if all(matches(item, key, value) for key, value in filters):
            keys.append((sort_key(item.get(field)), row[0]))
    keys.sort(key=lambda entry: entry[0], reverse=order.startswith("-"))
    ids = [item_id for _, item_id in keys[offset:offset + limit]]
    result = {"records": [], "total": len(keys)}
    if include_fields:
        result["fields"] = sorted(fields)
    if not ids:
        return result
    placeholders = ",".join("?" for _ in ids)
    rows = db.execute(
        f"SELECT id, created_at, updated_at, body FROM records WHERE id IN ({placeholders})", ids
    )
    items = {row[0]: record(row) for row in rows}
    result["records"] = [items[item_id] for item_id in ids]
    return result


def create_record(db, name, body, now, *, item_id=None, limit=MAX_RECORD):
    if db.execute("SELECT count(*) FROM records WHERE name = ?", (name,)).fetchone()[0] >= 10_000:
        raise ApiError(413, "A collection can contain up to 10,000 records.")
    item_id = item_id or str(uuid4())
    db.execute("INSERT INTO records VALUES (?, ?, ?, ?, ?)", (item_id, name, now, now, encode(body, limit=limit)))
    db.execute("UPDATE collections SET updated_at = ? WHERE name = ?", (now, name))
    return dict(body, id=item_id, createdAt=now, updatedAt=now)


def operate(db, method, name, records, item_id, body, query, *, include_fields=False):
    now = utc_string(datetime.now(timezone.utc))
    record_limit = MAX_SHORTCUT_RUN_RECORD if name == SHORTCUT_RUNS else MAX_RECORD
    if name is None:
        if method == "GET":
            return describe(db)
        name = body.get("name")
        if set(body) != {"name"} or not isinstance(name, str) or not re.fullmatch(r"[a-z0-9-]{1,48}", name):
            raise ApiError(400, "Use a collection name of 1–48 lowercase letters, digits or hyphens.")
        if not db.execute("INSERT OR IGNORE INTO collections VALUES (?, ?, ?)", (name, now, now)).rowcount:
            raise ApiError(409, "Collection already exists.")
        return describe(db, name)[0]

    if name == "shortcuts" and body is not None and "schedule" in body:
        shortcut_schedule.validate(body["schedule"])
    if records and method == "POST":
        db.execute("INSERT OR IGNORE INTO collections VALUES (?, ?, ?)", (name, now, now))
    elif not db.execute("SELECT 1 FROM collections WHERE name = ?", (name,)).fetchone():
        raise ApiError(404, "Collection not found.")
    if not records:
        db.execute("DELETE FROM collections WHERE name = ?", (name,))
        return {"ok": True}
    if item_id is None and method == "GET":
        return list_records(db, name, query, include_fields=include_fields)
    if item_id is None:
        return create_record(db, name, body, now, limit=record_limit)
    else:
        row = db.execute("SELECT id, created_at, updated_at, body FROM records WHERE name = ? AND id = ?",
                         (name, item_id)).fetchone()
        if row is None:
            raise ApiError(404, "Record not found.")
        if method == "GET":
            return record(row)
        if method == "DELETE":
            db.execute("DELETE FROM records WHERE id = ?", (item_id,))
            result = {"ok": True}
        else:
            if method == "PATCH":
                body = dict(json.loads(row[3]), **body)
            db.execute("UPDATE records SET body = ?, updated_at = ? WHERE id = ?", (encode(body, limit=record_limit), now, item_id))
            result = dict(body, id=item_id, createdAt=row[1], updatedAt=now)
    db.execute("UPDATE collections SET updated_at = ? WHERE name = ?", (now, name))
    return result


def icon_url(name):
    return f"/collections/{name}/icon"


def published_icon(handler, name):
    try:
        with closing(sqlite3.connect(database_for(handler.server.database))) as db:
            row = db.execute("SELECT image, content_type FROM collection_icons WHERE name=?", (name,)).fetchone()
    except sqlite3.Error:
        handler.respond(503)
        return
    respond_icon(handler, row)


def change_icon(handler, name):
    method = handler.command
    if method not in ("POST", "DELETE"):
        raise ApiError(405, "Method not allowed.")
    if method == "POST":
        image, content_type = read_icon(handler)
    with closing(sqlite3.connect(database_for(handler.server.database))) as db, db:
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM collections WHERE name=?", (name,)).fetchone():
            raise ApiError(404, "Collection not found.")
        if method == "POST":
            db.execute("""INSERT INTO collection_icons (name, image, content_type) VALUES (?, ?, ?)
                          ON CONFLICT(name) DO UPDATE SET image=excluded.image, content_type=excluded.content_type""",
                       (name, image, content_type))
        else:
            db.execute("DELETE FROM collection_icons WHERE name=?", (name,))
    json_response(handler, 200, {"iconUrl": icon_url(name)} if method == "POST" else {"ok": True})


def dispatch(handler, *, browser=False, on_change=None):
    path, _, query = handler.path.partition("?")
    method = "GET" if handler.command == "HEAD" else handler.command
    if browser:
        path = path.replace("/internal/collections", "/api/collections", 1)
    try:
        if browser and method != "GET":
            raise ApiError(405, "Method not allowed.")
        icon_match = re.fullmatch(r"/api/collections/([a-z0-9-]{1,48})/icon", path)
        if icon_match and not browser:
            change_icon(handler, icon_match[1])
            return
        match = ROUTE.fullmatch(path)
        if not match:
            raise ApiError(404, "Endpoint not found.")
        name, records, item_id = match.groups()
        if item_id:
            allowed = ("GET", "PUT", "PATCH", "DELETE")
        elif records or name is None:
            allowed = ("GET", "POST")
        else:
            allowed = ("DELETE",)
        if method not in allowed:
            raise ApiError(405, "Method not allowed.")
        body = read_body(handler) if method in ("POST", "PUT", "PATCH") else None
        with closing(sqlite3.connect(database_for(handler.server.database))) as db, db:
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("BEGIN" if method == "GET" else "BEGIN IMMEDIATE")
            result = operate(db, method, name, records, item_id, body, query, include_fields=browser)
        if browser and name == "shortcuts" and records:
            items = [result] if item_id else result["records"]
            for item in items:
                item.pop("headers", None)
            if not item_id:
                result["fields"] = [field for field in result["fields"] if field != "headers"]
        if on_change and method in ("POST", "PUT", "PATCH", "DELETE"):
            on_change()
        json_response(handler, 201 if method == "POST" else 200, result)
    except ApiError as error:
        json_response(handler, error.status, {"error": str(error)})
    except (ValueError, OverflowError, RecursionError):
        json_response(handler, 400, {"error": "Invalid JSON or query value."})
    except sqlite3.Error:
        json_response(handler, 503, {"error": "Collections storage is temporarily unavailable."})
