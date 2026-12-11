"""Retrieval evals for chat memory and indexed documents, run through the real pipeline.

Memory queries go through `brain.retriever.build_context` exactly as a chat turn does
(hybrid search, recent turns, follow-up expansion, budget fitting, [M#] labels), against a
store seeded from memory_corpus.json. Document queries go through `Documents.retrieve`.

    python -m evals.retrieval_eval                  # offline hashing embedder
    python -m evals.retrieval_eval --embedder model # the configured embedding model
    python -m evals.retrieval_eval --ablate followup,new_chat_gate

Scores: recall@k, MRR, nDCG@k and precision over labelled queries; for queries that have
no answer in memory, the false-recall rate (any hit at all) and mean hits; for facts that
changed, whether the newest statement outranks the superseded one.
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from statistics import fmean, median

from brain.backfill import TABLES
from brain.brain import worth_recalling
from brain.db import connect
from brain.documents import Documents
from brain.retriever import build_context
from brain.store import MemoryStore
from evals.embedders import make_embedder
from evals.rag_metrics import ndcg_at_k, recall_at_k, reciprocal_rank

HERE = Path(__file__).parent
ABLATIONS = {"followup", "new_chat_gate"}


def _jsonl(path: Path) -> list[dict]:
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if not rows or any(row.get("fixture_version") != 1 for row in rows):
        raise ValueError(f"{path.name}: empty or unsupported fixture version")
    if len({row["id"] for row in rows}) != len(rows):
        raise ValueError(f"{path.name}: duplicate query id")
    return rows


def _embed_all(store, model) -> None:
    """Embed everything pending, synchronously (same tables and order as the live backfill)."""
    for table in TABLES:
        while rows := store.pending_embeddings(table, 64):
            vectors = model.embed([text for _, text, _ in rows], [title for _, _, title in rows])
            store.store_embeddings(table, [(row_id, vec) for (row_id, _, _), vec in zip(rows, vectors)])


def seed_memory(con, corpus: dict, model) -> dict[int, str]:
    """Load the corpus into a store; returns {database message id: fixture message id}."""
    store = MemoryStore(con)
    by_db_id: dict[int, str] = {}
    known = set()
    for thread in corpus["threads"]:
        store.create_thread(thread["id"], "eval", thread.get("title", ""))
        for offset, msg in enumerate(thread["messages"]):
            if msg["id"] in known:
                raise ValueError(f"duplicate message id {msg['id']}")
            known.add(msg["id"])
            # Same rule as a live chat: assistant filler is stored but not recallable.
            db_id = store.add_message(thread["id"], msg["role"], msg["text"],
                                      chunks=[(msg["text"], None)] if worth_recalling(
                                          msg["role"], msg["text"]) else [])
            # Older chats really are older: recall shows dates and prefers recent facts.
            con.execute("UPDATE messages SET created_at = datetime('now', ?, ?) WHERE id = ?",
                        (f"-{thread.get('days_ago', 0)} days", f"+{offset} minutes", db_id))
            by_db_id[db_id] = msg["id"]
    for subject, relation, obj, thread_id in corpus.get("facts", []):
        store.add_edge(store.upsert_entity(subject, "", thread_id),
                       store.upsert_entity(obj, "", thread_id), relation, thread_id)
    store.create_thread("new", "eval", "New chat")
    con.commit()
    _embed_all(store, model)
    return by_db_id


def _summary(rows: list[dict], k: int) -> dict:
    labelled = [r for r in rows if r["relevant"]]
    negatives = [r for r in rows if not r["relevant"]]
    out: dict = {"queries": len(rows)}
    if labelled:
        out.update({
            f"recall_at_{k}": round(fmean(r["recall"] for r in labelled), 4),
            "mrr": round(fmean(r["rr"] for r in labelled), 4),
            f"ndcg_at_{k}": round(fmean(r["ndcg"] for r in labelled), 4),
            "precision": round(fmean(r["precision"] for r in labelled), 4),
            "hit_rate": round(fmean(1.0 if r["recall"] > 0 else 0.0 for r in labelled), 4),
        })
    if negatives:
        out["false_recall_rate"] = round(fmean(1.0 if r["ranked"] else 0.0 for r in negatives), 4)
        out["mean_hits_on_negatives"] = round(fmean(len(r["ranked"]) for r in negatives), 2)
    fresh = [r for r in rows if r.get("superseded")]
    if fresh:
        out["freshness"] = round(fmean(1.0 if r["fresh_ok"] else 0.0 for r in fresh), 4)
    return out


def score_quality(pairs: list[tuple[float, bool]]) -> dict:
    """How well relevance scores separate relevant hits from the rest: ROC AUC (the chance a
    relevant hit outscores an irrelevant one) and the mean score of each group."""
    pos = [s for s, ok in pairs if ok]
    neg = [s for s, ok in pairs if not ok]
    out: dict = {"scored_hits": len(pairs)}
    if pos:
        out["mean_score_relevant"] = round(fmean(pos), 3)
    if neg:
        out["mean_score_irrelevant"] = round(fmean(neg), 3)
    if pos and neg:
        wins = sum(1.0 if p > n else 0.5 if p == n else 0.0 for p in pos for n in neg)
        out["auc"] = round(wins / (len(pos) * len(neg)), 4)
    return out


def _by_category(rows: list[dict], k: int) -> dict:
    cats: dict[str, list] = {}
    for row in rows:
        cats.setdefault(row["category"], []).append(row)
    return {cat: _summary(items, k) for cat, items in sorted(cats.items())}


def _score(row: dict, ranked: list[str], k: int, counted: list[str] | None = None) -> dict:
    relevant = set(row["relevant"])
    counted = ranked if counted is None else counted
    out = {
        "id": row["id"], "category": row["category"], "query": row["query"],
        "relevant": row["relevant"], "ranked": ranked,
        "recall": recall_at_k(relevant, ranked, k) if relevant else 0.0,
        "rr": reciprocal_rank(relevant, ranked) if relevant else 0.0,
        "ndcg": ndcg_at_k(relevant, ranked, k) if relevant else 0.0,
        "precision": (sum(1 for x in counted if x in relevant) / len(counted)) if counted else 0.0,
    }
    if row.get("superseded"):
        old = set(row["superseded"])
        first_new = next((i for i, x in enumerate(ranked) if x in relevant), None)
        first_old = next((i for i, x in enumerate(ranked) if x in old), None)
        out["superseded"] = row["superseded"]
        out["fresh_ok"] = first_new is not None and (first_old is None or first_new < first_old)
    return out


def memory_eval(embedder: str = "hashing", topk: int = 6, budget: int = 2000,
                ablate: set[str] = frozenset(), corpus_path: Path | None = None,
                queries_path: Path | None = None, min_score: float | None = None) -> dict:
    corpus = json.loads((corpus_path or HERE / "memory_corpus.json").read_text(encoding="utf-8"))
    queries = _jsonl(queries_path or HERE / "memory_queries.jsonl")
    model, dim, cutoffs = make_embedder(embedder)
    con = connect(":memory:", dim)
    try:
        by_db_id = seed_memory(con, corpus, model)
        store = MemoryStore(con)
        rows, latencies, context_sizes, pairs = [], [], [], []
        for row in queries:
            if row["thread"] not in {t["id"] for t in corpus["threads"]} | {"new"}:
                raise ValueError(f"{row['id']}: unknown thread {row['thread']}")
            followup = "" if "followup" in ablate else store.last_user_message(row["thread"])
            started = time.perf_counter()
            if "new_chat_gate" in ablate and not store.has_messages(row["thread"]):
                context, recall = "", {"hits": []}  # the old rule: no recall on a chat's first turn
            else:
                context, recall = build_context(store, model, row["query"], row["thread"], topk, budget,
                                                cutoffs["memory"], entity_distance=cutoffs["entity"],
                                                followup_context=followup, min_score=min_score)
            latencies.append((time.perf_counter() - started) * 1000)
            context_sizes.append(len(context))
            ranked = [by_db_id.get(hit.get("message_id"), "?") for hit in recall["hits"]]
            # Turns of the chat being continued are context, not retrieval: not counted
            # against precision.
            counted = [by_db_id.get(h.get("message_id"), "?") for h in recall["hits"] if h.get("via") != "recent"]
            scored = _score(row, ranked, topk, counted)
            scored["cited_ids"] = [hit.get("source_id") for hit in recall["hits"]]
            scored["expanded"] = recall.get("query_expanded", False)
            scored["scores"] = [h.get("score") for h in recall["hits"]]
            pairs += [(h["score"], by_db_id.get(h.get("message_id")) in set(row["relevant"]))
                      for h in recall["hits"] if h.get("score") is not None]
            rows.append(scored)
    finally:
        con.close()
    return {"suite": "memory", "embedder": embedder, "k": topk, "budget": budget,
            "ablations": sorted(ablate), "min_score": min_score,
            "overall": _summary(rows, topk), "scoring": score_quality(pairs),
            "by_category": _by_category(rows, topk),
            "mean_context_chars": round(fmean(context_sizes)),
            "latency_ms": {"p50": round(median(latencies), 2),
                           "max": round(max(latencies), 2)},
            "queries": rows}


def document_eval(embedder: str = "hashing", k: int = 4, corpus_path: Path | None = None,
                  queries_path: Path | None = None, min_score: float | None = None) -> dict:
    corpus = json.loads((corpus_path or HERE / "doc_corpus.json").read_text(encoding="utf-8"))
    queries = _jsonl(queries_path or HERE / "doc_queries.jsonl")
    model, dim, cutoffs = make_embedder(embedder)
    con = connect(":memory:", dim)
    try:
        docs = Documents(con)
        for doc in corpus["documents"]:
            docs.ingest_document(doc["name"], doc["text"])
        _embed_all(MemoryStore(con), model)
        rows, latencies, pairs = [], [], []
        for row in queries:
            started = time.perf_counter()
            passages = docs.retrieve(row["query"], model.embed_one(row["query"]), k,
                                     cutoffs["document"], cutoffs["entity"], min_score=min_score)
            if embedder == "model":
                from brain.answerability import verifier
                passages = verifier().supported(row["query"], passages)
            latencies.append((time.perf_counter() - started) * 1000)
            # A passage is relevant when it holds a labelled evidence phrase; rank by phrase.
            ranked = []
            for passage in passages:
                text = " ".join(passage["text"].split())
                match = next((p for p in row["relevant"] if p in text), None)
                ranked.append(match or f"other:{passage['chunk_id']}")
            scored = _score(row, ranked, k)
            scored["via"] = [p["via"] for p in passages]
            scored["scores"] = [p.get("score") for p in passages]
            pairs += [(p["score"], not r.startswith("other:")) for p, r in zip(passages, ranked)]
            rows.append(scored)
    finally:
        con.close()
    return {"suite": "documents", "embedder": embedder, "k": k,
            "min_score": min_score, "overall": _summary(rows, k), "scoring": score_quality(pairs),
            "by_category": _by_category(rows, k),
            "latency_ms": {"p50": round(median(latencies), 2), "max": round(max(latencies), 2)},
            "queries": rows}


def _print_table(report: dict) -> None:
    print(f"\n{report['suite']} ({report['embedder']} embedder, k={report['k']})"
          + (f", ablated: {', '.join(report['ablations'])}" if report.get("ablations") else ""))
    keys = ["queries", f"recall_at_{report['k']}", "mrr", "precision", "false_recall_rate", "freshness"]
    print("  " + "".join(f"{key:>20}" for key in ["category"] + keys))
    for name, stats in [("ALL", report["overall"]), *report["by_category"].items()]:
        print("  " + f"{name:>20}" + "".join(
            f"{stats[key]:>20}" if key in stats else f"{'-':>20}" for key in keys))
    misses = [q for q in report["queries"] if q["relevant"] and q["recall"] < 1.0]
    for q in misses:
        print(f"  miss {q['id']}: wanted {q['relevant']} got {q['ranked']}")
    for q in report["queries"]:
        if not q["relevant"] and q["ranked"]:
            print(f"  noise {q['id']}: {q['ranked']}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--embedder", default="hashing", choices=["hashing", "model"])
    parser.add_argument("--suite", default="all", choices=["all", "memory", "documents", "holdout"])
    parser.add_argument("--ablate", default="", help=f"comma list of {sorted(ABLATIONS)}")
    parser.add_argument("--json", action="store_true", help="print the full JSON report")
    args = parser.parse_args(argv)
    ablate = {a.strip() for a in args.ablate.split(",") if a.strip()}
    if ablate - ABLATIONS:
        parser.error(f"unknown ablation(s): {sorted(ablate - ABLATIONS)}")
    reports = []
    if args.suite in ("all", "memory"):
        reports.append(memory_eval(args.embedder, ablate=ablate))
    if args.suite in ("all", "documents"):
        reports.append(document_eval(args.embedder))
    if args.suite == "holdout":
        reports.append(document_eval(args.embedder, queries_path=HERE / "doc_holdout.jsonl"))
    if args.json:
        print(json.dumps(reports, indent=2, sort_keys=True))
    else:
        for report in reports:
            _print_table(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
