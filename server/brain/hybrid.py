"""Shared pieces of hybrid retrieval: keyword queries and rank fusion."""
from __future__ import annotations

import re

# Words that carry no retrieval signal on their own.
_STOP = frozenset("""
a about above after again all also am an and any are as at be because been before being
between both but by can could did do does doing down during each few for from further had
has have having he her here hers him his how i if in into is it its itself just me more most
my no nor not now of off on once only or other our out over own please same she should so
some such than that the their them then there these they this those through to too under
until up very was we were what when where which while who whom why will with would you your
tell show give find explain describe summarize summarise list
get got getting make made want need know think let lets us sure thanks thank ok okay yes yeah
hi hello hey good great really much many well way thing things remind remember again
""".split())


def query_terms(text: str, limit: int = 12) -> list[str]:
    """Distinct content words of a query, in order."""
    words = [w for w in re.findall(r"\w+", text.lower()) if len(w) > 1 and w not in _STOP]
    return list(dict.fromkeys(words))[:limit]


def distinctive(term: str) -> bool:
    """Identifier-like terms (ERR_TZ_1292, inv2041, v2): one match is evidence on its own."""
    return len(term) >= 3 and (any(c.isdigit() for c in term) or "_" in term)


def covers(text: str, terms: list[str]) -> bool:
    """A keyword hit must share most of the question's content words (not one stray word),
    or one of its identifier-like terms."""
    if not terms:
        return False
    lowered = text.lower()
    present = [term for term in terms if re.search(rf"(?<!\w){re.escape(term)}", lowered)]
    if any(distinctive(term) for term in present):
        return True
    needed = len(terms) if len(terms) <= 3 else -(-len(terms) * 3 // 5)
    return len(present) >= needed


def fts_query(text: str) -> str | None:
    """An FTS5 MATCH expression: any content word, each quoted so input can't inject syntax."""
    terms = query_terms(text)
    return " OR ".join(f'"{term}"' for term in terms) if terms else None


def rrf_scores(*rankings: list, k: int = 60) -> dict:
    scores: dict = {}
    for ranking in rankings:
        for rank, item in enumerate(ranking):
            scores[item] = scores.get(item, 0.0) + 1.0 / (k + rank + 1)
    return scores


def rrf(*rankings: list, k: int = 60) -> list:
    """Reciprocal rank fusion of ranked id lists: robust to the lists' different score scales."""
    scores = rrf_scores(*rankings, k=k)
    return sorted(scores, key=lambda item: -scores[item])
