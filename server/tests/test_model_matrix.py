import unittest

from evals.model_matrix import grade


class ModelMatrixTests(unittest.TestCase):
    def test_correct_amount_needs_currency_and_support(self):
        self.assertEqual(grade('meal', '55 [D1]', {'D1'}),
                         {'correct': False, 'supported_citation': True})
        self.assertEqual(grade('meal', '€55 [D1][S9]', {'D1'}),
                         {'correct': True, 'supported_citation': False})

    def test_abstention_separates_content_from_citation_and_format(self):
        self.assertEqual(grade('neg-graphql', 'UNKNOWN [D2]', set()),
                         {'abstention': True, 'exact_format': False, 'no_citations': False})
