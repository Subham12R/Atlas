"""Model fallback: which errors switch models, history hand-off, streaming, and factory wiring."""
import asyncio
import unittest
from unittest.mock import patch

import factory
from adapters.base import AdapterCapabilities, AdapterTurn, BaseAdapter, Reply, TurnMessage
from adapters.fallback import FallbackAdapter, fallback_reason


class StatusError(Exception):
    def __init__(self, status_code, message='boom'):
        super().__init__(message)
        self.status_code = status_code


class Scripted(BaseAdapter):
    """Fails with the queued errors first, then answers with its label."""

    def __init__(self, name, model, errors=(), stream_text_before_error=False, tools=False):
        self.name, self.model = name, model
        self.errors = list(errors)
        self.history = []
        self.sent = []
        self.inits = 0
        self.stream_text_before_error = stream_text_before_error
        self.capabilities = AdapterCapabilities(tool_calls=tools)

    async def init(self):
        self.inits += 1

    async def close(self):
        pass

    async def new_chat(self):
        self.history = []

    def set_history(self, turns):
        self.history = list(turns)

    def _maybe_fail(self):
        if self.errors:
            raise self.errors.pop(0)

    async def send(self, prompt, images=None):
        self.sent.append(prompt)
        self._maybe_fail()
        text = f'{self.model} answer'
        self.history += [('user', prompt), ('assistant', text)]
        return Reply(text, self.name, {'model': self.model})

    async def send_stream(self, prompt, images=None):
        self.sent.append(prompt)
        yield {'thinking': 'hmm'}
        if self.stream_text_before_error and self.errors:
            yield 'partial '
        self._maybe_fail()
        yield f'{self.model} '
        yield 'streamed'
        self.history += [('user', prompt), ('assistant', f'{self.model} streamed')]

    async def run_turn(self, messages, tools):
        self._maybe_fail()
        return AdapterTurn(text=f'{self.model} turn')


class ClassifyTests(unittest.TestCase):
    def test_transient_errors_fall_back(self):
        for error in (StatusError(429), StatusError(503), StatusError(529), asyncio.TimeoutError(),
                      ConnectionError(), Exception('503 UNAVAILABLE: high demand'),
                      Exception('Overloaded')):
            with self.subTest(error=repr(error)):
                self.assertEqual(fallback_reason(error), 'unavailable')

    def test_other_reasons(self):
        self.assertEqual(fallback_reason(StatusError(404)), 'model_not_found')
        self.assertEqual(fallback_reason(StatusError(401)), 'auth')
        self.assertEqual(fallback_reason(ValueError('model returned no text')), 'empty_reply')

    def test_bad_requests_and_cancellation_do_not(self):
        self.assertIsNone(fallback_reason(StatusError(400, 'context length exceeded')))
        self.assertIsNone(fallback_reason(ValueError('invalid tool arguments')))
        self.assertIsNone(fallback_reason(asyncio.CancelledError()))


class FallbackAdapterTests(unittest.IsolatedAsyncioTestCase):
    async def test_busy_primary_hands_turn_and_history_to_alternate(self):
        primary = Scripted('anthropic', 'big', errors=[StatusError(529)])
        backup = Scripted('anthropic', 'small')
        adapter = FallbackAdapter(primary, [backup])
        await adapter.init()
        self.assertEqual(backup.inits, 0)  # alternates start only when needed
        adapter.set_history([('user', 'earlier'), ('assistant', 'reply')])
        reply = await adapter.send('question')
        self.assertEqual(reply.text, 'small answer')
        self.assertEqual(reply.meta['fallback'], {'from': 'anthropic:big', 'to': 'anthropic:small',
                                                  'reason': 'unavailable'})
        self.assertEqual(backup.history[:2], [('user', 'earlier'), ('assistant', 'reply')])
        self.assertEqual(adapter.last_used, 'anthropic:small')
        self.assertEqual(adapter.model, 'big')  # callers still see the user's choice

    async def test_cooldown_skips_busy_model_then_retries_it(self):
        primary = Scripted('openai', 'big', errors=[StatusError(429)])
        backup = Scripted('openai', 'small')
        adapter = FallbackAdapter(primary, [backup], cooldown=60)
        await adapter.send('one')
        await adapter.send('two')
        self.assertEqual(primary.sent, ['one'])  # still cooling down
        # The primary missed turn "one" and "two"; it is resynced before it answers again.
        adapter._candidates[0].skip_until = 0
        reply = await adapter.send('three')
        self.assertEqual(reply.text, 'big answer')
        self.assertEqual([t for t in primary.history if t[0] == 'user'],
                         [('user', 'one'), ('user', 'two'), ('user', 'three')])

    async def test_bad_request_is_not_retried_elsewhere(self):
        primary = Scripted('openai', 'big', errors=[StatusError(400)])
        backup = Scripted('openai', 'small')
        adapter = FallbackAdapter(primary, [backup])
        with self.assertRaises(StatusError):
            await adapter.send('q')
        self.assertEqual(backup.sent, [])

    async def test_last_candidate_error_is_raised(self):
        adapter = FallbackAdapter(Scripted('openai', 'a', errors=[StatusError(503)]),
                                  [Scripted('openai', 'b', errors=[StatusError(503)])])
        with self.assertRaises(StatusError):
            await adapter.send('q')

    async def test_auth_failure_skips_the_whole_provider(self):
        primary = Scripted('openai', 'big', errors=[StatusError(401)])
        same = Scripted('openai', 'small')
        other = Scripted('gemini', 'flash')
        adapter = FallbackAdapter(primary, [same, other])
        reply = await adapter.send('q')
        self.assertEqual(reply.text, 'flash answer')
        self.assertEqual(same.sent, [])

    async def test_stream_falls_back_only_before_answer_text(self):
        primary = Scripted('openai', 'big', errors=[StatusError(503)])
        adapter = FallbackAdapter(primary, [Scripted('openai', 'small')])
        pieces = [p async for p in adapter.send_stream('q')]
        self.assertIn({'fallback': {'from': 'openai:big', 'to': 'openai:small', 'reason': 'unavailable'}},
                      pieces)
        self.assertEqual(''.join(p for p in pieces if isinstance(p, str)), 'small streamed')

        midway = Scripted('openai', 'big', errors=[StatusError(503)], stream_text_before_error=True)
        backup = Scripted('openai', 'small')
        adapter = FallbackAdapter(midway, [backup])
        with self.assertRaises(StatusError):
            _ = [p async for p in adapter.send_stream('q')]
        self.assertEqual(backup.sent, [])

    async def test_tool_turns_only_use_tool_capable_models(self):
        primary = Scripted('openai', 'big', errors=[StatusError(503)], tools=True)
        no_tools = Scripted('openrouter', 'x')
        adapter = FallbackAdapter(primary, [no_tools])
        with self.assertRaises(StatusError):
            await adapter.run_turn([TurnMessage(role='user', content='q')], [{'name': 't'}])
        turn = await FallbackAdapter(Scripted('openai', 'big', errors=[StatusError(503)]),
                                     [no_tools]).run_turn([TurnMessage(role='user', content='q')], [])
        self.assertEqual(turn.text, 'x turn')

    async def test_reasoning_reaches_every_model(self):
        primary, backup = Scripted('openai', 'a'), Scripted('openai', 'b')
        adapter = FallbackAdapter(primary, [backup])
        adapter.reasoning = 'low'
        self.assertEqual((primary.reasoning, backup.reasoning), ('low', 'low'))


class FactoryChainTests(unittest.TestCase):
    def test_same_provider_next_model_by_default(self):
        with patch.object(factory, 'ATLAS_FALLBACK', True), \
                patch.object(factory, 'ATLAS_FALLBACK_PROVIDERS', ''):
            self.assertEqual(factory.fallback_chain('anthropic', 'claude-opus-5-5'),
                             [('anthropic', 'claude-sonnet-5-5')])
            self.assertEqual(factory.fallback_chain('anthropic', 'claude-opus-4-6'),
                             [('anthropic', 'claude-sonnet-4-6')])
            self.assertEqual(factory.fallback_chain('anthropic', 'claude-haiku-4-5-20251001'),
                             [('anthropic', 'claude-sonnet-4-6')])
            self.assertEqual(factory.fallback_chain('gemini', 'gemini-3.1-pro-preview'),
                             [('gemini', 'gemini-3.8-flash')])
            self.assertEqual(factory.fallback_chain('openai', 'gpt-5-custom'),
                             [('openai', factory.MODELS['openai'][0])])
            self.assertEqual(factory.fallback_chain('openrouter', 'x/y'), [])

    def test_cross_provider_is_opt_in_and_never_from_local(self):
        with patch.object(factory, 'ATLAS_FALLBACK', True), \
                patch.object(factory, 'ATLAS_FALLBACK_PROVIDERS', 'gemini:gemini-2.5-flash, local, openai'):
            self.assertEqual(factory.fallback_chain('anthropic', 'claude-opus-4-6'),
                             [('anthropic', 'claude-sonnet-4-6'), ('gemini', 'gemini-2.5-flash'),
                              ('openai', None)])
            self.assertEqual(factory.fallback_chain('local', 'llama'), [])
        with patch.object(factory, 'ATLAS_FALLBACK', False):
            self.assertEqual(factory.fallback_chain('anthropic', 'claude-opus-4-6'), [])

    def test_missing_keys_leave_a_plain_adapter(self):
        def build(provider, anonymous=False, model=None):
            if model == 'claude-haiku-4-5-20251001':
                raise factory.AuthMissing('no key')
            return Scripted(provider, model)
        with patch.object(factory, 'build_adapter', side_effect=build), \
                patch.object(factory, 'ATLAS_FALLBACK', True), \
                patch.object(factory, 'ATLAS_FALLBACK_PROVIDERS', ''):
            self.assertIsInstance(factory.build_chat_adapter('anthropic', model='claude-sonnet-4-6'), Scripted)
            wrapped = factory.build_chat_adapter('anthropic', model='claude-opus-4-6')
            self.assertIsInstance(wrapped, FallbackAdapter)
            self.assertEqual(wrapped.fallback_labels, ['anthropic:claude-sonnet-4-6'])

    def test_system_prompt_propagates_to_all_candidates(self):
        primary = Scripted('anthropic', 'claude-sonnet-5-5')
        backup = Scripted('anthropic', 'claude-haiku-5-5')
        wrapped = FallbackAdapter(primary, [backup])
        wrapped.system_prompt = 'Output <article> HTML only.'
        self.assertEqual(wrapped.system_prompt, 'Output <article> HTML only.')
        self.assertEqual(primary.system_prompt, 'Output <article> HTML only.')
        self.assertEqual(backup.system_prompt, 'Output <article> HTML only.')


if __name__ == '__main__':
    unittest.main()
