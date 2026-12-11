"""The offline eval suites run, and stay above evals/baseline.json (retrieval regressions fail CI)."""
import json
import unittest

from evals import run


class EvalGateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = run.run_all('hashing')

    def test_offline_scores_meet_the_baseline(self):
        baseline = json.loads(run.BASELINE.read_text(encoding='utf-8'))
        self.assertEqual(run.check(self.report, baseline), [])

    def test_check_reports_drops_and_missing_metrics(self):
        failures = run.check({'a': {'b': 0.5}, 'c': 3},
                             {'min': {'a.b': 0.6, 'missing.metric': 1}, 'max': {'c': 2}})
        self.assertEqual(failures, ['a.b = 0.5 (min 0.6)', 'missing.metric = None (min 1)',
                                    'c = 3 (max 2)'])

    def test_every_memory_query_reached_the_pipeline(self):
        memory = self.report['memory']
        self.assertEqual(memory['overall']['queries'], 30)
        cited = [q for q in memory['queries'] if q['ranked']]
        # Every recalled hit carries a citation ID that the model saw.
        self.assertTrue(all(all(i and i.startswith('M') for i in q['cited_ids']) for q in cited))


if __name__ == '__main__':
    unittest.main()
