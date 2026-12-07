"""Opt-in Web Push delivery from My Hub."""
import base64
import hashlib
import json
import os
import sqlite3
import tempfile
import time
from contextlib import closing
from datetime import datetime, timezone
from threading import Event, Thread
from urllib.parse import urlsplit

from .hub_config import public_origin
from .agent_api import ApiError, due_occurrence, json_response, read_date, reminder_records, utc_string

MAX_DEVICES = 20
INTERVAL = 30


def base64url(data):
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def key_bytes(value, length):
    if not isinstance(value, str) or len(value) > 100:
        raise ValueError
    data = base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
    if len(data) != length:
        raise ValueError
    return data


def endpoint_url(value):
    if not isinstance(value, str) or not 0 < len(value) <= 2048:
        raise ValueError
    url = urlsplit(value)
    host = url.hostname or ""
    allowed = host in {"fcm.googleapis.com", "updates.push.services.mozilla.com", "push.apple.com"} or host.endswith(".push.apple.com")
    if (not allowed or url.scheme != "https" or url.netloc.lower() != host
            or not url.path.startswith("/") or url.fragment
            or any(ord(char) < 33 or ord(char) > 126 or char == "\\" for char in value)):
        raise ValueError
    return value


def subscription_data(body):
    endpoint = endpoint_url(body["endpoint"])
    p256dh = key_bytes(body["keys"]["p256dh"], 65)
    auth = key_bytes(body["keys"]["auth"], 16)
    from cryptography.hazmat.primitives.asymmetric import ec
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), p256dh)
    return {"endpoint": endpoint, "keys": {"p256dh": base64url(p256dh), "auth": base64url(auth)}}


def configure(database, load_notebook):
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        from pywebpush import WebPushException, webpush
        from requests import Session
    except ImportError:
        return None

    class NoRedirectSession(Session):
        def request(self, *args, **kwargs):
            kwargs["allow_redirects"] = False
            return super().request(*args, **kwargs)

    private_path = database.parent / "push-vapid.pem"
    if not private_path.exists():
        key = ec.generate_private_key(ec.SECP256R1())
        with tempfile.NamedTemporaryFile(dir=private_path.parent) as temp:
            temp.write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                         serialization.NoEncryption()))
            temp.flush()
            try:
                os.link(temp.name, private_path)
            except FileExistsError:
                pass
    private_key = serialization.load_pem_private_key(private_path.read_bytes(), password=None)
    public_key = private_key.public_key().public_bytes(serialization.Encoding.X962,
                                                      serialization.PublicFormat.UncompressedPoint)

    def send(subscription, payload):
        # Validate even stored endpoints, and stop at a provider redirect.
        endpoint_url(subscription["endpoint"])
        try:
            with NoRedirectSession() as session:
                webpush(subscription_info=subscription, data=json.dumps(payload),
                        vapid_private_key=str(private_path),
                        vapid_claims={"sub": public_origin()},
                        ttl=43200, timeout=8, requests_session=session)
            return "sent"
        except WebPushException as error:
            if error.response is not None and error.response.status_code in (404, 410):
                return "expired"
            return "retry"
        except OSError:
            return "retry"

    return PushService(database, load_notebook, base64url(public_key), send)


class PushService:
    def __init__(self, notebook, load_notebook, public_key, send):
        self.database = notebook.with_suffix(".push.sqlite3")
        self.notebook = notebook
        self.load_notebook = load_notebook
        self.public_key = public_key
        self.send = send
        self.stop = Event()
        self.next_attempt = {}
        with closing(sqlite3.connect(self.database)) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS subscriptions (
                    endpoint TEXT PRIMARY KEY, data TEXT NOT NULL, since TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS delivered (
                    endpoint TEXT NOT NULL, reminder_id TEXT NOT NULL, due TEXT NOT NULL,
                    PRIMARY KEY (endpoint, reminder_id, due)
                );
            """)

    def subscribe(self, data):
        endpoint = data["endpoint"]
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            exists = db.execute("SELECT 1 FROM subscriptions WHERE endpoint = ?", (endpoint,)).fetchone()
            if not exists and db.execute("SELECT count(*) FROM subscriptions").fetchone()[0] >= MAX_DEVICES:
                raise ApiError(409, "The notification device limit has been reached.")
            db.execute(
                "INSERT INTO subscriptions VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET data=excluded.data",
                (endpoint, json.dumps(data), utc_string(datetime.now(timezone.utc)))
            )

    def unsubscribe(self, endpoint):
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("DELETE FROM subscriptions WHERE endpoint = ?", (endpoint,))
            db.execute("DELETE FROM delivered WHERE endpoint = ?", (endpoint,))

    def test(self, endpoint):
        with closing(sqlite3.connect(self.database)) as db:
            row = db.execute("SELECT data FROM subscriptions WHERE endpoint = ?", (endpoint,)).fetchone()
        if row is None:
            raise ApiError(404, "Enable notifications on this device first.")
        outcome = self.send(json.loads(row[0]), {"type": "test", "tag": "my-hub-test"})
        if outcome == "expired":
            self.unsubscribe(endpoint)
            raise ApiError(410, "This device subscription expired. Enable notifications again.")
        if outcome != "sent":
            raise ApiError(503, "The push provider did not accept the test. Try again.")

    def tick(self, now):
        with closing(sqlite3.connect(self.notebook)) as db:
            _, items = self.load_notebook(db)
        deadline = read_date(now)
        due = {(item["id"], due_occurrence(item, deadline)) for _, item, _ in reminder_records(items)
               if item.get("id") and not item["done"] and item["due"] <= now}
        if not due:
            return
        with closing(sqlite3.connect(self.database)) as db:
            devices = db.execute("SELECT endpoint, data, since FROM subscriptions").fetchall()
            for endpoint, data, since in devices:
                if self.stop.is_set():
                    break
                if self.next_attempt.get(endpoint, 0) > time.monotonic():
                    continue
                sent = set(db.execute("SELECT reminder_id, due FROM delivered WHERE endpoint = ?", (endpoint,)))
                pending = sorted(record for record in due - sent if record[1] >= since)
                if not pending:
                    continue
                tag = "my-hub-" + hashlib.sha256(json.dumps(pending).encode()).hexdigest()[:20]
                outcome = self.send(json.loads(data), {"count": len(pending), "tag": tag})
                if outcome == "expired":
                    self.unsubscribe(endpoint)
                elif outcome == "sent":
                    with db:
                        db.execute("BEGIN IMMEDIATE")
                        if db.execute("SELECT 1 FROM subscriptions WHERE endpoint = ? AND since = ?", (endpoint, since)).fetchone():
                            db.executemany("INSERT OR IGNORE INTO delivered VALUES (?, ?, ?)",
                                           ((endpoint, item, deadline) for item, deadline in pending))
                    self.next_attempt.pop(endpoint, None)
                else:
                    self.next_attempt[endpoint] = time.monotonic() + 300

    def run(self):
        while not self.stop.is_set():
            try:
                self.tick(utc_string(datetime.now(timezone.utc)))
            except Exception as error:
                # Endpoints, credentials, and reminder contents do not belong in logs.
                print(f"My Hub push check failed ({type(error).__name__}).", flush=True)
            self.stop.wait(INTERVAL)

    def start(self):
        Thread(target=self.run, name="my-hub-reminders", daemon=True).start()


def dispatch(handler, push):
    path = handler.path.partition("?")[0]
    method = handler.command
    if path == "/internal/push" and method in ("GET", "HEAD"):
        json_response(handler, 200, {"publicKey": push.public_key if push else None})
        return
    if (path, method) not in {
        ("/internal/push", "POST"), ("/internal/push", "DELETE"),
        ("/internal/push/test", "POST")
    }:
        json_response(handler, 405, {"error": "Method not allowed."})
        return
    if not push:
        json_response(handler, 503, {"error": "Notifications are not configured on this server."})
        return
    try:
        if handler.headers.get_content_type() != "application/json":
            raise ApiError(415, "Send JSON.")
        length = int(handler.headers.get("Content-Length", "0"))
        if not 0 < length <= 8192:
            raise ApiError(413, "The subscription request is too large or empty.")
        body = json.loads(handler.rfile.read(length))
        endpoint = endpoint_url(body["endpoint"])
        if method == "DELETE":
            push.unsubscribe(endpoint)
        elif path.endswith("/test"):
            push.test(endpoint)
        else:
            push.subscribe(subscription_data(body))
        json_response(handler, 200, {"ok": True})
    except ApiError as error:
        json_response(handler, error.status, {"error": str(error)})
    except (ValueError, KeyError, TypeError):
        json_response(handler, 400, {"error": "Invalid or unsupported push subscription."})
    except (sqlite3.Error, OSError):
        json_response(handler, 503, {"error": "Notifications are temporarily unavailable."})
