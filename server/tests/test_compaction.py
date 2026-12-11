import unittest
from unittest import mock

from fastapi.testclient import TestClient

import api
from adapters.base import Reply


class FakeAdapter:
    system_prompt = None

    def __init__(self):
        self.prompt = None

    async def init(self):
        pass

    async def send(self, prompt, images=None):
        self.prompt = prompt
        return Reply(text='Goal: plan the Q3 launch.', provider='local')

    async def close(self):
        pass


class CompactionTests(unittest.TestCase):
    def setUp(self):
        token = mock.patch.object(api, 'API_TOKEN', 'a' * 64)
        token.start()
        self.addCleanup(token.stop)
        self.client = TestClient(api.app)
        self.client.headers['Authorization'] = 'Bearer ' + 'a' * 64

    def test_older_turns_become_a_brief_with_the_previous_one_folded_in(self):
        fake = FakeAdapter()
        with mock.patch.object(api, 'build_adapter', return_value=fake):
            response = self.client.post('/chats/compact', json={
                'provider': 'local', 'previous_summary': 'Earlier: user picked Postgres.',
                'turns': [{'role': 'user', 'content': 'Plan the Q3 launch'},
                          {'role': 'assistant', 'content': 'Here is a plan'}]})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {'summary': 'Goal: plan the Q3 launch.', 'turns': 2})
        self.assertIn('Earlier: user picked Postgres.', fake.prompt)
        self.assertIn('User: Plan the Q3 launch', fake.prompt)
        self.assertIn('compact', fake.system_prompt.lower())

    def test_only_the_newest_turns_that_fit_are_sent(self):
        fake = FakeAdapter()
        turns = [{'role': 'user', 'content': f'old {i} ' + 'x' * 7_900} for i in range(10)]
        with mock.patch.object(api, 'build_adapter', return_value=fake):
            response = self.client.post('/chats/compact', json={'provider': 'local', 'turns': turns})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertLess(response.json()['turns'], 10)
        self.assertIn('old 9', fake.prompt)
        self.assertNotIn('old 0 ', fake.prompt)

    def test_unknown_provider_is_rejected(self):
        response = self.client.post('/chats/compact', json={
            'provider': 'nope', 'turns': [{'role': 'user', 'content': 'hi'}]})
        self.assertEqual(response.status_code, 404)


if __name__ == '__main__':
    unittest.main()
