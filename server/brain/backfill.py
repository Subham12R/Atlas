"""Embeds stored text that has no vector yet.

That covers documents indexed while the model was still downloading, chat turns
stored before it loaded, new graph entities, and everything after the embedding
model changes (the vector tables are rebuilt empty). Database work stays on the
event loop thread, which owns the shared connection; only the model runs in a
worker thread.
"""
from __future__ import annotations

import asyncio
import logging

# Documents first: a user who just indexed a file is waiting to ask about it.
TABLES = ("vec_doc_chunks", "vec_chunks", "vec_doc_entities", "vec_entities")


async def backfill_once(store, model, batch: int = 32) -> int:
    """Embed one batch from the first table with pending rows; returns rows embedded."""
    for table in TABLES:
        if count := await _embed_table(store, model, table, batch):
            return count
    return 0


async def _embed_table(store, model, table, batch):
    rows = store.pending_embeddings(table, batch)
    if not rows:
        return 0
    vectors = await asyncio.to_thread(
        model.embed, [text for _, text, _ in rows], [title for _, _, title in rows])
    # A short model response must not silently commit half a batch.
    store.store_embeddings(table, [(row[0], vec) for row, vec in zip(rows, vectors, strict=True)])
    return len(rows)


async def backfill_forever(get_store, get_model, wake: asyncio.Event, idle: float = 5.0) -> None:
    loop = asyncio.get_running_loop()
    retry_at = {}
    delays = {}
    while True:
        wake.clear()
        progress = False
        model = get_model()
        if model is not None:
            for table in TABLES:
                if retry_at.get(table, 0) > loop.time():
                    continue
                try:
                    count = await _embed_table(get_store(), model, table, 32)
                except Exception:
                    logging.getLogger(__name__).warning("Embedding batch failed for %s; retrying", table,
                                                        exc_info=True)
                    delays[table] = min(60, max(idle, delays.get(table, 0) * 2))
                    retry_at[table] = loop.time() + delays[table]
                else:
                    delays.pop(table, None)
                    retry_at.pop(table, None)
                    progress |= bool(count)
                await asyncio.sleep(0)
        if not progress:
            try:
                await asyncio.wait_for(wake.wait(), idle)
            except asyncio.TimeoutError:
                pass
