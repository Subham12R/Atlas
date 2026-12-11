"""Regressions from the Dec 2026 chat audit: failures users saw in real chats."""
import asyncio
import json
import time
import types
import unittest
from unittest.mock import patch

import httpx
import openai

import api
import imagegen
from adapters.base import AdapterCapabilities, AdapterTurn, ToolCall
from agents.runner import run_tool_loop
from tools.contracts import TextAttachment, ToolContext
from tools.local_search import AttachmentReadInput, read_attached_file


def _context(**kw):
    return ToolContext(run_id='r1', allowed_tools=frozenset({'read_attached_file', 'search_attached_files'}),
                       deadline=time.monotonic() + 60, cancelled=asyncio.Event(), **kw)


README = TextAttachment(id='3f2c-uuid', name='README.md', mime='text/plain', content='# Atlas\nMemory engine notes')


class AttachmentToolTests(unittest.TestCase):
    def test_reads_an_attachment_by_its_file_name(self):
        context = _context(attachments={README.id: README})
        result = asyncio.run(read_attached_file(context, AttachmentReadInput(attachment_id='readme.md')))
        self.assertIn('Memory engine', result.data['text'])

    def test_a_bad_tool_call_is_returned_to_the_model_instead_of_ending_the_run(self):
        context = _context(attachments={README.id: README})
        seen = {}

        class Writer:
            model = 'm'
            capabilities = AdapterCapabilities(tool_calls=True)

            def __init__(self):
                self.turns = iter([
                    AdapterTurn('', (ToolCall('c1', 'read_attached_file', '{"attachment_id": "notes.txt"}'),)),
                    AdapterTurn('Answered without the missing file.'),
                ])

            async def run_turn(self, messages, tools):
                seen['system'] = messages[0].content
                seen['last'] = messages[-1]
                return next(self.turns)

        answer = asyncio.run(run_tool_loop(Writer(), 'summarise my files', context, lambda event: None))
        self.assertEqual(answer, 'Answered without the missing file.')
        self.assertIn('"3f2c-uuid"', seen['system'])  # the model is told the real ids
        self.assertIn('README.md', json.loads(seen['last'].content)['error'])


class ErrorMessageTests(unittest.TestCase):
    def test_names_lm_studio_when_it_is_not_running(self):
        error = openai.APIConnectionError(request=httpx.Request('POST', 'http://localhost:1234/v1/chat/completions'))
        self.assertEqual(api._err_detail(error),
                         "Couldn't reach LM Studio at http://localhost:1234. Start it and load a model, "
                         'or choose another model.')
        self.assertTrue(api._is_provider_error(error))

    def test_names_the_host_for_a_cloud_connection_error(self):
        error = openai.APIConnectionError(request=httpx.Request('POST', 'https://api.groq.com/openai/v1/x'))
        self.assertIn('api.groq.com', api._err_detail(error))

    def test_plain_bugs_are_not_shown_as_provider_errors(self):
        self.assertFalse(api._is_provider_error(KeyError('x')))


class GeminiImageTests(unittest.TestCase):
    def test_gemini_image_models_use_generate_content(self):
        part = types.SimpleNamespace(inline_data=types.SimpleNamespace(data=b'png-bytes', mime_type='image/png'))
        response = types.SimpleNamespace(candidates=[types.SimpleNamespace(content=types.SimpleNamespace(parts=[part]))])
        calls = {}

        async def generate_content(**kw):
            calls.update(kw)
            return response

        client = types.SimpleNamespace(aio=types.SimpleNamespace(models=types.SimpleNamespace(
            generate_content=generate_content)))
        with patch.object(imagegen.genai, 'Client', return_value=client):
            images = asyncio.run(imagegen.generate_gemini_image('key', 'a fox', 'gemini-3.1-flash-image'))
        self.assertEqual(calls['model'], 'gemini-3.1-flash-image')
        self.assertEqual(calls['config'].response_modalities, ['IMAGE'])
        self.assertEqual(images, [{'data': 'cG5nLWJ5dGVz', 'mime': 'image/png'}])


if __name__ == '__main__':
    unittest.main()


class AppWriteApprovalTests(unittest.TestCase):
    def _run(self, approve: bool, confirm: bool = True):
        from agents import runner
        from tools.contracts import ToolResult
        from tools.registry import ToolRegistry, ToolSpec
        from tools.apps import AppWriteInput
        ran = []

        async def write(ctx, params):
            ran.append(params.tool)
            return ToolResult(summary='sent', data={})

        registry = ToolRegistry([ToolSpec(name='app_write', input_model=AppWriteInput, handler=write, effect='write')])
        args = json.dumps({'tool': 'GMAIL_SEND_EMAIL', 'arguments': {'to': 'a@b.c'}, 'summary': 'Send the Q3 plan to a@b.c'})

        class Writer:
            model = 'm'
            capabilities = AdapterCapabilities(tool_calls=True)

            def __init__(self):
                self.turns = iter([AdapterTurn('', (ToolCall('w1', 'app_write', args),)), AdapterTurn('done')])
                self.last = None

            async def run_turn(self, messages, tools):
                self.last = messages[-1]
                return next(self.turns)

        context = ToolContext(run_id='run9', allowed_tools=frozenset({'app_write'}),
                              deadline=time.monotonic() + 60, cancelled=asyncio.Event(),
                              confirm_changes=confirm)
        events = []

        def emit(event):
            events.append(event)
            if event['type'] == 'approval.required':
                asyncio.get_running_loop().call_soon(runner.resolve_approval, 'run9', 'w1', approve)

        writer = Writer()
        with patch('agents.runner.default_registry', return_value=registry):
            answer = asyncio.run(run_tool_loop(writer, 'email the plan', context, emit))
        return answer, ran, events, writer.last

    def test_an_approved_write_runs_once(self):
        answer, ran, events, _ = self._run(True)
        self.assertEqual((answer, ran), ('done', ['GMAIL_SEND_EMAIL']))
        required = next(e for e in events if e['type'] == 'approval.required')
        self.assertEqual(required['summary'], 'Send the Q3 plan to a@b.c')

    def test_a_declined_write_never_runs(self):
        answer, ran, events, last = self._run(False)
        self.assertEqual(ran, [])
        self.assertIn('declined', json.loads(last.content)['error'])
        self.assertIn({'type': 'approval.resolved', 'run_id': 'run9', 'call_id': 'w1', 'approved': False}, events)

    def test_with_confirmations_off_a_write_runs_without_asking(self):
        answer, ran, events, _ = self._run(False, confirm=False)
        self.assertEqual((answer, ran), ('done', ['GMAIL_SEND_EMAIL']))
        self.assertFalse(any(e['type'] == 'approval.required' for e in events))
        resolved = next(e for e in events if e['type'] == 'approval.resolved')
        self.assertTrue(resolved['approved'] and resolved['automatic'])
