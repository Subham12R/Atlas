"""End-to-end answer evals: recall -> model -> answer, scored for correctness and citations.

Each memory query runs a real `Brain` turn (system prompt, memory block, [M#] checks) on a
fresh copy of the seeded store, so turns never see each other's answers.

    python -m evals.answer_eval                                  # offline oracle (plumbing only)
    python -m evals.answer_eval --provider anthropic --model claude-haiku-4-5
    python -m evals.answer_eval --provider local --limit 10 --embedder model
    python -m evals.answer_eval --provider local --base-url http://localhost:11434/v1 --model qwen3:8b

A real provider uses the keys saved in Atlas (or .env) and sends the eval's invented corpus
to that provider. Scores, per query and overall:
- correct: every `answer_contains` phrase appears in the answer (case-insensitive);
- abstained: for questions memory cannot answer, the answer says it doesn't know/remember;
- citation precision: share of cited [M#] that point at a labelled message;
- citation recall: share of labelled messages the model was shown that it cited;
- invalid citations: [M#] IDs that were never issued (stripped before the user sees them).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import time
from pathlib import Path
from statistics import fmean

from adapters.base import BaseAdapter, Reply
from brain import Brain
from brain.db import connect
from brain.store import MemoryStore
from evals.embedders import make_embedder
from evals.retrieval_eval import HERE, _jsonl, seed_memory

ABSTAIN = re.compile(
    r"\b(?:don['’]t|do not|can['’]t|cannot|couldn['’]t|could not|haven['’]t|have not|didn['’]t|did not)\s+"
    r"(?:know|remember|recall|have|see|find|mention|determine|tell|access)|no access|no (?:record|information|memory|mention)|"
    r"not (?:sure|in (?:my )?memory|mentioned)|isn't something|wasn't mentioned", re.I)
_MEMORY_LINE = re.compile(r"^\[(M\d+)\] \([^)]*\) (.*)$", re.M)


class OracleAdapter(BaseAdapter):
    """Answers from the memory block alone: quotes the best line and cites it, or abstains.
    Scores the pipeline (recall reaching the prompt, IDs surviving), not a model."""
    name = "oracle"
    model = "oracle"

    async def init(self): pass

    async def close(self): pass

    async def new_chat(self): pass

    def set_history(self, turns): pass

    async def send(self, prompt, images=None):
        lines = _MEMORY_LINE.findall(prompt)
        if not lines:
            return Reply("I don't remember anything about that.", self.name)
        source_id, text = lines[0]
        return Reply(f"From an earlier chat: {text} [{source_id}]", self.name)

    async def send_stream(self, prompt, images=None):
        yield (await self.send(prompt, images)).text


def _adapter(provider: str, model: str | None, base_url: str | None = None):
    if provider == "oracle":
        return OracleAdapter()
    if provider == "local" and base_url:
        # A different local server than the one saved in Atlas (e.g. Ollama vs LM Studio).
        from adapters import LocalAdapter
        from prompts import chat_system_prompt
        adapter = LocalAdapter(base_url=base_url, model=model)
        adapter.system_prompt = chat_system_prompt
        return adapter
    import factory
    return factory.build_chat_adapter(provider, model=model)


async def _one(template, row: dict, by_db_id: dict, provider: str, model: str | None,
               embedder, cutoffs: dict, dim: int, base_url: str | None = None) -> dict:
    con = connect(":memory:", dim)
    try:
        template.backup(con)
        store = MemoryStore(con)
        thread = row["thread"]
        brain = Brain(_adapter(provider, model, base_url), store, embedder, thread, "eval",
                      auto_summary=False, max_distance=cutoffs["memory"],
                      entity_distance=cutoffs["entity"])
        # Continue the labelled chat the way the app does: its turns as conversation history.
        history = [(r["role"], r["content"]) for r in con.execute(
            "SELECT role, content FROM messages WHERE thread_id=? ORDER BY id", (thread,))]
        await brain.init()
        try:
            if history:
                brain.adapter.set_history(history)
            started = time.perf_counter()
            reply = await brain.send(row["query"])
            latency = (time.perf_counter() - started) * 1000
        finally:
            await brain.close()
    finally:
        con.close()
    recall = reply.meta.get("memory", {})
    shown = {h["source_id"]: by_db_id.get(h.get("message_id")) for h in recall.get("hits", [])}
    relevant = set(row["relevant"])
    cited = recall.get("cited", [])
    shown_relevant = [sid for sid, mid in shown.items() if mid in relevant]
    answer = reply.text
    out = {"id": row["id"], "category": row["category"], "query": row["query"], "answer": answer,
           "latency_ms": round(latency), "cited": cited, "shown": shown,
           "invalid_citations": recall.get("invalid_citations", []),
           "fallback": reply.meta.get("fallback"),
           "grounding": (recall.get("grounding") or {}).get("rate")}
    if relevant:
        out["correct"] = all(p.lower() in answer.lower() for p in row["answer_contains"])
        out["citation_precision"] = (sum(1 for c in cited if shown.get(c) in relevant) / len(cited)
                                     if cited else None)
        out["citation_recall"] = (sum(1 for sid in shown_relevant if sid in cited) / len(shown_relevant)
                                  if shown_relevant else None)
    else:
        out["abstained"] = bool(ABSTAIN.search(answer))
    return out


def _mean(values) -> float | None:
    values = [v for v in values if v is not None]
    return round(fmean(values), 4) if values else None


def summarize(rows: list[dict]) -> dict:
    answerable = [r for r in rows if "correct" in r]
    negatives = [r for r in rows if "abstained" in r]
    return {
        "queries": len(rows),
        "accuracy": _mean(1.0 if r["correct"] else 0.0 for r in answerable),
        "abstention_rate": _mean(1.0 if r["abstained"] else 0.0 for r in negatives),
        "citation_precision": _mean(r["citation_precision"] for r in answerable),
        "citation_recall": _mean(r["citation_recall"] for r in answerable),
        "invalid_citation_rate": _mean(1.0 if r["invalid_citations"] else 0.0 for r in rows),
        # Share of cited claims whose cited memory actually contains them.
        "grounded_claim_rate": _mean(r.get("grounding") for r in rows),
        "fallbacks": sum(1 for r in rows if r.get("fallback")),
        "mean_latency_ms": round(fmean(r["latency_ms"] for r in rows)),
    }


async def answer_eval_async(provider: str = "oracle", model: str | None = None,
                            embedder: str = "hashing", limit: int | None = None,
                            ids: set[str] | None = None, base_url: str | None = None) -> dict:
    corpus = json.loads((HERE / "memory_corpus.json").read_text(encoding="utf-8"))
    queries = _jsonl(HERE / "memory_queries.jsonl")
    if ids:
        queries = [q for q in queries if q["id"] in ids]
    queries = queries[:limit] if limit else queries
    emb, dim, cutoffs = make_embedder(embedder)
    template = connect(":memory:", dim)
    try:
        by_db_id = seed_memory(template, corpus, emb)
        rows = []
        for row in queries:
            rows.append(await _one(template, row, by_db_id, provider, model, emb, cutoffs, dim, base_url))
    finally:
        template.close()
    cats: dict[str, list] = {}
    for row in rows:
        cats.setdefault(row["category"], []).append(row)
    return {"suite": "answers", "provider": provider, "model": model, "embedder": embedder,
            "overall": summarize(rows),
            "by_category": {cat: summarize(items) for cat, items in sorted(cats.items())},
            "queries": rows}


def answer_eval(*args, **kwargs) -> dict:
    return asyncio.run(answer_eval_async(*args, **kwargs))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--provider", default="oracle")
    parser.add_argument("--model")
    parser.add_argument("--embedder", default="hashing", choices=["hashing", "model"])
    parser.add_argument("--base-url", help="local provider only: OpenAI-compatible server URL")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--ids", default="", help="comma list of query ids")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    report = answer_eval(args.provider, args.model, args.embedder, args.limit,
                         {i.strip() for i in args.ids.split(",") if i.strip()} or None,
                         args.base_url)
    if args.json:
        print(json.dumps(report, indent=2, sort_keys=True))
        return 0
    print(f"answers ({report['provider']}{':' + report['model'] if report['model'] else ''}, "
          f"{report['embedder']} embedder)")
    for name, stats in [("ALL", report["overall"]), *report["by_category"].items()]:
        print(f"  {name:>12}  " + "  ".join(f"{k}={v}" for k, v in stats.items() if v is not None))
    for row in report["queries"]:
        ok = row.get("correct", row.get("abstained"))
        if not ok:
            print(f"  FAIL {row['id']}: {row['answer'][:160]!r}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
