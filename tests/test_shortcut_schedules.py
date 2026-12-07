import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from my_hub import collections_store
from my_hub import shortcut_schedule
from my_hub import shortcut_scheduler
from my_hub import shortcuts
from my_hub.agent_api import ApiError


class ShortcutScheduleTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.db = Path(directory.name) / "collections.sqlite3"
        collections_store.initialize(self.db)

    def create(self, name, schedule=None):
        record = {"name": name, "method": "POST", "url": "https://example.test", "headers": {},
                  "body": "", "confirm": True, "schedule": schedule}
        with closing(sqlite3.connect(self.db)) as db, db:
            return collections_store.operate(db, "POST", "shortcuts", True, None, record, "")

    def test_cron_eastern_dst_and_validation(self):
        schedule = {"cron": "*/15 9-10 * * 1-5", "enabled": True}
        self.assertTrue(shortcut_schedule.due(schedule, datetime(2026, 11, 30, 14, 15, tzinfo=timezone.utc)))
        self.assertFalse(shortcut_schedule.due(schedule, datetime(2026, 11, 29, 14, 15, tzinfo=timezone.utc)))
        fall = {"cron": "30 1 * * 7", "enabled": True}
        self.assertTrue(shortcut_schedule.due(fall, datetime(2026, 11, 1, 5, 30, tzinfo=timezone.utc)))
        self.assertFalse(shortcut_schedule.due(fall, datetime(2026, 11, 1, 6, 30, tzinfo=timezone.utc)))
        for expression in ("*/0 * * * *", "60 * * * *", "* * * * MON", "* * * * * *"):
            with self.subTest(expression=expression), self.assertRaises(ApiError):
                self.create("Invalid", {"cron": expression, "enabled": True})

    def test_scheduler_skips_missed_minutes_and_ignores_paused_shortcuts(self):
        self.create("Due", {"cron": "* * * * *", "enabled": True})
        self.create("Paused", {"cron": "* * * * *", "enabled": False})
        self.create("Manual")
        scheduler = shortcut_scheduler.Scheduler(self.db)
        self.addCleanup(scheduler.pool.shutdown)
        scheduler.last = datetime(2040, 1, 1, 12, 0, tzinfo=timezone.utc)
        current = scheduler.last.replace(minute=5)
        with patch.object(scheduler.pool, "submit") as submit:
            scheduler.tick(current)
            scheduler.tick(current)
            submit.assert_called_once()
            self.assertEqual(submit.call_args.args[-1], current)

    def test_runs_record_success_http_errors_and_transport_errors_once(self):
        record = self.create("Sample")
        result = {"status": 201, "body": "private response", "truncated": True}
        with patch.object(shortcuts, "execute", return_value=result):
            self.assertEqual(shortcuts.run_and_log(self.db, record, "manual"), result)
        with patch.object(shortcuts, "execute", return_value={**result, "status": 503}):
            shortcuts.run_and_log(self.db, record, "scheduled")
        with patch.object(shortcuts, "execute", side_effect=ApiError(504, "Request timed out.")):
            with self.assertRaises(ApiError):
                shortcuts.run_and_log(self.db, record, "api")
        with closing(sqlite3.connect(self.db)) as db:
            entries = collections_store.list_records(db, "shortcut-runs", "")["records"]
        self.assertEqual(len(entries), 3)
        by_trigger = {entry["trigger"]: entry for entry in entries}
        self.assertEqual(by_trigger["manual"]["status"], 201)
        self.assertEqual(by_trigger["manual"]["responseBody"], result["body"])
        self.assertTrue(by_trigger["manual"]["truncated"])
        self.assertEqual(by_trigger["scheduled"]["outcome"], "http-error")
        self.assertEqual(by_trigger["scheduled"]["responseBody"], result["body"])
        self.assertIsNone(by_trigger["api"]["status"])
        self.assertIsNone(by_trigger["api"]["responseBody"])
        self.assertEqual(by_trigger["api"]["outcome"], "failed")
        self.assertTrue(all(entry["shortcutId"] == record["id"] for entry in entries))
        self.assertTrue(all("body" not in entry and "headers" not in entry for entry in entries))

    def test_log_keeps_full_capture_even_when_json_escapes_expand_it(self):
        record = self.create("Large response")
        result = {"status": 200, "body": "\0" * shortcuts.LIMIT, "truncated": True}
        with patch.object(shortcuts, "execute", return_value=result):
            self.assertEqual(shortcuts.run_and_log(self.db, record, "api"), result)
        with closing(sqlite3.connect(self.db)) as db:
            page = collections_store.list_records(db, "shortcut-runs", "sort=-runAt", include_fields=True)
        self.assertIn("responseBody", page["fields"])
        self.assertEqual(page["records"][0]["responseBody"], result["body"])
        self.assertEqual(page["records"][0]["outcome"], "completed")
