"""Embedders for offline evals.

`HashingEmbedder` is deterministic and needs no download: each content word (lightly stemmed)
is hashed onto a few signed axes, so texts that share words are close and others are far.
It measures the retrieval *pipeline* (fusion, cutoffs, budgets, citations), not semantic
quality. Pass `--embedder model` to an eval to score the real configured model instead.
"""
from __future__ import annotations

import zlib

from brain.hybrid import query_terms


def _stem(word: str) -> str:
    for suffix in ("ing", "ed", "es", "s"):
        if len(word) > len(suffix) + 2 and word.endswith(suffix):
            return word[: -len(suffix)]
    return word


class HashingEmbedder:
    def __init__(self, dim: int = 1024, axes_per_word: int = 3):
        self.dim = dim
        self.axes_per_word = axes_per_word

    def _vec(self, text: str) -> list[float]:
        vec = [0.0] * self.dim
        words = [_stem(w) for w in query_terms(text, limit=200)]
        for word in words or [text.lower()[:40]]:
            for salt in range(self.axes_per_word):
                h = zlib.crc32(f"{salt}:{word}".encode())
                vec[h % self.dim] += 1.0 if (h >> 16) & 1 else -1.0
        norm = sum(v * v for v in vec) ** 0.5 or 1.0
        return [v / norm for v in vec]

    def embed(self, texts: list[str], titles: list[str] | None = None) -> list[list[float]]:
        return [self._vec(t) for t in texts]

    def embed_one(self, text: str) -> list[float]:
        return self._vec(text)


def make_embedder(kind: str = "hashing"):
    """'hashing' (offline, default) or 'model' (the configured BRAIN_EMBED_MODEL)."""
    if kind == "hashing":
        return HashingEmbedder(), 1024, {"memory": 0.75, "document": 0.75, "entity": 0.3}
    if kind == "model":
        import factory
        from brain import Embedder
        model = Embedder(factory.BRAIN_EMBED_MODEL, factory.BRAIN_EMBED_DIM)
        return model, factory.BRAIN_EMBED_DIM, {"memory": factory.BRAIN_MAX_DISTANCE,
                                                "document": factory.BRAIN_DOC_MAX_DISTANCE,
                                                "entity": factory.BRAIN_ENTITY_DISTANCE}
    raise ValueError(f"unknown embedder {kind!r}")

