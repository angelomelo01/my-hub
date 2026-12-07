"""Run due shortcut schedules while the Python origin is running."""
import json
import logging
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
from threading import Event, Lock, Thread

from . import collections_store
from . import shortcut_schedule
from . import shortcuts
from .agent_api import ApiError

LOG = logging.getLogger(__name__)


def minute(instant):
    return instant.replace(second=0, microsecond=0)


class Scheduler:
    def __init__(self, database):
        self.database = database
        self.stop = Event()
        self.pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="shortcut-run")
        self.thread = Thread(target=self.loop, daemon=True, name="shortcut-scheduler")
        self.pending = set()
        self.lock = Lock()
        self.last = minute(datetime.now(timezone.utc))

    def start(self):
        self.thread.start()

    def close(self):
        self.stop.set()
        self.thread.join()
        self.pool.shutdown(wait=True, cancel_futures=True)

    def loop(self):
        while not self.stop.wait(2):
            try:
                self.tick(minute(datetime.now(timezone.utc)))
            except Exception:
                LOG.exception("Shortcut schedule check failed")

    def tick(self, current):
        if current <= self.last:
            return
        self.last = current
        # Settings saved during this minute take effect from the next minute.
        with closing(sqlite3.connect(self.database)) as db:
            rows = db.execute("""SELECT id,created_at,updated_at,body FROM records
                WHERE name='shortcuts' AND updated_at < ?""", (current.isoformat(timespec="milliseconds").replace("+00:00", "Z"),)).fetchall()
        for row in rows:
            if self.stop.is_set():
                return
            try:
                record = collections_store.record(row)
                if not shortcut_schedule.due(record.get("schedule"), current):
                    continue
            except (ApiError, ValueError, RecursionError):
                LOG.warning("Ignoring invalid schedule on shortcut %s", row[0])
                continue
            with self.lock:
                if row[0] in self.pending:
                    continue
                self.pending.add(row[0])
            self.pool.submit(self.run, row[0], row[2], current)

    def run(self, shortcut_id, updated_at, scheduled_minute):
        try:
            if self.stop.is_set() or minute(datetime.now(timezone.utc)) != scheduled_minute:
                return
            with closing(sqlite3.connect(self.database)) as db:
                row = db.execute("""SELECT id,created_at,updated_at,body FROM records
                    WHERE name='shortcuts' AND id=? AND updated_at=?""", (shortcut_id, updated_at)).fetchone()
            if row:
                shortcuts.run_and_log(self.database, collections_store.record(row), "scheduled")
        except ApiError as error:
            if error.status == 413:
                LOG.warning("Shortcut run log is full for %s", shortcut_id)
        except (sqlite3.Error, ValueError, RecursionError):
            LOG.exception("Scheduled shortcut %s failed", shortcut_id)
        finally:
            with self.lock:
                self.pending.discard(shortcut_id)
