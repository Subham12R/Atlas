"""Run every offline eval, save a report, and (with --check) fail on regressions.

    python -m evals.run                        # all offline suites, report to evals/reports/
    python -m evals.run --check                # exit 1 if a metric drops below baseline.json
    python -m evals.run --answers anthropic:claude-haiku-4-5   # add a live-model answer suite
    python -m evals.run --embedder model       # score the configured embedding model

The offline suites need no network and no keys. `--answers` with a real provider sends the
eval's invented corpus to that provider and spends its quota.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

from evals import answer_eval, rag_metrics, retrieval_eval, routing

HERE = Path(__file__).parent
BASELINE = HERE / "baseline.json"


def run_all(embedder: str = "hashing", answers: str | None = None) -> dict:
    report = {
        "created": datetime.now().isoformat(timespec="seconds"),
        "embedder": embedder,
        "routing": {k: v for k, v in routing.evaluate().items() if k != "cases"},
        "vector_ranking": {k: v for k, v in rag_metrics.evaluate_fixtures().items() if k != "queries"},
        "memory": retrieval_eval.memory_eval(embedder),
        "documents": retrieval_eval.document_eval(embedder),
        "answers_oracle": answer_eval.answer_eval("oracle", embedder=embedder),
    }
    if answers:
        provider, _, model = answers.partition(":")
        report["answers_live"] = answer_eval.answer_eval(provider, model or None, embedder)
    return report


def _get(report: dict, dotted: str):
    value = report
    for part in dotted.split("."):
        if not isinstance(value, dict) or part not in value:
            return None
        value = value[part]
    return value


def check(report: dict, baseline: dict) -> list[str]:
    """Metrics below their floor (or above their ceiling) -> human-readable failures."""
    failures = []
    for key, floor in baseline.get("min", {}).items():
        value = _get(report, key)
        if value is None or value < floor:
            failures.append(f"{key} = {value} (min {floor})")
    for key, ceiling in baseline.get("max", {}).items():
        value = _get(report, key)
        if value is None or value > ceiling:
            failures.append(f"{key} = {value} (max {ceiling})")
    return failures


def _headline(report: dict) -> list[str]:
    mem, docs, oracle = (report["memory"]["overall"], report["documents"]["overall"],
                         report["answers_oracle"]["overall"])
    lines = [
        f"routing      accuracy {report['routing']['accuracy']:.2f}  "
        f"policy violations {report['routing']['policy_violations']}",
        f"memory       recall@{report['memory']['k']} {mem['recall_at_6']:.2f}  MRR {mem['mrr']:.2f}  "
        f"precision {mem['precision']:.2f}  false recall {mem['false_recall_rate']:.2f}  "
        f"freshness {mem['freshness']:.2f}",
        f"             score AUC {report['memory']['scoring'].get('auc')}",
        f"documents    recall@{report['documents']['k']} {docs['recall_at_4']:.2f}  MRR {docs['mrr']:.2f}  "
        f"precision {docs['precision']:.2f}  false recall {docs['false_recall_rate']:.2f}  "
        f"score AUC {report['documents']['scoring'].get('auc')}",
        f"oracle       accuracy {oracle['accuracy']:.2f}  abstention {oracle['abstention_rate']:.2f}  "
        f"citation P/R {oracle['citation_precision']:.2f}/{oracle['citation_recall']:.2f}  "
        f"grounded claims {oracle.get('grounded_claim_rate')}",
    ]
    if "answers_live" in report:
        live = report["answers_live"]["overall"]
        lines.append(f"live         accuracy {live['accuracy']}  abstention {live['abstention_rate']}  "
                     f"citation P/R {live['citation_precision']}/{live['citation_recall']}  "
                     f"invalid {live['invalid_citation_rate']}  fallbacks {live['fallbacks']}")
    return lines


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--embedder", default="hashing", choices=["hashing", "model"])
    parser.add_argument("--answers", help="provider[:model] for a live answer suite")
    parser.add_argument("--check", action="store_true", help="fail when below evals/baseline.json")
    parser.add_argument("--out", type=Path, help="report path (default evals/reports/<time>.json)")
    args = parser.parse_args(argv)

    report = run_all(args.embedder, args.answers)
    out = args.out or HERE / "reports" / f"{datetime.now():%Y%m%d-%H%M%S}-{args.embedder}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2, sort_keys=True), encoding="utf-8")
    print("\n".join(_headline(report)))
    print(f"report: {out}")
    if args.check:
        if args.embedder != "hashing":
            print("baseline floors are for the offline hashing embedder; skipping --check")
            return 0
        failures = check(report, json.loads(BASELINE.read_text(encoding="utf-8")))
        for failure in failures:
            print(f"REGRESSION {failure}", file=sys.stderr)
        return 1 if failures else 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
