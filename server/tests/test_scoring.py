import unittest

from brain import scoring
from brain.db import connect
from brain.scoring import combine, confidence, grounding, lexical, prior, score_hit, semantic, support


class ScoreTests(unittest.TestCase):
    def test_semantic_maps_distance_to_unit_range(self):
        self.assertEqual(semantic(None, 0.6), 0.0)
        self.assertEqual(semantic(0.0, 0.6), 1.0)
        self.assertGreater(semantic(0.6, 0.6), 0.0)  # at the cutoff: a little credit left
        self.assertGreater(semantic(0.2, 0.6), semantic(0.5, 0.6))

    def test_lexical_identifier_is_decisive(self):
        self.assertEqual(lexical("we hit ERR_TZ_1292 again", ["err_tz_1292", "cause"]), 1.0)
        self.assertEqual(lexical("nothing here", ["budget", "lisbon"]), 0.0)
        self.assertEqual(lexical("the lisbon plan", ["budget", "lisbon"]), 0.5)

    def test_lexical_weights_rare_terms(self):
        weights = {"cat": 4.0, "name": 1.0}
        self.assertLess(lexical("a good name for a plant", ["cat", "name"], weights), 0.25)

    def test_noisy_or_combines_independent_evidence(self):
        self.assertGreater(combine(0.5, 0.5), combine(0.5, 0.0))
        self.assertGreater(combine(0.0, 1.0), 0.75)  # keyword-only hit can still be strong
        self.assertLessEqual(combine(1.0, 1.0, 1.0, True), 1.0)

    def test_requests_rank_under_statements(self):
        self.assertEqual(prior("Remind me what we planned?", "user"), scoring.REQUEST_PRIOR)
        self.assertEqual(prior("My dog is Rex.", "user"), 1.0)
        self.assertEqual(prior("What is it?", "assistant"), 1.0)
        asked = score_hit("What is my budget?", "budget", 0.2, 0.6, role="user")["score"]
        told = score_hit("My budget is 2000 euros.", "budget", 0.2, 0.6, role="user")["score"]
        self.assertLess(asked, told)

    def test_confidence_bands(self):
        self.assertEqual(confidence(0.9), "high")
        self.assertEqual(confidence(0.45), "medium")
        self.assertEqual(confidence(0.1), "low")

    def test_term_weights_from_fts(self):
        con = connect(":memory:", 8)
        con.execute("PRAGMA foreign_keys = OFF")
        for i, text in enumerate(["the plan", "the plan again", "plan for the cat"]):
            con.execute("INSERT INTO chunks (thread_id, message_id, text) VALUES ('t', ?, ?)", (i, text))
        weights = scoring.term_weights(con, "chunks_fts", ["plan", "cat"])
        self.assertGreater(weights["cat"], weights["plan"])


class GroundingTests(unittest.TestCase):
    SOURCES = {"M1": "My dog Rex is a two-year-old golden retriever.",
               "M2": "Rex's vet is Dr. Amara Okafor at Northside Animal Clinic."}

    def test_supported_claims(self):
        result = grounding("Rex is a golden retriever. [M1] His vet is Dr. Okafor [M2].", self.SOURCES)
        self.assertEqual((result["checked"], result["supported"]), (2, 2))
        self.assertEqual(result["claims"][1]["claim"], "His vet is Dr. Okafor.")

    def test_changed_number_is_unsupported(self):
        result = grounding("The budget is 3000 euros [M1].", {"M1": "The budget is 2000 euros."})
        self.assertEqual(result["unsupported"], 1)
        self.assertLess(support("budget 3000 euros", "budget 2000 euros"), 0.25)

    def test_unknown_ids_and_uncited_text_are_skipped(self):
        result = grounding("Hello there. Rex is a cat [M9].", self.SOURCES)
        self.assertEqual(result["checked"], 0)
        self.assertIsNone(result["rate"])

    def test_unrelated_claim_is_unsupported(self):
        result = grounding("Rex can fly to Mars on weekends [M1].", self.SOURCES)
        self.assertEqual(result["claims"][0]["label"], "unsupported")


if __name__ == "__main__":
    unittest.main()
