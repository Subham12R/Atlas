"""Which models can call tools.

First-party providers (OpenAI, Anthropic, Gemini) support native tool calls on every chat
model Atlas offers. For routed and local models it depends on the model, so we ask:

- Ollama reports `capabilities: ["completion", "tools", ...]` from POST /api/show.
- OpenRouter lists `supported_parameters` (including "tools") per model at /api/v1/models.
- Other OpenAI-compatible local servers (LM Studio, vLLM, ...) expose no such flag; set
  LOCAL_TOOL_CALLS=1 to opt in when the loaded model is known to support tools.

Answers are cached: a probe is a local HTTP call (or one public fetch for OpenRouter).
"""
from __future__ import annotations

import os
import time
from urllib.parse import urlsplit

import httpx

_TTL = 600.0
_cache: dict[tuple, tuple[float, object]] = {}
OPENROUTER_MODELS = "https://openrouter.ai/api/v1/models"


def _cached(key: tuple, compute):
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < _TTL:
        return hit[1]
    value = compute()
    _cache[key] = (time.monotonic(), value)
    return value


def clear_cache() -> None:
    _cache.clear()


def ollama_root(base_url: str | None) -> str | None:
    """http://localhost:11434/v1 -> http://localhost:11434, for Ollama's native API."""
    if not base_url:
        return None
    parts = urlsplit(base_url)
    if parts.port != 11434:
        return None
    return f"{parts.scheme}://{parts.netloc}"


def ollama_capabilities(base_url: str | None, model: str | None) -> list[str]:
    root = ollama_root(base_url)
    if not root or not model:
        return []

    def probe():
        try:
            response = httpx.post(f"{root}/api/show", json={"model": model}, timeout=2.0)
            response.raise_for_status()
            return list(response.json().get("capabilities") or [])
        except (httpx.HTTPError, ValueError):
            return []
    return _cached(("ollama", root, model), probe)


def local_tool_calls(base_url: str | None, model: str | None) -> bool:
    if os.getenv("LOCAL_TOOL_CALLS", "").strip().lower() in ("1", "true", "yes", "on"):
        return True
    return "tools" in ollama_capabilities(base_url, model)


def openrouter_tool_models() -> set[str]:
    def fetch():
        try:
            response = httpx.get(OPENROUTER_MODELS, timeout=4.0)
            response.raise_for_status()
            return {m["id"] for m in response.json().get("data", [])
                    if "tools" in (m.get("supported_parameters") or [])}
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            return set()
    return _cached(("openrouter",), fetch)


def openrouter_tool_calls(model: str | None) -> bool:
    return bool(model) and model in openrouter_tool_models()
