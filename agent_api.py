"""JSON endpoints for an agent, backed by the same records as the portal."""
import hmac
import json
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs
from uuid import uuid4


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def json_response(handler, status, body):
    handler.respond(status, json.dumps(body).encode())


def request_body(handler, required, optional=()):
    if handler.headers.get_content_type() != "application/json":
        raise ApiError(415, "Send a JSON request body.")
    try:
        length = int(handler.headers.get("Content-Length", "0"))
    except ValueError:
        raise ApiError(400, "Invalid Content-Length.") from None
    if not 0 < length <= 1024 * 1024:
        raise ApiError(413, "A JSON body of up to 1 MiB is required.")
    body = json.loads(handler.rfile.read(length))
    if not isinstance(body, dict) or not set(required) <= body.keys() <= set(required) | set(optional):
        raise ApiError(400, "Missing or unrecognized fields.")
    return body


def read_date(value):
    if (not isinstance(value, str)
            or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})", value)):
        raise ApiError(400, "Use an ISO 8601 timestamp with a time zone.")
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)


def utc_string(date):
    return date.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def optional_utc(value):
    return utc_string(read_date(value)) if value else None


def folder_result(item):
    return {"id": item["id"], "name": item["title"], "parentId": item["parent"]}


def note_result(item, full=False):
    result = {
        "id": item["id"], "title": item["title"], "folderId": item["parent"],
        "updatedAt": optional_utc(item.get("editedAt"))
    }
    if "protection" in item:
        result["protected"] = True
    if full:
        result.update(body=item["text"], createdAt=optional_utc(item.get("createdAt")))
    return result


def reminder_records(items):
    for item in items:
        if item["kind"] == "reminder":
            yield items, item, "title"
        elif item["kind"] == "note":
            for reminder in item["reminders"]:
                yield item["reminders"], reminder, "label"


def reminders_changed(previous, items):
    def reminders(notebook):
        return [reminder for _, reminder, _ in reminder_records(notebook)]
    return reminders(previous) != reminders(items)


REPEAT_UNITS = {"minutes", "hours", "days", "weeks"}


def check_repeat(value):
    if value is None:
        return
    if (not isinstance(value, dict) or set(value) != {"every", "unit"}
            or type(value["every"]) is not int or not 1 <= value["every"] <= 999
            or not isinstance(value["unit"], str) or value["unit"] not in REPEAT_UNITS):
        raise ApiError(400, "Repeat needs an interval from 1 to 999 and a unit of minutes, hours, days, or weeks.")


def repeat_interval(item):
    repeat = item.get("repeat")
    return timedelta(**{repeat["unit"]: repeat["every"]}) if repeat else None


def due_occurrence(item, now):
    """Most recent scheduled occurrence, for delivery while a series is open."""
    interval = repeat_interval(item)
    if not interval:
        return item["due"]
    due = read_date(item["due"])
    return utc_string(due + ((now - due) // interval) * interval)


def complete_occurrence(item, expected, now=None):
    if item["due"] != expected:
        raise ApiError(409, "This occurrence has changed. Reload the reminder before completing it.")
    interval = repeat_interval(item)
    if not interval:
        item["done"] = True
        return
    due = read_date(item["due"])
    now = now or datetime.now(timezone.utc)
    item["due"] = utc_string(due + max(1, (now - due) // interval + 1) * interval)
    item["done"] = False


def reminder_result(item, title_key):
    return {
        "id": item["id"], "title": item[title_key], "dueAt": item["due"],
        "notes": item.get("notes", ""), "done": item["done"],
        "createdAt": optional_utc(item.get("createdAt")), "repeat": item.get("repeat")
    }


def list_reminders(items, query):
    filters = parse_qs(query, keep_blank_values=True, max_num_fields=16)
    done = filters.get("done", [None])[0]
    if done not in (None, "true", "false"):
        raise ApiError(400, "done must be true or false.")
    before = read_date(filters["due_before"][0]) if "due_before" in filters else None
    results = [
        reminder_result(item, title_key)
        for _, item, title_key in reminder_records(items)
        if (done is None or item["done"] == (done == "true"))
        and (before is None or read_date(item["due"]) < before)
    ]
    return sorted(results, key=lambda item: item["dueAt"])


def route(path):
    if path == "/api/health":
        return "health", None, ("GET",)
    if path == "/api/notebook":
        return "tree", None, ("GET",)
    if path == "/api/notebook/folders":
        return "folders", None, ("POST",)
    if path == "/api/notebook/notes":
        return "notes", None, ("POST",)
    if path == "/api/reminders":
        return "reminders", None, ("GET", "POST")
    completion = re.fullmatch(r"/api/reminders/([0-9a-f-]{36})/complete", path)
    if completion:
        return "completion", completion[1], ("POST",)
    for base, resource, methods in (
        ("/api/notebook/notes/", "note", ("GET", "PUT", "DELETE")),
        ("/api/reminders/", "reminder", ("GET", "PUT", "DELETE")),
    ):
        if path.startswith(base) and re.fullmatch(r"[0-9a-f-]{36}", path[len(base):]):
            return resource, path[len(base):], methods
    raise ApiError(404, "Endpoint not found.")


def note_fields(item, body):
    for source, dest in (("title", "title"), ("folderId", "parent"), ("body", "text")):
        if source in body:
            item[dest] = body[source]


def reminder_fields(item, title_key, body):
    if "dueAt" in body:
        item["due"] = utc_string(read_date(body["dueAt"]))
    if "title" in body:
        item[title_key] = body["title"]
    if "repeat" in body:
        check_repeat(body["repeat"])
        item["repeat"] = body["repeat"]
        if item["repeat"]:
            item["done"] = False
    for key in ("notes", "done"):
        if key in body:
            item[key] = body[key]


def prepare_write(handler, resource, method):
    if method == "DELETE":
        return {}
    if resource == "folders":
        return request_body(handler, ("name", "parentId"))
    if resource == "notes":
        return request_body(handler, ("title", "folderId", "body"))
    if resource == "note":
        return request_body(handler, (), ("title", "folderId", "body"))
    if resource == "reminders":
        return request_body(handler, ("title", "dueAt"), ("notes", "repeat"))
    if resource == "completion":
        return request_body(handler, ("dueAt",))
    return request_body(handler, (), ("title", "dueAt", "notes", "done", "repeat"))


def apply_write(items, resource, item_id, method, body):
    if resource == "folders":
        item = {"id": str(uuid4()), "kind": "folder", "title": body["name"], "parent": body["parentId"]}
        items.append(item)
        return lambda: folder_result(item)
    if resource == "notes":
        item = {"id": str(uuid4()), "kind": "note", "reminders": []}
        note_fields(item, body)
        items.append(item)
        return lambda: note_result(item, full=True)
    if resource == "note":
        item = find_note(items, item_id)
        if method == "DELETE":
            items.remove(item)
            return lambda: {"ok": True}
        note_fields(item, body)
        return lambda: note_result(item, full=True)
    if resource == "reminders":
        item = {"id": str(uuid4()), "kind": "reminder", "parent": None, "done": False}
        reminder_fields(item, "title", body)
        items.append(item)
        return lambda: reminder_result(item, "title")
    for collection, item, title_key in reminder_records(items):
        if item["id"] == item_id:
            if method == "DELETE":
                collection.remove(item)
                return lambda: {"ok": True}
            if resource == "completion":
                complete_occurrence(item, utc_string(read_date(body["dueAt"])))
            else:
                reminder_fields(item, title_key, body)
            return lambda: reminder_result(item, title_key)
    raise ApiError(404, "Reminder not found.")


def find_note(items, item_id):
    for item in items:
        if item["id"] == item_id and item["kind"] == "note":
            if "protection" in item:
                raise ApiError(423, "Unlock this protected note in the browser.")
            return item
    raise ApiError(404, "Note not found.")


def authorize(handler):
    configured = handler.server.api_key
    supplied = handler.headers.get_all("X-API-Key") or []
    if not configured:
        json_response(handler, 503, {"error": "API access is not configured."})
        return False
    if len(supplied) != 1 or not hmac.compare_digest(configured, supplied[0].encode()):
        json_response(handler, 401, {"error": "A valid X-API-Key is required."})
        return False
    return True


def dispatch(handler, load_items, save_items, *, internal_completion=False, on_reminder_change=None):
    if not internal_completion and not authorize(handler):
        return
    path, _, query = handler.path.partition("?")
    if internal_completion:
        path = path.replace("/internal/reminders/", "/api/reminders/", 1)
    method = handler.command
    try:
        resource, item_id, methods = route(path)
        if method not in methods and not (method == "HEAD" and "GET" in methods):
            raise ApiError(405, "Method not allowed.")
        if resource == "health":
            json_response(handler, 200, {"ok": True})
            return
        with closing(sqlite3.connect(handler.server.database)) as db, db:
            if method in ("GET", "HEAD"):
                _, items = load_items(db)
                if resource == "tree":
                    result = [folder_result(item) if item["kind"] == "folder" else note_result(item)
                              for item in items if item["kind"] in ("folder", "note")]
                elif resource == "note":
                    result = note_result(find_note(items, item_id), full=True)
                elif resource == "reminder":
                    result = next((reminder_result(item, key) for _, item, key in reminder_records(items)
                                   if item["id"] == item_id), None)
                    if result is None:
                        raise ApiError(404, "Reminder not found.")
                else:
                    result = list_reminders(items, query)
            else:
                body = prepare_write(handler, resource, method)
                db.execute("BEGIN IMMEDIATE")
                revision, items = load_items(db)
                previous = json.loads(json.dumps(items))
                get_result = apply_write(items, resource, item_id, method, body)
                save_items(db, revision, items, previous)
                result = get_result()
        if method not in ("GET", "HEAD") and on_reminder_change and reminders_changed(previous, items):
            on_reminder_change()
        json_response(handler, 201 if method == "POST" and resource != "completion" else 200, result)
    except ApiError as error:
        json_response(handler, error.status, {"error": str(error)})
    except (ValueError, KeyError, OverflowError, RecursionError):
        json_response(handler, 400, {"error": "Invalid JSON, field value, or folder reference."})
    except sqlite3.Error:
        json_response(handler, 503, {"error": "Notebook storage is temporarily unavailable."})
