"""Hosted HTML stays independent from the Hub interface and feedback widget."""
import sqlite3
import tempfile
import unittest
from contextlib import closing
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from my_hub import page_store
from my_hub.server import Handler


class CustomPageChromeTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.database = Path(self.directory.name) / "pages.sqlite3"
        page_store.initialize(self.database)
        self.html = '<!doctype html><html><head><title>Standalone</title></head><body style="margin:0"><main>My app</main><script>window.ready=true</script></body></html>'
        with closing(sqlite3.connect(self.database)) as db, db:
            for slug in ("dashboard", "concept-page"):
                db.execute("INSERT INTO pages (slug,title,html,size,updated_at) VALUES (?,?,?,?,?)",
                           (slug, "Standalone", self.html, len(self.html.encode()), "2026-11-28T00:00:00Z"))

    def get(self, path):
        handler = Handler.__new__(Handler)
        handler.path = path
        handler.command = "GET"
        handler.headers = Message()
        handler.server = SimpleNamespace(pages_database=self.database)
        handler.signed_in = lambda: True
        handler.respond = Mock()
        Handler.do_GET(handler)
        return handler.respond.call_args

    def test_shell_has_no_injected_chrome_or_pwa_assets(self):
        for slug in ("dashboard", "concept-page"):
            for query in ("", "?view=full"):
                with self.subTest(slug=slug, query=query):
                    response = self.get(f"/pages/{slug}/{query}")
                    self.assertEqual(response.args[0], 200)
                    body = response.args[1].decode()
                    self.assertIn("<iframe", body)
                    self.assertIn("hub-frame=1", body)
                    for injected in ("feedback.js", "agent-messages.js", "workspace.js", "hub-ui.css", "data-hub-shell", "<script", "app.webmanifest", "theme-color"):
                        self.assertNotIn(injected, body)

    def test_frame_returns_authored_html_byte_for_byte_with_sandbox(self):
        for slug in ("dashboard", "concept-page"):
            with self.subTest(slug=slug):
                response = self.get(f"/pages/{slug}/?hub-frame=1")
                self.assertEqual(response.args[0], 200)
                self.assertEqual(response.args[1], self.html.encode())
                self.assertIn("sandbox allow-scripts", dict(response.args[3])["Content-Security-Policy"])
                self.assertEqual(response.kwargs["frame_options"], "SAMEORIGIN")

    def test_hub_pages_keep_feedback(self):
        for page in ("files", "notebook", "pages", "links", "todos", "reminders", "shortcuts", "collections"):
            with self.subTest(page=page):
                response = self.get(f"/{page}.html")
                self.assertEqual(response.args[0], 200)
                self.assertIn(b'<script defer src="/feedback.js"></script>', response.args[1])
                self.assertIn(b'<script defer src="/agent-messages.js"></script>', response.args[1])


if __name__ == "__main__":
    unittest.main()
