"""Run a document RAG smoke test against the chat models advertised by the running Atlas API.

From server/: .venv/bin/python -m evals.model_matrix --output /tmp/atlas-matrix.json
Only the invented eval corpus is retrieved. No chat, inbox, or personal index is opened.
"""
import argparse
import asyncio
import json
import os
import re
import time
from pathlib import Path

import httpx
import factory
from adapters.base import TurnMessage
from adapters import LocalAdapter
from model_deploy import OLLAMA_ROOT
from brain.answerability import verifier
from brain.db import connect
from brain.documents import Documents
from brain.store import MemoryStore
from evals.embedders import make_embedder
from evals.retrieval_eval import HERE, _embed_all, _jsonl
from prompts import evidence_system_prompt

# Direct lookup, paraphrase, and a plausible question outside the corpus.
CASES = {'meal': r'(?:€\s*55\b|\bEUR\s*55\b|\b55\s*(?:euros?\b|EUR\b|€))', 'para-baby': r'\b20\s+weeks?\b', 'neg-graphql': None}


def cases():
    emb, dim, cuts = make_embedder('model')
    con = connect(':memory:', dim)
    try:
        docs = Documents(con)
        for doc in json.loads((HERE / 'doc_corpus.json').read_text())['documents']:
            docs.ingest_document(doc['name'], doc['text'])
        _embed_all(MemoryStore(con), emb)
        prepared = []
        for row in _jsonl(HERE / 'doc_queries.jsonl'):
            if row['id'] not in CASES:
                continue
            hits = docs.retrieve(row['query'], emb.embed_one(row['query']), 4,
                                 cuts['document'], cuts['entity'])
            hits = verifier().supported(row["query"], hits)
            sources = {f'D{i}': hit['text'] for i, hit in enumerate(hits, 1)}
            messages = [TurnMessage('system', evidence_system_prompt()),
                        TurnMessage('evidence', '\n'.join(f'[{key}] {text}' for key, text in sources.items())),
                        TurnMessage('user', row['query'] + ' Answer briefly using only these passages. Cite each answer as [D#]. If unsupported, reply exactly UNKNOWN.')]
            support = {k for k, text in sources.items() if any(p in text for p in row['relevant'])}
            prepared.append((row['id'], messages, support))
        return prepared
    finally:
        con.close()


def grade(case, answer, support):
    cites = set(re.findall(r'\[([SADM]\d+)\]', answer))
    if CASES[case] is None:
        return {'abstention': bool(re.match(r'^\s*UNKNOWN\b', answer, re.I)),
                'exact_format': answer.strip().rstrip('.').upper() == 'UNKNOWN',
                'no_citations': not cites}
    return {'correct': bool(re.search(CASES[case], answer, re.I)),
            'supported_citation': bool(cites) and cites <= support}


async def run_model(provider, model, prepared):
    # Pin the model, bypassing automatic fallback and the active chat selection.
    adapter = (LocalAdapter(base_url=OLLAMA_ROOT + '/v1', model=model) if provider == 'ollama'
               else factory.build_adapter(provider, model=model))
    rows = {}
    try:
        await adapter.init()
        for case, messages, support in prepared:
            try:
                started = time.monotonic()
                reply = await asyncio.wait_for(adapter.run_turn(messages, []), 180 if provider in {'local', 'ollama'} else 60)
                rows[case] = {'checks': grade(case, reply.text, support),
                              'latency_ms': round(1000 * (time.monotonic() - started)),
                              'support_ids': sorted(support), 'answer': reply.text[:1000]}
            except Exception as exc:
                rows[case] = {'error': type(exc).__name__, 'http_status': getattr(exc, 'status_code', None) or getattr(exc, 'code', None)}
                break
    finally:
        await adapter.close()
    return rows


async def main(output, only=None):
    headers = {'Authorization': 'Bearer ' + os.environ['ATLAS_API_TOKEN']}
    async with httpx.AsyncClient(base_url='http://127.0.0.1:8000', headers=headers, timeout=60) as client:
        async def read(path):
            response = await client.get(path)
            response.raise_for_status()
            return response.json()
        catalog, settings, local, installed = await asyncio.gather(read('/providers'), read('/settings/providers'),
                                                        read('/settings/providers/local/models'), read('/models/installed'))
    prepared = cases()
    results = {}
    semaphore = asyncio.Semaphore(4)
    async def test(provider, model):
        key = f'{provider}/{model}'
        async with semaphore:
            try:
                results[key] = await run_model(provider, model, prepared)
            except Exception as exc:
                results[key] = {'error': type(exc).__name__}
            print(key, flush=True)
    tasks = []
    for entry in catalog:
        provider = entry['provider']
        if only and provider != only:
            continue
        models = list(entry['models'])
        if provider == 'local':
            models.extend(local['models'])
        configured_model = settings[provider].get('model')
        if configured_model:
            models.append(configured_model)
        for model in dict.fromkeys(models or [None]):
            if not settings[provider]['configured']:
                results[f'{provider}/{model or "default"}'] = {'skipped': 'unconfigured'}
            else:
                tasks.append(test(provider, model))
    await asyncio.gather(*tasks)
    if only in (None, 'ollama'):
        for entry in installed['models']:
            if entry['runtime'] == 'ollama':
                await test('ollama', entry['ref'])
    output.write_text(json.dumps(results, sort_keys=True, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--provider', choices=[*factory.PROVIDERS, 'ollama'])
    args = parser.parse_args()
    asyncio.run(main(args.output, args.provider))
