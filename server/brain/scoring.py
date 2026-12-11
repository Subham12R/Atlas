"""Relevance scores for recalled memory and document passages, and grounding checks
for answers that cite them.

Rank fusion (RRF) orders candidates well but says nothing about whether the best one
is any good: the top hit of an unrelated question still ranks first. A score on a
0-1 scale does, so weak hits can be dropped instead of being shown to the model, and
the UI can say how sure recall was.

The score combines independent evidence as a noisy-OR: a hit close in meaning, or one
sharing the question's words, is relevant even when the other signal is silent.
"""
from __future__ import annotations

import math
import os
import re

from .hybrid import distinctive, query_terms

# Hits scoring below this never reach the model (this chat's latest turns are exempt).
MIN_SCORE = float(os.getenv("BRAIN_MIN_SCORE") or 0.3)
# Evidence weights: a keyword match is slightly weaker than a close embedding.
LEXICAL_WEIGHT = 0.85
GRAPH_EVIDENCE = 0.5
RECENCY_SHARE = 0.08

HIGH, MEDIUM = 0.6, 0.4


def _present(text: str, terms: list[str]) -> list[str]:
    lowered = text.lower()
    return [t for t in terms if re.search(rf"(?<!\w){re.escape(t)}", lowered)]


def term_weights(con, fts_table: str, terms: list[str]) -> dict[str, float]:
    """Inverse document frequency of each term in an FTS5 table: a word in most chunks
    ("name", "plan") says little, a rare one ("retriever") says a lot."""
    if not terms:
        return {}
    total = con.execute(f"SELECT count(*) FROM {fts_table}").fetchone()[0] or 0
    weights = {}
    for term in terms:
        try:
            df = con.execute(f"SELECT count(*) FROM {fts_table} WHERE {fts_table} MATCH ?",
                             (f'"{term}"',)).fetchone()[0]
        except Exception:  # an FTS syntax edge case: treat as an ordinary word
            df = total / 2
        weights[term] = math.log((total + 1) / (df + 0.5)) + 1.0
    return weights


def lexical(text: str, terms: list[str], weights: dict[str, float] | None = None) -> float:
    """Share of the question's content words found in the text, weighted by rarity when
    weights are given; an identifier-like term (ERR_TZ_1292, v2) is decisive on its own."""
    if not terms:
        return 0.0
    present = _present(text, terms)
    if any(distinctive(t) for t in present):
        return 1.0
    weight = (weights or {}).get
    total = sum(weight(t, 1.0) for t in terms)
    return sum(weight(t, 1.0) for t in present) / total if total else 0.0


def semantic(distance: float | None, max_distance: float | None) -> float:
    """Cosine distance mapped to 0-1. A hit at the distance cutoff keeps a little
    credit (it passed the cutoff), one at distance 0 gets full credit."""
    if distance is None:
        return 0.0
    cap = (max_distance or 1.0) * 1.25
    return max(0.0, min(1.0, 1.0 - distance / cap))


def combine(sem: float, lex: float, recency: float = 0.0, graph: bool = False) -> float:
    evidence = [sem, LEXICAL_WEIGHT * lex] + ([GRAPH_EVIDENCE] if graph else [])
    miss = 1.0
    for e in evidence:
        miss *= 1.0 - max(0.0, min(1.0, e))
    relevance = 1.0 - miss
    return round(relevance * (1.0 - RECENCY_SHARE + RECENCY_SHARE * recency), 3)


def confidence(score: float) -> str:
    return "high" if score >= HIGH else "medium" if score >= MEDIUM else "low"


_REQUEST = re.compile(
    r"^\s*(remind|tell me|let'?s|can you|could you|would you|please|help|suggest|show me|give me|"
    r"what|which|who|whom|whose|how|when|where|why|is|are|do|does|did|any)\b", re.I)
REQUEST_PRIOR = 0.75


def prior(text: str, role: str | None) -> float:
    """How much a stored message can tell us. A question or request from the user
    ("Remind me what we planned...") states nothing new, so it ranks under statements
    that share its words."""
    if role != "user":
        return 1.0
    stripped = text.strip()
    return REQUEST_PRIOR if stripped.endswith("?") or _REQUEST.match(stripped) else 1.0


def score_hit(text: str, query: str, distance: float | None, max_distance: float | None,
              recency: float = 0.0, graph: bool = False,
              weights: dict[str, float] | None = None, role: str | None = None) -> dict:
    sem = semantic(distance, max_distance)
    lex = lexical(text, query_terms(query), weights)
    score = round(combine(sem, lex, recency, graph) * prior(text, role), 3)
    return {"score": score, "confidence": confidence(score),
            "signals": {"semantic": round(sem, 3), "lexical": round(lex, 3),
                        "recency": round(recency, 3), "graph": graph}}


# --- grounding --------------------------------------------------------------------------

_CITE = re.compile(r"\[([SADM]\d+)\]")
_LEADING_CITES = re.compile(r"^\s*(?:\[[SADM]\d+\]\s*)+")
_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(\[])|\n+")
SUPPORTED, PARTIAL = 0.5, 0.34


_ABBREV = re.compile(r"\b(?:Dr|Mr|Mrs|Ms|Prof|St|Sr|Jr|vs|etc|e\.g|i\.e|No|Inc|Ltd|Co)\.$", re.I)


def _sentences(text: str) -> list[str]:
    """Split into sentences, without breaking after "Dr." or "e.g."."""
    out: list[str] = []
    for piece in _SENTENCE.split(text):
        if out and _ABBREV.search(out[-1].rstrip()):
            out[-1] = f"{out[-1]} {piece}"
        else:
            out.append(piece)
    return out


def _claims(answer: str) -> list[tuple[str, list[str]]]:
    """Sentences that carry citations, with the IDs they cite. A citation that opens
    the next sentence ("... [M1]. Rex ...") stays with the claim it follows."""
    out: list[tuple[str, list[str]]] = []
    previous = ""
    for sentence in _sentences(answer):
        lead = _LEADING_CITES.match(sentence)
        if lead and out and out[-1][0] == previous:
            out[-1][1].extend(i for i in _CITE.findall(lead.group()) if i not in out[-1][1])
            sentence = sentence[lead.end():]
        elif lead and previous:
            out.append((previous, list(dict.fromkeys(_CITE.findall(lead.group())))))
            sentence = sentence[lead.end():]
        ids = list(dict.fromkeys(_CITE.findall(sentence)))
        claim = re.sub(r"\s+([.,;:!?])", r"\1", _CITE.sub("", sentence)).strip(" -*•\t\"'")
        if ids and claim:
            out.append((claim, ids))
        previous = claim
    return out


def support(claim: str, source: str) -> float:
    """How much of a claim's content the source contains. Numbers and identifiers
    must match exactly: a claim that changes a figure is not supported."""
    terms = query_terms(claim, limit=24)
    if not terms:
        return 1.0
    present = set(_present(source, terms))
    exact = [t for t in terms if any(c.isdigit() for c in t)]
    if any(t not in present for t in exact):
        return min(0.2, len(present) / len(terms))
    return len(present) / len(terms)


def grounding(answer: str, sources: dict[str, str]) -> dict:
    """Check each cited claim against the text of the sources it cites.

    Returns counts plus per-claim detail; `sources` maps an ID (M1, D2, S3) to its text.
    Claims citing IDs we hold no text for are skipped, not failed."""
    claims = []
    for claim, ids in _claims(answer):
        known = [i for i in ids if i in sources]
        if not known:
            continue
        best = max(support(claim, sources[i]) for i in known)
        label = "supported" if best >= SUPPORTED else "partial" if best >= PARTIAL else "unsupported"
        claims.append({"claim": claim[:240], "ids": known, "support": round(best, 2), "label": label})
    counts = {label: sum(c["label"] == label for c in claims)
              for label in ("supported", "partial", "unsupported")}
    checked = len(claims)
    return {"checked": checked, **counts,
            "rate": round(counts["supported"] / checked, 3) if checked else None,
            "claims": claims}

