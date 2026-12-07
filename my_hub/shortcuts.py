"""Run one stored HTTP request with a wall-clock deadline."""
import http.client
import json
import logging
import re
import sqlite3
import subprocess
import sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlsplit

from . import collections_store
from .hub_icons import read_icon, respond_icon
from .shortcut_schedule import EASTERN
from .agent_api import ApiError, json_response, utc_string

LIMIT = 65536
METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE")


def validate(record):
    for field in ("name", "url", "body", "method"):
        if not isinstance(record.get(field), str):
            raise ApiError(400, f"Use text for {field}.")
    if not record["name"].strip() or record["method"] not in METHODS or type(record.get("confirm")) is not bool:
        raise ApiError(400, "Use a name, supported HTTP method, and boolean confirm.")
    url = urlsplit(record["url"])
    if url.scheme not in ("http", "https") or not url.hostname:
        raise ApiError(400, "Use a full HTTP or HTTPS URL.")
    headers = record.get("headers")
    if not isinstance(headers, dict) or not all(
        re.fullmatch(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+", k) and isinstance(v, str)
        and "\r" not in v and "\n" not in v for k, v in headers.items()
    ):
        raise ApiError(400, "Headers must map HTTP header names to single-line strings.")


def send(record):
    now = datetime.now(EASTERN).strftime("%b %-d, %Y at %-I:%M %p")
    url = urlsplit(record["url"].replace("{{now}}", quote(now, safe="")))
    connection = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    with closing(connection(url.hostname, url.port, timeout=15)) as client:
        target = (url.path or "/") + ("?" + url.query if url.query else "")
        headers = {k: v.replace("{{now}}", now) for k, v in record["headers"].items()}
        if not any(name.lower() == "user-agent" for name in headers):
            headers["User-Agent"] = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                                     "AppleWebKit/537.36 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")
        body = record["body"].replace("{{now}}", now).encode()
        client.request(record["method"], target, body or None, headers)
        response = client.getresponse()
        data = response.read(LIMIT + 1)
        return {"status": response.status, "body": data[:LIMIT].decode("utf-8", "replace"),
                "truncated": len(data) > LIMIT}


RUN_COLLECTION = collections_store.SHORTCUT_RUNS
LOG = logging.getLogger(__name__)


def execute(record):
    try:
        validate(record)
    except (ValueError, RecursionError):
        raise ApiError(400, "Invalid shortcut or JSON.") from None
    try:
        worker = subprocess.run([sys.executable, "-m", "my_hub.shortcuts"],
                                cwd=Path(__file__).resolve().parent.parent,
                                input=json.dumps(record), capture_output=True, text=True, timeout=15)
    except subprocess.TimeoutExpired:
        raise ApiError(504, "Request timed out after 15 seconds.") from None
    except OSError:
        raise ApiError(502, "Could not send the request or read the response.") from None
    if worker.returncode == 2:
        raise ApiError(504, "Request timed out after 15 seconds.")
    if worker.returncode:
        raise ApiError(502, "Could not send the request or read the response.")
    return json.loads(worker.stdout)


def run_and_log(database, record, trigger):
    """Reserve one log record before making an external request, then update it."""
    entry = {
        "shortcutId": record["id"], "shortcutName": record.get("name") or "",
        "trigger": trigger, "runAt": utc_string(datetime.now(timezone.utc)),
        "status": None, "responseBody": None, "truncated": False, "outcome": "running", "error": None,
    }
    # Full shortcut records can be large. Bound the copied display name.
    entry["shortcutName"] = str(entry["shortcutName"])[:160]
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""DELETE FROM records WHERE id IN (
            SELECT id FROM records WHERE name=? AND json_extract(body, '$.outcome') IS NOT 'running'
            ORDER BY created_at,id LIMIT max(0, (SELECT count(*) FROM records WHERE name=?) - 9999)
        )""", (RUN_COLLECTION, RUN_COLLECTION))
        log = collections_store.operate(db, "POST", RUN_COLLECTION, True, None, entry, "")
    try:
        result = execute(record)
        entry.update(status=result["status"], responseBody=result["body"], truncated=result["truncated"],
                     outcome="http-error" if result["status"] >= 400 else "completed")
        return result
    except ApiError as error:
        entry.update(outcome="failed", error=str(error))
        raise
    except Exception:
        entry.update(outcome="failed", error="Could not process the shortcut run.")
        raise
    finally:
        try:
            with closing(sqlite3.connect(database)) as db, db:
                db.execute("BEGIN IMMEDIATE")
                # A user may delete the record while the request is in flight.
                if db.execute("SELECT 1 FROM records WHERE name=? AND id=?", (RUN_COLLECTION, log["id"])).fetchone():
                    collections_store.operate(db, "PUT", RUN_COLLECTION, True, log["id"], entry, "")
        except (sqlite3.Error, ApiError):
            LOG.exception("Could not finalize shortcut run log %s", log["id"])


def icon_url(item_id):
    return f"/shortcuts/{item_id}/icon"


def published_icon(handler, item_id):
    try:
        database = collections_store.database_for(handler.server.database)
        with closing(sqlite3.connect(database)) as db:
            row = db.execute("SELECT image, content_type FROM shortcut_icons WHERE id=?", (item_id,)).fetchone()
    except sqlite3.Error:
        handler.respond(503)
        return
    respond_icon(handler, row)


def has_icon(db, item_id):
    return db.execute("SELECT 1 FROM shortcut_icons WHERE id=?", (item_id,)).fetchone() is not None


def change_icon(db, handler, item_id):
    method = handler.command
    if method not in ("POST", "DELETE"):
        raise ApiError(405, "Method not allowed.")
    if method == "POST":
        image, content_type = read_icon(handler)
    db.execute("BEGIN IMMEDIATE")
    if not db.execute("SELECT 1 FROM records WHERE id=? AND name='shortcuts'", (item_id,)).fetchone():
        raise ApiError(404, "Shortcut not found.")
    if method == "DELETE":
        db.execute("DELETE FROM shortcut_icons WHERE id=?", (item_id,))
        return {"ok": True}
    db.execute("""INSERT INTO shortcut_icons (id, image, content_type) VALUES (?, ?, ?)
                  ON CONFLICT(id) DO UPDATE SET image=excluded.image, content_type=excluded.content_type""",
               (item_id, image, content_type))
    return {"iconUrl": icon_url(item_id)}


def dispatch(handler, item_id, action, trigger="manual"):
    method = handler.command
    try:
        database = collections_store.database_for(handler.server.database)
        with closing(sqlite3.connect(database)) as db, db:
            db.execute("PRAGMA foreign_keys = ON")
            if action == "icon":
                result = change_icon(db, handler, item_id)
            elif action == "run":
                record = collections_store.operate(db, "GET", "shortcuts", True, item_id, None, "")
            elif method == "GET" and not item_id:
                rows = db.execute("""SELECT records.id, created_at, updated_at, body, shortcut_icons.id IS NOT NULL
                    FROM records LEFT JOIN shortcut_icons ON shortcut_icons.id=records.id
                    WHERE name='shortcuts' ORDER BY created_at, records.id""")
                result = [public_fields(collections_store.record(row[:4]), row[4]) for row in rows]
            elif (item_id and method in ("PUT", "DELETE")) or (not item_id and method == "POST"):
                body = collections_store.read_body(handler) if method != "DELETE" else None
                db.execute("BEGIN IMMEDIATE")
                if body is not None:
                    if item_id and "headers" not in body:
                        old = collections_store.operate(db, "GET", "shortcuts", True, item_id, None, "")
                        body["headers"] = old.get("headers", {})
                    validate(body)
                result = collections_store.operate(db, method, "shortcuts", True, item_id, body, "")
                if body is not None:
                    result = public_fields(result, has_icon(db, result["id"]))
            else:
                raise ApiError(405, "Method not allowed.")
        if not action and method in ("POST", "PUT", "DELETE"):
            handler.refresh_screensaver()
        if action == "run":
            result = run_and_log(database, record, trigger)
        json_response(handler, 201 if method == "POST" and not action else 200, result)
    except ApiError as error:
        json_response(handler, error.status, {"error": str(error)})
    except (ValueError, RecursionError):
        json_response(handler, 400, {"error": "Invalid shortcut or JSON."})
    except sqlite3.Error:
        json_response(handler, 503, {"error": "Shortcut storage unavailable."})


def public_fields(record, icon_present):
    fields = {field: record.get(field) for field in ("id", "name", "url", "confirm", "method", "body", "schedule")}
    return dict(fields, iconUrl=icon_url(record["id"]) if icon_present else None)


if __name__ == "__main__":
    try:
        print(json.dumps(send(json.load(sys.stdin))))
    except TimeoutError:
        sys.exit(2)
    except (OSError, ValueError, http.client.HTTPException):
        sys.exit(1)
