import io
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from email.message import Message
from pathlib import Path
from threading import Lock
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import urlencode

from my_hub import hub_config
from my_hub.server import Handler, initialize


class TemplateSettingsTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        database = Path(directory.name) / "notes.sqlite3"
        initialize(database)
        self.server = SimpleNamespace(database=database, hub_name_lock=Lock(), settings_key=b"test-settings-key")
        self.handler = Handler.__new__(Handler)
        self.handler.server = self.server
        self.handler.signed_in = lambda: True
        self.handler.session_token = lambda: "test-session"
        self.handler.respond = Mock()

    def rename(self, name, *, csrf=None, fetch_site="same-origin"):
        handler = self.handler
        handler.command = "POST"
        handler.path = "/internal/settings/name"
        if csrf is None:
            csrf = handler.settings_csrf(handler.session_token())
        data = urlencode({"name": name, "csrf": csrf}).encode()
        handler.headers = Message()
        handler.headers["Content-Type"] = "application/x-www-form-urlencoded"
        handler.headers["Content-Length"] = str(len(data))
        handler.headers["Sec-Fetch-Site"] = fetch_site
        handler.rfile = io.BytesIO(data)
        handler.do_POST()
        return handler.respond.call_args.args[0]

    def read(self, path):
        self.handler.path = path
        self.handler.command = "GET"
        self.handler.headers = Message()
        self.handler.headers["Host"] = "127.0.0.1"
        self.handler.do_GET()
        return self.handler.respond.call_args.args

    def test_name_persists_and_renders_as_text(self):
        self.assertEqual(self.rename("  Daily <Desk>  "), 303)
        with closing(sqlite3.connect(self.server.database)) as db:
            self.assertEqual(db.execute("SELECT value FROM hub_settings WHERE key='name'").fetchone(),
                             ("Daily <Desk>",))
        self.assertEqual(json.loads(self.read("/app.webmanifest")[1])["name"], "Daily <Desk>")
        self.assertIn(b'value="Daily &lt;Desk&gt;"', self.read("/settings.html")[1])
        self.assertIn(b'data-hub-name="Daily &lt;Desk&gt;"', self.read("/files.html")[1])
        self.handler.signed_in = lambda: False
        self.assertIn(b"<title>Sign in \xc2\xb7 Daily &lt;Desk&gt;</title>", self.read("/sign-in")[1])

    def test_name_validation_and_reset(self):
        self.assertEqual(self.rename("Other", csrf="wrong"), 403)
        self.assertEqual(self.rename("Other", fetch_site="cross-site"), 403)
        self.assertEqual(self.rename("x" * 81), 400)
        self.assertEqual(self.rename("Daily\nDesk"), 400)
        self.assertEqual(self.rename("Daily Desk"), 303)
        self.assertEqual(self.rename(""), 303)
        self.assertEqual(json.loads(self.read("/app.webmanifest")[1])["short_name"], "My Hub")

    def test_export_works_only_via_notebook(self):
        self.assertEqual(self.read("/markdown-export.html")[0], 404)
        self.assertEqual(self.read("/markdown-export.html?notebook=1")[0], 200)
        self.assertEqual(self.read("/internal/note")[0], 404)

    def test_configured_origin_is_safe_for_urls_and_csp(self):
        with patch.dict("os.environ", {"MY_HUB_PUBLIC_ORIGIN": "", "MY_HUB_PORT": "8799"}):
            self.assertEqual(hub_config.public_origin(), "http://127.0.0.1:8799")
        with patch.dict("os.environ", {"MY_HUB_PUBLIC_ORIGIN": "https://hub.example.test/"}):
            self.assertEqual(hub_config.public_origin(), "https://hub.example.test")
        for invalid in ("https://user@hub.example.test", "https://hub.example.test/path",
                        "https://*.example.test", "https://hub.example.test;script-src"):
            with self.subTest(invalid=invalid), patch.dict("os.environ", {"MY_HUB_PUBLIC_ORIGIN": invalid}):
                with self.assertRaises(ValueError):
                    hub_config.public_origin()
