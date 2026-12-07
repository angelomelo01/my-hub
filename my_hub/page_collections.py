"""App-password-scoped access to the existing Collections and Files stores."""
import base64
import hmac
import re
import sqlite3
from contextlib import closing

from . import collections_store
from . import file_store
from . import agent_api
from . import password_store

ROUTE = re.compile(
    r"/internal/page-collections/([a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?)/"
    r"([a-z0-9-]{1,48})/records(?:/([0-9a-f-]{36}))?"
)
MAX_ENCODED_FILE = 4 * ((file_store.MAX_FILE_BYTES + 2) // 3)
MAX_BODY = MAX_ENCODED_FILE + collections_store.MAX_RECORD + 16384


def claim_collection(db, database, name, app_id):
    owner = db.execute("SELECT app_id FROM app_collection_owners WHERE name=?", (name,)).fetchone()
    if owner is not None:
        if owner[0] != app_id:
            raise agent_api.ApiError(404, "Collection not found.")
        return

    # Resolve unclaimed names by the most specific registered app prefix.
    # Once claimed, a name keeps its owner even if a longer app ID appears later.
    with closing(sqlite3.connect(password_store.database_for(database))) as auth:
        for (other,) in auth.execute("SELECT app_id FROM app_password"):
            if len(other) > len(app_id) and name.startswith(f"app-{other}-"):
                raise agent_api.ApiError(404, "Collection not found.")
    db.execute("INSERT INTO app_collection_owners VALUES (?, ?)", (name, app_id))


def extract_file(body):
    if "fileBase64" not in body:
        return None
    encoded = body.pop("fileBase64")
    filename = body.get("fileName")
    if not isinstance(encoded, str) or not isinstance(filename, str):
        raise agent_api.ApiError(400, "Send fileBase64 and fileName as strings.")
    if len(encoded) > MAX_ENCODED_FILE:
        raise agent_api.ApiError(413, "Files can be up to 25 MiB.")
    try:
        data = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise agent_api.ApiError(400, "Send fileBase64 as standard Base64.") from None
    return file_store.make_upload(filename, data)


def store_file(db, body, upload):
    folder = body.get("fileFolder")
    if isinstance(folder, str):
        row = db.execute("""
            SELECT id FROM files_store.folders WHERE name=?
            ORDER BY parent_id IS NOT NULL, id LIMIT 1
        """, (folder,)).fetchone()
        if row:
            upload = (*upload[:4], row[0], *upload[5:])
    result = file_store.save_file(db, upload, attached=True)
    body.update(fileId=result["id"], fileName=result["name"], fileSize=result["size"])


def dispatch(handler, on_change):
    token = getattr(handler.server, "page_gateway_token", "")
    supplied = handler.headers.get_all("X-Hub-Page-Gateway", [])
    if not token or len(supplied) != 1 or not hmac.compare_digest(token.encode(), supplied[0].encode()):
        agent_api.json_response(handler, 404, {"error": "Endpoint not found."})
        return
    path, _, query = handler.path.partition("?")
    try:
        match = ROUTE.fullmatch(path)
        if not match:
            raise agent_api.ApiError(404, "Endpoint not found.")
        app_id, local_name, item_id = match.groups()
        name = f"app-{app_id}-{local_name}"
        if len(name) > 48:
            raise agent_api.ApiError(400, "The mapped collection name must fit in 48 characters.")
        method = handler.command
        allowed = ("GET", "PUT", "PATCH", "DELETE") if item_id else ("GET", "POST")
        if method not in allowed:
            raise agent_api.ApiError(405, "Method not allowed.")
        body = upload = None
        if method in ("POST", "PUT", "PATCH"):
            body = collections_store.read_body(handler, limit=MAX_BODY)
            upload = extract_file(body)
            collections_store.encode(body)

        database = handler.server.database
        with closing(sqlite3.connect(collections_store.database_for(database))) as db, db:
            db.execute("PRAGMA foreign_keys = ON")
            if upload is not None:
                file_store.attach_for_atomic_write(db, database)
            db.execute("BEGIN IMMEDIATE")
            claim_collection(db, database, name, app_id)
            if upload is not None:
                store_file(db, body, upload)
            result = collections_store.operate(db, method, name, True, item_id, body, query)
        if method != "GET":
            on_change()
        agent_api.json_response(handler, 201 if method == "POST" else 200, result)
    except agent_api.ApiError as error:
        agent_api.json_response(handler, error.status, {"error": str(error)})
    except (ValueError, OverflowError, RecursionError):
        agent_api.json_response(handler, 400, {"error": "Invalid JSON or query value."})
    except sqlite3.Error:
        agent_api.json_response(handler, 503, {"error": "Page Collections are temporarily unavailable."})
