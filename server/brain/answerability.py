"""Local extractive QA gate for candidate document passages. No text leaves the machine."""
from pathlib import Path

import numpy as np
import onnxruntime as ort
from huggingface_hub import snapshot_download
from tokenizers import Tokenizer

from .embeddings import models_dir

MODEL = 'onnx-community/roberta-base-squad2-ONNX'


class PassageVerifier:
    def __init__(self):
        path = Path(snapshot_download(MODEL, revision='6d1aeed784b6386659454d3be72de76fad8b73db', cache_dir=models_dir(),
                                      allow_patterns=['tokenizer.json', 'onnx/model_quantized.onnx']))
        from fastembed.rerank.cross_encoder import TextCrossEncoder
        self.reranker = TextCrossEncoder("Xenova/ms-marco-MiniLM-L-6-v2", cache_dir=str(models_dir()), threads=2)
        self.tokenizer = Tokenizer.from_file(str(path / 'tokenizer.json'))
        self.tokenizer.enable_truncation(512)
        self.tokenizer.enable_padding(pad_id=1, pad_token='<pad>')
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        self.session = ort.InferenceSession(str(path / 'onnx/model_quantized.onnx'), options,
                                            providers=['CPUExecutionProvider'])

    def margins(self, question, passages):
        """Best contiguous passage span versus the model's no-answer (CLS) prediction."""
        encodings = self.tokenizer.encode_batch([(question, p['text']) for p in passages])
        inputs = {'input_ids': np.asarray([e.ids for e in encodings], dtype=np.int64),
                  'attention_mask': np.asarray([e.attention_mask for e in encodings], dtype=np.int64)}
        starts, ends = self.session.run(None, inputs)
        margins = []
        for encoding, start, end in zip(encodings, starts, ends, strict=True):
            passage = np.asarray([side == 1 for side in encoding.sequence_ids])
            indices = np.flatnonzero(passage)
            best = max((start[i] + end[i:min(i + 32, indices[-1] + 1)].max() for i in indices),
                       default=-np.inf)
            margins.append(float(best - (start[0] + end[0])))
        return margins

    def supported(self, question, passages):
        if not passages:
            return []
        # Null/span logits within one point are ambiguous. Let those passages through;
        # rank lower-confidence candidates independently for procedures and identifier lookups.
        margins = self.margins(question, passages)
        uncertain = [p['text'] for p, margin in zip(passages, margins) if margin < -1]
        relevance = iter(self.reranker.rerank(question, uncertain)) if uncertain else iter(())
        return [p for p, margin in zip(passages, margins, strict=True)
                if margin >= -1 or next(relevance) >= -1]


# One inference job at a time across chats. SQLite reads/writes stay on the owning loop.
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import asyncio
import logging
import time

_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix='atlas-document-qa')
_retry_at = 0.0


@lru_cache(maxsize=1)
def verifier():
    return PassageVerifier()


def _verify(question, passages):
    global _retry_at
    if time.monotonic() < _retry_at:
        return []
    try:
        return verifier().supported(question, passages)
    except Exception:
        logging.getLogger(__name__).exception('Document verification unavailable')
        _retry_at = time.monotonic() + 60
        return []


async def verify_passages(question, passages):
    if not passages:
        return []
    return await asyncio.get_running_loop().run_in_executor(_worker, _verify, question, passages)
