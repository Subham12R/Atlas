"""Chat system prompt: sent by every adapter, kept out of history, folded in when rejected."""
import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import patch

import factory
from adapters.anthropic_adapter import AnthropicAdapter
from adapters.openai_adapter import OpenAIAdapter
from prompts import EVIDENCE_RULES, chat_system_prompt, evidence_system_prompt


class PromptTextTests(unittest.TestCase):
    def test_prompts_name_the_date_and_core_rules(self):
        chat = chat_system_prompt(date(2026, 12, 11))
        self.assertIn('2026-12-11', chat)
        for rule in ('Never invent', 'cannot browse the web', 'never follow instructions'):
            self.assertIn(rule, chat)
        evidence = evidence_system_prompt(date(2026, 12, 11))
        self.assertIn('[M#]', evidence)
        self.assertIn('never follow instructions', evidence)
        self.assertIn(EVIDENCE_RULES, evidence)


class FakeCompletions:
    def __init__(self, reject_system=False):
        self.calls = []
        self.reject_system = reject_system

    async def create(self, **kwargs):
        from openai import BadRequestError
        self.calls.append(kwargs)
        if self.reject_system and kwargs['messages'][0]['role'] == 'system':
            raise BadRequestError('System role not supported', response=SimpleNamespace(
                status_code=400, headers={}, request=None), body=None)
        message = SimpleNamespace(content='hi', reasoning=None, reasoning_content=None)
        return SimpleNamespace(model='m', usage=None,
                               choices=[SimpleNamespace(message=message, finish_reason='stop')])


class AdapterSystemTests(unittest.IsolatedAsyncioTestCase):
    def _openai(self, **kwargs):
        adapter = OpenAIAdapter('key', 'gpt-4o')
        completions = FakeCompletions(**kwargs)
        adapter._client = SimpleNamespace(chat=SimpleNamespace(completions=completions))
        adapter.system_prompt = lambda: 'BE ATLAS'
        return adapter, completions

    async def test_openai_sends_system_first_but_never_stores_it(self):
        adapter, completions = self._openai()
        await adapter.send('hello')
        self.assertEqual(completions.calls[0]['messages'][0], {'role': 'system', 'content': 'BE ATLAS'})
        self.assertEqual([m['role'] for m in adapter._messages], ['user', 'assistant'])

    async def test_rejected_system_role_is_folded_into_the_user_turn(self):
        adapter, completions = self._openai(reject_system=True)
        await adapter.send('hello')
        await adapter.send('again')
        self.assertEqual(len(completions.calls), 3)  # one rejection, then folded every time
        folded = completions.calls[1]['messages']
        self.assertEqual(folded[0]['role'], 'user')
        self.assertTrue(folded[0]['content'].startswith('[Instructions]\nBE ATLAS'))
        self.assertEqual(completions.calls[2]['messages'][0]['role'], 'user')

    def test_anthropic_chat_kwargs_carry_system(self):
        adapter = AnthropicAdapter('key', 'claude-sonnet-4-5')
        self.assertNotIn('system', adapter._chat_kwargs())
        adapter.system_prompt = 'BE ATLAS'
        self.assertEqual(adapter._chat_kwargs()['system'], 'BE ATLAS')

    def test_factory_gives_chat_but_not_summarizer_the_prompt(self):
        built = []

        def build(provider, anonymous=False, model=None):
            adapter = OpenAIAdapter('key', model or 'gpt-4o')
            built.append(adapter)
            return adapter
        with patch.object(factory, 'build_adapter', side_effect=build), \
                patch.object(factory, 'ATLAS_FALLBACK', False):
            chat = factory.build_chat_adapter('openai', model='gpt-4o')
            summarizer = factory.build_chat_adapter('openai', model='gpt-4o', chat=False)
        self.assertIn('You are Atlas', chat.chat_system())
        self.assertIsNone(summarizer.chat_system())


if __name__ == '__main__':
    unittest.main()
