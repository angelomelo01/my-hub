"""Loopback application server for My Hub."""
import argparse
import base64
import hmac
import hashlib
import json
import mimetypes
import heapq
import os
import re
import secrets
import time
import unicodedata
import sys
from html import escape
from http.cookies import CookieError, SimpleCookie
from threading import Lock
from urllib.parse import parse_qs, urlencode
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime, timezone
import sqlite3
from uuid import uuid4

from . import collections_store
from . import file_store
from . import file_protection
from . import hub_search
from . import link_store
from . import page_store
from . import page_collections
from . import agent_api
from . import agent_messages
from . import password_store
from . import shortcuts
from . import shortcut_scheduler
from . import hub_config
from . import reminder_push
from . import screensaver_feed
from . import todo_store

REPOSITORY = Path(__file__).resolve().parent.parent
ROOT = REPOSITORY / "web"
PAGES = {"/" + page.name: page for page in ROOT.glob("*.html")}
PAGES["/"] = ROOT / "index.html"
API_DOCS = REPOSITORY / "api-docs.md"
ASSETS = {
    "/hub-ui.css": "hub-ui.css",
    "/feedback.js": "feedback.js",
    "/agent-messages.js": "agent-messages.js",
    "/workspace.js": "workspace.js",
    "/markdown-renderer.js": "markdown-renderer.js",
    "/notebook.js": "notebook.js",
    "/reminders.js": "reminders.js",
    "/files.js": "files.js",
    "/todos.js": "todos.js",
    "/links.js": "links.js",
    "/pages.js": "pages.js",
    "/collections.js": "collections.js",
}
PAGES.pop("/sign-in.html", None)
NOTEBOOK_EXPORT = "/markdown-export.html?notebook=1"
PAGES.pop("/markdown-export.html", None)
PWA_ASSETS = {
    "/pwa/shortcut.png": ("pwa/shortcut.png", "image/png"),
    "/sw.js": ("pwa/sw.js", "text/javascript; charset=utf-8"),
    "/pwa/offline.html": ("pwa/offline.html", "text/html; charset=utf-8"),
    **{f"/pwa/{icon}": (f"pwa/{icon}", "image/png")
       for icon in ("apple-touch-icon.png", "icon-192.png", "icon-512.png")},
}
PWA_HEAD = (
    b'<link rel="manifest" href="/app.webmanifest" crossorigin="use-credentials">\n'
    b'<link rel="apple-touch-icon" href="/pwa/apple-touch-icon.png">\n'
    b'<meta name="theme-color" content="#15232b">\n'
)


RUN_PAGE = re.compile(r"/shortcuts/run/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})")


def home_updates(db, files):
    def timestamp(record):
        try:
            return agent_api.read_date(record.get("at"))
        except (ValueError, agent_api.ApiError, OverflowError):
            return agent_api.read_date(record["createdAt"])

    notes = []
    files.execute("BEGIN")
    file_access = file_protection.Access(files)
    for record in heapq.nlargest(5, screensaver_feed.records(db, "home-updates"), key=timestamp):
        content = []
        html = record.get("html")
        if isinstance(html, str):
            policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
            snippet = f'<meta http-equiv="Content-Security-Policy" content="{policy}">' + html
            content.append(f'<iframe sandbox title="Hub note" srcdoc="{escape(snippet)}"></iframe>')
        elif isinstance(record.get("text"), str):
            content.append(f'<p>{escape(record["text"])}</p>')
        file_id = record.get("fileId")
        if isinstance(file_id, str) and file_store.OBJECT_ID.fullmatch(file_id):
            row = files.execute("SELECT name,folder_id FROM files WHERE id=?", (file_id,)).fetchone()
            if row and not file_access.protected(row[1]):
                mime = mimetypes.guess_type(row[0])[0] or ""
                tag = {"audio": "audio", "video": "video", "image": "img"}.get(mime.partition("/")[0])
                if tag:
                    attrs = {"img": f'alt="{escape(row[0])}"', "audio": "controls", "video": "controls playsinline"}[tag]
                    content.append(f'<{tag} {attrs} data-note-file="{file_id}" data-type="{escape(mime)}">' +
                                   (f'</{tag}>' if tag != "img" else ""))
        stamp = timestamp(record).astimezone().strftime("%b %d, %I:%M %p")
        notes.append(f'<article><small>{stamp}</small>{"".join(content)}</article>')
    return '<section class="home-updates"><h2>Hub Notes</h2>' + "".join(notes) + "</section>" if notes else ""


def app_page(body, *, hub_name=hub_config.DEFAULT_NAME, feedback=True, pwa=True):
    body = body.replace(b'<html lang="en">', f'<html lang="en" data-hub-name="{escape(hub_name)}">'.encode(), 1)
    head = PWA_HEAD if pwa else b""
    if feedback:
        head += b'<script defer src="/feedback.js"></script>'
        head += b'<script defer src="/agent-messages.js"></script>'
    for filename in ASSETS.values():
        source = f'src="{filename}"'.encode()
        if source in body:
            version = hashlib.sha256((ROOT / filename).read_bytes()).hexdigest()[:16]
            body = body.replace(source, f'src="{filename}?v={version}"'.encode())
    return body.replace(b"</head>", head + b"</head>", 1)

MAX_BODY = 1024 * 1024
SESSION_AGE = 12 * 60 * 60
SESSION_COOKIE = "my-hub_session"


def return_page(target):
    if ((target.partition("?")[0] in PAGES
         or target == NOTEBOOK_EXPORT
         or RUN_PAGE.fullmatch(target)
         or re.fullmatch(r"/pages/[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?/", target))
            and not any(ord(char) < 32 or ord(char) > 126 or char == "\\" for char in target)):
        return target
    return "/"


def validate_reminder(due, done):
    if (type(done) is not bool or not isinstance(due, str) or len(due) != 24
            or not due.endswith("Z")
            or datetime.fromisoformat(due[:-1]).isoformat(timespec="milliseconds") + "Z" != due):
        raise ValueError


def validate_protection(item):
    envelope = item["protection"]
    if (not isinstance(envelope, dict) or set(envelope) != {"version", "salt", "iv", "ciphertext"}
            or type(envelope["version"]) is not int or envelope["version"] != 1
            or item["title"] != "Protected note" or item["text"] != ""):
        raise ValueError
    values = {}
    for key in ("salt", "iv", "ciphertext"):
        value = envelope[key]
        if not isinstance(value, str):
            raise ValueError
        values[key] = base64.b64decode(value, validate=True)
    if len(values["salt"]) != 16 or len(values["iv"]) != 12 or len(values["ciphertext"]) <= 16:
        raise ValueError


def validate_notebook(items):
    if not isinstance(items, list) or len(items) > 2000:
        raise ValueError
    by_id = {}
    for item in items:
        item_id, parent, kind, title = (item[key] for key in ("id", "parent", "kind", "title"))
        if (not isinstance(item_id, str) or len(item_id) != 36
                or any(char not in "0123456789abcdef-" for char in item_id)
                or item_id in by_id or (parent is not None and not isinstance(parent, str))
                or kind not in ("folder", "note", "reminder")
                or not isinstance(title, str) or not title.strip() or len(title) > 160):
            raise ValueError
        title.encode("utf-8")
        if kind != "note" and "protection" in item:
            raise ValueError
        if kind == "note":
            if not isinstance(item["text"], str) or not isinstance(item["reminders"], list):
                raise ValueError
            item["text"].encode("utf-8")
            if "protection" in item:
                validate_protection(item)
            for reminder in item["reminders"]:
                label = reminder["label"]
                if not isinstance(label, str) or not label.strip() or len(label) > 160:
                    raise ValueError
                label.encode("utf-8")
                validate_reminder(reminder["due"], reminder["done"])
        elif kind == "reminder":
            if parent is not None or "text" in item or "reminders" in item:
                raise ValueError
            validate_reminder(item["due"], item["done"])
        elif "text" in item or "reminders" in item:
            raise ValueError
        by_id[item_id] = item

    for item in items:
        parent = item["parent"]
        seen = {item["id"]}
        while parent is not None:
            if parent in seen or len(seen) >= 32 or by_id[parent]["kind"] != "folder":
                raise ValueError
            seen.add(parent)
            parent = by_id[parent]["parent"]


def stamp_notes(items, previous):
    old_notes = {item["id"]: item for item in previous if item["kind"] == "note"}
    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
    timestamps = {}
    for item in items:
        if item["kind"] != "note":
            continue
        old = old_notes.get(item["id"])
        if old is None:
            dates = {"createdAt": now, "editedAt": now}
        else:
            dates = {key: old[key] for key in ("createdAt", "editedAt") if key in old}
            if any(item.get(key) != old.get(key) for key in ("title", "parent", "text", "protection")):
                dates["editedAt"] = now
        for key in ("createdAt", "editedAt"):
            item.pop(key, None)
        item.update(dates)
        timestamps[item["id"]] = dates
    return timestamps


def pending_reminders(items, include_upcoming=False):
    now = datetime.now(timezone.utc).replace(tzinfo=None).isoformat(timespec="milliseconds") + "Z"
    reminders = []
    for item in items:
        if item["kind"] == "reminder":
            candidates = ({"label": item["title"], "due": item["due"], "done": item["done"]},)
            title = None
        elif item["kind"] == "note":
            candidates = item["reminders"]
            title = item["title"]
        else:
            continue
        reminders.extend(
            {"id": item["id"], "title": title, "label": entry["label"], "due": entry["due"]}
            for entry in candidates if not entry["done"] and (include_upcoming or entry["due"] <= now)
        )
    return sorted(reminders, key=lambda entry: entry["due"])


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def respond(self, status, body=b"", content_type="application/json", headers=(), *, frame_options="DENY"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", frame_options)
        self.send_header("Referrer-Policy", "no-referrer")
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def session_token(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", ""))
            return cookie[SESSION_COOKIE].value if SESSION_COOKIE in cookie else ""
        except CookieError:
            return ""

    def signed_in(self):
        token = self.session_token()
        with self.server.session_lock:
            return self.server.sessions.get(token, 0) > time.monotonic()

    def redirect(self, target, headers=()):
        self.respond(303, headers=(("Location", target), *headers))

    def session_cookie(self, token, age):
        scheme = self.headers.get("X-Forwarded-Proto", "").lower()
        host = self.headers.get("Host", "").partition(":")[0]
        secure = "" if host in ("127.0.0.1", "localhost") and not scheme else "; Secure"
        return ("Set-Cookie", f"{SESSION_COOKIE}={token}; Path=/; Max-Age={age}; HttpOnly; SameSite=Lax{secure}")

    def hub_name(self):
        return getattr(self.server, "hub_name", hub_config.DEFAULT_NAME)

    def show_login(self, target, failed=False):
        template = (ROOT / "sign-in.html").read_text(encoding="utf-8")
        name = self.hub_name()
        body = template.replace("{{access_css}}", (ROOT / "templates/access.css").read_text(encoding="utf-8")).replace("{{error}}", "" if failed else "hidden")
        body = body.replace("{{next}}", escape(target, quote=True)).replace("{{hub_name}}", escape(name)).encode()
        self.respond(401 if failed else 200, app_page(body, hub_name=name, feedback=False), "text/html; charset=utf-8")

    def create_session_locked(self):
        token = secrets.token_urlsafe(32)
        now = time.monotonic()
        sessions = self.server.sessions
        for old in [key for key, expires in sessions.items() if expires <= now]:
            del sessions[old]
            self.server.folder_unlocks.pop(old, None)
        sessions.pop(self.session_token(), None)
        self.server.folder_unlocks.pop(self.session_token(), None)
        sessions[token] = now + SESSION_AGE
        return token

    def settings_csrf(self, token):
        return hmac.new(self.server.settings_key, token.encode(), "sha256").hexdigest()

    def show_settings(self, message="", status=200):
        template = PAGES["/settings.html"].read_text(encoding="utf-8")
        html = template.replace("{{csrf}}", self.settings_csrf(self.session_token()))
        html = html.replace("{{message}}", escape(message))
        html = html.replace("{{notice_hidden}}", "" if message else "hidden")
        html = html.replace("{{notice_error}}", "error" if status >= 400 else "")
        name = self.hub_name()
        html = html.replace("{{hub_name}}", escape(name))
        self.respond(status, app_page(html.encode(), hub_name=name), "text/html; charset=utf-8")

    def change_hub_name(self):
        if not self.signed_in():
            self.redirect("/sign-in?next=%2Fsettings.html")
            return
        if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
            self.respond(403)
            return
        if self.headers.get_content_type() != "application/x-www-form-urlencoded":
            self.respond(415)
            return
        try:
            size = int(self.headers.get("Content-Length", ""))
            if not 0 < size <= 4096:
                self.respond(413)
                return
            body = self.rfile.read(size)
            if len(body) != size:
                raise ValueError
            fields = parse_qs(body.decode(), keep_blank_values=True, max_num_fields=2, errors="strict")
            csrf, name = (fields[key][0] for key in ("csrf", "name"))
        except (ValueError, KeyError):
            self.show_settings("Could not read the hub name form.", 400)
            return
        expected = self.settings_csrf(self.session_token())
        if not hmac.compare_digest(csrf.encode(), expected.encode()):
            self.show_settings("This form has expired. Please try again.", 403)
            return
        name = name.strip()
        if len(name) > 80 or any(unicodedata.category(char) == "Cc" for char in name):
            self.show_settings("Use a hub name of up to 80 characters without control characters.", 400)
            return
        name = name or hub_config.DEFAULT_NAME
        try:
            with self.server.hub_name_lock:
                with closing(sqlite3.connect(self.server.database)) as db, db:
                    db.execute("INSERT OR REPLACE INTO hub_settings VALUES ('name', ?)", (name,))
                self.server.hub_name = name
        except sqlite3.Error:
            self.show_settings("Could not save the hub name. Try again.", 503)
            return
        self.redirect("/settings.html?name=1")

    def change_password(self):
        if not self.signed_in():
            self.redirect("/sign-in?next=%2Fsettings.html")
            return
        if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
            self.respond(403)
            return
        if self.headers.get_content_type() != "application/x-www-form-urlencoded":
            self.respond(415)
            return
        try:
            size = int(self.headers.get("Content-Length", ""))
            if not 0 < size <= 16384:
                self.respond(413)
                return
            body = self.rfile.read(size)
            if len(body) != size:
                raise ValueError
            form = parse_qs(body.decode(), keep_blank_values=True, max_num_fields=5)
            csrf, current, new, confirmation = (form.get(key, [""])[0].encode()
                                                for key in ("csrf", "current", "new", "confirmation"))
        except ValueError:
            self.show_settings("Could not read the password change form.", 400)
            return

        token = self.session_token()
        if not hmac.compare_digest(csrf, self.settings_csrf(token).encode()):
            self.show_settings("This form has expired. Please try again.", 403)
            return
        if not new or new != confirmation:
            self.show_settings("Enter the same new password in both fields.", 400)
            return

        result = 401
        new_token = None
        with self.server.password_lock:
            if self.signed_in():
                if not self.server.credential.matches(current):
                    result = 400
                else:
                    updated = password_store.Credential.from_password(new)
                    with self.server.session_lock:
                        if self.server.sessions.get(token, 0) > time.monotonic():
                            try:
                                password_store.save(self.server.database, updated)
                            except sqlite3.Error:
                                result = 503
                            else:
                                self.server.credential = updated
                                self.server.sessions.clear()
                                self.server.folder_unlocks.clear()
                                new_token = self.create_session_locked()

        if new_token:
            self.redirect("/settings.html?changed=1", (self.session_cookie(new_token, SESSION_AGE),))
        elif result == 401:
            self.redirect("/sign-in?next=%2Fsettings.html")
        elif result == 400:
            self.show_settings("The current password is incorrect.", 400)
        else:
            self.show_settings("Could not save the new password. Your current password still works.", 503)

    def set_app_password(self):
        if not self.signed_in():
            self.redirect("/sign-in?next=%2Fsettings.html")
            return
        if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
            self.respond(403)
            return
        if self.headers.get_content_type() != "application/x-www-form-urlencoded":
            self.respond(415)
            return
        try:
            size = int(self.headers.get("Content-Length", ""))
            if not 0 < size <= 16384:
                self.respond(413)
                return
            form = parse_qs(self.rfile.read(size).decode(), keep_blank_values=True, max_num_fields=4)
            csrf, app_id, password = (form.get(key, [""])[0]
                                      for key in ("csrf", "appId", "password"))
        except (ValueError, UnicodeDecodeError):
            self.show_settings("Could not read the app password form.", 400)
            return
        token = self.session_token()
        if not hmac.compare_digest(csrf.encode(), self.settings_csrf(token).encode()):
            self.show_settings("This form has expired. Please try again.", 403)
            return
        if not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?", app_id) or not password:
            self.show_settings("Use a short lowercase app ID and enter a password.", 400)
            return
        try:
            password_store.save_app_password(self.server.database, app_id, password.encode())
        except (OSError, sqlite3.Error):
            self.show_settings("Could not save the app password.", 503)
            return
        self.redirect("/settings.html?app-password=1")

    def handle_files(self):
        path = self.path.partition("?")[0]
        for prefix in ("/api/files", "/internal/files"):
            if path != prefix and not path.startswith(prefix + "/"):
                continue
            if prefix == "/api/files":
                if not agent_api.authorize(self):
                    return True
            elif not self.signed_in():
                agent_api.json_response(self, 401, {"error": "Sign in to My Hub."})
                return True
            elif (self.command not in ("GET", "HEAD") and
                  self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                agent_api.json_response(self, 403, {"error": "Cross-site file changes are blocked."})
                return True
            file_store.dispatch(self, prefix)
            return True
        return False

    def handle_page_collections(self):
        if not self.path.startswith("/internal/page-collections/"):
            return False
        page_collections.dispatch(self, self.refresh_screensaver)
        return True

    def handle_collections(self):
        path = self.path.partition("?")[0]
        prefix = "/internal/collections"
        if path != prefix and not path.startswith(prefix + "/"):
            return False
        if self.signed_in():
            collections_store.dispatch(self, browser=True)
        else:
            agent_api.json_response(self, 401, {"error": "Sign in to My Hub."})
        return True

    def handle_agent_messages(self):
        path = self.path.partition("?")[0]
        if path != agent_messages.PREFIX and not path.startswith(agent_messages.PREFIX + "/"):
            return False
        if not self.signed_in():
            agent_api.json_response(self, 401, {"error": "Sign in to My Hub."})
        elif (self.headers.get("Sec-Fetch-Site") not in (None, "same-origin") or
              self.headers.get("Origin") == "null"):
            agent_api.json_response(self, 403, {"error": "Cross-site message requests are blocked."})
        else:
            agent_messages.dispatch(self)
        return True

    def handle_public_share(self):
        path = self.path.partition("?")[0]
        if not path.startswith("/s/"):
            return False
        match = re.fullmatch(r"/s/([^/]+)", path)
        if not match or self.command not in ("GET", "HEAD", "POST"):
            self.respond(404)
        elif self.command == "POST":
            file_store.submit_share_password(self, match.group(1))
        else:
            file_store.public_share(self, match.group(1))
        return True

    def handle_todos(self):
        path = self.path.partition("?")[0]
        for prefix in ("/api/todos", "/internal/todos"):
            if path != prefix and not path.startswith(prefix + "/"):
                continue
            if prefix == "/api/todos":
                if not agent_api.authorize(self):
                    return True
            elif not self.signed_in():
                agent_api.json_response(self, 401, {"error": "Sign in to My Hub."})
                return True
            elif (self.command not in ("GET", "HEAD") and
                  self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                agent_api.json_response(self, 403, {"error": "Cross-site task changes are blocked."})
                return True
            todo_store.dispatch(self, prefix, self.refresh_screensaver)
            return True
        return False

    def handle_links(self):
        path = self.path.partition("?")[0]
        for prefix in ("/api/links", "/internal/links"):
            if path != prefix and not path.startswith(prefix + "/"):
                continue
            if prefix == "/api/links":
                if not agent_api.authorize(self):
                    return True
            elif not self.signed_in():
                agent_api.json_response(self, 401, {"error": "Sign in to My Hub."})
                return True
            elif (self.command not in ("GET", "HEAD") and
                  self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                agent_api.json_response(self, 403, {"error": "Cross-site link changes are blocked."})
                return True
            link_store.dispatch(self, prefix)
            return True
        return False

    def handle_shortcuts(self):
        match = re.fullmatch(r"/(internal|api)/shortcuts(?:/([0-9a-f-]{36})(?:/(run|icon))?)?", self.path.partition("?")[0])
        if not match:
            return False
        scope, item_id, action = match.groups()
        if scope == "api" and not action:
            self.respond(404)
            return True
        if not self.signed_in():
            if scope == "internal" or (not self.headers.get("X-API-Key") and self.headers.get("Sec-Fetch-Site") == "same-origin"):
                agent_api.json_response(self, 401, {"error": "Sign in to My Hub."})
                return True
            if not agent_api.authorize(self):
                return True
        if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
            agent_api.json_response(self, 403, {"error": "Cross-site requests are blocked."})
        elif action == "run" and self.command != "POST":
            agent_api.json_response(self, 405, {"error": "Run a shortcut with POST."})
        else:
            trigger = "api" if scope == "api" and self.headers.get("X-API-Key") else "manual"
            shortcuts.dispatch(self, item_id, action, trigger)
        return True

    def handle_pages(self):
        path = self.path.partition("?")[0]
        for prefix in ("/api/pages", "/internal/pages"):
            if path != prefix and not path.startswith(prefix + "/"):
                continue
            if prefix == "/api/pages":
                if not agent_api.authorize(self):
                    return True
            elif not self.signed_in():
                agent_api.json_response(self, 401, {"error": "Sign in to My Hub."})
                return True
            elif (self.command not in ("GET", "HEAD")
                  and self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                agent_api.json_response(self, 403, {"error": "Cross-site page changes are blocked."})
                return True
            page_store.dispatch_safe(self, prefix)
            return True
        return False

    def handle_reminder_completion(self):
        path = self.path.partition("?")[0]
        if not (path.startswith("/internal/reminders/") and path.endswith("/complete")):
            return False
        if not self.signed_in():
            agent_api.json_response(self, 401, {"error": "Sign in to My Hub."})
        elif self.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
            agent_api.json_response(self, 403, {"error": "Cross-site reminder changes are blocked."})
        else:
            agent_api.dispatch(self, load_notebook, store_notebook, internal_completion=True,
                              on_reminder_change=self.refresh_screensaver)
        return True

    def handle_push(self):
        if self.path.partition("?")[0] not in ("/internal/push", "/internal/push/test"):
            return False
        if not self.signed_in():
            agent_api.json_response(self, 401, {"error": "Sign in to My Hub."})
        elif (self.command not in ("GET", "HEAD")
              and self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
            agent_api.json_response(self, 403, {"error": "Cross-site notification changes are blocked."})
        else:
            reminder_push.dispatch(self, getattr(self.server, "push", None))
        return True

    def do_POST(self):
        if (self.handle_public_share() or self.handle_agent_messages() or self.handle_page_collections() or self.handle_collections() or self.handle_files() or self.handle_push() or self.handle_todos() or self.handle_links() or self.handle_shortcuts() or self.handle_pages()
                or self.handle_reminder_completion()):
            return
        if self.is_agent_api():
            self.handle_agent_api()
            return
        if self.path == "/internal/settings/name":
            self.change_hub_name()
            return
        if self.path == "/internal/settings/password":
            self.change_password()
            return
        if self.path == "/internal/settings/app-password":
            self.set_app_password()
            return
        if self.path not in ("/sign-in", "/sign-out"):
            self.respond(404)
            return
        if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
            self.respond(403)
            return
        if self.path == "/sign-out":
            with self.server.session_lock:
                self.server.sessions.pop(self.session_token(), None)
                self.server.folder_unlocks.pop(self.session_token(), None)
            self.redirect("/sign-in", (self.session_cookie("", 0),))
            return
        if self.headers.get_content_type() != "application/x-www-form-urlencoded":
            self.respond(415)
            return
        try:
            size = int(self.headers.get("Content-Length", ""))
            if not 0 < size <= 16384:
                self.respond(413)
                return
            form = parse_qs(self.rfile.read(size).decode(), keep_blank_values=True, max_num_fields=3)
            username = form.get("username", [""])[0]
            password = form.get("password", [""])[0].encode()
            target = return_page(form.get("next", ["/"])[0])
        except ValueError:
            self.respond(400)
            return
        token = None
        with self.server.password_lock:
            if username == "my-hub" and self.server.credential.matches(password):
                with self.server.session_lock:
                    token = self.create_session_locked()
        if token:
            self.redirect(target, (self.session_cookie(token, SESSION_AGE),))
        else:
            self.show_login(target, failed=True)

    def do_GET(self):
        if (self.handle_public_share() or self.handle_agent_messages() or self.handle_page_collections() or self.handle_collections() or self.handle_files() or self.handle_push() or self.handle_todos()
                or self.handle_links() or self.handle_shortcuts() or self.handle_pages()):
            return
        if self.is_agent_api():
            self.handle_agent_api()
            return
        path, _, query = self.path.partition("?")
        if path == "/app.webmanifest":
            manifest = json.loads((ROOT / "pwa/app.webmanifest").read_bytes())
            name = self.hub_name()
            manifest.update(name=name, short_name=name)
            self.respond(200, json.dumps(manifest).encode(), "application/manifest+json")
            return
        if path in PWA_ASSETS:
            asset, mime = PWA_ASSETS[path]
            self.respond(200, (ROOT / asset).read_bytes(), mime)
            return
        if path == "/sign-in":
            try:
                values = parse_qs(query, max_num_fields=8)
            except ValueError:
                self.respond(400)
                return
            target = return_page(values.get("next", ["/"])[0])
            if self.signed_in():
                self.redirect(target)
            else:
                self.show_login(target)
            return
        published_match = re.fullmatch(r"/pages/([^/]+)/", path)
        shortcut_icon = re.fullmatch(r"/shortcuts/([0-9a-f-]{36})/icon", path)
        if shortcut_icon:
            if self.signed_in():
                shortcuts.published_icon(self, shortcut_icon[1])
            else:
                self.respond(401)
            return
        collection_icon = re.fullmatch(r"/collections/([a-z0-9-]{1,48})/icon", path)
        if collection_icon:
            if self.signed_in():
                collections_store.published_icon(self, collection_icon[1])
            else:
                self.respond(401)
            return
        icon_match = re.fullmatch(r"/pages/([^/]+)/icon", path)
        if icon_match:
            if not self.signed_in():
                self.respond(401)
            elif not page_store.valid_slug(icon_match.group(1)):
                self.respond(404)
            else:
                page_store.read_published_icon(self, icon_match.group(1))
            return
        if not self.signed_in():
            if path in PAGES or self.path == NOTEBOOK_EXPORT or published_match or RUN_PAGE.fullmatch(path):
                target = path if published_match else return_page(self.path)
                self.redirect("/sign-in?" + urlencode({"next": target}))
            else:
                self.respond(401, '{"error":"Sign in to My Hub."}'.encode())
            return
        elif published_match:
            slug = published_match.group(1)
            if "hub-frame=1" in query.split("&"):
                page_store.read_published(self, slug)
            else:
                with closing(sqlite3.connect(self.server.pages_database)) as db:
                    row = db.execute("SELECT title FROM pages WHERE slug=?", (slug,)).fetchone()
                if row is None:
                    self.respond(404)
                    return
                frame = self.path + ("&" if query else "?") + "hub-frame=1"
                template = (ROOT / "templates/custom-page.html").read_text(encoding="utf-8")
                html = template.replace("{{frame}}", escape(frame)).replace("{{title}}", escape(row[0]))
                # Hosted-page shells must not inherit Hub scripts, styles, or PWA metadata.
                self.respond(200, html.encode(), "text/html; charset=utf-8")
        elif run_match := RUN_PAGE.fullmatch(path):
            with closing(sqlite3.connect(collections_store.database_for(self.server.database))) as db:
                try:
                    record = collections_store.operate(db, "GET", "shortcuts", True, run_match[1], None, "")
                    icon = shortcuts.icon_url(run_match[1]) if shortcuts.has_icon(db, run_match[1]) else "/pwa/shortcut.png"
                except agent_api.ApiError as error:
                    self.respond(error.status, str(error).encode(), "text/plain")
                    return
            confirm = record.get("confirm") is not False or self.headers.get("Sec-Fetch-Site") in ("cross-site", "same-site")
            template = (ROOT / "templates/shortcut-run.html").read_text(encoding="utf-8")
            html = (template.replace("{{confirm}}", str(confirm).lower()).replace("{{icon}}", icon)
                    .replace("{{name}}", escape(str(record.get("name", "Shortcut")))))
            self.respond(200, app_page(html.encode(), hub_name=self.hub_name(), pwa=False), "text/html; charset=utf-8")
        elif path == "/internal/search":
            hub_search.respond(self, query, load_notebook)
        elif path == "/api-docs.html":
            template = PAGES[path].read_text(encoding="utf-8")
            self.respond(200, app_page(template.replace("{{markdown}}", escape(API_DOCS.read_text(encoding="utf-8"))).encode(), hub_name=self.hub_name()),
                         "text/html; charset=utf-8")
        elif path in ("/", "/index.html"):
            with closing(sqlite3.connect(collections_store.database_for(self.server.database))) as db:
                with closing(sqlite3.connect(file_store.database_for(self.server.database))) as files:
                    updates = home_updates(db, files)
            name = self.hub_name()
            template = PAGES[path].read_text(encoding="utf-8").replace("{{hub_name}}", escape(name))
            template = template.replace("<!--home-updates-->", updates)
            self.respond(200, app_page(template.encode(), hub_name=name), "text/html; charset=utf-8")
        elif path == "/settings.html":
            message = ("Password updated. Other portal sessions have been signed out." if query == "changed=1"
                       else "Hub name saved." if query == "name=1"
                       else "App password saved. Share it with the app owner through a secure channel." if query == "app-password=1"
                       else "")
            self.show_settings(message)
        elif path in ("/internal/notebook", "/internal/reminders"):
            with closing(sqlite3.connect(self.server.database)) as db:
                revision, data = db.execute("SELECT revision, data FROM notebook WHERE id = 1").fetchone()
            items = json.loads(data)
            result = ({"revision": revision, "items": items, "protectedNotes": True} if path == "/internal/notebook"
                      else {"reminders": pending_reminders(items, query == "upcoming=1")})
            self.respond(200, json.dumps(result).encode())
        elif path in ASSETS:
            mime = "text/css" if path.endswith(".css") else "text/javascript"
            self.respond(200, (ROOT / ASSETS[path]).read_bytes(), mime + "; charset=utf-8")
        elif self.path == NOTEBOOK_EXPORT:
            self.respond(200, app_page((ROOT / "markdown-export.html").read_bytes(), hub_name=self.hub_name()), "text/html; charset=utf-8",
                         headers=(("Content-Security-Policy", "frame-ancestors 'self'"),),
                         frame_options="SAMEORIGIN")
        elif path in PAGES:
            self.respond(200, app_page(PAGES[path].read_bytes(), hub_name=self.hub_name()), "text/html; charset=utf-8")
        else:
            self.respond(404)

    do_HEAD = do_GET

    def do_PUT(self):
        if (self.handle_agent_messages() or self.handle_page_collections() or self.handle_collections() or self.handle_files() or self.handle_push() or self.handle_todos()
                or self.handle_links() or self.handle_shortcuts() or self.handle_pages()):
            return
        if self.is_agent_api():
            self.handle_agent_api()
            return
        if not self.signed_in():
            self.respond(401, '{"error":"Sign in to My Hub."}'.encode())
            return
        if self.path != "/internal/notebook":
            self.respond(404)
            return
        if self.headers.get_content_type() != "application/json":
            self.respond(415)
            return
        if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
            self.respond(403)
            return
        try:
            size = int(self.headers.get("Content-Length", ""))
            if not 0 < size <= MAX_BODY:
                self.respond(413)
                return
            self.put_notebook(json.loads(self.rfile.read(size)))
        except agent_api.ApiError as error:
            self.respond(error.status, json.dumps({"error": str(error)}).encode())
            return
        except (ValueError, KeyError, TypeError):
            self.respond(400)
            return

    def is_agent_api(self):
        path = self.path.partition("?")[0]
        return path == "/api" or path.startswith("/api/")

    def handle_agent_api(self):
        if self.is_agent_api():
            path = self.path.partition("?")[0]
            if path == "/api/docs":
                if agent_api.authorize(self):
                    if self.command in ("GET", "HEAD"):
                        self.respond(200, API_DOCS.read_bytes(), "text/markdown; charset=utf-8")
                    else:
                        agent_api.json_response(self, 405, {"error": "Method not allowed."})
            elif path == "/api/collections" or path.startswith("/api/collections/"):
                feedback = path == "/api/collections/feedback/records" and self.command == "POST" and self.signed_in() and not self.headers.get("X-API-Key")
                if feedback and (self.headers.get("Sec-Fetch-Site") not in (None, "same-origin") or self.headers.get("Origin") == "null"):
                    agent_api.json_response(self, 403, {"error": "Cross-site feedback is blocked."})
                elif feedback or agent_api.authorize(self):
                    collections_store.dispatch(self, on_change=self.refresh_screensaver)
            else:
                agent_api.dispatch(self, load_notebook, store_notebook,
                                  on_reminder_change=self.refresh_screensaver)
        else:
            self.respond(404)

    def do_DELETE(self):
        if not (self.handle_agent_messages() or self.handle_page_collections() or self.handle_collections() or self.handle_files() or self.handle_push() or self.handle_todos()
                or self.handle_links() or self.handle_shortcuts() or self.handle_pages()):
            self.handle_agent_api()

    do_PATCH = do_OPTIONS = do_DELETE

    def send_error(self, code, message=None, explain=None):
        if getattr(self, "path", "") and self.is_agent_api():
            agent_api.json_response(self, code, {"error": message or self.responses[code][0]})
        else:
            super().send_error(code, message, explain)

    def refresh_screensaver(self):
        screensaver_feed.request_refresh(self.server)

    def put_notebook(self, notebook):
        revision, items = notebook["revision"], notebook["items"]
        if type(revision) is not int or not 0 <= revision < 2**63 - 1:
            raise ValueError
        with closing(sqlite3.connect(self.server.database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            stored_revision, previous = load_notebook(db)
            timestamps = None if stored_revision != revision else store_notebook(db, revision, items, previous)
        if timestamps is None:
            self.respond(409)
        else:
            if agent_api.reminders_changed(previous, items):
                self.refresh_screensaver()
            self.respond(200, json.dumps({"revision": revision + 1, "timestamps": timestamps}).encode())


def load_notebook(db):
    revision, data = db.execute("SELECT revision, data FROM notebook WHERE id = 1").fetchone()
    return revision, json.loads(data)


def store_notebook(db, revision, items, previous):
    validate_notebook(items)
    protected_ids = {item["id"] for item in previous if "protection" in item}
    if any(item["id"] in protected_ids and (item["kind"] != "note" or "protection" not in item)
           for item in items):
        raise ValueError
    timestamps = stamp_notes(items, previous)
    old_reminders = {item["id"]: item for _, item, _ in agent_api.reminder_records(previous)}
    reminder_ids = set()
    for _, item, _ in agent_api.reminder_records(items):
        if "id" not in item:
            item["id"] = str(uuid4())
        item_id = item["id"]
        if (not isinstance(item_id, str) or len(item_id) != 36
                or any(char not in "0123456789abcdef-" for char in item_id)
                or item_id in reminder_ids):
            raise ValueError
        reminder_ids.add(item_id)
        agent_api.check_repeat(item.get("repeat"))
        if item.get("repeat") and item["done"]:
            raise agent_api.ApiError(409, "Use the complete endpoint for a repeating reminder.")
        old = old_reminders.get(item_id)
        if old is None:
            item["createdAt"] = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        elif "createdAt" in old:
            item["createdAt"] = old["createdAt"]
        else:
            item.pop("createdAt", None)
        if "notes" in item:
            if not isinstance(item["notes"], str):
                raise ValueError
            item["notes"].encode("utf-8")
    data = json.dumps(items)
    if len(data) > MAX_BODY - 64:
        raise agent_api.ApiError(413, "Notebook storage exceeds 1 MiB.")
    db.execute(
        "UPDATE notebook SET revision = revision + 1, data = ? WHERE id = 1",
        (data,)
    )
    return timestamps


def initialize(database):
    database.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS hub_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execute("""CREATE TABLE IF NOT EXISTS notebook (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            revision INTEGER NOT NULL,
            data TEXT NOT NULL
        )""")
        db.execute("INSERT OR IGNORE INTO notebook VALUES (1, 0, '[]')")
        _, items = load_notebook(db)
        changed = False
        for _, reminder, _ in agent_api.reminder_records(items):
            if "id" not in reminder:
                reminder["id"] = str(uuid4())
                changed = True
        if changed:
            db.execute(
                "UPDATE notebook SET revision = revision + 1, data = ? WHERE id = 1",
                (json.dumps(items),)
            )



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--database", type=Path, default=Path.home() / ".local/share/my-hub/notes.sqlite3")
    args = parser.parse_args()
    if args.port and not os.environ.get("MY_HUB_PORT"):
        os.environ["MY_HUB_PORT"] = str(args.port)
    try:
        hub_config.public_origin()
    except ValueError as error:
        parser.error(str(error))
    bootstrap = os.environ.get("MY_HUB_PASSWORD", "").encode()
    os.umask(0o077)
    initialize(args.database)
    credential = password_store.load(args.database, bootstrap)
    if credential is None:
        parser.error("Set MY_HUB_PASSWORD before starting the server for the first time.")
    file_store.initialize(file_store.database_for(args.database))
    pages_database = page_store.database_for(args.database)
    page_store.initialize(pages_database)
    collections_store.initialize(collections_store.database_for(args.database))
    with closing(sqlite3.connect(collections_store.database_for(args.database))) as db, db:
        timestamp = agent_api.utc_string(datetime.now(timezone.utc))
        db.execute("INSERT OR IGNORE INTO collections VALUES (?, ?, ?)",
                   (agent_messages.COLLECTION, timestamp, timestamp))
    with closing(sqlite3.connect(args.database)) as db:
        saved_name = db.execute("SELECT value FROM hub_settings WHERE key='name'").fetchone()
    todo_store.initialize(args.database)
    link_store.initialize(args.database)
    push_packages = args.database.parent / "push-packages"
    if push_packages.is_dir():
        sys.path.insert(0, str(push_packages))
    try:
        push = reminder_push.configure(args.database, load_notebook)
    except (OSError, ValueError, sqlite3.Error) as error:
        print(f"My Hub push setup failed ({type(error).__name__}).", flush=True)
        push = None
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.push = push
        server.database = args.database
        server.pages_database = pages_database
        server.credential = credential
        server.password_lock = Lock()
        server.hub_name_lock = Lock()
        server.hub_name = saved_name[0] if saved_name else hub_config.DEFAULT_NAME
        server.settings_key = secrets.token_bytes(32)
        server.api_key = os.environ.get("MY_HUB_AGENT_KEY", "").encode()
        server.screensaver_feed = screensaver_feed.Feed(args.database, load_notebook)
        server.page_gateway_token = os.environ.get("MY_HUB_PAGE_GATEWAY_TOKEN", "")
        server.sessions = {}
        server.folder_unlocks = {}
        server.folder_failures = {}
        server.folder_password_lock = Lock()
        server.session_lock = Lock()
        print(f"My Hub listening at http://127.0.0.1:{server.server_port}", flush=True)
        if push:
            push.start()
        server.screensaver_feed.start()
        scheduler = shortcut_scheduler.Scheduler(collections_store.database_for(args.database))
        scheduler.start()
        try:
            server.serve_forever()
        finally:
            scheduler.close()
            server.screensaver_feed.close()
            if push:
                push.stop.set()


if __name__ == "__main__":
    main()
