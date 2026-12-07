"""Private self-contained HTML pages published by the portal or an agent."""
import json
import re
import sqlite3
import unicodedata
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from .hub_icons import read_icon, respond_icon
from .hub_config import public_origin
from .agent_api import ApiError, json_response

SLUG = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?\Z")
MAX_HTML_BYTES = 1024 * 1024
MAX_REQUEST_BYTES = 8 * 1024 * 1024
UNCHANGED = object()


def database_for(notebook_path):
    return notebook_path.with_suffix(".pages.sqlite3")


def initialize(path):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS pages (
            slug TEXT PRIMARY KEY, title TEXT NOT NULL, html TEXT NOT NULL,
            size INTEGER NOT NULL, updated_at TEXT NOT NULL
        )""")

        db.execute("""CREATE TABLE IF NOT EXISTS page_favorites (
            position INTEGER PRIMARY KEY, owner TEXT NOT NULL, slug TEXT NOT NULL, UNIQUE(owner, slug)
        )""")
        columns = {row[1] for row in db.execute("PRAGMA table_info(pages)")}
        if "icon" not in columns:
            db.execute("ALTER TABLE pages ADD COLUMN icon BLOB")
        if "icon_type" not in columns:
            db.execute("ALTER TABLE pages ADD COLUMN icon_type TEXT")
        if "page_group" not in columns:
            db.execute("ALTER TABLE pages ADD COLUMN page_group TEXT")


def valid_slug(slug):
    return isinstance(slug, str) and bool(SLUG.fullmatch(slug))


def icon_url(slug, has_icon):
    return f"/pages/{slug}/icon" if has_icon else None


def result(row, content=False):
    slug, title, size, updated_at, has_icon, group, *html = row
    page = {"slug": slug, "title": title, "size": size, "updatedAt": updated_at,
            "iconUrl": icon_url(slug, has_icon), "group": group}
    if content:
        page["html"] = html[0]
    return page


def read_json(handler, limit=MAX_REQUEST_BYTES):
    if handler.headers.get_content_type() != "application/json":
        raise ApiError(415, "Send a JSON request body.")
    try:
        length = int(handler.headers.get("Content-Length", "0"))
    except ValueError:
        raise ApiError(400, "Invalid Content-Length.") from None
    if not 0 < length <= limit:
        raise ApiError(413, "Request body is too large or empty.")
    try:
        body = json.loads(handler.rfile.read(length))
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise ApiError(400, "Invalid JSON page body.") from None
    return body


def group_name(value):
    if value is None:
        return None
    if not isinstance(value, str) or len(value.strip()) > 80 or any(unicodedata.category(char) == "Cc" for char in value):
        raise ApiError(400, "Use a group name of up to 80 characters, or null for no group.")
    try:
        value.encode("utf-8")
    except UnicodeError:
        raise ApiError(400, "Use valid Unicode for the group name.") from None
    return value.strip() or None


def canonical_group(db, name):
    if name:
        for (existing,) in db.execute("SELECT DISTINCT page_group FROM pages WHERE page_group IS NOT NULL ORDER BY page_group"):
            if existing.casefold() == name.casefold():
                return existing
    return name


def read_body(handler):
    body = read_json(handler)
    if not isinstance(body, dict) or not {"title", "html"} <= body.keys() or body.keys() - {"title", "html", "group"}:
        raise ApiError(400, "Send title and html fields, and optionally group.")
    title, html = body["title"], body["html"]
    if not isinstance(title, str) or not title.strip() or len(title.strip()) > 160:
        raise ApiError(400, "Use a title of 1 to 160 characters.")
    if not isinstance(html, str):
        raise ApiError(400, "HTML must be a string.")
    try:
        size = len(html.encode("utf-8"))
        title.encode("utf-8")
    except UnicodeError:
        raise ApiError(400, "The title and HTML must be valid Unicode.") from None
    if size > MAX_HTML_BYTES:
        raise ApiError(413, "The HTML page must be no larger than 1 MiB.")
    return title.strip(), html, size, group_name(body["group"]) if "group" in body else UNCHANGED


def change_icon(handler, slug):
    if handler.command == "POST":
        data, content_type = read_icon(handler)
    elif handler.command == "DELETE":
        data = content_type = None
    else:
        raise ApiError(405, "Method not allowed.")
    with closing(sqlite3.connect(handler.server.pages_database)) as db, db:
        if not db.execute("UPDATE pages SET icon=?, icon_type=? WHERE slug=?",
                          (data, content_type, slug)).rowcount:
            raise ApiError(404, "Page not found.")
    json_response(handler, 200, {"iconUrl": icon_url(slug, content_type)} if data else {"ok": True})


def read_published_icon(handler, slug):
    try:
        with closing(sqlite3.connect(handler.server.pages_database)) as db:
            row = db.execute("SELECT icon, icon_type FROM pages WHERE slug=?", (slug,)).fetchone()
    except sqlite3.Error:
        handler.respond(503)
        return
    respond_icon(handler, row)


def dispatch(handler, prefix):
    path = handler.path.partition("?")[0]
    method = handler.command
    slug = None if path == prefix else path.removeprefix(prefix + "/")
    if prefix == "/internal/pages" and slug and slug.endswith("/favorite"):
        slug = slug.removesuffix("/favorite")
        if method not in ("PUT", "DELETE"):
            raise ApiError(405, "Method not allowed.")
        with closing(sqlite3.connect(handler.server.pages_database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM pages WHERE slug=?", (slug,)).fetchone():
                raise ApiError(404, "Page not found.")
            if method == "PUT":
                db.execute("INSERT OR IGNORE INTO page_favorites(owner,slug) VALUES ('my-hub',?)", (slug,))
                if db.execute("SELECT count(*) FROM page_favorites WHERE owner='my-hub'").fetchone()[0] > 6:
                    raise ApiError(409, "Remove a favorite first. You can keep six.")
            else:
                db.execute("DELETE FROM page_favorites WHERE owner='my-hub' AND slug=?", (slug,))
        json_response(handler, 200, {"ok": True})
        return
    if slug and slug.endswith("/group"):
        page_slug = slug.removesuffix("/group")
        if not valid_slug(page_slug):
            raise ApiError(404, "Page endpoint not found.")
        if method != "PUT":
            raise ApiError(405, "Method not allowed.")
        body = read_json(handler, 4096)
        if not isinstance(body, dict) or set(body) != {"group"}:
            raise ApiError(400, "Send a group field.")
        name = group_name(body["group"])
        with closing(sqlite3.connect(handler.server.pages_database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            name = canonical_group(db, name)
            if not db.execute("UPDATE pages SET page_group=? WHERE slug=?", (name, page_slug)).rowcount:
                raise ApiError(404, "Page not found.")
        json_response(handler, 200, {"group": name})
        return
    if slug and slug.endswith("/icon"):
        page_slug = slug.removesuffix("/icon")
        if not valid_slug(page_slug):
            raise ApiError(404, "Page endpoint not found.")
        change_icon(handler, page_slug)
        return
    if slug is not None and not valid_slug(slug):
        json_response(handler, 404, {"error": "Page endpoint not found."})
        return
    if slug is None:
        if method not in ("GET", "HEAD"):
            raise ApiError(405, "Method not allowed.")
        with closing(sqlite3.connect(handler.server.pages_database)) as db:
            pages = [result(row) for row in db.execute(
                "SELECT slug, title, size, updated_at, icon_type IS NOT NULL, page_group FROM pages ORDER BY title COLLATE NOCASE, slug"
            )]
            if prefix == "/internal/pages":
                favorites = dict(db.execute("SELECT slug,position FROM page_favorites WHERE owner='my-hub'"))
                for page in pages:
                    page["favoriteOrder"] = favorites.get(page["slug"])
        json_response(handler, 200, pages)
        return

    if method in ("GET", "HEAD"):
        with closing(sqlite3.connect(handler.server.pages_database)) as db:
            row = db.execute("SELECT slug, title, size, updated_at, icon_type IS NOT NULL, page_group, html FROM pages WHERE slug=?", (slug,)).fetchone()
        if row is None:
            raise ApiError(404, "Page not found.")
        json_response(handler, 200, result(row, content=True))
        return

    if method == "DELETE":
        with closing(sqlite3.connect(handler.server.pages_database)) as db, db:
            db.execute("DELETE FROM page_favorites WHERE slug=?", (slug,))
            if not db.execute("DELETE FROM pages WHERE slug=?", (slug,)).rowcount:
                raise ApiError(404, "Page not found.")
        json_response(handler, 200, {"ok": True})
        return

    if method != "PUT":
        raise ApiError(405, "Method not allowed.")
    title, html, size, group = read_body(handler)
    updated_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    with closing(sqlite3.connect(handler.server.pages_database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""INSERT INTO pages (slug, title, html, size, updated_at) VALUES (?, ?, ?, ?, ?)
                      ON CONFLICT(slug) DO UPDATE SET title=excluded.title, html=excluded.html,
                          size=excluded.size, updated_at=excluded.updated_at""",
                   (slug, title, html, size, updated_at))
        if group is not UNCHANGED:
            db.execute("UPDATE pages SET page_group=? WHERE slug=?", (canonical_group(db, group), slug))
        row = db.execute("SELECT slug, title, size, updated_at, icon_type IS NOT NULL, page_group FROM pages WHERE slug=?",
                         (slug,)).fetchone()
    json_response(handler, 200, result(row))


def dispatch_safe(handler, prefix):
    try:
        dispatch(handler, prefix)
    except ApiError as error:
        json_response(handler, error.status, {"error": str(error)})
    except (sqlite3.Error, OSError):
        json_response(handler, 503, {"error": "Page storage is temporarily unavailable."})


def read_published(handler, slug):
    if not valid_slug(slug):
        handler.respond(404)
        return
    try:
        with closing(sqlite3.connect(handler.server.pages_database)) as db:
            row = db.execute("SELECT html FROM pages WHERE slug=?", (slug,)).fetchone()
    except sqlite3.Error:
        handler.respond(503)
        return
    if row is None:
        handler.respond(404)
        return
    body = row[0].encode("utf-8")
    handler.respond(200, body, "text/html; charset=utf-8", (
        ("Content-Security-Policy", f"frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-modals allow-popups; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; connect-src {public_origin()}; media-src data: blob:; font-src data:; object-src 'none'; base-uri 'none'; form-action 'none'"),
        ("Referrer-Policy", "strict-origin-when-cross-origin"),
    ), frame_options="SAMEORIGIN")
