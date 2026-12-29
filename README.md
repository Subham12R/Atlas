# Atlas Desktop

Atlas is a local-first desktop AI workspace built with Electron, React, TypeScript, and a Python FastAPI backend.

Packaged builds include a PyInstaller-built backend, so users do not need to start a separate server process. Atlas supports local and cloud models, persistent memory, document retrieval, connected applications, and AI-assisted document creation.

## Tech Stack

| Layer | Technology |
|---|---|
| Desktop | Electron |
| Frontend | React, TypeScript, Vite |
| Styling | Tailwind CSS, shadcn/ui |
| Icons | RuneIcons, RuneIcons Brands |
| Animation | Motion, GSAP |
| State management | Zustand |
| Backend | Python, FastAPI |
| Persistence | SQLite, sqlite-vec |
| Retrieval | Vector search, BM25, entity graph |
| Documents | PDF.js, Mermaid, Electron PDF rendering |
| App connections | Composio, MCP |
| Local inference | Ollama, MLX-LM, OpenAI-compatible runtimes |
| Packaging | Electron Builder, PyInstaller |

## Features

- Multi-provider AI chat with streaming responses.
- Local-first Auto routing and configurable reasoning effort.
- Persistent conversation memory and hybrid retrieval.
- Document Library with PDF indexing and page-level citations.
- Document Studio with live PDF previews, editing, comments, and version history.
- Local model discovery, downloading, and deployment.
- Custom OpenAI-compatible cloud endpoints.
- Connected applications through Composio and MCP.
- Web search, research, planning, and bounded agent workflows.
- Local profiles with optional application locking.
- Light and dark themes, activity traces, and interactive citations.

## Recommended IDE Setup

- [Visual Studio Code](https://code.visualstudio.com/)
- [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint)
- [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode)

## Project Setup

### Prerequisites

- Node.js 22
- npm
- Python 3.12 recommended for release builds
- At least one configured model provider or compatible local inference runtime

For macOS release builds, use a Python installation that supports loadable SQLite extensions. Atlas requires this functionality for its vector-based memory store.

## Retrieval Engineering & Model Evaluation

Atlas includes a reproducible evaluation harness for measuring retrieval quality, model answerability, citation grounding, and agent reliability.

Rather than relying exclusively on vector similarity, Atlas combines semantic retrieval, BM25 keyword search, entity-graph retrieval, reciprocal rank fusion, relevance-aware reranking, and selective context pruning.

### Retrieval Architecture

The retrieval pipeline includes:

- Local embeddings using `BAAI/bge-small-en-v1.5`.
- SQLite and sqlite-vec for persistent vector storage.
- BM25 lexical retrieval.
- Entity and relation graph retrieval.
- Reciprocal rank fusion.
- Relevance-aware passage reranking.
- Selective pruning of weak retrieval candidates.
- Local answerability check that drops document passages unlikely to answer the question.
- Source-scoped citation validation.
- Claim-level grounding checks against the cited source text.
- Conversation-aware memory retrieval.

### Benchmark Results

Measured on a synthetic corpus of three documents, with 15 labelled answerable questions and a separate six-query holdout set containing four answerable questions.

| Metric | Baseline | Optimized | Improvement |
|---|---:|---:|---:|
| Document retrieval precision | 25.0% | 45.6% | +20.6 pp |
| Holdout retrieval precision | 25.0% | 64.6% | +39.6 pp |
| Document Recall@4 | 100% | 100% | Maintained |
| Holdout Recall@4 | 100% | 100% | Maintained |
| Document MRR | 0.911 | 0.911 | Maintained |
| Holdout MRR | 1.000 | 1.000 | Maintained |

The optimized retrieval pipeline improves mean document precision by 82.4% relative to the baseline and holdout precision by 158.4%, while retaining all labelled supporting passages within the first four results.

The improvement comes from reranking high-confidence keyword matches using the existing relevance score and removing substantially weaker passages when a full candidate list contains a clear leading result.

### Model Evaluation Matrix

Atlas evaluates model behavior independently of retrieval quality. Models are explicitly pinned, with provider fallback bypassed during evaluation.

The evaluation matrix contains 55 model and provider entries.

| Result | Count |
|---|---:|
| Passed all rubric checks | 19 |
| Completed with rubric misses | 6 |
| Incomplete runs | 20 |
| Unconfigured models or provider slots | 10 |
| Total | 55 |

Among the 25 completed evaluations, 76% passed all rubric checks.

The evaluation covers configured Anthropic, Gemini, OpenRouter, Ollama, and local model endpoints. Unconfigured OpenAI and custom provider entries remain explicitly recorded rather than being treated as model failures.

### Evaluation Dimensions

| Dimension | Purpose |
|---|---|
| Recall@4 | Measures whether relevant evidence appears among the first four passages |
| MRR | Measures how early the first relevant passage appears |
| Precision | Measures the proportion of retrieved passages carrying labelled evidence |
| Direct answer | Tests factual extraction from supplied documents |
| Paraphrase | Tests retrieval and answer generation when the query differs from source wording |
| Citation grounding | Checks whether answers cite supporting passages |
| Abstention | Tests whether a model declines unsupported questions |
| Output format | Checks compliance with requested answer formats |
| Availability | Separates provider errors, timeouts, and missing configuration |
| Latency | Records successful model-call durations |

### Local Model Results

The following Ollama models passed every tested rubric check:

- `mimo-v2.6:9b`
- `ornith-1.5:9b`

This demonstrates that the evaluated retrieval and answer-generation workflow can operate successfully with smaller locally hosted models, without requiring cloud inference.

These results are specific to the tested fixtures and configurations.

### Connected Application Reliability

A live read-only Gmail agent test successfully retrieved an inbox message and returned the expected `INBOX_OK` result.

The recorded execution trace contained:

1. Completed application tool discovery.
2. Completed Gmail retrieval.
3. Successful agent completion.
4. Zero citation warnings.

A separate browser test replayed the application action names into the desktop renderer and verified that both tool steps appeared in the expanded activity summary.

The document and model benchmarks use synthetic documents rather than private inbox data.

### Known Evaluation Limitations

Retrieving relevant passages does not guarantee that a question is answerable.

All five unsupported retrieval queries across the main and holdout fixtures still returned passages. Atlas therefore measures abstention separately from retrieval coverage.

Some evaluated models correctly returned `UNKNOWN` but also appended citations or additional explanations, resulting in rubric misses.

The current evaluation is limited to:

- A small synthetic document corpus.
- Single-run model checks.
- A limited number of answer-generation fixtures.
- Structural citation validation rather than comprehensive factual entailment.
- Provider availability at evaluation time.

Results should not be interpreted as general model rankings, production accuracy guarantees, or comprehensive hallucination measurements.

### Reproducing the Evaluations

Run the following commands from the `server/` directory using the project virtual environment.

**Offline regression suite**

```bash
.venv/bin/python -m evals.run --check
```

**Document retrieval**

```bash
.venv/bin/python -m evals.retrieval_eval \
  --suite documents \
  --embedder model
```

**Holdout retrieval**

```bash
.venv/bin/python -m evals.retrieval_eval \
  --suite holdout \
  --embedder model
```

**Model evaluation matrix**

```bash
.venv/bin/python -m evals.model_matrix \
  --output /tmp/atlas-model-results.json
```

The model matrix requires a running Atlas backend and configured providers. Cloud model requests may consume provider credits.

**Regression tests**

```bash
.venv/bin/python -m unittest \
  tests.test_evals \
  tests.test_model_matrix \
  tests.test_retrieval
```

### Evaluation Artifacts

- [Retrieval and model evaluation report](../../docs/rag-evaluation.md)
- [Raw model evaluation results](../../docs/rag-model-results.json)
- [Evaluation implementation](../../server/evals/)
- [Retrieval implementation](../../server/brain/)
- [Backend regression tests](../../server/tests/)

The raw model results include generated answers, supporting citation IDs, individual rubric checks, successful-call latency, and provider failure states, making the evaluation inspectable and reproducible.

### Install

From `apps/desktop`:

```bash
npm ci
```

### Backend setup

From the repository root:

```bash
cd server

python3 -m venv .venv
source .venv/bin/activate

python -m pip install -r requirements.txt
cp .env.example .env
```

For Windows PowerShell:

```powershell
cd server

py -3 -m venv .venv
.\.venv\Scripts\Activate.ps1

python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

Configure provider credentials and optional backend settings in `.env`. Never commit credentials or environment files.

Provider credentials can also be configured from the desktop application.

### Development

The backend and Electron development processes must share the same strong `ATLAS_API_TOKEN`, containing at least 32 ASCII characters.

Generate a token:

```bash
python -c "import secrets; print(secrets.token_hex(32))"
```

Set the generated value in both terminal environments.

Start the backend from `server/`:

```bash
uvicorn api:app --reload
```

Start the desktop application from `apps/desktop/`:

```bash
npm run dev
```

The development renderer connects to the FastAPI server on `127.0.0.1:8000` by default.

Packaged builds generate a fresh per-launch token and start their embedded backend on an available loopback port. The renderer receives the token through preload IPC and sends it only as an Authorization header to the local API.

No manual server configuration is required for packaged builds.

## Model Providers

Atlas supports multiple model providers through a shared backend adapter architecture.

| Provider | Connection |
|---|---|
| OpenAI | API key |
| Anthropic | API key |
| Google Gemini | API key |
| OpenRouter | API key |
| Custom cloud endpoint | Base URL, model, optional API key |
| Ollama | Local OpenAI-compatible endpoint |
| LM Studio | Local OpenAI-compatible endpoint |
| MLX-LM | Managed local inference on Apple Silicon |
| Other compatible runtimes | OpenAI-compatible API |

The custom provider supports compatible hosted APIs such as Together, Groq, DeepSeek, Fireworks, and Mistral.

Model capabilities, reasoning levels, vision, and tool support vary by provider and model.

### Auto routing

Auto selects an eligible model according to the current task, configured providers, and user preferences.

- Local models are preferred.
- Cloud routing requires user opt-in.
- Explicit model selection determines the requested model.
- Reasoning effort can be adjusted from the composer.
- Automatic web search uses the bounded Search workflow.
- Eligible cloud requests may fall back to another model after transient failures.

Cross-provider fallback requires explicit configuration. Local requests do not automatically fall back to cloud inference.

## Local Model Management

The Models page provides an integrated interface for discovering and running local models.

- Browse a curated model catalog.
- Discover models from Hugging Face.
- Import models using repository identifiers or supported URLs.
- Inspect quantizations, estimated memory requirements, and download sizes.
- View available system memory and storage.
- Download and launch supported models.
- Manage installed and running models.
- Monitor download progress while navigating the application.

### Ollama

Ollama must be installed separately.

Atlas can interact with the local runtime, download supported models, and start or stop the runtime where supported.

[Install Ollama](https://ollama.com/download)

### MLX-LM

MLX deployment is available on Apple Silicon.

Atlas can provision a dedicated MLX-LM environment, download compatible model weights, and launch an OpenAI-compatible inference server.

A compatible Python installation is required to provision the runtime.

## Memory & Retrieval

Atlas includes an optional persistent memory engine called Brain.

Brain combines:

- Semantic vector retrieval.
- BM25 keyword search.
- Entity and relation graph retrieval.
- Rolling conversation summaries.
- Relevance and freshness scoring.
- Hybrid ranking with reciprocal rank fusion.

Memory can be retrieved across conversations while preserving source provenance.

Memory citations use `[M#]` identifiers. Document citations use `[D#]` identifiers.

Atlas checks citations in two steps:

1. **Citation validation** removes any reference that was not issued for the current response.
2. **Claim grounding** compares each cited sentence with the text of its source and labels it supported, partial, or unsupported. Numbers and identifiers must match exactly.

Grounding uses word overlap, not full factual entailment, so it can miss a reversed meaning such as a dropped "not". It covers cited sentences only, and it reports unsupported claims rather than blocking them.

Deleting a conversation removes its associated memory records.

## Document Library

The Document Library indexes explicitly selected files into the local retrieval store.

Supported formats:

| Format | Support |
|---|---|
| PDF | Selectable text with page references |
| Markdown | Text indexing |
| Plain text | Text indexing |
| Scanned PDF | Not supported; requires OCR |
| Office documents | Not supported |

PDF files can be up to 25 MiB. The extracted text indexed by the backend is limited to 1 MiB per document. Markdown and plain-text indexing is limited to 1 MiB per file.

Document extraction runs locally. When a cloud model is selected, relevant retrieved passages may be included in the model request.

Removing an indexed document does not delete the original file.

### Chat attachments

The composer supports up to five text, code, or text-layer PDF attachments per message, subject to:

- 5 MiB of extracted text per attachment.
- 10 MiB of total attachment text per message.
- A 25 MiB input limit for PDF extraction.

Attachments are scoped to the current request and are separate from persistent document indexing.

Attachment citations use `[A#]` identifiers.

## Document Studio

Document Studio provides an integrated workspace for AI-assisted document creation and editing.

Users can:

- Generate documents from natural-language instructions.
- Edit generated content manually.
- Preview documents as rendered PDFs.
- Select text and request targeted revisions.
- Add comments and apply them individually or together.
- Insert images, diagrams, and Mermaid flowcharts.
- Review and restore previous versions.
- Export finished documents as PDFs.

PDFs are rendered using Electron's PDF generation APIs and displayed using PDF.js. Rendering uses a dedicated isolated session.

Document export requires an explicit user-selected destination. The model does not receive unrestricted filesystem access.

## Agent Modes

### Search

Search performs one bounded web query using either:

- Tavily, with a configured API key.
- [free-search-mcp](https://github.com/sweetcornna/free-search-mcp), an optional keyless search provider.

Free search can be configured from the application's search settings.

Keyless search does not mean offline search. Queries are still sent to external search engines.

### Research

Research performs a bounded multi-step workflow:

- Plans up to three search queries.
- Retains up to 12 unique results.
- Fetches no more than three public pages.
- Synthesizes an answer with source citations.
- Enforces a 90-second run deadline.

Web source citations use `[S#]` identifiers.

Stopping an agent run cancels the active request and prevents subsequent steps.

### Safe Tools

Safe Tools enables bounded, read-only tool access for models advertising compatible tool support.

Available tools depend on the selected model, connected applications, and current conversation context.

Arbitrary shell execution, unrestricted filesystem access, SQL execution, and general-purpose code execution are not available.

### Plan

Plan mode generates a structured task outline that can be reviewed, revised, approved, or dismissed.

A plan does not independently grant additional tool permissions.

### Document Drafts

Document drafts support structured writing workflows such as research briefs, comparisons, decision memos, and README files.

Users must review the generated content and confirm its destination before saving or replacing a file.

## Connected Applications

Atlas integrates connected applications through Composio and MCP-based tool routing.

Supported integrations include:

- Gmail
- Google Calendar
- Google Drive
- Slack
- Notion
- GitHub

A valid Composio API key and an authorized account connection are required.

Application connections are managed through the desktop settings interface. Authorization uses a hosted connection flow.

Agent runs can discover and call supported read-only tools for connected applications. Tool activity is visible through conversation traces.

This integration does not provide unrestricted MCP server configuration or arbitrary application write access.

## Local Profiles

Atlas does not require an Atlas-managed cloud account.

First-time onboarding requires only a name and an optional profile photo.

An application password can be configured later through the app-lock settings. Passwords are hashed using bcrypt and stored locally.

The application lock is separate from provider authentication and connected application authorization.

## Development Commands

Run these commands from `apps/desktop/`.

```bash
npm run dev             # Start development
npm run lint            # Run ESLint
npm run format          # Format source files
npm run typecheck       # TypeScript checks
npm test -- --run       # Desktop tests
npm run build           # Build desktop application
npm run build:server    # Build embedded Python backend
npm run icons           # Generate RuneIcons assets
npm run build:unpack    # Build unpacked application
```

Run backend tests from `server/`:

```bash
python -m unittest discover -s tests -v
```

### Retrieval evaluation

From `server/`:

```bash
python -m evals.run --check

python -m evals.retrieval_eval \
  --suite documents --embedder model

python -m evals.retrieval_eval \
  --suite holdout --embedder model
```

See the [retrieval evaluation report](../../docs/rag-evaluation.md) for benchmark methodology, model results, and limitations.

## Building Atlas

Install server build dependencies before packaging.

### macOS / Linux

From `apps/desktop/`:

```bash
python3 -m venv ../../server/.venv
source ../../server/.venv/bin/activate

python -m pip install \
  -r ../../server/requirements.txt
```

### Windows PowerShell

```powershell
py -3 -m venv ..\..\server\.venv
..\..\server\.venv\Scripts\Activate.ps1

python -m pip install -r ..\..\server\requirements.txt
```

### Package for the current host

```bash
npm run build:mac       # Apple Silicon
npm run build:win       # Windows
npm run build:linux     # Linux
```

The build process stages the PyInstaller-built backend in `.server-build/` and includes it in the Electron package.

Generated application bundles and installers are placed in `dist/`.

The Windows and Linux build targets are provided for development and packaging. The official public release workflow currently targets Apple Silicon Macs.

## Public macOS Releases

Official releases are available from:

[github.com/Subham12R/Atlas/releases](https://github.com/Subham12R/Atlas/releases)

### Automated release pipeline

A version-matching `v*` Git tag triggers the macOS ARM64 GitHub Actions workflow.

The workflow performs:

1. Release tag and package version validation.
2. Offline backend tests.
3. Desktop tests and TypeScript checks.
4. Apple Silicon application and backend packaging.
5. Application signature verification.
6. DMG integrity verification.
7. SHA-256 checksum generation and verification.
8. Embedded-server smoke tests.
9. GitHub Release publication.

The automated workflow publishes only after its required checks pass. Manually created releases are not necessarily subject to these gates.

### Creating a release

Ensure `package.json` and `package-lock.json` contain the intended application version.

```bash
git add .
git commit -m "release: prepare next Atlas version"
git push origin main

git tag -a v2.0.1 -m "Atlas v2.0.1"
git push origin v2.0.1
```

Use an unused version tag matching the committed package version when publishing subsequent releases.

### Release artifacts

Depending on the packaging configuration, the output directory may contain:

| Artifact | Description |
|---|---|
| `.dmg` | macOS installer |
| `.zip` | Compressed application bundle |
| `.sha256` | Download integrity checksum |
| `.blockmap` | Differential update metadata |
| `latest-mac.yml` | Release update metadata |

The presence of update metadata does not establish that automatic installation is enabled.

### Installation on macOS

Atlas is ad-hoc signed and is not Developer ID signed or notarized.

1. Download the Apple Silicon DMG from GitHub Releases.
2. Verify the SHA-256 checksum if provided.
3. Open the DMG and drag Atlas into Applications.
4. Launch Atlas from Applications.
5. If macOS blocks the application, click **Done**.
6. Open **System Settings → Privacy & Security → Open Anyway**.
7. Authenticate and confirm opening Atlas.

For macOS 14 and earlier, Finder's Control-click → Open flow may also be available.

Only bypass Gatekeeper for builds obtained from the official repository.

See [RELEASE.md](RELEASE.md) for release notes.

## Privacy & Security

Atlas follows a local-first architecture, but not all functionality runs exclusively offline.

- The embedded backend listens on a loopback interface.
- Desktop-to-backend communication uses a per-process bearer token.
- Conversation history and memory are stored locally.
- API credentials are managed by the backend.
- Document extraction and indexing take place locally.
- Cloud providers receive the context required for selected inference requests.
- Web search queries are sent to external search services.
- Connected application workflows communicate with authorized external services.
- Local model downloads require network access.
- Voice transcription may use a configured cloud provider.

Atlas does not currently provide managed cloud inference, subscription billing, or hosted multi-user accounts.

## Documentation

- [Project README](../../README.md)
- [Backend README](../../server/README.md)
- [Backend architecture](../../server/ARCHITECTURE.md)
- [Retrieval evaluation](../../docs/rag-evaluation.md)
- [Atlas user manual](../../docs/Atlas-User-Manual.pdf)
- [Release notes](RELEASE.md)

## License

Atlas is distributed under the [MIT License](../../LICENSE).

---

Built by [Subham Karmakar](https://subham12r.dev).

[GitHub](https://github.com/Subham12R/Atlas) · [Releases](https://github.com/Subham12R/Atlas/releases)