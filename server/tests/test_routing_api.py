import unittest
import asyncio
from unittest.mock import patch

from fastapi.testclient import TestClient
import api


class RoutingApiTests(unittest.TestCase):
    def test_autoroute_is_authenticated_local_only_and_explainable(self):
        with patch.object(api, 'API_TOKEN', 'a' * 64), \
             patch.object(api.credentials_store, 'get_value',
                          side_effect=lambda key: 'installed:7b' if key == 'LOCAL_LLM_MODEL' else ''), \
             patch.object(api, '_local_base_url', return_value='http://127.0.0.1:11434/v1'), \
             patch.object(api, '_local_reachable', return_value=True), \
             TestClient(api.app) as client:
            body = {'prompt': 'Fix this function', 'mode': 'auto'}
            self.assertEqual(client.post('/routing/turn', json=body).status_code, 401)
            headers = {'Authorization': 'Bearer ' + 'a' * 64}
            result = client.post('/routing/turn', json=body, headers=headers)
            self.assertEqual(result.status_code, 200)
            self.assertEqual({k: result.json()[k] for k in ('state', 'mode', 'provider', 'model')},
                             {'state': 'ready', 'mode': 'coding', 'provider': 'local', 'model': 'installed:7b'})
            self.assertTrue(result.json()['reason'])
            forbidden = client.post('/routing/turn', json={**body, 'preference': {'provider': 'openai', 'model': 'gpt-4o'}}, headers=headers)
            self.assertEqual(forbidden.json()['state'], 'no_eligible_model')
            self.assertIsNone(forbidden.json()['provider'])
            self.assertEqual(client.post('/routing/turn', json={**body, 'mode': 'unknown'}, headers=headers).status_code, 422)

    def test_explicitly_preferred_configured_cloud_model_is_eligible_in_auto(self):
        def configured(key):
            return 'configured-key' if key in ('OPENAI_API_KEY', 'ANTHROPIC_API_KEY',
                                               'GEMINI_API_KEY', 'OPENROUTER_API_KEY') else ''

        with patch.object(api, 'API_TOKEN', 'a' * 64), \
             patch.object(api.credentials_store, 'get_value', side_effect=configured), \
             patch.object(api, '_local_base_url', return_value='http://127.0.0.1:11434/v1'), \
             patch.object(api, '_local_reachable', return_value=True), \
             patch.object(api, '_discover_local_models', return_value=[]), \
             TestClient(api.app) as client:
            headers = {'Authorization': 'Bearer ' + 'a' * 64}
            request = {'prompt': 'Fix this function', 'mode': 'auto'}
            for provider, model in (('openai', 'gpt-4o'), ('anthropic', 'claude-sonnet-5-5'),
                                    ('gemini', 'gemini-2.5-flash'), ('openrouter', 'openai/gpt-4o')):
                with self.subTest(provider=provider):
                    selected = client.post('/routing/turn', json={**request, 'preference': {
                        'provider': provider, 'model': ''}}, headers=headers)
                    self.assertEqual((selected.json()['state'], selected.json()['mode'],
                                      selected.json()['provider'], selected.json()['model']),
                                     ('ready', 'coding', provider, model))
            for provider, model in (('anthropic', 'claude-sonnet-5-5'), ('gemini', 'gemini-3.8-flash')):
                with self.subTest(explicit=(provider, model)):
                    selected = client.post('/routing/turn', json={**request, 'preference': {
                        'provider': provider, 'model': model}}, headers=headers)
                    self.assertEqual((selected.json()['state'], selected.json()['provider'],
                                      selected.json()['model']),
                                     ('ready', provider, model))
            unselected = client.post('/routing/turn', json=request, headers=headers)
            self.assertEqual(unselected.json()['state'], 'no_eligible_model')
            with patch.object(api.credentials_store, 'get_value', return_value=''):
                unconfigured = client.post('/routing/turn', json={**request, 'preference': {
                    'provider': 'anthropic', 'model': ''}}, headers=headers)
            self.assertEqual(unconfigured.json()['state'], 'no_eligible_model')

    def test_discovered_local_model_is_eligible_without_saved_default(self):
        with patch.object(api, 'API_TOKEN', 'a' * 64), \
             patch.object(api.credentials_store, 'get_value', return_value=''), \
             patch.object(api, '_local_base_url', return_value='http://127.0.0.1:11434/v1'), \
             patch.object(api, '_discover_local_models', return_value=['installed:7b', 'embed-small']), \
             TestClient(api.app) as client:
            result = client.post('/routing/turn', json={'prompt': 'Fix this function', 'preference':
                                 {'provider': 'local', 'model': 'installed:7b'}},
                                 headers={'Authorization': 'Bearer ' + 'a' * 64})
            self.assertEqual(result.json()['model'], 'installed:7b')
            blocked = client.post('/routing/turn', json={'prompt': 'Fix this function', 'preference':
                                  {'provider': 'local', 'model': 'embed-small'}},
                                  headers={'Authorization': 'Bearer ' + 'a' * 64})
            self.assertEqual(blocked.json()['state'], 'no_eligible_model')

    def test_auto_disables_cloud_summarizer_before_local_turn(self):
        class LocalWriter:
            name = 'local'
            _client = type('Client', (), {'base_url': 'http://127.0.0.1:11434/v1'})()
        class BrainLike:
            provider = 'local'
            adapter = LocalWriter()
            summarizer = object()
            auto_summary = True
            async def send(self, *_):
                if self.auto_summary:
                    raise AssertionError('cloud summarizer would receive this turn')
                return type('Reply', (), {'text': 'safe', 'provider': 'local', 'meta': None})()
        session = BrainLike()
        api.SESSIONS['local-fixture'] = (session, asyncio.Lock())
        try:
            with patch.object(api, 'API_TOKEN', 'a' * 64), TestClient(api.app) as client:
                result = client.post('/sessions/local-fixture/messages', json={'prompt': 'hello'},
                                     headers={'Authorization': 'Bearer ' + 'a' * 64})
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json()['text'], 'safe')
                self.assertFalse(session.auto_summary)
        finally:
            api.SESSIONS.pop('local-fixture', None)

    def test_remote_local_adapter_is_not_an_auto_escape_hatch(self):
        with patch.object(api, 'API_TOKEN', 'a' * 64), \
             patch.object(api.credentials_store, 'get_value', return_value='installed:7b'), \
             patch.object(api, '_local_base_url', return_value='https://remote.example/v1'), \
             TestClient(api.app) as client:
            result = client.post('/routing/turn', json={'prompt': 'Fix this function'},
                                 headers={'Authorization': 'Bearer ' + 'a' * 64})
            self.assertEqual(result.json()['state'], 'no_eligible_model')
        class RemoteAdapter:
            name = 'local'
            _client = type('Client', (), {'base_url': 'https://remote.example/v1'})()
        api.SESSIONS['remote-fixture'] = (RemoteAdapter(), asyncio.Lock())
        try:
            with patch.object(api, 'API_TOKEN', 'a' * 64), TestClient(api.app) as client:
                response = client.post('/sessions/remote-fixture/messages',
                    json={'prompt': 'hello'}, headers={'Authorization': 'Bearer ' + 'a' * 64})
                self.assertEqual(response.status_code, 403)
        finally:
            api.SESSIONS.pop('remote-fixture', None)

    def test_direct_auto_turn_cannot_bypass_local_only_policy(self):
        class CloudAdapter:
            name = 'openai'
            async def send(self, *_):
                raise AssertionError('cloud send must not be invoked')
            async def send_stream(self, *_):
                raise AssertionError('cloud stream must not be invoked')
                yield ''
        api.SESSIONS['cloud-fixture'] = (CloudAdapter(), asyncio.Lock())
        try:
            with patch.object(api, 'API_TOKEN', 'a' * 64), TestClient(api.app) as client:
                headers = {'Authorization': 'Bearer ' + 'a' * 64}
                for path in ('messages', 'messages/stream'):
                    response = client.post('/sessions/cloud-fixture/' + path,
                                           json={'prompt': 'hello', 'mode': 'auto'}, headers=headers)
                    self.assertEqual(response.status_code, 403)
                once = client.post('/chat', json={'prompt': 'hello', 'mode': 'auto',
                                                  'provider': 'openai'}, headers=headers)
                self.assertEqual(once.status_code, 403)
        finally:
            api.SESSIONS.pop('cloud-fixture', None)

    def test_unconfigured_local_model_never_silently_routes_cloud(self):
        with patch.object(api, 'API_TOKEN', 'a' * 64), \
             patch.object(api.credentials_store, 'get_value', return_value=''), \
             patch.object(api, '_local_base_url', return_value='http://127.0.0.1:11434/v1'), \
             patch.object(api, '_local_reachable', return_value=True), \
             patch.object(api, '_discover_local_models', return_value=[]), \
             TestClient(api.app) as client:
            result = client.post('/routing/turn', json={'prompt': 'hello'},
                                 headers={'Authorization': 'Bearer ' + 'a' * 64})
            self.assertEqual(result.json()['state'], 'no_eligible_model')

    def test_auto_tool_routing_and_permission_levels(self):
        import auto_route
        from policy import ExecutionMode, ExecutionPolicy, ModelCandidate

        candidates = [
            ModelCandidate('anthropic', 'claude-sonnet-5-5',
                           frozenset({'research', 'coding', 'documentation', 'tools'}), False)
        ]
        policy = ExecutionPolicy(allow_cloud=True)

        apps_route = auto_route.route_turn(
            'Check my gmail for updates', ExecutionMode.AUTO, 'chat',
            candidates, policy, None, 'medium', search_key=True, apps_configured=True
        )
        self.assertEqual(apps_route['tool'], 'safeTools')
        self.assertEqual(apps_route['tool_permission']['scope'], 'apps')
        self.assertEqual(apps_route['tool_permission']['level'], 'auto')  # reads are allowed; changes ask per call

        deep_route = auto_route.route_turn(
            'Run deep research on React 19 caching', ExecutionMode.AUTO, 'chat',
            candidates, policy, None, 'medium', search_key=True, apps_configured=False
        )
        self.assertEqual(deep_route['tool'], 'deepResearch')
        self.assertEqual(deep_route['tool_permission']['scope'], 'deep_research')
        self.assertEqual(deep_route['tool_permission']['level'], 'ask')

        local_route = auto_route.route_turn(
            'Calculate 128 * 45', ExecutionMode.AUTO, 'chat',
            candidates, policy, None, 'medium', search_key=False, apps_configured=False
        )
        self.assertEqual(local_route['tool'], 'safeTools')
        self.assertEqual(local_route['tool_permission']['scope'], 'local_tools')
        self.assertEqual(local_route['tool_permission']['level'], 'auto')


class LocalOfflineRoutingTests(unittest.TestCase):
    """A local server that isn't running must not be routed to; Auto with cloud allowed must
    actually use cloud for real work."""

    def _client(self, reachable: bool, keys=('OPENAI_API_KEY',)):
        def value(key):
            if key == 'LOCAL_LLM_MODEL':
                return 'google/gemma-4-12b-qat'
            return 'configured-key' if key in keys else ''
        stack = [patch.object(api, 'API_TOKEN', 'a' * 64),
                 patch.object(api.credentials_store, 'get_value', side_effect=value),
                 patch.object(api, '_local_base_url', return_value='http://localhost:1234/v1'),
                 patch.object(api, '_local_reachable', return_value=reachable)]
        for p in stack:
            p.start()
            self.addCleanup(p.stop)
        client = TestClient(api.app)
        self.addCleanup(client.close)
        return client, {'Authorization': 'Bearer ' + 'a' * 64}

    def test_offline_local_server_asks_to_load_instead_of_failing(self):
        client, headers = self._client(reachable=False, keys=())
        decision = client.post('/routing/turn', json={'prompt': 'hi'}, headers=headers).json()
        self.assertEqual(decision['state'], 'local_offline')
        self.assertEqual(decision['local_offline'], {'url': 'http://localhost:1234/v1',
                                                     'model': 'google/gemma-4-12b-qat', 'app': 'LM Studio'})
        self.assertIn("LM Studio isn't running", decision['reason'])

    def test_offline_local_with_cloud_allowed_routes_to_cloud(self):
        client, headers = self._client(reachable=False)
        decision = client.post('/routing/turn', json={'prompt': 'hi', 'allow_cloud': True}, headers=headers).json()
        self.assertIn(decision['state'], ('ready', 'degraded'))  # both run; degraded = unsure of intent
        self.assertEqual(decision['provider'], 'openai')
        self.assertIn('local_offline', decision)

    def test_cloud_allowed_sends_real_work_to_cloud_and_keeps_quick_chat_local(self):
        client, headers = self._client(reachable=True)
        quick = client.post('/routing/turn', json={'prompt': 'hi', 'allow_cloud': True}, headers=headers).json()
        self.assertEqual(quick['provider'], 'local')
        work = client.post('/routing/turn', json={'prompt': 'Compare these two papers', 'allow_cloud': True,
                                                   'has_attachments': True}, headers=headers).json()
        self.assertEqual(work['provider'], 'openai')
        self.assertIn('cloud allowed for this task', work['reason'])
