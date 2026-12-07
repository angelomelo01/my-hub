import base64
import io
import json
import sqlite3
import tempfile
import time
import unittest
from contextlib import closing
from email.message import Message
from pathlib import Path
from threading import Lock
from types import SimpleNamespace
from unittest.mock import Mock

from my_hub import file_store
from my_hub.server import Handler


class FileProtectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)/'notes.sqlite3'
        file_store.initialize(file_store.database_for(self.path))
        self.server = SimpleNamespace(database=self.path, api_key=b'api-test', sessions={'one':time.monotonic()+3600,'two':time.monotonic()+3600},
            session_lock=Lock(), folder_unlocks={}, folder_failures={}, folder_password_lock=Lock())
        self.parent = self.call('/internal/files/folders','POST',{'name':'Private'})[1]['id']
        self.child = self.call('/internal/files/folders','POST',{'name':'Nested','parentId':self.parent})[1]['id']
        self.file = self.upload(self.child, 'secret.png')
        self.public = self.upload(None, 'public.txt')
        self.protect_url = '/internal/files/folders/'+self.parent

    def handler(self, path, method='GET', payload=None, token='one', extra=None):
        handler = Handler.__new__(Handler)
        handler.server = self.server
        handler.path,handler.command = path,method
        handler.headers = Message()
        body = json.dumps(payload).encode() if payload is not None else b''
        handler.headers['Content-Type']='application/json'
        handler.headers['Content-Length']=str(len(body))
        if path.startswith('/api/'):
            handler.headers['X-API-Key']='api-test'
        for key,value in (extra or {}).items():
            handler.headers[key]=value
        handler.rfile=io.BytesIO(body)
        handler.session_token=lambda:token
        handler.respond=Mock()
        return handler

    def call(self,path,method='GET',payload=None,token='one',extra=None):
        handler=self.handler(path,method,payload,token,extra)
        self.assertTrue(handler.handle_files())
        args=handler.respond.call_args.args
        value=args[1] if len(args)>1 else b''
        if len(args)<3 or args[2].startswith('application/json'):
            value=json.loads(value) if value else None
        return args[0],value

    def upload(self,folder,name):
        code,result=self.call('/internal/files','POST',{'name':name,'folderId':folder,'contentBase64':base64.b64encode(b'\x89PNG\r\n\x1a\nprivate bytes').decode()})
        self.assertEqual(code,201)
        return result['id']

    def protect(self,folder=None,password='correct'):
        return self.call('/internal/files/folders/'+(folder or self.parent)+'/protection','PUT',{'password':password})

    def unlock(self,folder=None,password='correct',token='one'):
        return self.call('/internal/files/folders/'+(folder or self.parent)+'/unlock','POST',{'password':password},token)

    def test_every_file_path_is_denied_and_descendants_hidden(self):
        self.assertEqual(self.protect()[0],200)
        for prefix in ('/internal/files','/api/files'):
            self.assertEqual([f['id'] for f in self.call(prefix)[1]],[self.public])
            self.assertEqual(self.call(prefix+'/folders')[1],[{'id':self.parent,'name':'Private','parentId':None,'protected':True,'locked':True}])
            for method,payload,suffix in [('GET',None,''),('HEAD',None,''),('PUT',{'name':'renamed'},''),('DELETE',None,''),('POST',{},'/share'),('PUT',{},'/share')]:
                with self.subTest(prefix=prefix,method=method,suffix=suffix):
                    self.assertEqual(self.call(prefix+'/'+self.file+suffix,method,payload)[0],423)
            self.assertEqual(self.call(prefix,'POST',{'name':'new','folderId':self.child,'contentBase64':'eA=='})[0],423)
            self.assertEqual(self.call(prefix+'/'+self.public,'PUT',{'folderId':self.child})[0],423)
            self.assertEqual(self.call(prefix+'/folders','POST',{'name':'new','parentId':self.parent})[0],423)
            self.assertEqual(self.call(prefix+'/folders/'+self.child,'PUT',{'parentId':None})[0],423)
        self.assertEqual(self.call('/internal/files/'+self.file+'/image')[0],423)

    def test_unlocks_are_session_only_and_agent_never_inherits_them(self):
        self.protect()
        self.assertEqual(self.unlock(password='wrong')[0],403)
        self.assertEqual(self.unlock()[1]['locked'],False)
        self.assertEqual(self.call('/internal/files/'+self.file)[0],200)
        self.assertEqual(self.call('/internal/files/'+self.file+'/image')[0],200)
        self.assertEqual(self.call('/internal/files/'+self.file,token='two')[0],423)
        self.assertEqual(self.call('/api/files/'+self.file)[0],423)
        self.assertEqual(self.call(self.protect_url.replace('/internal/','/api/')+'/unlock','POST',{'password':'correct'})[0],423)
        self.assertEqual(self.call('/internal/files/'+self.file+'/share','POST',{})[0],423)
        self.call(self.protect_url+'/lock','POST')
        self.assertEqual(self.call('/internal/files/'+self.file)[0],423)
        self.unlock()
        handler=self.handler('/sign-out','POST')
        handler.do_POST()
        self.assertNotIn('one',self.server.folder_unlocks)
        self.assertNotIn('one',self.server.sessions)
        self.assertEqual(self.call('/internal/files/'+self.file)[0],401)
        self.server.sessions['one']=time.monotonic()+3600
        self.assertEqual(self.call('/internal/files/'+self.file)[0],423)

    def test_nested_passwords_and_move_rules(self):
        self.protect(self.child,'nested')
        self.protect()
        self.assertEqual(self.unlock(self.child,'nested')[0],423)
        self.unlock()
        self.assertEqual(self.call('/internal/files/'+self.file)[0],423)
        self.assertEqual(self.call(self.protect_url,'PUT',{'parentId':None})[0],200)
        other=self.call('/internal/files/folders','POST',{'name':'Other'})[1]['id']
        self.assertEqual(self.call(self.protect_url,'PUT',{'parentId':other})[0],423)
        self.unlock(self.child,'nested')
        self.assertEqual(self.call('/internal/files/'+self.file)[0],200)
        self.assertEqual(self.call('/internal/files/'+self.file,'PUT',{'folderId':None})[0],200)
        self.assertEqual(self.call('/api/files/'+self.file)[0],200)
        self.call(self.protect_url+'/lock','POST')
        self.unlock()
        self.assertEqual(self.call('/internal/files/'+self.public,'PUT',{'folderId':self.child})[0],423)

    def test_change_remove_and_rate_limit(self):
        self.protect()
        self.unlock(token='one');self.unlock(token='two')
        self.assertEqual(self.call(self.protect_url+'/protection','PUT',{'password':'new','currentPassword':'wrong'})[0],403)
        self.assertEqual(self.call(self.protect_url+'/protection','PUT',{'password':'new','currentPassword':'correct'})[0],200)
        for token in ('one','two'):
            self.assertEqual(self.call('/internal/files/'+self.file,token=token)[0],423)
        self.assertEqual(self.unlock(password='correct')[0],403)
        self.assertEqual(self.unlock(password='new')[0],200)
        self.assertEqual(self.call(self.protect_url+'/protection','DELETE',{'currentPassword':'new'})[0],200)
        self.assertEqual(self.call('/api/files/'+self.file)[0],200)
        self.assertEqual(self.protect(password='')[0],400)
        self.protect()
        for _ in range(5):
            self.assertEqual(self.unlock(password='bad')[0],403)
        self.assertEqual(self.unlock()[0],429)

    def test_public_links_revoked_and_not_restored_on_unprotect(self):
        code,share=self.call('/internal/files/'+self.file+'/share','POST',{})
        self.assertEqual(code,200)
        token=share['url'].rsplit('/',1)[-1]
        self.protect()
        handler=self.handler('/s/'+token)
        file_store.public_share(handler,token)
        self.assertEqual(handler.respond.call_args.args[0],404)
        self.call(self.protect_url+'/protection','DELETE',{'currentPassword':'correct'})
        file_store.public_share(handler,token)
        self.assertEqual(handler.respond.call_args.args[0],404)
        self.call('/internal/files/'+self.public+'/share','POST',{})
        self.protect();self.unlock()
        self.call('/internal/files/'+self.public,'PUT',{'folderId':self.parent})
        self.assertIsNone(next(f for f in self.call('/internal/files')[1] if f['id']==self.public)['share'])

    def test_moving_a_subtree_into_protection_revokes_its_links(self):
        other = self.call('/internal/files/folders', 'POST', {'name': 'Incoming'})[1]['id']
        incoming = self.upload(other, 'incoming.txt')
        _, share = self.call('/internal/files/' + incoming + '/share', 'POST', {})
        token = share['url'].rsplit('/', 1)[-1]
        self.protect()
        self.unlock()
        self.assertEqual(self.call('/internal/files/folders/' + other, 'PUT', {'parentId': self.parent})[0], 200)
        handler = self.handler('/s/' + token)
        file_store.public_share(handler, token)
        self.assertEqual(handler.respond.call_args.args[0], 404)
        self.assertEqual(self.call('/api/files/' + incoming)[0], 423)

    def test_attached_gateway_upload_and_verifier_storage(self):
        self.protect()
        with closing(sqlite3.connect(file_store.database_for(self.path))) as db:
            version,salt,digest=db.execute('SELECT version,salt,digest FROM folder_protection').fetchone()
            self.assertEqual((version,len(salt),len(digest)),(1,16,32))
            self.assertNotIn(b'correct',salt+digest)
        with closing(sqlite3.connect(':memory:')) as db:
            db.execute('ATTACH DATABASE ? AS files_store',(str(file_store.database_for(self.path)),))
            with self.assertRaisesRegex(Exception,'Unlock the folder'):
                file_store.save_file(db,file_store.make_upload('new',b'x',self.child),attached=True)


if __name__=='__main__':
    unittest.main()
