"""Send signed-in Hub messages and promote their staged Files attachments."""
import json
import re
import sqlite3
import time
from contextlib import closing
from datetime import datetime, timezone
from urllib.parse import unquote

from . import collections_store
from . import file_store
from .agent_api import ApiError, json_response, utc_string


COLLECTION = "agent-messages"
PREFIX = "/internal/agent-messages"
UUID = file_store.OBJECT_ID.pattern
ROUTE = re.compile(rf"{PREFIX}/({UUID})(?:/attachments/({UUID}))?")
UPLOAD_LIFETIME = 24 * 60 * 60
MESSAGE_FIELDS = {"text", "page", "pageTitle", "attachments"}


def read_message(handler):
    body = collections_store.read_body(handler)
    if body.keys() != MESSAGE_FIELDS:
        raise ApiError(400, "Send text, page, pageTitle, and attachments.")
    text, page, title, attachments = (body[key] for key in ("text", "page", "pageTitle", "attachments"))
    if not isinstance(text, str) or not 0 < len(text.strip()) <= 30_000:
        raise ApiError(400, "Enter a message of up to 30,000 characters.")
    if (not isinstance(page, str) or not re.fullmatch(r"/(?!/)[^?#\x00-\x1f\x7f]{0,2047}", page)
            or not isinstance(title, str) or len(title) > 1000):
        raise ApiError(400, "Send a page pathname and page title.")
    if (not isinstance(attachments, list) or len(attachments) > file_store.MAX_FILES
            or not all(isinstance(item, str) and file_store.OBJECT_ID.fullmatch(item) for item in attachments)
            or len(attachments) != len(set(attachments))):
        raise ApiError(400, "Send a list of distinct attachment IDs.")
    return dict(body, text=text.strip())


def read_attachment(handler):
    if handler.headers.get_content_type() != "application/octet-stream":
        raise ApiError(415, "Upload attachment bytes as application/octet-stream.")
    name = file_store.plain_name(unquote(handler.headers.get("X-File-Name", ""), errors="strict"), "file")
    return name, file_store.read_body(handler, file_store.MAX_FILE_BYTES)


def existing_message(db, draft_id):
    if not db.execute("SELECT 1 FROM collections WHERE name=?", (COLLECTION,)).fetchone():
        raise ApiError(404, "The agent-messages collection was not found.")
    row = db.execute("SELECT id, created_at, updated_at, body, name FROM records WHERE id=?", (draft_id,)).fetchone()
    if row is None:
        return None
    if row[4] != COLLECTION:
        raise ApiError(409, "This message ID is already in use.")
    return collections_store.record(row[:4])


def stage_attachment(db, draft_id, file_id, upload, now):
    name, content = upload
    saved = db.execute("""SELECT draft_id=?, name=?, content=? FROM files_store.agent_message_uploads WHERE id=?""",
                       (draft_id, name, content, file_id)).fetchone()
    if saved is not None:
        if not all(saved):
            raise ApiError(409, "This attachment ID is already in use.")
        db.execute("UPDATE files_store.agent_message_uploads SET expires_at=? WHERE id=?",
                   (now + UPLOAD_LIFETIME, file_id))
        return
    if db.execute("SELECT 1 FROM files_store.files WHERE id=?", (file_id,)).fetchone():
        raise ApiError(409, "This attachment ID is already in use.")
    count, size = db.execute("SELECT count(*), coalesce(sum(size), 0) FROM files_store.agent_message_uploads").fetchone()
    file_store.check_capacity(db, count + 1, size + len(content), attached=True)
    db.execute("INSERT INTO files_store.agent_message_uploads VALUES (?, ?, ?, ?, ?, ?)",
               (file_id, draft_id, name, len(content), now + UPLOAD_LIFETIME, content))


def promote_attachments(db, draft_id, ids, timestamp):
    selection = "FROM files_store.agent_message_uploads WHERE draft_id=? AND id IN (SELECT value FROM json_each(?))"
    params = (draft_id, json.dumps(ids))
    count, size = db.execute("SELECT count(*), coalesce(sum(size), 0) " + selection, params).fetchone()
    if count != len(ids):
        raise ApiError(409, "An attachment is missing or expired. Send again to re-upload it.")
    file_store.check_capacity(db, count, size, attached=True)
    db.execute("""INSERT INTO files_store.files (id, name, size, created_at, folder_id, tags, content)
                  SELECT id, name, size, ?, NULL, '[]', content """ + selection, (timestamp, *params))


def dispatch(handler):
    try:
        match = ROUTE.fullmatch(handler.path.partition("?")[0])
        if not match:
            raise ApiError(404, "Endpoint not found.")
        draft_id, file_id = match.groups()
        discard = handler.command == "DELETE" and file_id is not None
        if handler.command != "PUT" and not discard:
            raise ApiError(405, "Method not allowed.")
        upload = read_attachment(handler) if file_id and not discard else None
        message = read_message(handler) if not file_id else None
        database = handler.server.database
        with closing(sqlite3.connect(collections_store.database_for(database))) as db, db:
            db.execute("PRAGMA foreign_keys = ON")
            file_store.attach_for_atomic_write(db, database)
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM files_store.agent_message_uploads WHERE expires_at<=?", (int(time.time()),))
            existing = existing_message(db, draft_id)
            status = 200
            if discard:
                db.execute("DELETE FROM files_store.agent_message_uploads WHERE draft_id=? AND id=?", (draft_id, file_id))
                result = {"ok": True}
            elif upload is not None:
                if existing is not None:
                    if file_id not in existing.get("attachments", []):
                        raise ApiError(409, "This message has already been sent.")
                else:
                    stage_attachment(db, draft_id, file_id, upload, int(time.time()))
                result = {"id": file_id}
            elif existing is not None:
                if any(existing.get(key) != message[key] for key in MESSAGE_FIELDS):
                    raise ApiError(409, "This message has already been sent with different contents.")
                result = existing
            else:
                timestamp = utc_string(datetime.now(timezone.utc))
                if message["attachments"]:
                    promote_attachments(db, draft_id, message["attachments"], timestamp)
                db.execute("DELETE FROM files_store.agent_message_uploads WHERE draft_id=?", (draft_id,))
                result = collections_store.create_record(db, COLLECTION, dict(message, status="pending", result=""),
                                                         timestamp, item_id=draft_id)
                status = 201
        json_response(handler, status, result)
    except ApiError as error:
        json_response(handler, error.status, {"error": str(error)})
    except (ValueError, OverflowError, RecursionError):
        json_response(handler, 400, {"error": "Invalid message, filename, or attachment."})
    except TimeoutError:
        json_response(handler, 408, {"error": "The upload timed out."})
    except sqlite3.Error as error:
        full = getattr(error, "sqlite_errorcode", None) == sqlite3.SQLITE_FULL
        json_response(handler, 507 if full else 503, {
            "error": "The disk is full." if full else "Agent Messages storage is temporarily unavailable."
        })
