"""Recalled memory is labelled [M#], cited answers are checked, and follow-ups recall well."""
import unittest
from contextlib import closing

from adapters.base import BaseAdapter, Reply
from agents.research import memory_sources, missing_citation, validate_citations
from brain import Brain
from brain.brain import memory_citations, strip_citations
from brain.db import connect
from brain.retriever import build_context
from brain.store import MemoryStore
from evals.embedders import HashingEmbedder

EMB = HashingEmbedder()  # 1024-d offline embedder


def seed(store, thread, role, text):
    store.create_thread(thread, 'fake')
    store.add_message(thread, role, text, chunks=[(text, EMB.embed_one(text))])


class Echo(BaseAdapter):
    name = 'fake'

    def __init__(self, answer):
        self.answer, self.prompts = answer, []

    async def init(self): pass

    async def close(self): pass

    async def new_chat(self): pass

    async def send(self, prompt, images=None):
        self.prompts.append(prompt)
        return Reply(self.answer, self.name)

    async def send_stream(self, prompt, images=None):
        self.prompts.append(prompt)
        yield self.answer


class RetrieverCitationTests(unittest.TestCase):
    def test_hits_get_ids_roles_and_dates(self):
        with closing(connect(':memory:', 1024)) as con:
            store = MemoryStore(con)
            seed(store, 'old', 'user', 'My dog Rex is a golden retriever.')
            seed(store, 'now', 'user', 'hello there')
            context, recall = build_context(store, EMB, 'What breed is my dog Rex?', 'now',
                                            max_distance=0.9)
        hit = next(h for h in recall['hits'] if 'Rex' in h['text'])
        self.assertRegex(hit['source_id'], r'^M\d+$')
        self.assertEqual((hit['role'], hit['same_thread']), ('user', False))
        self.assertTrue(hit['created_at'])
        self.assertIn(f"[{hit['source_id']}] (", context)
        self.assertIn('earlier chat · user said', context)
        self.assertIn('cite its ID', context)

    def test_only_hits_that_fit_the_budget_are_citable(self):
        with closing(connect(':memory:', 1024)) as con:
            store = MemoryStore(con)
            store.create_thread('now', 'fake')
            for i in range(5):
                seed(store, f'old{i}', 'user', f'Project falcon milestone {i}: ' + 'detail ' * 40)
            context, recall = build_context(store, EMB, 'project falcon milestone', 'now',
                                            budget=700, max_distance=0.95)
        ids = [h['source_id'] for h in recall['hits']]
        self.assertTrue(ids)
        self.assertLess(len(ids), 5)
        for source_id in ids:
            self.assertIn(f'[{source_id}]', context)
        self.assertNotIn(f'[M{len(ids) + 1}]', context)

    def test_short_followup_searches_with_previous_question(self):
        with closing(connect(':memory:', 1024)) as con:
            store = MemoryStore(con)
            seed(store, 'old', 'user', 'The Lisbon trip budget is 2400 euros.')
            seed(store, 'now', 'user', 'How much is the Lisbon trip budget?')
            _, plain = build_context(store, EMB, 'and the total?', 'now', max_distance=0.8)
            _, expanded = build_context(store, EMB, 'and the total?', 'now', max_distance=0.8,
                                        followup_context=store.last_user_message('now'))
        self.assertTrue(expanded['query_expanded'])
        self.assertFalse(any('2400' in h['text'] for h in plain['hits']))
        self.assertTrue(any('2400' in h['text'] for h in expanded['hits']))


class BrainCitationTests(unittest.IsolatedAsyncioTestCase):
    async def test_invalid_memory_ids_are_dropped_and_ids_not_recalled_later(self):
        with closing(connect(':memory:', 1024)) as con:
            store = MemoryStore(con)
            seed(store, 'old', 'user', 'My favourite editor is Helix.')
            adapter = Echo('You use Helix [M1][M9].')
            brain = Brain(adapter, store, EMB, 'now', 'fake', max_distance=0.9)
            reply = await brain.send('Which editor is my favourite?')
            self.assertEqual(reply.text, 'You use Helix [M1].')
            self.assertEqual(reply.meta['memory']['cited'], ['M1'])
            chunks = [r['text'] for r in con.execute(
                "SELECT text FROM chunks WHERE thread_id='now'")]
            self.assertTrue(chunks)
            self.assertFalse(any('[M1]' in c for c in chunks))

    async def test_stream_reports_cited_and_invalid(self):
        with closing(connect(':memory:', 1024)) as con:
            store = MemoryStore(con)
            seed(store, 'old', 'user', 'My favourite editor is Helix.')
            brain = Brain(Echo('Helix [M1] [M7]'), store, EMB, 'now', 'fake', max_distance=0.9)
            events = [e async for e in brain.send_stream('Which editor is my favourite?')]
        memory = events[-1]['memory']
        self.assertEqual((memory['cited'], memory['invalid_citations']), (['M1'], ['M7']))


class CitationHelpersTests(unittest.TestCase):
    def test_memory_ids_validate_like_other_sources(self):
        answer, invalid = validate_citations('Rex is a retriever [M1] (M2) [M5].', {'M1', 'M2'})
        self.assertEqual(answer, 'Rex is a retriever [M1] [M2] .')
        self.assertEqual(invalid, ['M5'])

    def test_memory_alone_never_requires_a_citation(self):
        self.assertFalse(missing_citation('No sources needed.', {'M1', 'M2'}))
        self.assertTrue(missing_citation('Uncited.', {'M1', 'S1'}))
        self.assertFalse(missing_citation('Cited [S1].', {'M1', 'S1'}))

    def test_memory_sources_and_stripping(self):
        recall = {'hits': [{'source_id': 'M1', 'same_thread': False, 'created_at': '2026-11-02 10:00:00'}]}
        self.assertEqual(memory_sources(recall), [{'source_id': 'M1', 'filename': 'Earlier chat',
                                                   'section': '2026-11-02'}])
        self.assertEqual(strip_citations('A [M1] b [S2][D1].'), 'A b.')
        self.assertEqual(memory_citations('x [M1] [M3]', recall), (['M1'], ['M3']))


if __name__ == '__main__':
    unittest.main()
