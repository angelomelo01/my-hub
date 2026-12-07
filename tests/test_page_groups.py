import io
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from my_hub import page_store


class PageGroupsTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.database = Path(self.directory.name) / 'pages.sqlite3'
        page_store.initialize(self.database)

    def call(self, suffix='', method='GET', data=None, prefix='/internal/pages', content_type='application/json'):
        raw = json.dumps(data).encode() if data is not None else b''
        headers = Message()
        headers['Content-Type'] = content_type
        headers['Content-Length'] = str(len(raw))
        handler = SimpleNamespace(path=prefix+suffix, command=method, headers=headers,
                                  rfile=io.BytesIO(raw), server=SimpleNamespace(pages_database=self.database), respond=Mock())
        page_store.dispatch_safe(handler, prefix)
        args = handler.respond.call_args.args
        return args[0], json.loads(args[1])

    def create(self, slug='sample', **extra):
        code, page = self.call('/'+slug, 'PUT', {'title':'Sample', 'html':'<h1>Unchanged HTML</h1>', **extra})
        self.assertEqual(code, 200)
        return page

    def test_create_replace_and_metadata_are_backward_compatible(self):
        self.assertIsNone(self.create()['group'])
        self.assertEqual(self.call('/sample/group', 'PUT', {'group':'  Research  '}), (200, {'group':'Research'}))
        self.assertEqual(self.create()['group'], 'Research')
        for prefix in ('/internal/pages','/api/pages'):
            self.assertEqual(self.call(prefix=prefix)[1][0]['group'], 'Research')
            self.assertEqual(self.call('/sample', prefix=prefix)[1]['group'], 'Research')
        self.assertIsNone(self.create(group=None)['group'])

    def test_group_only_preserves_page_and_favorite(self):
        original = self.create()
        self.call('/sample/favorite', 'PUT')
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("UPDATE pages SET icon=?,icon_type='image/png' WHERE slug='sample'", (b'icon',))
        before = self.call('/sample')[1]
        self.assertEqual(self.call('/sample/group','PUT',{'group':'Research'}), (200,{'group':'Research'}))
        after = self.call('/sample')[1]
        self.assertEqual({k:v for k,v in before.items() if k != 'group'}, {k:v for k,v in after.items() if k != 'group'})
        self.assertIsNotNone(self.call()[1][0]['favoriteOrder'])
        self.assertEqual(original['updatedAt'], after['updatedAt'])
        self.assertEqual(self.call('/sample/group','PUT',{'group':''}), (200,{'group':None}))

    def test_group_names_are_shared_and_case_insensitive(self):
        self.create('one', group='Research')
        self.assertEqual(self.create('two', group='research')['group'], 'Research')
        self.assertEqual(self.call('/two/group','PUT',{'group':' RESEARCH '}), (200,{'group':'Research'}))
        self.call('/one','DELETE')
        self.assertEqual(self.call()[1][0]['group'],'Research')

    def test_validation_and_missing_pages(self):
        self.create()
        for body in ({}, {'group':[]}, {'group':True}, {'group':'x'*81}, {'group':'bad\nname'}, {'group':'ok','extra':1}):
            self.assertEqual(self.call('/sample/group','PUT',body)[0],400)
        self.assertEqual(self.call('/missing/group','PUT',{'group':'Valid'})[0],404)
        self.assertEqual(self.call('/sample/group','POST',{'group':'Valid'})[0],405)
        self.assertEqual(self.call('/sample/group','PUT',{'group':'Valid'},content_type='text/plain')[0],415)
        self.assertEqual(self.call('/sample/group','PUT',{'group':'x'*5000})[0],413)
        self.assertEqual(self.call('/sample/group','PUT')[0],413)
        self.assertIsNone(self.call('/sample')[1]['group'])
        self.assertEqual(self.call('/new','PUT',{'title':'Sample','html':'body','group':17})[0],400)
        self.assertEqual(self.call('/new')[0],404)

if __name__ == '__main__':
    unittest.main()
