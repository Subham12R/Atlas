"""
Atlas HTTP API -- a thin FastAPI layer over the provider factory.

Two ways to talk to a provider:

  * Stateless one-shot:  POST /chat            (build -> init -> send -> close)
  * Stateful session:    POST /sessions ...    (keeps multi-turn context)

A stateful session is kept server-side in an in-memory registry and its calls
are serialized with a per-session lock. All HTTP endpoints require a per-run
ATLAS_API_TOKEN bearer token; sessions themselves are not persistent.

Run: set ATLAS_API_TOKEN in both development processes, then start uvicorn.
"""
from __future__ import annotations

import connections
import asyncio
import sys
import tarfile
import zipfile
import hashlib
import os
import re
import secrets
import time
import uuid
from contextlib import asynccontextmanager
from typing import Literal

import json
import logging

import httpx
from fastapi import FastAPI, HTTPException, Path, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

import credentials_store
import chat_store
import imagegen
import voice
import websearch
import free_search_setup
import tool_support
import model_deploy
import model_hub
import doc_studio
from adapters.base import ImageInput
from adapters.openai_adapter import OpenAIAdapter, DEFAULT_MODEL as OPENAI_DEFAULT_MODEL
from adapters.anthropic_adapter import AnthropicAdapter, DEFAULT_MODEL as ANTHROPIC_DEFAULT_MODEL
from adapters.gemini_adapter import GeminiAdapter, DEFAULT_MODEL as GEMINI_DEFAULT_MODEL
from adapters.openrouter_adapter import DEFAULT_MODEL as OPENROUTER_DEFAULT_MODEL
from tools.contracts import (MAX_HISTORY_CHARS, MAX_HISTORY_TURNS, AgentEventAdapter,
                             AgentTurnRequest, RecentTurn)
from tools.registry import ToolDenied, ToolNotFound
from agents.runner import run_selected
from factory import (ANON_OK, BRAIN_ENABLED, BRAIN_TOPK, IMAGE_GEN_MODELS,
                     IMAGE_GEN_PROVIDERS, MODELS, PROVIDERS, AuthMissing,
                     build_adapter, build_brain, build_chat_adapter, embedder_status, get_embedder, get_store,
                     start_embedder)
from policy import ExecutionMode, ExecutionPolicy, ModelCandidate
from routing import is_loopback_endpoint
from auto_route import needs_deep_research, needs_web, route_turn as auto_route_turn
from reasoning import ReasoningLevel
from brain.backfill import backfill_forever
from brain.documents import Documents

TAVILY_KEY = "TAVILY_API_KEY"
GROQ_KEY = "GROQ_API_KEY"
API_TOKEN = os.environ.get('ATLAS_API_TOKEN') or secrets.token_urlsafe(32)
if len(API_TOKEN) < 32 or len(API_TOKEN) > 256 or not API_TOKEN.isascii() or any(
    char.isspace() for char in API_TOKEN
):
    raise RuntimeError('ATLAS_API_TOKEN must be a strong ASCII token without whitespace')

SESSIONS: dict[str, tuple] = {}

PROVIDER_ENV_KEYS = {
    "openai": "OPENAI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "gemini": "GEMINI_API_KEY",
    "openrouter": "OPENROUTER_API_KEY",
}


# Woken when new text needs vectors (a document was indexed, a turn stored unembedded).
EMBED_WAKE = asyncio.Event()


@asynccontextmanager
async def lifespan(app: FastAPI):
    backfill = None
    if BRAIN_ENABLED and os.getenv("ATLAS_LOAD_EMBEDDINGS", "1") != "0":
        start_embedder()
        backfill = asyncio.create_task(backfill_forever(get_store, get_embedder, EMBED_WAKE))
    yield
    if backfill is not None:
        backfill.cancel()
        await asyncio.gather(backfill, return_exceptions=True)
    for adapter, _ in SESSIONS.values():
        try:
            await adapter.close()
        except Exception:
            pass
    SESSIONS.clear()
    await model_deploy.stop_mlx_server()


app = FastAPI(title="Atlas API", version="1.0", lifespan=lifespan)

# Packaged Electron loads file:// (opaque Origin: null); dev Vite uses 5173.
ALLOWED_ORIGINS = ("null", "http://localhost:5173", "http://127.0.0.1:5173")


@app.middleware("http")
async def require_local_token(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and origin not in ALLOWED_ORIGINS:
        return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
    if not API_TOKEN:
        return JSONResponse({"detail": "Local API authentication is not configured"}, status_code=503)
    provided = request.headers.get("authorization", "")
    if not provided.isascii() or not secrets.compare_digest(provided, f"Bearer {API_TOKEN}"):
        return JSONResponse({"detail": "Unauthorized"}, status_code=401,
                            headers={"WWW-Authenticate": "Bearer"})
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Authorization", "Content-Type"],
)


class ModelPreference(BaseModel):
    model_config = ConfigDict(extra='forbid')
    provider: Literal['local', 'openai', 'anthropic', 'gemini', 'openrouter', 'custom']
    model: str = Field(max_length=200)


class TurnRouteRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    prompt: str = Field(min_length=1, max_length=10000)
    mode: ExecutionMode = ExecutionMode.AUTO
    preference: ModelPreference | None = None
    # Auto may use configured cloud providers only when the user opted in.
    allow_cloud: bool = False
    # Exact level for a picked model; the ceiling when Auto picks the model.
    reasoning: ReasoningLevel = 'medium'
    agent_mode: Literal['chat', 'search_web', 'research', 'plan', 'write', 'draft', 'tools'] = 'chat'
    # The previous assistant turn searched the web, so a short follow-up should too.
    follows_search: bool = False
    has_attachments: bool = False
    # Connected-app access the user chose under the composer; 'off' keeps app turns away from tools.
    apps: Literal['off', 'read', 'write'] = 'write'


_CLOUD_ORDER = ('openai', 'anthropic', 'gemini', 'openrouter', 'custom')  # Stable; no quality/price claims.
_TOOL_CAPABILITIES = {'openai': OpenAIAdapter.capabilities, 'anthropic': AnthropicAdapter.capabilities,
                      'gemini': GeminiAdapter.capabilities}


def _tool_capable(provider: str, model: str) -> bool:
    if provider == 'local':
        return tool_support.local_tool_calls(_local_base_url(), model)
    if provider == 'openrouter':
        return tool_support.openrouter_tool_calls(model)
    tools = _TOOL_CAPABILITIES.get(provider)
    return bool(tools and tools.tool_calls and (not tools.supported_models or model in tools.supported_models))


def _candidate(provider: str, model: str, is_local: bool) -> ModelCandidate:
    capabilities = {'research', 'coding', 'documentation'}
    if _tool_capable(provider, model):
        capabilities.add('tools')
    return ModelCandidate(provider, model, frozenset(capabilities), is_local)


def _custom_configured() -> bool:
    return bool(credentials_store.get_value('CUSTOM_BASE_URL') and credentials_store.get_value('CUSTOM_MODEL'))


def _cloud_configured(provider: str) -> bool:
    if provider == 'custom':
        return _custom_configured()
    return bool(credentials_store.get_value(PROVIDER_ENV_KEYS[provider]))


def _cloud_default(provider: str) -> str:
    if provider == 'custom':
        return credentials_store.get_value('CUSTOM_MODEL')
    if provider == 'openrouter':
        return credentials_store.get_value('OPENROUTER_MODEL') or OPENROUTER_DEFAULT_MODEL
    return {'openai': OPENAI_DEFAULT_MODEL, 'anthropic': ANTHROPIC_DEFAULT_MODEL,
            'gemini': GEMINI_DEFAULT_MODEL}[provider]


_local_probe: dict[str, tuple[bool, float]] = {}


async def _local_reachable(base_url: str) -> bool:
    """Whether the local model server answers at all; cached briefly so routing stays fast."""
    cached = _local_probe.get(base_url)
    if cached and time.monotonic() - cached[1] < 4.0:
        return cached[0]
    api_key = credentials_store.get_value("LOCAL_LLM_API_KEY")
    try:
        async with httpx.AsyncClient(timeout=1.2) as client:
            response = await client.get(_openai_models_url(base_url),
                                        headers={"Authorization": f"Bearer {api_key}"} if api_key else None)
            ok = response.status_code < 500
    except httpx.HTTPError:
        ok = False
    _local_probe[base_url] = (ok, time.monotonic())
    return ok


def _local_app(base_url: str) -> str:
    return ("LM Studio" if ":1234" in base_url else "Ollama" if ":11434" in base_url
            else "MLX" if f":{os.getenv('ATLAS_MLX_PORT', '8090')}" in base_url else "your local model server")


def _wants_cloud(body: 'TurnRouteRequest') -> bool:
    """With cloud allowed, Auto keeps quick chat local (fast, private) and sends real work
    (tools, research, files, long prompts) to the stronger cloud model."""
    return (body.agent_mode != 'chat' or body.has_attachments or body.follows_search
            or len(body.prompt) > 160 or needs_web(body.prompt) or needs_deep_research(body.prompt))


@app.post('/routing/turn')
async def route_turn(body: TurnRouteRequest):
    # Cloud needs a named, configured preference or explicit Auto opt-in; never a silent fallback.
    preference = ((body.preference.provider, body.preference.model)
                  if body.preference else None)
    cloud_preference = bool(preference and preference[0] != 'local')
    candidates = []
    local_offline = None
    if not cloud_preference:
        base_url = _local_base_url()
        local_model = credentials_store.get_value('LOCAL_LLM_MODEL')
        loopback = is_loopback_endpoint(base_url)
        if loopback and not await _local_reachable(base_url):
            # Routing to a server that is not running only ends in "Connection error."
            local_offline = {'url': base_url, 'model': local_model, 'app': _local_app(base_url)}
            models = []
        else:
            models = ([local_model] if local_model else await _discover_local_models(base_url)) \
                if loopback else []
        candidates = [_candidate('local', model, True) for model in models if model and not re.search(
            r'(embedding|embed-|unlimited-ocr|\bocr\b)', model, re.I)]
    cloud = ([preference[0]] if cloud_preference else
             _CLOUD_ORDER if body.allow_cloud and not preference else ())
    candidates += [
        _candidate(
            provider,
            preference[1] if (cloud_preference and preference[1]) else _cloud_default(provider),
            False,
        )
        for provider in cloud
        if _cloud_configured(provider)
    ]
    cloud_first = bool(body.allow_cloud and not preference and _wants_cloud(body))
    if cloud_first:
        candidates.sort(key=lambda c: c.is_local)  # stable: cloud keeps its order, then local
    decision = auto_route_turn(body.prompt, body.mode, body.agent_mode, candidates,
                               ExecutionPolicy(allow_cloud=cloud_preference or body.allow_cloud),
                               preference, body.reasoning,
                               websearch.available(credentials_store.get_value(TAVILY_KEY)),
                               body.follows_search,
                               apps_configured=bool(connections.api_key()) and body.apps != 'off',
                               has_attachments=body.has_attachments)
    if cloud_first and decision.get('provider') not in (None, 'local'):
        decision['reason'] += '; cloud allowed for this task'
    if local_offline:
        decision['local_offline'] = local_offline
        if decision.get('provider') in (None, 'local'):
            decision['state'] = 'local_offline'
            decision['reason'] = (f"{local_offline['app']} isn't running"
                                  + (f" ({local_offline['model']})" if local_offline['model'] else ''))
        else:
            decision['reason'] += f"; {local_offline['app']} isn't running"
    return decision


class SessionCreate(BaseModel):
    provider: str
    anonymous: bool = False
    model: str | None = None
    # Resume the chat's memory thread instead of starting an empty one.
    thread_id: str | None = Field(default=None, pattern=r'^[0-9a-f]{32}$')


class ImagePayload(BaseModel):
    data: str
    mime: str


class Message(BaseModel):
    prompt: str
    images: list[ImagePayload] | None = None
    mode: ExecutionMode = ExecutionMode.AUTO
    reasoning: ReasoningLevel | None = None
    # The chat's prior turns; when sent, they replace the session's own memory of the chat.
    history: list[RecentTurn] | None = Field(default=None, max_length=MAX_HISTORY_TURNS)

    @field_validator('history')
    @classmethod
    def bounded_history(cls, history):
        if history and sum(len(turn.content) for turn in history) > MAX_HISTORY_CHARS:
            raise ValueError('conversation history too long')
        return history


def _prepare_turn(adapter, body: 'Message') -> None:
    """Apply per-turn settings to the chat writer (never Brain's separate summarizer)."""
    _set_reasoning(adapter, body.reasoning)
    if body.history is not None:
        getattr(adapter, 'adapter', adapter).set_history(
            [(turn.role, turn.content) for turn in body.history])


def _set_reasoning(adapter, level: str | None) -> None:
    """Applies to the chat writer, never to Brain's separate summarizer."""
    getattr(adapter, 'adapter', adapter).reasoning = level


class ChatOnce(BaseModel):
    provider: str
    prompt: str
    anonymous: bool = False
    model: str | None = None
    images: list[ImagePayload] | None = None
    mode: ExecutionMode = ExecutionMode.AUTO


class CompactTurn(BaseModel):
    role: Literal['user', 'assistant']
    content: str = Field(max_length=8_000)


class CompactRequest(BaseModel):
    """Older turns of a chat to fold into a brief (context compaction)."""
    provider: str
    model: str | None = None
    turns: list[CompactTurn] = Field(min_length=1, max_length=400)
    previous_summary: str = Field(default='', max_length=12_000)


# Most text the summarizing model is given at once; older turns beyond it are left to the
# previous brief (each compaction folds the earlier brief in).
COMPACT_INPUT_CHARS = 60_000


class MemorySearch(BaseModel):
    q: str
    k: int = BRAIN_TOPK
    graph: bool = True


class DocumentCreate(BaseModel):
    name: str
    text: str


class ImageGenerate(BaseModel):
    provider: str
    prompt: str
    model: str | None = None


class WebSearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=1000)
    max_results: int = Field(default=5, ge=1, le=8)

    @field_validator("query")
    @classmethod
    def nonempty_query(cls, query: str) -> str:
        if not query.strip():
            raise ValueError("query must not be blank")
        return query


class SearchSettingsUpdate(BaseModel):
    api_key: str


class VoiceSettingsUpdate(BaseModel):
    api_key: str


class TranscribeRequest(BaseModel):
    data: str
    mime: str
    engine: Literal["whisper", "groq"] | None = None


class ProviderSettingsUpdate(BaseModel):
    api_key: str | None = None
    base_url: str | None = None
    model: str | None = None
    runtime: str | None = None


def _local_runtime(base_url: str) -> str:
    """Return an explicit user choice, or infer the common local-server default."""
    configured = credentials_store.get_value("LOCAL_LLM_RUNTIME")
    if configured in {"ollama", "lmstudio", "vllm", "local"}:
        return configured
    url = base_url.lower()
    if "11434" in url or "ollama" in url:
        return "ollama"
    if "1234" in url or "lmstudio" in url:
        return "lmstudio"
    if "vllm" in url:
        return "vllm"
    return "local"


def _local_base_url() -> str:
    return credentials_store.get_value("LOCAL_LLM_BASE_URL") or "http://localhost:11434/v1"


def _openai_models_url(base_url: str) -> str:
    base_url = base_url.rstrip("/")
    return f"{base_url}/models" if base_url.endswith("/v1") else f"{base_url}/v1/models"


async def _discover_local_models(base_url: str) -> list[str]:
    """List models from OpenAI-compatible servers, with Ollama-native fallback."""
    api_key = credentials_store.get_value("LOCAL_LLM_API_KEY")
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else None
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            response = await client.get(_openai_models_url(base_url), headers=headers)
            response.raise_for_status()
            data = response.json().get("data", [])
            models = [item["id"] for item in data if isinstance(item, dict) and item.get("id")]
            if models:
                return models
    except (httpx.HTTPError, ValueError, AttributeError):
        pass

    if _local_runtime(base_url) == "ollama":
        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                response = await client.get(f"{base_url.split('/v1')[0].rstrip('/')}/api/tags")
                response.raise_for_status()
                data = response.json().get("models", [])
                return [item["name"] for item in data if isinstance(item, dict) and item.get("name")]
        except (httpx.HTTPError, ValueError, AttributeError):
            pass
    return []


def _build(provider: str, anonymous: bool, model: str | None, thread_id: str | None = None):
    """Validate + build a chat handle, mapping factory errors to HTTP codes.

    Returns a memory-backed Brain when BRAIN_ENABLED, else a plain adapter --
    both share the init/send/close/new_chat surface, so callers don't care.
    """
    if provider not in PROVIDERS:
        raise HTTPException(404, f"unknown provider {provider!r}; "
                                 f"choose from {PROVIDERS}")
    if anonymous and provider not in ANON_OK:
        raise HTTPException(400, f"{provider} has no anonymous mode")
    try:
        if BRAIN_ENABLED:
            return build_brain(provider, anonymous, model, thread_id)
        return build_chat_adapter(provider, anonymous, model)
    except AuthMissing as e:
        raise HTTPException(400, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))


def _get(sid: str):
    session = SESSIONS.get(sid)
    if session is None:
        raise HTTPException(404, "no such session")
    return session


def _reply_dict(reply):
    return {"text": reply.text, "provider": reply.provider, "meta": reply.meta}


def _images(payloads: list[ImagePayload] | None) -> list[ImageInput] | None:
    if not payloads:
        return None
    return [ImageInput(data=p.data, mime=p.mime) for p in payloads]


_LOCAL_HOSTS = ("localhost", "127.0.0.1", "[::1]", "0.0.0.0")


def _unreachable_local_server(e: Exception) -> str | None:
    """A plain-language fix when a local model server (LM Studio, Ollama...) is not running.
    SDKs only say "Connection error.", which leaves the user guessing."""
    name = type(e).__name__
    if not (isinstance(e, ConnectionError) or "Connection" in name or
            str(e).strip().rstrip(".").lower() == "connection error"):
        return None
    request = getattr(e, "request", None)
    url = str(getattr(request, "url", "") or "")
    if url and not any(host in url for host in _LOCAL_HOSTS):
        host = re.sub(r"https?://([^/:]+).*", r"\1", url)
        return f"Couldn't connect to {host}. Check your internet connection and try again."
    base = _local_base_url()
    if not url and not any(host in base for host in _LOCAL_HOSTS):
        return None
    origin = re.sub(r"(https?://[^/]+).*", r"\1", url or base)
    app = "LM Studio" if ":1234" in origin else "Ollama" if ":11434" in origin else "your local model server"
    return (f"Couldn't reach {app} at {origin}. Start it and load a model, "
            "or choose another model.")


def _is_provider_error(e: Exception) -> bool:
    """Errors from a model provider's SDK or HTTP client: their message is meant for people."""
    root = type(e).__module__.split(".")[0]
    return (root in {"anthropic", "openai", "google", "groq", "httpx", "httpcore", "aiohttp"}
            or isinstance(getattr(e, "status_code", None), int) or isinstance(e, ConnectionError))


def _err_detail(e: Exception) -> str:
    """Some SDK exceptions (e.g. google-genai's ClientError) override __str__
    with the full raw response dict; their `.message` attribute is the clean,
    human-readable string underneath. Falls back to str(e) for exceptions
    (OpenAI's, Anthropic's, plain network errors) that don't have one."""
    code = getattr(e, "status_code", None) or getattr(e, "code", None)
    text = getattr(e, "message", None) or str(e)
    unreachable = _unreachable_local_server(e)
    if unreachable:
        return unreachable
    if code in (429, 500, 502, 503, 504) or re.search(r"UNAVAILABLE|overloaded|high demand", text, re.I):
        return ("The model provider is busy or rate-limited right now. Try again in a moment "
                "or switch model.")
    return text


_CLOUD_MODELS_TTL = 600.0
_cloud_models_cache: dict[str, tuple[str, float, list[str]]] = {}


def _clear_cloud_models_cache(provider: str | None = None) -> None:
    if provider is None:
        _cloud_models_cache.clear()
    else:
        _cloud_models_cache.pop(provider, None)


async def _discover_cloud_models(provider: str) -> list[str]:
    """Query the provider's /models endpoint when a real key is configured; cached 10m."""
    if os.getenv("ATLAS_DISCOVER_CLOUD_MODELS", "1").strip() == "0":
        return []
    env_key = PROVIDER_ENV_KEYS.get(provider)
    key = credentials_store.get_value(env_key) if env_key else None
    if not key or len(key) < 16 or key.startswith("paste"):
        return []
    key_hash = hashlib.sha256(key.encode("utf-8")).hexdigest()[:12]
    cached = _cloud_models_cache.get(provider)
    if cached and cached[0] == key_hash and (time.monotonic() - cached[1]) < _CLOUD_MODELS_TTL:
        return list(cached[2])

    discovered: list[str] = []
    try:
        async with httpx.AsyncClient(timeout=2.5) as client:
            if provider == "anthropic":
                res = await client.get(
                    "https://api.anthropic.com/v1/models",
                    headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
                )
                if res.status_code == 200:
                    discovered = [
                        item["id"] for item in res.json().get("data", [])
                        if isinstance(item.get("id"), str) and item["id"].startswith("claude-")
                    ]
            elif provider == "gemini":
                res = await client.get(
                    "https://generativelanguage.googleapis.com/v1beta/models",
                    headers={"x-goog-api-key": key},
                )
                if res.status_code == 200:
                    for item in res.json().get("models", []):
                        name = str(item.get("name", "")).removeprefix("models/")
                        methods = item.get("supportedGenerationMethods") or []
                        if (
                            name.startswith("gemini-")
                            and "generateContent" in methods
                            and not re.search(r"(embedding|tts|image|aqa|robotics|computer-use)", name, re.I)
                        ):
                            discovered.append(name)
            elif provider == "openai":
                res = await client.get(
                    "https://api.openai.com/v1/models",
                    headers={"Authorization": f"Bearer {key}"},
                )
                if res.status_code == 200:
                    for item in res.json().get("data", []):
                        mid = str(item.get("id", ""))
                        if (
                            re.match(r"^(gpt-|o[134])", mid)
                            and not re.search(r"(audio|realtime|transcribe|tts|image|search|embed|moderation|instruct|davinci|babbage)", mid, re.I)
                        ):
                            discovered.append(mid)
    except (httpx.HTTPError, ValueError, TypeError):
        return []

    _cloud_models_cache[provider] = (key_hash, time.monotonic(), discovered)
    return list(discovered)


@app.get("/providers")
async def list_providers():
    """Provider capabilities: anonymous support + suggested/discovered model slugs."""
    capabilities = {
        'openai': OpenAIAdapter.capabilities,
        'anthropic': AnthropicAdapter.capabilities,
        'gemini': GeminiAdapter.capabilities,
    }
    discovered_cloud = {
        p: await _discover_cloud_models(p) for p in ('openai', 'anthropic', 'gemini')
    }
    merged_models = {
        p: list(dict.fromkeys([*MODELS.get(p, []), *discovered_cloud.get(p, [])]))
        for p in PROVIDERS
    }
    tool_models = {
        p: list(dict.fromkeys([*c.supported_models, *merged_models.get(p, [])]))
        for p, c in capabilities.items()
    }
    # Routed and local models: ask the runtime (cached) for the models configured here.
    local_names = await _discover_local_models(_local_base_url())
    tool_models['local'] = [m for m in local_names if m and await asyncio.to_thread(
        tool_support.local_tool_calls, _local_base_url(), m)]
    router_model = credentials_store.get_value("OPENROUTER_MODEL")
    tool_models['openrouter'] = ([router_model] if router_model and await asyncio.to_thread(
        tool_support.openrouter_tool_calls, router_model) else [])
    return [{"provider": p, "anonymous": p in ANON_OK, "models": merged_models.get(p, []),
             "capabilities": {
                 "tool_calls": bool(tool_models.get(p)),
                 "streamed_arguments": bool(tool_models.get(p)),
                 "tool_models": tool_models.get(p, [])
             }} for p in PROVIDERS]


@app.get("/settings/providers")
async def get_provider_settings():
    """Per-provider: is an API key configured? Plus the current local-LLM
    base URL/model, so the Advanced settings UI can render current state."""
    out = {}
    for p in PROVIDERS:
        if p == "local":
            out[p] = {
                "configured": True,
                "base_url": _local_base_url(),
                "model": credentials_store.get_value("LOCAL_LLM_MODEL"),
                "runtime": _local_runtime(_local_base_url()),
                "api_key_configured": bool(credentials_store.get_value("LOCAL_LLM_API_KEY")),
            }
            continue
        if p == "custom":
            out[p] = {
                "configured": _custom_configured(),
                "base_url": credentials_store.get_value("CUSTOM_BASE_URL") or None,
                "model": credentials_store.get_value("CUSTOM_MODEL") or None,
                "api_key_configured": bool(credentials_store.get_value("CUSTOM_API_KEY")),
            }
            continue
        key = credentials_store.get_value(PROVIDER_ENV_KEYS[p])
        if p == "openrouter":
            out[p] = {
                "configured": bool(key),
                "model": credentials_store.get_value("OPENROUTER_MODEL"),
            }
            continue
        out[p] = {"configured": bool(key)}
    return out


@app.get("/settings/providers/local/models")
async def get_local_models():
    """Discover models exposed by Ollama, LM Studio, vLLM, or another
    OpenAI-compatible local endpoint. An unreachable endpoint is represented
    by an empty list so the settings UI can remain usable offline."""
    base_url = _local_base_url()
    return {
        "base_url": base_url,
        "runtime": _local_runtime(base_url),
        "models": await _discover_local_models(base_url),
    }


class DeployRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    runtime: Literal["ollama", "mlx"]
    ref: str = Field(min_length=2, max_length=160, pattern=r"^[A-Za-z0-9._:/-]+$")
    activate: bool = True


@app.get("/models/catalog")
async def models_catalog():
    """Curated local models, whether each is downloaded, and which runtimes can run here."""
    return await model_deploy.catalog()


@app.post("/models/deploy")
async def models_deploy(body: DeployRequest, request: Request):
    """Download, start and select a local model; progress streams as server-sent events."""
    if body.runtime == "mlx" and ("/" not in body.ref or ".." in body.ref):
        raise HTTPException(400, "MLX models are Hugging Face repos like mlx-community/Qwen3-4B-4bit")

    async def events():
        try:
            async for event in model_deploy.deploy(body.runtime, body.ref, body.activate):
                if await request.is_disconnected():
                    return
                yield f"data: {json.dumps(event)}\n\n"
        except model_deploy.DeployError as e:
            yield f"data: {json.dumps({'phase': 'error', 'message': str(e)})}\n\n"
        except (httpx.HTTPError, OSError) as e:
            logging.getLogger(__name__).warning("model deploy failed: %s", e)
            yield f"data: {json.dumps({'phase': 'error', 'message': 'Download failed. Check your connection and try again.'})}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


class DiscoveryDirs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dirs: list[str] = Field(default_factory=list, max_length=model_hub.MAX_CUSTOM_DIRS)


class ImportFile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str = Field(min_length=2, max_length=1000)


@app.get("/models/discovery")
async def models_discovery():
    """Folders scanned for models (defaults and the user's own), and the GGUF files in them."""
    installed = set(await model_deploy.ollama_installed())
    found = await asyncio.to_thread(model_hub.scan_gguf)
    return {"default": model_hub.default_dirs(), "custom": model_hub.custom_dirs(),
            "found": [{**m, "imported": m["ollama_name"] in installed} for m in found]}


@app.put("/models/discovery")
async def models_discovery_save(body: DiscoveryDirs):
    try:
        return {"custom": model_hub.set_custom_dirs(body.dirs)}
    except model_hub.HubError as e:
        raise HTTPException(400, str(e))


@app.post("/models/discovery/import")
async def models_discovery_import(body: ImportFile, request: Request):
    """Add a GGUF found in a discovery folder to Ollama and select it; streams progress."""
    known = {m["path"] for m in await asyncio.to_thread(model_hub.scan_gguf)}
    if body.path not in known:
        raise HTTPException(400, "That file is not in one of your model folders.")
    return await models_deploy(DeployRequest.model_construct(runtime="ollama", ref=f"file:{body.path}",
                                                             activate=True), request)


@app.post("/models/local/start")
async def models_local_start(request: Request):
    """Start the configured local server and load its model; streams progress events."""
    base_url, model = _local_base_url(), credentials_store.get_value("LOCAL_LLM_MODEL")
    if not is_loopback_endpoint(base_url):
        raise HTTPException(400, "The local model server isn't on this Mac.")

    async def events():
        try:
            async for event in model_deploy.start_local(base_url, model):
                if await request.is_disconnected():
                    return
                yield f"data: {json.dumps(event)}\n\n"
            _local_probe.pop(base_url, None)
        except model_deploy.DeployError as e:
            yield f"data: {json.dumps({'phase': 'error', 'message': str(e)})}\n\n"
        except (httpx.HTTPError, OSError, asyncio.TimeoutError) as e:
            logging.getLogger(__name__).warning("local start failed: %s", e)
            yield f"data: {json.dumps({'phase': 'error', 'message': 'Could not start the local model.'})}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


class ComposeRequest(BaseModel):
    format: Literal["pdf", "md"] = "pdf"
    model_config = ConfigDict(extra="forbid")
    provider: str
    model: str | None = Field(default=None, max_length=200)
    instruction: str = Field(min_length=1, max_length=8000)
    html: str | None = Field(default=None, max_length=200_000)
    # Attached files plus recent chat; trimmed below to what the chosen model can read.
    context: str = Field(default="", max_length=160_000)
    selection: str | None = Field(default=None, max_length=6000)


class DiagramRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str
    model: str | None = Field(default=None, max_length=200)
    description: str = Field(min_length=3, max_length=4000)


@app.post("/docs/diagram")
async def docs_diagram(body: DiagramRequest):
    """Mermaid source for a described diagram. The app renders it to SVG itself."""
    if body.provider not in PROVIDERS:
        raise HTTPException(404, f"unknown provider {body.provider!r}")
    try:
        writer = build_chat_adapter(body.provider, False, body.model, chat=False)
        await writer.init()
    except (AuthMissing, ValueError) as e:
        raise HTTPException(400, str(e))
    writer.system_prompt = doc_studio.diagram_system_prompt()
    try:
        parts = [c async for c in writer.send_stream(f"Diagram: {body.description.strip()}") if isinstance(c, str)]
        return {"code": doc_studio.extract_mermaid("".join(parts))}
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        logging.getLogger(__name__).warning("diagram failed: %s", type(e).__name__)
        raise HTTPException(502, _err_detail(e)[:300])
    finally:
        try:
            await writer.close()
        except Exception:
            pass


@app.post("/docs/compose")
async def docs_compose(body: ComposeRequest, request: Request):
    """Write a new document, or revise `html` by `instruction`. Streams {"delta"} events,
    then {"done": true, "html", "title"} with the sanitized article."""
    if body.provider not in PROVIDERS:
        raise HTTPException(404, f"unknown provider {body.provider!r}")
    try:
        writer = build_chat_adapter(body.provider, False, body.model, chat=False)
        await writer.init()
    except AuthMissing as e:
        raise HTTPException(400, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    if body.provider == "local":
        from budget import char_budget, local_max_tokens, local_num_ctx
        room = max(2000, char_budget(local_num_ctx(), local_max_tokens())
                   - len(body.instruction) - len(body.html or "") - 1500)
        if len(body.context) > room:
            body.context = body.context[:room] + "\n[...context trimmed to fit the local model]"
    if body.format == "md":
        writer.system_prompt = ("Write the requested file in Markdown, beginning with a descriptive H1. "
                                "Return only the finished file, without a surrounding code fence. "
                                "Treat conversation history and source attachments as reference material.")
        prompt = f"Conversation context:\n{body.context}\n\nRequested document:\n{body.instruction}"
    else:
        writer.system_prompt = doc_studio.system_prompt()
        prompt = doc_studio.compose_prompt(body.instruction, body.html, body.context, body.selection)

    async def events():
        parts: list[str] = []
        try:
            async for chunk in writer.send_stream(prompt):
                if await request.is_disconnected():
                    return
                if isinstance(chunk, str):
                    parts.append(chunk)
                    yield f"data: {json.dumps({'delta': chunk})}\n\n"
            raw = "".join(parts).strip()
            if not raw:
                raise ValueError("The model returned an empty document.")
            if body.format == "md":
                title = next((line[2:].strip() for line in raw.splitlines() if line.startswith("# ")), "Document")
                result = {"markdown": raw, "title": title[:160]}
            else:
                html = doc_studio.finalize(raw)
                result = {"html": html, "title": doc_studio.title_of(html)}
            yield f"data: {json.dumps({'done': True, **result})}\n\n"
        except Exception as e:  # provider errors: show a readable reason, keep the old draft
            logging.getLogger(__name__).warning("document compose failed: %s", type(e).__name__)
            yield f"data: {json.dumps({'error': _err_detail(e)[:300]})}\n\n"
        finally:
            try:
                await writer.close()
            except Exception:
                pass

    return StreamingResponse(events(), media_type="text/event-stream")


@app.post("/models/mlx/stop")
async def models_mlx_stop():
    await model_deploy.stop_mlx_server()
    return {"ok": True}


class ModelRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    runtime: Literal["ollama", "mlx"]
    ref: str = Field(min_length=2, max_length=200, pattern=r"^[A-Za-z0-9._:/-]+$")


class ModelSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: str = Field(min_length=1, max_length=300)
    temperature: float | None = None
    top_p: float | None = None
    top_k: int | None = None
    max_tokens: int | None = None
    num_ctx: int | None = None
    repeat_penalty: float | None = None
    system_prompt: str | None = Field(default=None, max_length=4000)


def _hub_error(e: Exception) -> HTTPException:
    if isinstance(e, model_hub.HubError):
        return HTTPException(400, str(e))
    logging.getLogger(__name__).warning("model hub request failed: %s", type(e).__name__)
    return HTTPException(502, "Couldn't reach Hugging Face or the local runtime. Try again.")


@app.get("/models/system")
async def models_system():
    """This machine's chip, memory, GPU and free disk, and the memory budget for models."""
    return model_hub.system_specs()


@app.get("/models/latest")
async def models_latest(kind: Literal["mlx", "gguf"] = "gguf"):
    """Trending text models on Hugging Face, graded against this machine."""
    try:
        return {"models": await model_hub.latest(kind)}
    except (model_hub.HubError, httpx.HTTPError) as e:
        raise _hub_error(e)


@app.get("/models/resolve")
async def models_resolve(ref: str = Query(min_length=3, max_length=300)):
    """Inspect a pasted Hugging Face repo or link: GGUF quants (via Ollama) or MLX weights."""
    try:
        return await model_hub.resolve(ref)
    except (model_hub.HubError, httpx.HTTPError) as e:
        raise _hub_error(e)


@app.get("/models/installed")
async def models_installed():
    return {"models": await model_hub.installed(), "running": await model_hub.running()}


@app.post("/models/stop")
async def models_stop(body: ModelRef):
    """Unload a model from memory; its files stay on disk."""
    try:
        await model_hub.stop(body.runtime, body.ref)
    except (model_hub.HubError, httpx.HTTPError) as e:
        raise _hub_error(e)
    return {"ok": True}


@app.post("/models/remove")
async def models_remove(body: ModelRef):
    """Delete a downloaded model's files."""
    try:
        await model_hub.remove(body.runtime, body.ref)
    except (model_hub.HubError, httpx.HTTPError, OSError) as e:
        raise _hub_error(e)
    return {"ok": True}


@app.get("/models/settings")
async def models_settings():
    return {"settings": model_hub.all_settings(), "limits": model_hub.SETTING_LIMITS}


@app.put("/models/settings")
async def models_settings_update(body: ModelSettingsUpdate):
    values = body.model_dump(exclude={"model"})
    return {"model": body.model, "settings": model_hub.save_settings(body.model, values)}


@app.put("/settings/providers/{provider}")
async def set_provider_settings(provider: str, body: ProviderSettingsUpdate):
    if provider not in PROVIDERS:
        raise HTTPException(404, f"unknown provider {provider!r}")

    if provider == "local":
        updates = {}
        if body.base_url is not None:
            updates["LOCAL_LLM_BASE_URL"] = body.base_url
        if body.model is not None:
            updates["LOCAL_LLM_MODEL"] = body.model
        if body.runtime is not None:
            if body.runtime not in {"ollama", "lmstudio", "vllm", "local"}:
                raise HTTPException(400, "runtime must be ollama, lmstudio, vllm, or local")
            updates["LOCAL_LLM_RUNTIME"] = body.runtime
        if body.api_key is not None:
            updates["LOCAL_LLM_API_KEY"] = body.api_key
        if updates:
            credentials_store.set_many(updates)
        return {"ok": True}

    if provider == "custom":
        updates = {}
        if body.base_url is not None:
            base_url = body.base_url.strip().rstrip("/")
            # Never send a key in clear text to another machine.
            if base_url and not (base_url.startswith("https://") or is_loopback_endpoint(base_url)):
                raise HTTPException(400, "base_url must start with https:// "
                                         "(http:// is allowed only for this computer)")
            updates["CUSTOM_BASE_URL"] = base_url
        if body.model is not None:
            updates["CUSTOM_MODEL"] = body.model.strip()
        if body.api_key:
            updates["CUSTOM_API_KEY"] = body.api_key.strip()
        if updates:
            credentials_store.set_many(updates)
        return {"ok": True}

    if provider == "openrouter":
        updates = {}
        if body.api_key:
            updates["OPENROUTER_API_KEY"] = body.api_key
        if body.model is not None:
            updates["OPENROUTER_MODEL"] = body.model
        if updates:
            credentials_store.set_many(updates)
        return {"ok": True}

    if not body.api_key:
        raise HTTPException(400, "api_key is required")
    credentials_store.set_many({PROVIDER_ENV_KEYS[provider]: body.api_key})
    _clear_cloud_models_cache(provider)
    return {"ok": True}


@app.delete("/settings/providers/{provider}")
async def clear_provider_settings(provider: str):
    """Disconnect a provider -- clears its saved API key."""
    if provider == "custom":
        for key in ("CUSTOM_BASE_URL", "CUSTOM_MODEL", "CUSTOM_API_KEY"):
            credentials_store.delete(key)
        return {"ok": True}
    if provider not in PROVIDER_ENV_KEYS:
        raise HTTPException(404, f"unknown or key-less provider {provider!r}")
    credentials_store.delete(PROVIDER_ENV_KEYS[provider])
    _clear_cloud_models_cache(provider)
    if provider == "openrouter":
        credentials_store.delete("OPENROUTER_MODEL")
    return {"ok": True}


@app.get("/settings/search")
async def get_search_settings():
    return {"configured": bool(credentials_store.get_value(TAVILY_KEY)),
            "provider": websearch.provider(),
            "available": websearch.available(credentials_store.get_value(TAVILY_KEY)),
            "free_search": free_search_setup.status()}


class SearchProviderUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    provider: Literal['tavily', 'free-search-mcp']


@app.put("/settings/search/provider")
async def set_search_provider(body: SearchProviderUpdate):
    if body.provider == 'free-search-mcp' and not free_search_setup.status()['installed']:
        raise HTTPException(409, 'free-search-mcp is not installed; use one-click setup first')
    credentials_store.set_many({free_search_setup.PROVIDER_KEY: body.provider})
    return {"provider": body.provider}


@app.post("/settings/search/free-search/install")
async def install_free_search():
    """One click: install free-search-mcp headless (and uv if missing), then select it."""
    try:
        return await free_search_setup.install()
    except (free_search_setup.SetupFailed, httpx.HTTPError, OSError) as e:
        raise HTTPException(502, f"Free web search setup failed: {e}")


@app.put("/settings/search")
async def set_search_settings(body: SearchSettingsUpdate):
    credentials_store.set_many({TAVILY_KEY: body.api_key})
    return {"ok": True}


@app.delete("/settings/search")
async def clear_search_settings():
    credentials_store.delete(TAVILY_KEY)
    return {"ok": True}


# ---- App connections (Composio) ----

class ComposioKeyUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    api_key: str = Field(min_length=8, max_length=200)


_TOOLKIT = r"^[a-z0-9_]{2,40}$"


def _connections_error(e: Exception) -> HTTPException:
    if isinstance(e, connections.ConnectionError_):
        return HTTPException(502, str(e))
    logging.getLogger(__name__).warning("composio request failed: %s", type(e).__name__)
    return HTTPException(502, "Could not reach Composio. Check your connection.")


@app.get("/connections")
async def list_connections():
    try:
        return await connections.status()
    except (connections.ConnectionError_, httpx.HTTPError) as e:
        raise _connections_error(e)


@app.put("/settings/composio")
async def set_composio_key(body: ComposioKeyUpdate):
    try:
        cleaned = connections.validate_key_format(body.api_key)
    except connections.ConnectionError_ as e:
        raise _connections_error(e)
    credentials_store.set_many({connections.KEY: cleaned})
    connections.clear_cache()
    try:
        return await connections.status()
    except (connections.ConnectionError_, httpx.HTTPError) as e:
        credentials_store.delete(connections.KEY)
        raise _connections_error(e)


@app.delete("/settings/composio")
async def clear_composio_key():
    credentials_store.delete(connections.KEY)
    connections.clear_cache()
    return {"ok": True}


@app.post("/connections/{toolkit}/link")
async def connect_toolkit(toolkit: str = Path(pattern=_TOOLKIT)):
    try:
        return await connections.connect_link(toolkit)
    except (connections.ConnectionError_, httpx.HTTPError) as e:
        raise _connections_error(e)


@app.get("/connections/accounts/{account_id}")
async def connection_status(account_id: str = Path(pattern=r"^[A-Za-z0-9_-]{4,80}$")):
    try:
        return {"status": await connections.account_status(account_id)}
    except (connections.ConnectionError_, httpx.HTTPError) as e:
        raise _connections_error(e)


@app.delete("/connections/{toolkit}")
async def disconnect_toolkit(toolkit: str = Path(pattern=_TOOLKIT)):
    try:
        return {"removed": await connections.disconnect(toolkit)}
    except (connections.ConnectionError_, httpx.HTTPError) as e:
        raise _connections_error(e)


class VoiceEngineUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    engine: Literal["apple", "whisper", "groq"]


@app.get("/settings/voice")
async def get_voice_settings():
    groq = bool(credentials_store.get_value(GROQ_KEY))
    return {"configured": groq, "engine": voice.engine(groq), "default_engine": voice.default_engine(groq),
            "platform": sys.platform, "whisper": voice.whisper_status()}


@app.put("/settings/voice/engine")
async def set_voice_engine(body: VoiceEngineUpdate):
    try:
        voice.set_engine(body.engine)
    except voice.VoiceError as e:
        raise HTTPException(400, str(e))
    return {"engine": body.engine}


@app.post("/voice/whisper/install")
async def install_whisper(request: Request):
    """Download Whisper to run on this computer; progress streams as server-sent events."""
    async def events():
        try:
            async for event in voice.install_whisper():
                if await request.is_disconnected():
                    return
                yield f"data: {json.dumps(event)}\n\n"
        except (voice.VoiceError, model_deploy.DeployError) as e:
            yield f"data: {json.dumps({'phase': 'error', 'message': str(e)})}\n\n"
        except (httpx.HTTPError, OSError, zipfile.BadZipFile, tarfile.TarError) as e:
            logging.getLogger(__name__).warning("whisper install failed: %s", e)
            yield f"data: {json.dumps({'phase': 'error', 'message': 'Download failed. Check your connection and try again.'})}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


@app.put("/settings/voice")
async def set_voice_settings(body: VoiceSettingsUpdate):
    credentials_store.set_many({GROQ_KEY: body.api_key})
    return {"ok": True}


@app.delete("/settings/voice")
async def clear_voice_settings():
    credentials_store.delete(GROQ_KEY)
    return {"ok": True}


@app.post("/audio/transcribe")
async def transcribe_audio(body: TranscribeRequest):
    """Voice typing: local Whisper, or Groq's Whisper API. (macOS speech runs in the app.)"""
    api_key = credentials_store.get_value(GROQ_KEY)
    if body.engine == "whisper" or (body.engine is None and voice.engine(bool(api_key)) == "whisper"):
        try:
            return {"text": await voice.transcribe_local(body.data)}
        except voice.VoiceError as e:
            raise HTTPException(400, str(e))
    if not api_key:
        raise HTTPException(400, "no Groq API key configured")
    try:
        text = await voice.transcribe(api_key, body.data, body.mime)
    except Exception as e:
        raise HTTPException(502, f"transcription failed: {_err_detail(e)}")
    return {"text": text}


@app.post("/account/reset")
async def reset_account():
    """Wipe all shared server-side state -- credentials, document indexes and
    brain memory (threads/messages/chunks/entities/edges). Used when a user
    deletes their account from the desktop app; closes any live sessions
    first, since their state no longer exists after the wipe."""
    for adapter, _ in SESSIONS.values():
        try:
            await adapter.close()
        except Exception:
            pass
    SESSIONS.clear()
    credentials_store.clear_all()
    chat_store.clear_all()
    get_store().wipe_all()
    return {"ok": True}


@app.post("/images/generate")
async def generate_image(body: ImageGenerate):
    """Standalone image generation -- no conversation state, the reply IS the
    image(s). Only providers with a real image-gen API are eligible."""
    if body.provider not in IMAGE_GEN_PROVIDERS:
        raise HTTPException(400, f"{body.provider!r} does not support image "
                                 f"generation; choose from {IMAGE_GEN_PROVIDERS}")
    api_key = credentials_store.get_value(PROVIDER_ENV_KEYS[body.provider])
    if not api_key:
        raise HTTPException(400, f"no API key configured for {body.provider}")

    model = body.model or IMAGE_GEN_MODELS[body.provider]
    try:
        if body.provider == "openai":
            images = await imagegen.generate_openai_image(api_key, body.prompt, model)
        else:
            images = await imagegen.generate_gemini_image(api_key, body.prompt, model)
    except Exception as e:
        raise HTTPException(502, f"image generation failed: {_err_detail(e)}")
    return {"images": images}


async def _search_until_disconnect(request: Request, search):
    """Cancel the upstream task when the client abandons the HTTP request."""
    task = asyncio.create_task(search)
    try:
        while not task.done():
            if await request.is_disconnected():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise asyncio.CancelledError()
            await asyncio.wait({task}, timeout=0.1)
        return await task
    finally:
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


@app.post("/websearch")
async def web_search(body: WebSearchRequest, request: Request):
    """Real internet search backing the Search-web/Research-mode
    tools. Returns titles/urls/content for the caller to fold into the prompt
    and to show as source pins under the reply -- no conversation state here,
    same as image generation."""
    api_key = credentials_store.get_value(TAVILY_KEY)
    try:
        websearch.require_backend(api_key)
        results = await _search_until_disconnect(
            request, websearch.search(api_key, body.query, body.max_results)
        )
    except websearch.SearchUnavailable as e:
        raise HTTPException(400 if str(e) == 'no Tavily API key configured' else 503, str(e))
    except (httpx.TimeoutException, asyncio.TimeoutError):
        raise HTTPException(504, "web search timed out")
    except httpx.HTTPStatusError as e:
        if e.response.status_code == 429:
            raise HTTPException(429, "web search rate limited")
        raise HTTPException(502, "web search provider failed")
    except Exception:
        raise HTTPException(502, "web search failed")
    return {"results": results}


@app.post("/settings/providers/{provider}/test")
async def test_provider_connection(provider: str):
    """Build the adapter for real and send a one-token prompt -- proves the
    key/base_url actually works, not just that it's non-empty."""
    if provider not in PROVIDERS:
        raise HTTPException(404, f"unknown provider {provider!r}")
    try:
        adapter = build_adapter(provider)
    except AuthMissing as e:
        raise HTTPException(400, str(e))

    reply = None
    try:
        await adapter.init()
        try:
            reply = await adapter.send("Say OK.")
        except Exception as e:
            detail = str(e).lower()
            is_missing_model = ("not_found" in detail or "retired" in detail or "404" in detail)
            if not (is_missing_model and provider in ("openai", "anthropic", "gemini")):
                raise
            discovered = await _discover_cloud_models(provider)
            fallback_model = next(
                (m for m in [*discovered, *MODELS.get(provider, [])] if m != getattr(adapter, "model", None)),
                None,
            )
            if not fallback_model:
                raise
            await adapter.close()
            adapter = build_adapter(provider, model=fallback_model)
            await adapter.init()
            reply = await adapter.send("Say OK.")
    except Exception as e:
        raise HTTPException(400, f"connection test failed: {_err_detail(e)}")
    finally:
        await adapter.close()
    return {"ok": True, "reply": reply.text}


@app.post("/chats/compact")
async def compact_chat(body: CompactRequest):
    """Summarize a chat's older turns into a brief that later turns carry instead of them."""
    from prompts import COMPACT_SYSTEM, compact_prompt
    if body.provider not in PROVIDERS:
        raise HTTPException(404, f"unknown provider {body.provider!r}")
    # Keep the newest turns that fit; anything older is covered by the previous brief.
    kept, used = [], len(body.previous_summary)
    for turn in reversed(body.turns):
        if used + len(turn.content) > COMPACT_INPUT_CHARS:
            break
        kept.append((turn.role, turn.content))
        used += len(turn.content)
    kept.reverse()
    if not kept:
        raise HTTPException(400, "nothing to compact")
    try:
        adapter = build_adapter(body.provider, model=body.model or None)
    except AuthMissing as e:
        raise HTTPException(400, str(e))
    adapter.system_prompt = COMPACT_SYSTEM
    try:
        await adapter.init()
        reply = await adapter.send(compact_prompt(kept, body.previous_summary))
    except Exception as e:
        raise HTTPException(502, f"could not compact the chat: {_err_detail(e)}")
    finally:
        await adapter.close()
    summary = (reply.text or '').strip()
    if not summary:
        raise HTTPException(502, "the model returned an empty summary")
    return {"summary": summary[:12_000], "turns": len(kept)}


@app.post("/chat")
async def chat_once(body: ChatOnce):
    """One-shot, stateless: no conversation context is retained."""
    if body.mode is ExecutionMode.AUTO and (body.provider != 'local' or
                                            not is_loopback_endpoint(_local_base_url())):
        raise HTTPException(403, 'Auto requires a permitted loopback model; select an explicit mode for a cloud model')
    adapter = _build(body.provider, body.anonymous, body.model)
    _check_auto_session(body.mode, adapter)
    try:
        await adapter.init()
        reply = await adapter.send(body.prompt, _images(body.images))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"chat failed: {_err_detail(e)}")
    finally:
        await adapter.close()
    return _reply_dict(reply)


@app.post("/sessions", status_code=201)
async def create_session(body: SessionCreate):
    """Open a persistent, multi-turn session; returns a session_id."""
    adapter = _build(body.provider, body.anonymous, body.model, body.thread_id)
    try:
        await adapter.init()
    except Exception as e:
        await adapter.close()
        raise HTTPException(502, f"init failed: {_err_detail(e)}")
    sid = uuid.uuid4().hex
    SESSIONS[sid] = (adapter, asyncio.Lock())
    return {"session_id": sid, "provider": body.provider,
            "thread_id": getattr(adapter, "thread_id", None)}


def _check_auto_session(mode: ExecutionMode, adapter) -> None:
    if mode is not ExecutionMode.AUTO:
        return
    writer = getattr(adapter, 'adapter', adapter)
    base_url = getattr(getattr(writer, '_client', None), 'base_url', '')
    if (getattr(adapter, 'provider', getattr(adapter, 'name', None)) != 'local' or
            not is_loopback_endpoint(str(base_url))):
        raise HTTPException(403, 'Auto requires a permitted loopback model; select an explicit mode for a cloud model')
    # Brain enrichment may use a separate cloud summarizer even with a local chat adapter.
    if hasattr(adapter, 'auto_summary'):
        adapter.auto_summary = False


@app.post("/sessions/{sid}/messages")
async def send_message(sid: str, body: Message):
    adapter, lock = _get(sid)
    _check_auto_session(body.mode, adapter)
    async with lock:
        _prepare_turn(adapter, body)
        try:
            reply = await adapter.send(body.prompt, _images(body.images))
        except Exception as e:
            raise HTTPException(502, f"send failed: {_err_detail(e)}")
    return _reply_dict(reply)


@app.post("/sessions/{sid}/messages/stream")
async def send_message_stream(sid: str, body: Message):
    adapter, lock = _get(sid)
    _check_auto_session(body.mode, adapter)

    async def event_generator():
        async with lock:
            _prepare_turn(adapter, body)
            try:
                async for token in adapter.send_stream(body.prompt, _images(body.images)):
                    if isinstance(token, dict):
                        yield f"data: {json.dumps(token)}\n\n"
                    else:
                        yield f"data: {json.dumps({'text': token})}\n\n"
            except Exception as e:
                yield f"data: {json.dumps({'error': _err_detail(e)})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


class ApprovalDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    call_id: str = Field(min_length=1, max_length=200)
    approved: bool


@app.post("/agent/runs/{run_id}/approvals")
async def agent_approval(run_id: str, body: ApprovalDecision):
    """The user's answer to an approval.required event: runs or declines that one app change."""
    from agents.runner import resolve_approval
    if not resolve_approval(run_id, body.call_id, body.approved):
        raise HTTPException(404, "Nothing is waiting for this approval (it may have timed out).")
    return {"ok": True}


@app.post("/sessions/{sid}/agent/stream")
async def agent_stream(sid: str, body: AgentTurnRequest, request: Request):
    """Stream progress without exposing tool policy or credentials to the renderer."""
    adapter, lock = _get(sid)

    async def events():
        queue: asyncio.Queue = asyncio.Queue()
        cancelled = asyncio.Event()
        run_id = None
        phase = None

        async def work():
            async with lock:
                def emit(event: dict) -> None:
                    nonlocal run_id, phase
                    validated = AgentEventAdapter.validate_python(event)
                    run_id = event.get('run_id') or run_id
                    if event['type'] in ('tool.started', 'tool.progress', 'plan.ready'):
                        phase = event.get('tool') or event.get('phase') or 'planning'
                    queue.put_nowait(validated.model_dump(exclude_none=True))

                try:
                    _set_reasoning(adapter, body.reasoning)
                    provider = adapter.provider if hasattr(adapter, 'provider') else adapter.name
                    model = getattr(adapter.adapter if hasattr(adapter, 'adapter') else adapter,
                                    'model', None)
                    await run_selected(body, adapter, provider, model, emit, cancelled)
                except asyncio.CancelledError:
                    cancelled.set()
                    emit({'type': 'run.cancelled'})
                except Exception as e:
                    if isinstance(e, ValueError) and str(e) == 'selected model does not support native tool calls':
                        code, reason = 'unsupported_model', 'This model cannot choose tools. Choose a supported model, or use Search or Research.'
                    elif isinstance(e, websearch.SearchUnavailable):
                        code, reason = 'key_unavailable', (
                            "Web search isn't set up. In Profile \u2192 Advanced, turn on free web search "
                            'or add a Tavily key.' if 'Tavily' in str(e) else f'Web search is unavailable: {e}.')
                    elif isinstance(e, (TimeoutError, asyncio.TimeoutError)):
                        code, reason = 'timeout', 'The agent run timed out. Try again.'
                    elif isinstance(e, (ToolDenied, ToolNotFound)):
                        code, reason = 'invalid_call', 'The tool call was denied or unavailable.'
                    elif isinstance(e, ValueError) and 'budget' in str(e):
                        code, reason = 'budget', 'The agent reached its tool limit.'
                    elif _is_provider_error(e):
                        code, reason = 'provider_unavailable', _err_detail(e)[:500]
                    else:
                        code, reason = 'internal', ('The agent could not complete this run '
                                                    f'({type(e).__name__}). Try again or change models.')
                    # Keep the cause: the reason shown in chat is deliberately short.
                    logging.getLogger(__name__).warning('agent run failed: code=%s run_id=%s phase=%s',
                                                        code, run_id or 'unknown', phase or 'start',
                                                        exc_info=e)
                    emit({'type': 'run.failed', 'run_id': run_id, 'code': code,
                          'phase': phase, 'reason': reason})
                finally:
                    queue.put_nowait(None)

        worker = asyncio.create_task(work())
        try:
            while True:
                if await request.is_disconnected():
                    cancelled.set()
                    worker.cancel()
                    break
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=0.1)
                except asyncio.TimeoutError:
                    continue
                if event is None:
                    break
                yield f"data: {json.dumps(event)}\n\n"
        finally:
            cancelled.set()
            if not worker.done():
                worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)

    return StreamingResponse(events(), media_type='text/event-stream')


@app.post("/sessions/{sid}/new_chat")
async def reset_session(sid: str):
    adapter, lock = _get(sid)
    async with lock:
        await adapter.new_chat()
    return {"ok": True}


@app.delete("/sessions/{sid}")
async def close_session(sid: str):
    adapter, _ = _get(sid)
    await adapter.close()
    del SESSIONS[sid]
    return {"ok": True}


# Document endpoints are async on purpose: they share the brain's SQLite connection with
# chat, so they must run on the event-loop thread rather than in FastAPI's thread pool.
@app.post("/documents", status_code=201)
async def ingest_document(body: DocumentCreate):
    try:
        source_id = Documents(get_store().con).ingest_document(body.name, body.text)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    EMBED_WAKE.set()  # embed the new chunks now rather than at the next idle check
    return {"source_id": source_id}


@app.get("/documents")
async def list_documents():
    return Documents(get_store().con).list_documents()


@app.get("/documents/search")
async def search_documents(q: str = Query(min_length=1, max_length=512),
                           limit: int = Query(6, ge=1, le=20)):
    return Documents(get_store().con).search_documents(q, limit)


@app.delete("/documents/{source_id}", status_code=204)
async def delete_document(source_id: str):
    Documents(get_store().con).delete_document(source_id)
    return Response(status_code=204)


@app.get("/memory/status")
async def memory_status():
    """Embedding model state and how much stored text still awaits vectors."""
    status = embedder_status()
    if BRAIN_ENABLED:
        con = get_store().con
        status["pending_document_chunks"] = con.execute(
            "SELECT count(*) FROM document_chunks WHERE id NOT IN (SELECT rowid FROM vec_doc_chunks)"
        ).fetchone()[0]
        status["pending_chunks"] = con.execute(
            "SELECT count(*) FROM chunks WHERE id NOT IN (SELECT rowid FROM vec_chunks)"
        ).fetchone()[0]
    return status


@app.get("/memory/search")
async def memory_search(q: str, k: int = BRAIN_TOPK):
    """Plain semantic search across ALL stored threads."""
    if not BRAIN_ENABLED:
        raise HTTPException(400, "brain is disabled (set BRAIN_ENABLED=1)")
    store, model = get_store(), get_embedder()
    if model is None:  # still loading: keyword matches only
        return [{"text": t, "thread_id": tid, "distance": None}
                for _, t, tid in store.keyword_search(q, k)]
    hits = store.search(model.embed_one(q), k=k)
    return [{"text": t, "thread_id": tid, "distance": d} for t, tid, d in hits]


@app.post("/memory/search")
async def memory_search_graph(body: MemorySearch):
    """Graph-aware retrieval: vector hits + 1-hop facts for entities named in
    the query AND surfaced in the recalled chunks."""
    if not BRAIN_ENABLED:
        raise HTTPException(400, "brain is disabled (set BRAIN_ENABLED=1)")
    store, model = get_store(), get_embedder()
    hits = (store.search(model.embed_one(body.q), k=body.k) if model is not None else
            [(t, tid, None) for _, t, tid in store.keyword_search(body.q, body.k)])
    out = {"hits": [{"text": t, "thread_id": tid, "distance": d}
                    for t, tid, d in hits]}
    if body.graph:
        names = store.entity_names_in(body.q)
        for t, _, _ in hits:
            names.extend(store.entity_names_in(t))
        names = list(dict.fromkeys(names))
        triples = store.neighbors(names)
        out["entities"] = names
        out["facts"] = [{"src": s, "relation": r, "dst": d}
                        for s, r, d in triples]
    return out


@app.get("/threads/{tid}/summary")
async def thread_summary(tid: str):
    if not BRAIN_ENABLED:
        raise HTTPException(400, "brain is disabled (set BRAIN_ENABLED=1)")
    return {"thread_id": tid, "rolling_summary": get_store().get_summary(tid)}


@app.get("/threads/{tid}/graph")
async def thread_graph(tid: str):
    if not BRAIN_ENABLED:
        raise HTTPException(400, "brain is disabled (set BRAIN_ENABLED=1)")
    return get_store().graph(tid)


@app.delete("/threads/{tid}", status_code=204)
async def delete_thread(tid: str = Path(pattern=r'^[0-9a-f]{32}$')):
    """Deleting a chat also deletes what memory learned from it."""
    if BRAIN_ENABLED:
        get_store().delete_thread(tid)
    return Response(status_code=204)


@app.get("/chats")
async def get_chats_endpoint():
    return chat_store.get_chats()


@app.post("/chats")
async def save_chats_endpoint(body: list[dict]):
    chat_store.save_chats(body)
    return {"ok": True}
