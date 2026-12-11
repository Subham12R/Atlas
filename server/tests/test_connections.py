import asyncio
import os
import tempfile
import types
import unittest
from unittest import mock

import httpx

os.environ.setdefault('CREDENTIALS_DB_PATH', os.path.join(tempfile.mkdtemp(), 'creds.db'))

import connections  # noqa: E402
from tools import apps  # noqa: E402


def _store():
    data = {}
    return mock.patch.multiple(
        connections.credentials_store,
        get_value=lambda key: data.get(key),
        set_many=lambda values: data.update(values),
        delete=lambda key: data.pop(key, None),
    ), data


class ConnectionsTests(unittest.TestCase):
    def setUp(self):
        self.patch, self.data = _store()
        self.patch.start()
        connections.clear_cache()

    def tearDown(self):
        self.patch.stop()

    def _transport(self, handler):
        real = httpx.AsyncClient

        def client(**kwargs):
            return real(transport=httpx.MockTransport(handler), **kwargs)
        return mock.patch.object(connections.httpx, 'AsyncClient', side_effect=client)

    def test_status_without_key_lists_featured(self):
        result = asyncio.run(connections.status())
        self.assertFalse(result['configured'])
        self.assertIn('gmail', [t['slug'] for t in result['toolkits']])
        self.assertFalse(any(t['connected'] for t in result['toolkits']))

    def test_status_marks_connected_and_keeps_user_id_stable(self):
        self.data[connections.KEY] = 'k' * 12
        seen = []

        def handler(request):
            seen.append(request)
            return httpx.Response(200, json={'items': [
                {'id': 'ca_1', 'status': 'ACTIVE', 'toolkit': {'slug': 'gmail'}},
                {'id': 'ca_2', 'status': 'ACTIVE', 'toolkit': {'slug': 'jira'}}]})
        with self._transport(handler):
            result = asyncio.run(connections.status())
            asyncio.run(connections.status())
        by = {t['slug']: t['connected'] for t in result['toolkits']}
        self.assertTrue(by['gmail'])
        self.assertFalse(by['slack'])
        self.assertTrue(by['jira'])  # connected outside the featured list still shows
        self.assertEqual(seen[0].headers['x-api-key'], 'k' * 12)
        users = {r.url.params.get('user_ids') for r in seen}
        self.assertEqual(len(users), 1)

    def test_rejected_key_is_readable(self):
        self.data[connections.KEY] = 'k' * 12
        with self._transport(lambda r: httpx.Response(401, json={})):
            with self.assertRaisesRegex(connections.ConnectionError_, 'rejected'):
                asyncio.run(connections.status())

    def test_validate_key_format_cleans_and_rejects_wrong_key_types(self):
        self.assertEqual(connections.validate_key_format('  "ak_test_12345"  '), 'ak_test_12345')
        for wrong_prefix in ('ck_consumer_12345', 'uak_user_12345', 'org_company_12345', 'oak_org_12345'):
            with self.assertRaises(connections.ConnectionError_) as ctx:
                connections.validate_key_format(wrong_prefix)
            self.assertIn('Project API key', str(ctx.exception))
            self.assertIn('ak_', str(ctx.exception))
            if wrong_prefix.startswith('ck_'):
                self.assertIn('Consumer', str(ctx.exception))

    def test_fail_surfaces_401_detail_and_403_permission(self):
        self.data[connections.KEY] = 'ak_test_12345'
        with self._transport(lambda r: httpx.Response(
            401, json={'error': {'message': 'Invalid API key: ak_**test'}}
        )):
            with self.assertRaises(connections.ConnectionError_) as ctx:
                asyncio.run(connections.status())
            msg = str(ctx.exception)
            self.assertIn('rejected', msg)
            self.assertIn('Invalid API key', msg)
            self.assertIn('ak_', msg)

        with self._transport(lambda r: httpx.Response(403, json={'error': {'message': 'Forbidden'}})):
            with self.assertRaises(connections.ConnectionError_) as ctx:
                asyncio.run(connections.status())
            self.assertIn('permission', str(ctx.exception).lower())

    def test_connect_link_requires_https_redirect(self):
        self.data[connections.KEY] = 'k' * 12

        def handler(request):
            if request.url.path.endswith('/session'):
                return httpx.Response(200, json={'session_id': 's1'})
            return httpx.Response(200, json={'redirect_url': 'https://connect.composio.dev/x',
                                             'connected_account_id': 'ca_9'})
        with self._transport(handler):
            link = asyncio.run(connections.connect_link('gmail'))
        self.assertEqual(link['connected_account_id'], 'ca_9')

        def bad(request):
            if request.url.path.endswith('/session'):
                return httpx.Response(200, json={'session_id': 's1'})
            return httpx.Response(200, json={'redirect_url': 'javascript:alert(1)'})
        with self._transport(bad):
            with self.assertRaises(connections.ConnectionError_):
                asyncio.run(connections.connect_link('gmail'))

    def test_only_read_only_tools_are_exposed_and_callable(self):
        tools = [
            types.SimpleNamespace(name='GMAIL_FETCH_EMAILS', description='Fetch', input_schema={},
                                  annotations=types.SimpleNamespace(read_only_hint=True)),
            types.SimpleNamespace(name='GMAIL_SEND_EMAIL', description='Send', input_schema={},
                                  annotations=types.SimpleNamespace(read_only_hint=False)),
            types.SimpleNamespace(name='GMAIL_UNMARKED', description='?', input_schema={}, annotations=None),
        ]

        async def fake_with_mcp(work, toolkit, preload=None):
            session = mock.AsyncMock()
            session.list_tools.return_value = types.SimpleNamespace(tools=tools, next_cursor=None)
            session.call_tool.return_value = types.SimpleNamespace(
                is_error=False, structured_content={'messages': []}, content=[])
            return await work(session)

        accounts = mock.AsyncMock(return_value=[{'id': 'ca1', 'toolkit': 'gmail'}])
        with mock.patch.object(connections, '_with_mcp', fake_with_mcp), \
                mock.patch.object(connections, 'active_accounts', accounts):
            names = [t['name'] for t in asyncio.run(connections.read_tools())]
            self.assertEqual(names, ['GMAIL_FETCH_EMAILS'])
            self.assertEqual(asyncio.run(connections.run_read_tool('GMAIL_FETCH_EMAILS', {})),
                             {'result': {'messages': []}})
            with self.assertRaisesRegex(connections.ConnectionError_, 'read-only'):
                asyncio.run(connections.run_read_tool('GMAIL_SEND_EMAIL', {'to': 'x'}))
            # A write runs only when the caller says the user approved it.
            self.assertEqual(asyncio.run(connections.run_tool('GMAIL_SEND_EMAIL', {'to': 'x'}, allow_write=True)),
                             {'result': {'messages': []}})
            all_names = [t['name'] for t in asyncio.run(connections.read_tools(include_writes=True))]
            self.assertIn('GMAIL_SEND_EMAIL', all_names)

    def test_one_failing_app_does_not_hide_the_others(self):
        connections.clear_cache()
        gmail = [types.SimpleNamespace(name='GMAIL_FETCH_EMAILS', description='Fetch', input_schema={},
                                       annotations=types.SimpleNamespace(read_only_hint=True))]
        github = [types.SimpleNamespace(name='GITHUB_LIST_REPOS', description='List', input_schema={},
                                        annotations=types.SimpleNamespace(read_only_hint=True))]
        preloads = []

        async def fake_with_mcp(work, toolkit, preload=None):
            preloads.append((toolkit, preload))
            if toolkit == 'github' and preload is None:
                raise connections.ConnectionError_('Github tools are unavailable right now (SSE stream ended).')
            if toolkit == 'github' and 'GITHUB_BAD' in preload:
                raise connections.ConnectionError_('Could not open the app tools session: '
                                                   'Invalid preload tool slugs: GITHUB_BAD.')
            session = mock.AsyncMock()
            session.list_tools.return_value = types.SimpleNamespace(
                tools=gmail if toolkit == 'gmail' else github, next_cursor=None)
            return await work(session)

        accounts = mock.AsyncMock(return_value=[{'id': 'a', 'toolkit': 'gmail'}, {'id': 'b', 'toolkit': 'github'}])
        important = mock.AsyncMock(return_value=['GITHUB_LIST_REPOS', 'GITHUB_BAD'])
        with mock.patch.object(connections, '_with_mcp', fake_with_mcp), \
                mock.patch.object(connections, 'active_accounts', accounts), \
                mock.patch.object(connections, '_important_tools', important):
            tools = asyncio.run(connections.read_tools(refresh=True))
        self.assertEqual({t['name']: t['toolkit'] for t in tools},
                         {'GMAIL_FETCH_EMAILS': 'gmail', 'GITHUB_LIST_REPOS': 'github'})
        self.assertIn(('github', ['GITHUB_LIST_REPOS']), preloads)  # retried without the rejected slug
        self.assertEqual(connections.unavailable_apps(), {})
        connections.clear_cache()

    def test_app_tool_reports_missing_key(self):
        result = asyncio.run(apps.app_tools(None, apps.AppToolsInput()))
        self.assertIn('Composio API key', result.summary)


if __name__ == '__main__':
    unittest.main()
