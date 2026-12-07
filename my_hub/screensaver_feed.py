"""Maintain the Screensaver page's App Data value from private Hub stores."""
import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from threading import Event, Thread

from . import collections_store
from . import agent_api
from . import password_store


def records(db, name):
    for row in db.execute("""
        SELECT id, created_at, updated_at, body FROM records WHERE name = ?
        ORDER BY created_at DESC, rowid DESC
    """, (name,)):
        yield collections_store.record(row)


def equal(left, right):
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, dict) and isinstance(right, dict):
        return left.keys() == right.keys() and all(equal(value, right[key]) for key, value in left.items())
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(equal(a, b) for a, b in zip(left, right))
    return left == right


def newest(db, config, field=None):
    collection = config.get("collection")
    if isinstance(collection, str) and collection not in ("home-updates", "shortcuts"):
        return next((record for record in records(db, collection)
                     if field is None or (field in record and equal(record[field], config["value"]))), None)
    return None


def compute(collections, notebook, now, todos=()):
    message = next(records(collections, "messages"), None)
    text = message.get("text") if message else None
    watchers = []
    for config in records(collections, "watchers"):
        field = config.get("field")
        match = newest(collections, config, field) if isinstance(field, str) and "value" in config else None
        interval = config.get("intervalHours")
        valid_interval = type(interval) in (int, float) and 0 < interval < float("inf")
        watchers.append({
            "name": config.get("name", ""),
            "lastSeenAt": match["createdAt"] if match else None,
            "intervalHours": interval if valid_interval else None,
        })

    panels = []
    for config in records(collections, "panels"):
        field = config.get("field")
        match = None
        if not field or (isinstance(field, str) and "value" in config):
            match = newest(collections, config, field or None)
        body = match or {}
        show = config.get("show")
        keys = [key.strip() for key in show.split(",") if key.strip()] if isinstance(show, str) else []
        if not keys:
            keys = [key for key in body if key not in collections_store.RESERVED]
        fields = {key: body[key] for key in keys if key in body}
        panels.append({"title": config.get("title", ""), "fields": fields})

    upcoming = []
    overdue = []
    for _, reminder, key in agent_api.reminder_records(notebook):
        if not reminder["done"]:
            due = agent_api.read_date(reminder["due"])
            if due < now:
                overdue.append((due, reminder[key]))
            else:
                upcoming.append((due, reminder[key]))
    overdue.sort()
    return {
        "message": text if isinstance(text, str) else None,
        "watchers": watchers,
        "panels": panels,
        "overdueReminders": [
            {"title": title, "dueAt": agent_api.utc_string(due)} for due, title in overdue[:10]
        ],
        "upNext": {
            "reminders": [{"title": title, "dueAt": agent_api.utc_string(due)}
                          for due, title in sorted(upcoming)[:5]],
            "todos": [{"title": title, "dueAt": None} for (title,) in todos],
        },
        "generatedAt": agent_api.utc_string(now),
    }


def refresh(database, load_notebook):
    with closing(sqlite3.connect(database)) as db:
        todos = db.execute("SELECT title FROM todos WHERE done=0 ORDER BY created_at DESC,id LIMIT 5").fetchall()
        _, notebook = load_notebook(db)
    with closing(sqlite3.connect(collections_store.database_for(database))) as db, db:
        db.execute("BEGIN")
        feed = compute(db, notebook, datetime.now(timezone.utc), todos)
    with closing(sqlite3.connect(password_store.database_for(database))) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS app_data (
            app_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL
        )""")
        db.execute("""
            INSERT INTO app_data (app_id, data, updated_at) VALUES ('screensaver', ?, ?)
            ON CONFLICT(app_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at
        """, (json.dumps(feed, ensure_ascii=False, allow_nan=False), feed["generatedAt"]))


class Feed:
    def __init__(self, database, load_notebook):
        self.database = database
        self.load_notebook = load_notebook
        self.wake = Event()
        self.stopped = Event()
        self.thread = Thread(target=self.run, name="screensaver-feed", daemon=True)

    def start(self):
        self.thread.start()

    def request_refresh(self):
        self.wake.set()

    def close(self):
        self.stopped.set()
        self.wake.set()
        self.thread.join()

    def run(self):
        while not self.stopped.is_set():
            self.wake.clear()
            try:
                refresh(self.database, self.load_notebook)
            except (sqlite3.Error, ValueError, KeyError, RecursionError) as error:
                print(f"Screensaver feed refresh failed ({type(error).__name__}).", flush=True)
            self.wake.wait(60)


def request_refresh(server):
    feed = getattr(server, "screensaver_feed", None)
    if feed is not None:
        feed.request_refresh()
