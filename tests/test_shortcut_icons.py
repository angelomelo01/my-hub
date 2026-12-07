import base64
import io
import json
import tempfile
import unittest
from email.message import Message
from importlib.util import find_spec
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from my_hub import collections_store
from my_hub.server import Handler


@unittest.skipUnless(find_spec('PIL'), 'Icon validation requires Pillow')
class ShortcutIconTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        database = Path(directory.name) / 'hub.sqlite3'
        collections_store.initialize(collections_store.database_for(database))
        self.server = SimpleNamespace(database=database, api_key=b'test-key')
        self.shortcut = {
            'name': 'Sample', 'url': 'https://example.test', 'method': 'GET',
            'body': '', 'headers': {}, 'confirm': True,
        }

    def call(self, method, path, payload=None, *, signed_in=True, key=None, site=None):
        handler = Handler.__new__(Handler)
        handler.command = method
        handler.path = path
        handler.server = self.server
        handler.signed_in = lambda: signed_in
        handler.refresh_screensaver = Mock()
        handler.respond = Mock()
        raw = json.dumps(payload).encode() if payload is not None else b''
        handler.rfile = io.BytesIO(raw)
        handler.headers = Message()
        handler.headers['Content-Type'] = 'application/json'
        handler.headers['Content-Length'] = str(len(raw))
        if key:
            handler.headers['X-API-Key'] = key
        if site:
            handler.headers['Sec-Fetch-Site'] = site
        getattr(handler, 'do_' + method)()
        args = handler.respond.call_args.args
        body = args[1] if len(args) > 1 else None
        if body and (len(args) < 3 or args[2].startswith('application/json')):
            body = json.loads(body)
        return args[0], body

    def image(self, size=(4, 4), format='PNG'):
        from PIL import Image

        raw = io.BytesIO()
        Image.new('RGB', size).save(raw, format=format)
        return raw.getvalue()

    def payload(self, image):
        return {'contentBase64': base64.b64encode(image).decode()}

    def test_set_replace_remove_and_cascade(self):
        code, shortcut = self.call('POST', '/internal/shortcuts', self.shortcut)
        self.assertEqual(code, 201)
        self.assertIsNone(shortcut['iconUrl'])
        item_id = shortcut['id']
        internal = '/internal/shortcuts/' + item_id
        api = '/api/shortcuts/' + item_id
        image_url = f'/shortcuts/{item_id}/icon'
        png = self.image()
        self.assertEqual(self.call('POST', internal + '/icon', self.payload(png)), (200, {'iconUrl': image_url}))
        self.assertEqual(self.call('GET', image_url), (200, png))
        self.assertEqual(self.call('GET', '/internal/shortcuts')[1][0]['iconUrl'], image_url)
        self.assertIn(image_url.encode(), self.call('GET', f'/shortcuts/run/{item_id}')[1])
        self.assertEqual(self.call('PUT', internal, {**self.shortcut, 'name': 'Renamed'})[1]['iconUrl'], image_url)
        jpeg = self.image(format='JPEG')
        self.assertEqual(self.call('POST', api + '/icon', self.payload(jpeg), signed_in=False, key='test-key')[0], 200)
        self.assertEqual(self.call('GET', image_url), (200, jpeg))
        self.assertEqual(self.call('DELETE', api + '/icon', signed_in=False, key='test-key'), (200, {'ok': True}))
        self.assertEqual(self.call('DELETE', internal + '/icon'), (200, {'ok': True}))
        self.assertEqual(self.call('GET', image_url)[0], 404)
        self.assertIsNone(self.call('GET', '/internal/shortcuts')[1][0]['iconUrl'])
        self.call('POST', internal + '/icon', self.payload(png))
        self.assertEqual(self.call('DELETE', '/api/collections/shortcuts/records/' + item_id, key='test-key')[0], 200)
        self.assertEqual(self.call('GET', image_url)[0], 404)
        self.assertEqual(self.call('DELETE', internal + '/icon')[0], 404)

    def test_auth_methods_and_validation(self):
        item_id = self.call('POST', '/internal/shortcuts', self.shortcut)[1]['id']
        internal = f'/internal/shortcuts/{item_id}/icon'
        api = f'/api/shortcuts/{item_id}/icon'
        image_url = f'/shortcuts/{item_id}/icon'
        self.assertEqual(self.call('DELETE', internal, signed_in=False, key='test-key')[0], 401)
        self.assertEqual(self.call('DELETE', api, signed_in=False)[0], 401)
        self.assertEqual(self.call('DELETE', internal, site='cross-site')[0], 403)
        self.assertEqual(self.call('GET', internal)[0], 405)
        self.assertEqual(self.call('POST', internal, self.payload(self.image((3, 4))))[0], 400)
        self.assertEqual(self.call('POST', internal, {'contentBase64': '?'})[0], 400)
        self.assertEqual(self.call('POST', internal, self.payload(b'invalid'))[0], 415)
        self.assertEqual(self.call('GET', image_url, signed_in=False, key='test-key')[0], 401)
