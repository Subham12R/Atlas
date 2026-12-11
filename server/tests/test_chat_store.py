import os
import sqlite3
import tempfile
import unittest

import chat_store


class ChatStoreTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, 'chats.db')
        self._saved = (chat_store._DB_PATH, chat_store._conn)
        chat_store._DB_PATH, chat_store._conn = self.path, None

    def tearDown(self):
        if chat_store._conn is not None:
            chat_store._conn.close()
        chat_store._DB_PATH, chat_store._conn = self._saved
        self.dir.cleanup()

    def test_round_trips_fields_without_their_own_column(self):
        message = {
            'id': 'm1', 'sender': 'assistant', 'content': 'Here is the PDF.', 'timestamp': '01:24',
            'tool': 'createPdf', 'model': 'claude-sonnet-5-5',
            'document': {'requestId': 'r1', 'docId': 'doc-r1', 'format': 'pdf',
                         'title': 'Artifacts', 'status': 'ready'},
            'trace': [{'label': 'web search', 'status': 'done'}],
            'request': {'tool': 'createPdf', 'mode': 'auto', 'provider': 'auto', 'model': None},
        }
        chat_store.save_chats([{
            'id': 'c1', 'title': 'PDF', 'isPinned': False, 'timestamp': 'now',
            'provider': 'anthropic', 'sessionId': None, 'threadId': 't1',
            'model': 'claude-sonnet-5-5', 'autoModel': True, 'isSending': True, 'queuedCount': 2,
            'messages': [message],
        }])
        chat_store._conn.close()
        chat_store._conn = None

        [chat] = chat_store.get_chats()
        self.assertEqual(chat['model'], 'claude-sonnet-5-5')
        self.assertTrue(chat['autoModel'])
        self.assertNotIn('isSending', chat)
        self.assertNotIn('queuedCount', chat)
        [saved] = chat['messages']
        for key in ('document', 'trace', 'request', 'model', 'content', 'tool'):
            self.assertEqual(saved[key], message[key], key)

    def test_adds_extra_columns_to_an_existing_database(self):
        old = sqlite3.connect(self.path)
        old.executescript("""
            CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT NOT NULL, is_pinned INTEGER DEFAULT 0,
                                timestamp TEXT NOT NULL, provider TEXT, session_id TEXT, thread_id TEXT);
            CREATE TABLE messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, sender TEXT NOT NULL,
                                   content TEXT NOT NULL, timestamp TEXT NOT NULL, provider TEXT,
                                   latency_ms INTEGER, is_new INTEGER DEFAULT 0, tool TEXT,
                                   sources TEXT, attachments TEXT,
                                   FOREIGN KEY(chat_id) REFERENCES chats(id) ON DELETE CASCADE);
            INSERT INTO chats VALUES ('c0', 'Old', 0, 'then', 'local', NULL, NULL);
            INSERT INTO messages VALUES ('m0', 'c0', 'user', 'hi', 'then', NULL, NULL, 0, NULL, NULL, NULL);
        """)
        old.commit()
        old.close()

        [chat] = chat_store.get_chats()
        self.assertEqual(chat['messages'][0]['content'], 'hi')
        chat['messages'][0]['thinking'] = 'kept'
        chat_store.save_chats([chat])
        self.assertEqual(chat_store.get_chats()[0]['messages'][0]['thinking'], 'kept')


if __name__ == '__main__':
    unittest.main()
