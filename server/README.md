# Atlas server

A FastAPI backend that puts one interface over multiple LLM providers —
OpenAI, Anthropic, Gemini, OpenRouter, and any local OpenAI-compatible model
(e.g. Ollama) — each behind a common adapter, plus **the brain**: a persistent
memory core (SQLite + vectors) that stores every turn, recalls relevant
context via semantic search, keeps a rolling summary, and builds an
entity/relation graph, injecting that memory into each prompt automatically.

## Providers

| Provider | Auth | Model select | Notes |
|---|---|---|---|
| **OpenAI** | `OPENAI_API_KEY` | ✅ | official `openai` SDK |
| **Anthropic** | `ANTHROPIC_API_KEY` | ✅ | official `anthropic` SDK |
| **Gemini** | `GEMINI_API_KEY` | ✅ | official `google-genai` SDK |
| **OpenRouter** | `OPENROUTER_API_KEY` | ✅ (any OpenRouter slug) | OpenAI-compatible, routed through OpenRouter |
| **Local** | none by default | ✅ (whatever you've pulled) | any OpenAI-compatible local server; defaults to Ollama at `http://localhost:11434/v1` |

## Setup (Windows PowerShell)

```powershell
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

> The project uses the `.venv` interpreter. If you install a package, use
> `.venv\Scripts\python -m pip install ...` — installing with a different
> `python` on your PATH (a common trap) puts it in the wrong place.

## Configure `.env`

Copy `.env.example` to `.env` and paste whichever provider keys you have. All
are optional — a provider is simply unavailable if its key is missing.

```dotenv
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
GEMINI_API_KEY=
OPENROUTER_API_KEY=
LOCAL_LLM_BASE_URL=http://localhost:11434/v1
LOCAL_LLM_MODEL=llama3.2
```

**Never commit `.env`.** Keys saved later from the desktop app's Profile ->
Advanced settings are written to `credentials.db` instead and take
precedence over `.env` without needing a restart.

## Web search backend

Search and Research use Tavily by default (`TAVILY_API_KEY`). For keyless search,
use **Profile → Advanced → Web search → Set up free search** in the app, or call
`POST /settings/search/free-search/install`. This runs headless:

1. It installs the pinned [free-search-mcp](https://github.com/sweetcornna/free-search-mcp) **0.13.1** with
   `uv tool install`. If `uv` is missing, it is first installed from its official installer without editing
   shell profiles.
2. It runs one test search, which also absorbs the tool's first-launch cold start.
3. It saves `free-search-mcp` as the provider only if that search succeeds.

`PUT /settings/search/provider` switches back to Tavily, and `ATLAS_WEB_SEARCH_PROVIDER` overrides the saved choice.

The backend finds `search-mcp` in `~/.local/bin`, Homebrew and `/usr/local/bin`, so it works from a Finder-launched
app. It launches only the installed `search-mcp --transport stdio`, calls only its JSON `search` tool, disables its
download tool, uses strict SafeSearch, and never installs anything at search time. A missing executable returns 503
rather than silently falling back to Tavily. Keyless does not mean offline: queries still go to external search engines.

## Run the HTTP API

Set a random `ATLAS_API_TOKEN` (at least 32 ASCII characters) in the server
process environment. The development Electron process must receive the same
token. Packaged builds generate a new one at each launch. Without an explicit
shared token the standalone server generates an unreachable per-process token
and rejects clients; no anonymous fallback is available.

```powershell
$env:ATLAS_API_TOKEN = python -c "import secrets; print(secrets.token_hex(32))"
uvicorn api:app --reload
```

Every route, including `/docs` and `/openapi.json`, requires `Authorization: Bearer <token>`. The token is fixed at process startup; changing the environment requires restarting both development processes. Packaged Electron generates a per-launch token. CORS permits only the desktop's file origin (`null`) and local Vite on port 5173; localhost access alone is not authorization.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/providers` | list providers + capabilities + suggested models |
| `GET` | `/settings/providers` | per-provider configured status + local LLM settings |
| `PUT` | `/settings/providers/{provider}` | save an API key, or local LLM `base_url`/`model` |
| `POST` | `/settings/providers/{provider}/test` | send a real one-token prompt to verify the connection |
| `POST` | `/chat` | one-shot, stateless (no context kept) |
| `POST` | `/sessions` | open a stateful, multi-turn session → `session_id` |
| `POST` | `/sessions/{id}/messages` | send a prompt in that session |
| `POST` | `/sessions/{id}/new_chat` | reset the conversation |
| `DELETE` | `/sessions/{id}` | close + drop the session |
| `GET` | `/memory/search?q=&k=` | plain semantic search across all stored memory |
| `POST` | `/memory/search` | graph-aware search: vector hits + 1-hop entity facts |
| `POST` / `GET` | `/documents` | index an explicitly selected UTF-8 .txt/.md file (≤1 MiB), or list indexed sources |
| `GET` | `/documents/search?q=` | local text match with source ID/name, chunk ID, and score |
| `DELETE` | `/documents/{source_id}` | remove index entries only; never deletes the original file |
| `GET` | `/threads/{id}/summary` | a thread's rolling summary |
| `GET` | `/threads/{id}/graph` | a thread's entity/relation graph |

Documents must be chosen explicitly (no URL or folder ingestion). Uploading the same name and content again returns the same source ID; changed content creates a separate source. Search is local text matching with chunk provenance; documents do not enter chat replies yet and require no embedding model download.

```bash
# stateless
curl -X POST localhost:8000/chat \
  -H "Authorization: Bearer $ATLAS_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"provider":"openai","prompt":"hello"}'

# stateful
SID=$(curl -s -X POST localhost:8000/sessions \
  -H "Authorization: Bearer $ATLAS_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"provider":"openai"}' | jq -r .session_id)
curl -X POST localhost:8000/sessions/$SID/messages \
  -H "Authorization: Bearer $ATLAS_API_TOKEN" \
  -H 'Content-Type: application/json' -d '{"prompt":"and now?"}'
```

## The brain (persistent memory)

On by default (`BRAIN_ENABLED=1`). Every turn is stored in `brain.db` (SQLite +
`sqlite-vec`), embedded with a local `fastembed` model, recalled by semantic
search, summarized into a rolling summary, and mined into an entity/relation
graph — all injected into the next prompt automatically. First run downloads the
embedding model (~50 MB) once, then works offline.

- **RAG-only mode:** set `BRAIN_AUTO_SUMMARY=0` to skip the LLM summary/graph
  step (no extra provider quota) while keeping vector recall.
- **Off:** `BRAIN_ENABLED=0` reverts to plain adapters.
- **Summarizer provider:** empty by default = the chat's own cloud provider; local
  chats stay RAG-only. Set `BRAIN_SUMMARIZER=<provider>` to force one (needs that
  provider's key; degrades to RAG-only if it isn't configured).
- All `BRAIN_*` knobs are documented in `.env.example`.
- **Recall across chats:** a new chat's first question already searches earlier chats.
  Short follow-ups ("and the budget?") are also searched together with the chat's previous
  question. Newer statements win near-ties, so a changed date or preference outranks the old one.
- **Memory citations:** recalled passages reach the model as `[M1]`, `[M2]`... with their date,
  chat and speaker. Answers cite them like `[D#]`/`[S#]`; IDs that were never issued are removed,
  and `[M#]` IDs are stripped before a reply is stored, so later turns never recall stale IDs.
  The stream's final `memory` event lists `cited` and `invalid_citations`.

## Model fallback

`ATLAS_FALLBACK=1` (default) wraps cloud chats in `adapters/fallback.py`. When the selected
model is rate-limited, overloaded, times out, is retired, or returns nothing, the turn goes to
the provider's next suggested model (e.g. Opus → Sonnet). Bad requests are never retried
elsewhere. A streamed reply only switches before any text is shown, and the reply says which
model answered. Other providers join only when listed in `ATLAS_FALLBACK_PROVIDERS`, because they
would see the conversation; local chats never fall back to a cloud provider.

## Evals

Offline, no keys or network (seconds):

```bash
python -m evals.run --check          # all suites; fails if below evals/baseline.json
python -m evals.retrieval_eval       # memory + document retrieval tables, misses listed
python -m evals.retrieval_eval --ablate followup,new_chat_gate   # compare with features off
```

- `memory_corpus.json` + `memory_queries.jsonl`: one user's chats, 30 labelled questions
  (cross-chat, follow-up, identifier, multi-fact, paraphrase, changed fact, unanswerable).
- `doc_corpus.json` + `doc_queries.jsonl`: indexed documents with evidence-phrase labels.
- Scores: recall@k, MRR, nDCG, precision, false-recall rate on unanswerable questions,
  freshness (newest statement first), citation precision/recall, abstention.

The offline embedder is lexical, so paraphrase questions score 0 by design; run
`--embedder model` to score the real embedding model. Live answers from a model:

```bash
python -m evals.answer_eval --provider anthropic --model claude-haiku-4-5
python -m evals.answer_eval --provider local --base-url http://localhost:11434/v1 --model qwen3:8b
```

A cloud provider receives the eval's invented corpus and spends quota. `tests/test_evals.py`
runs the offline gate with the unit tests.

Smoke-test it offline (no network/quota):

```powershell
.venv\Scripts\python test_brain.py     # expect BRAIN_OK
```

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the adapter contract, the factory,
and how the brain wraps any adapter.

## Adding a provider

Subclass `BaseAdapter` (`init` / `send` / `close`, plus optional `new_chat`),
then add one branch to `build_adapter` in `factory.py`. The API picks it up
automatically — it only knows the interface, never the provider.
