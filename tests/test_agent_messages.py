import io
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import quote
from uuid import uuid4

from my_hub import collections_store
from my_hub import file_store
from my_hub.server import Handler


class AgentMessagesTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        database = Path(directory.name) / 'hub.sqlite3'
        self.collections = collections_store.database_for(database)
        self.files = file_store.database_for(database)
        collections_store.initialize(self.collections)
        file_store.initialize(self.files)
        self.server = SimpleNamespace(database=database, api_key=b'synthetic-agent-key')
        self.draft = '/internal/agent-messages/' + str(uuid4())
        self.message = {'text': 'Review these files.\nThanks.', 'page': '/files.html', 'pageTitle': 'Files', 'attachments': []}

    def queue_exists(self):
        with closing(sqlite3.connect(self.collections)) as db, db:
            collections_store.operate(db, 'POST', None, None, None, {'name': 'agent-messages'}, '')

    def call(self, method, path, body=None, *, headers=None, signed_in=True, api_key=None):
        handler = Handler.__new__(Handler)
        handler.command = method
        handler.path = path
        handler.server = self.server
        handler.signed_in = lambda: signed_in
        handler.refresh_screensaver = Mock()
        handler.respond = Mock()
        raw = json.dumps(body).encode() if isinstance(body, dict) else body or b''
        handler.rfile = io.BytesIO(raw)
        handler.headers = Message()
        handler.headers['Content-Type'] = 'application/json'
        handler.headers['Content-Length'] = str(len(raw))
        if api_key:
            handler.headers['X-API-Key'] = api_key
        for name, value in (headers or {}).items():
            if name in handler.headers:
                handler.headers.replace_header(name, value)
            else:
                handler.headers[name] = value
        getattr(handler, 'do_' + method)()
        args = handler.respond.call_args.args
        value = args[1] if len(args) > 1 else None
        if value and (len(args) < 3 or args[2].startswith('application/json')):
            value = json.loads(value)
        return args[0], value

    def stage(self, file_id, name='data.csv', contents=b'one,two'):
        return self.call('PUT', self.draft + '/attachments/' + file_id, contents,
                         headers={'Content-Type': 'application/octet-stream', 'X-File-Name': quote(name)})

    def test_send_poll_download_update_and_retry(self):
        self.queue_exists()
        image, csv, omitted = (str(uuid4()) for _ in range(3))
        self.assertEqual(self.stage(image, 'é.png', b'image bytes'), (200, {'id': image}))
        self.assertEqual(self.stage(csv), (200, {'id': csv}))
        self.assertEqual(self.stage(omitted), (200, {'id': omitted}))
        self.assertEqual(self.call('GET', '/api/files', signed_in=False, api_key='synthetic-agent-key'), (200, []))
        self.assertEqual(self.stage(csv)[0], 200)
        self.assertEqual(self.stage(csv, contents=b'changed')[0], 409)
        message = {**self.message, 'attachments': [image, csv]}
        code, queued = self.call('PUT', self.draft, message)
        self.assertEqual(code, 201)
        self.assertEqual(queued, {**message, 'status': 'pending', 'result': '', 'id': self.draft.split('/')[-1],
                                  'createdAt': queued['createdAt'], 'updatedAt': queued['createdAt']})
        api = '/api/collections/agent-messages/records'
        self.assertEqual(self.call('GET', api + '?status=pending', signed_in=False, api_key='synthetic-agent-key')[1]['records'], [queued])
        self.assertEqual(self.call('GET', '/api/files/' + image, signed_in=False, api_key='synthetic-agent-key'), (200, b'image bytes'))
        self.assertEqual(self.call('GET', '/api/files/' + omitted, signed_in=False, api_key='synthetic-agent-key')[0], 404)
        with closing(sqlite3.connect(self.files)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM agent_message_uploads').fetchone()[0], 0)
        self.assertEqual(self.call('DELETE', self.draft + '/attachments/' + csv), (200, {'ok': True}))
        self.assertEqual(self.call('GET', '/api/files/' + csv, api_key='synthetic-agent-key'), (200, b'one,two'))
        code, processed = self.call('PATCH', api + '/' + queued['id'], {'status': 'needs-input', 'result': 'Which columns?'},
                                    signed_in=False, api_key='synthetic-agent-key')
        self.assertEqual(code, 200)
        self.assertEqual(self.call('PUT', self.draft, message), (200, processed))
        self.assertEqual(self.stage(csv), (200, {'id': csv}))
        self.assertEqual(self.call('PUT', self.draft, {**message, 'text': 'Different'})[0], 409)
        history = '/internal/collections/agent-messages/records?sort=-createdAt'
        self.assertEqual(self.call('GET', history)[1]['records'], [processed])

    def test_missing_queue_and_session_do_not_create_records(self):
        file_id = str(uuid4())
        self.assertEqual(self.call('PUT', self.draft, self.message)[0], 404)
        self.assertEqual(self.stage(file_id)[0], 404)
        with closing(sqlite3.connect(self.collections)) as db:
            self.assertEqual(collections_store.describe(db), [])
        self.queue_exists()
        self.assertEqual(self.call('PUT', self.draft, self.message, signed_in=False, api_key='synthetic-agent-key')[0], 401)
        for headers in ({'Origin': 'null'}, {'Sec-Fetch-Site': 'cross-site'}):
            self.assertEqual(self.call('PUT', self.draft, self.message, headers=headers)[0], 403)
        self.assertEqual(self.call('POST', self.draft, self.message)[0], 405)
        self.assertEqual(self.call('PUT', self.draft, {**self.message, 'status': 'done'})[0], 400)
        self.assertEqual(self.call('PUT', self.draft, {**self.message, 'text': ' '})[0], 400)
        self.assertEqual(self.call('PUT', self.draft, self.message)[1]['attachments'], [])

    def test_attachment_ownership_quota_and_atomic_rollback(self):
        self.queue_exists()
        file_id = str(uuid4())
        with patch.object(file_store, 'MAX_FILE_BYTES', 2):
            self.assertEqual(self.stage(file_id)[0], 413)
        self.assertEqual(self.stage(file_id)[0], 200)
        message = {**self.message, 'attachments': [file_id]}
        self.assertEqual(self.call('PUT', '/internal/agent-messages/' + str(uuid4()), message)[0], 409)
        with patch.object(file_store, 'MAX_STORE_BYTES', 2):
            self.assertEqual(self.call('PUT', self.draft, message)[0], 507)
        with patch.object(collections_store, 'create_record', side_effect=sqlite3.OperationalError('simulated failure')):
            self.assertEqual(self.call('PUT', self.draft, message)[0], 503)
        self.assertEqual(self.call('GET', '/api/files', api_key='synthetic-agent-key'), (200, []))
        self.assertEqual(self.call('GET', '/internal/collections/agent-messages/records')[1]['total'], 0)
        self.assertEqual(self.call('PUT', self.draft, message)[0], 201)
