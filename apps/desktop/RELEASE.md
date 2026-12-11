# Atlas 2.1.0

**Atlas can now act in your apps, listen with on-device dictation, and keep long chats going.**

## Connected apps that can act, with your permission

- Atlas reads your connected apps (Gmail, GitHub, Calendar, Notion and more) whenever a question needs them, with no special mode.
- It can now also make changes: send an email, create an issue, schedule a meeting.
- **Permission mode:** *Ask before changes* (default) shows exactly what will be sent, with Allow / Decline. *Don't ask* runs changes straight away and lists each one under the reply.
- Each app loads in its own session, so one app can no longer take the others down. This fixes "Gmail tool unavailable" when GitHub was also connected.
- A cleaner Connections page, with app cards in a grid.

## Context compaction

- When a chat outgrows the model's history, older messages are summarized into a short brief instead of being dropped. The brief keeps goals, decisions, exact names and numbers, preferences and open items.
- A **Compact** button in the context meter does this on demand.
- The context meter measures the model that actually answered, uses your local model's context length, and counts tools and files.

## Models

- **Default model and favourites** in the model menu.
- **Model folders:** see the default folders Atlas scans, add your own, and import GGUF files into Ollama in one click.
- Ollama quantization tags it cannot pull directly (such as `Q4`) are downloaded and imported file by file.
- When the local model server is off, Atlas offers **Load model** or **Use cloud this time** instead of an error.
- Auto with cloud allowed now sends heavier work (search, research, files, tools, long prompts) to the cloud model and keeps quick chat local.
- A redesigned **Customise model** dialog.

## Replies

- A ChatGPT-style action row: copy, rate, read aloud, share, retry, and **View agent details**. Agent details show the model, mode, reasoning, route, context use, memory, sources, steps and grounding.
- Citations are normalized (`[S1-S3]`, `[^S1]`, `[A1:p2]` and similar).
- More precise system prompts: conversational for everyday questions, rigorous when facts matter.
- Agent runs that use up their tool budget now answer from what they gathered instead of failing.

## Voice

- On a Mac, dictation defaults to Apple's on-device speech recognition.
- On Windows, Whisper is the default and can be downloaded from Settings. Whisper is also available on a Mac.
- Groq Whisper remains optional.

## Settings

- New **Shortcuts** and **Help** pages; ⌘, opens Settings, ⌘. stops a reply and ⌘/ focuses the message box.
- The app lock has been removed.

---

# Atlas 2.0.1

**A more capable, connected, and personal AI workspace.**

Atlas 2 introduces an integrated Document Studio, a local model marketplace, connected applications, an upgraded retrieval and memory engine, and a refreshed desktop experience. Atlas remains local-first, with the freedom to choose where your models run and which services you connect.

This release also includes the changes developed for Atlas 2.0.0.

## Document Studio

**Go from a conversation to a finished document.** Ask Atlas to write a document and open it in a dedicated workspace with a rendered PDF preview.

- Create documents using natural-language instructions.
- Edit documents manually or ask Atlas to revise specific sections.
- Select text directly inside a PDF to ask questions, request changes, or leave comments.
- Apply individual comments or revise the entire document at once.
- Insert images, diagrams, and Mermaid flowcharts.
- Review document versions and restore earlier revisions.
- Export finished documents as PDF files.
- Preview documents through an isolated Electron rendering session.

## Document Library & RAG

**Your documents become searchable knowledge.** Atlas can now index text-layer PDFs, Markdown, and plain-text documents into its local knowledge store.

- Attach up to five text, code, or PDF files to a message.
- Extract PDF text locally, preserving page numbers.
- Search indexed documents independently of chat.
- Retrieve relevant passages automatically in Brain-enabled conversations.
- Open document citations with their original filenames and page references.
- Improved text decoding, including UTF-16 and Windows-1252.
- Remove indexed documents without deleting the original files.

The retrieval engine combines semantic vector search, BM25 keyword matching, and entity-graph retrieval using reciprocal rank fusion.

Scanned PDFs requiring OCR and Microsoft Office documents are not supported yet.

## A smarter memory engine

**Atlas remembers more relevant information, with less unnecessary context.**

- Improved cross-conversation semantic recall.
- Better handling of short follow-up questions.
- Newer information receives preference when older and newer memories have similar relevance.
- Improved relevance scoring, passage ranking, and context selection.
- Memory citations use `[M1]`, `[M2]`, and subsequent identifiers.
- Document citations use `[D1]`, `[D2]`, and subsequent identifiers.
- Stale memory citation identifiers are removed before replies are stored.
- Improved separation between conversation memory, document evidence, web sources, and connected application results.
- Optional cloud-model fallback for transient failures, with local conversations remaining separate from cloud fallback.

### Retrieval evaluation

Atlas now includes dedicated retrieval and model evaluation suites to measure recall, precision, ranking, citation discipline, and answerability.

| Metric | Before | After |
|---|---:|---:|
| Document retrieval precision | 25.0% | 45.6% |
| Holdout retrieval precision | 25.0% | 64.6% |
| Recall@4 on answerable questions | 100% | 100% |

These results come from a small synthetic document corpus using the BAAI/bge-small-en-v1.5 embedding model.

A separate model evaluation recorded 19 models passing all tested criteria, six completing with rubric misses, 20 incomplete runs, and 10 unconfigured entries.

These are development benchmarks, not guarantees of accuracy on arbitrary documents.
### Evaluated retrieval, not just RAG

Atlas 2 introduces a reproducible evaluation harness for its hybrid retrieval and answer-generation engine.

- **82.4% relative improvement in document retrieval precision**, from 25.0% to 45.6%.
- **158.4% relative improvement in holdout precision**, from 25.0% to 64.6%.
- **100% Recall@4 maintained** across the answerable document and holdout fixtures.
- **55 model and provider entries evaluated or tracked**, with 19 passing all rubric checks.
- **76% pass rate among completed model evaluations.**
- Successful read-only Gmail agent execution with zero citation warnings.
- Offline regression tests and reproducible model benchmarks.

The evaluation separately measures retrieval coverage, ranking, citation grounding, abstention, output compliance, latency, and provider availability.

Results are based on a small synthetic document corpus and single-run model checks, not general production accuracy guarantees.

[Evaluation report](https://github.com/Subham12R/Atlas/blob/v2.0.1/docs/rag-evaluation.md) · [Raw model results](https://github.com/Subham12R/Atlas/blob/v2.0.1/docs/rag-model-results.json)

[Read the retrieval and model evaluation](https://github.com/Subham12R/Atlas/blob/v2.0.1/docs/rag-evaluation.md).

## Models

**Discover, download, and run local AI models from Atlas.**

The new Models experience brings model discovery and local deployment into the desktop application.

- Explore a curated model catalog.
- Discover models from Hugging Face.
- Import models using a Hugging Face link or repository identifier.
- Inspect available quantizations and download sizes.
- View hardware specifications, available memory, and estimated model compatibility.
- Download and launch supported Ollama and MLX models.
- Monitor download progress and estimated completion time.
- Continue downloads while navigating around Atlas.
- Manage installed and running models.
- Automatically select a successfully deployed model for chat.

Some models require an existing compatible runtime, and hardware compatibility depends on available memory and model size.

## Custom model providers

**Bring your own endpoint.**

Atlas now supports custom OpenAI-compatible cloud endpoints alongside its existing providers.

Connect services such as Together, Groq, DeepSeek, Fireworks, Mistral, or your own compatible inference server using a base URL, model identifier, and API key where required.

Supported provider options include:

- OpenAI
- Anthropic
- Google Gemini
- OpenRouter
- Custom OpenAI-compatible endpoints
- Local OpenAI-compatible runtimes, including Ollama and LM Studio

Provider integrations continue to use a shared adapter architecture in the Python backend.

Reasoning, vision, and tool availability depend on the selected provider and model.

## Connected applications

**Bring your tools into the conversation.**

Atlas introduces application connections powered by Composio and MCP-based tool routing.

Connect supported services such as Gmail, Google Calendar, Google Drive, Slack, Notion, and GitHub.

- Connect accounts through the provider's hosted authorization flow.
- Discover available tools from connected applications.
- Retrieve information from supported services during agent runs.
- See application actions in the conversation's activity trace.
- Manage and disconnect linked accounts.

Application access is restricted to supported read-only tools. Atlas does not grant unrestricted access to connected applications or automatically perform destructive actions.

A Composio API key and an authorized application connection are required.

## A refreshed desktop experience

Atlas 2 introduces a more consistent visual system across the application.

- Refreshed chat interface and message composer.
- Redesigned model selection and reasoning controls.
- Context usage indicator in the composer.
- Improved inline citations and source presentation.
- Updated reasoning, planning, task, and tool activity components.
- New activity notifications for long-running operations.
- Refreshed sidebar, title bar, library, and settings.
- Dedicated provider and application connection settings.
- RuneIcons integration and refreshed provider brand icons.
- Updated animations, typography, spacing, and light/dark appearances.

## Simpler onboarding

**No account required.**

Getting started with Atlas now requires only a name and an optional profile photo.

- Email and password are no longer mandatory.
- Local profiles do not require registration with a cloud service.
- An optional application password can be configured later.
- Atlas can be locked from the account menu.

## Reliability & architecture

- Expanded automated tests for provider adapters and agent tool contracts.
- Improved reasoning routing and model fallback handling.
- Added regression tests for memory, retrieval, scoring, and document citations.
- Added tests for Document Studio, model deployment, and application connections.
- Updated embedded Python server and desktop dependencies.
- Added offline evaluation suites and reproducible retrieval benchmarks.
- Added an Atlas user manual and updated technical documentation.

Atlas continues to use Electron and React for the desktop experience, a Python FastAPI backend, and SQLite-based local persistence.

---

# Previous releases

## Atlas 1.0.8

**Local thinking models answer again.** Some small thinking models spent their entire reply budget deliberating and returned an empty answer. Atlas now retries once with reasoning disabled and a request to answer directly.

**No more stale citations from memory.** Answers built from web results are no longer recalled from memory in subsequent turns, preventing search-specific citations from resurfacing outside their original context.

## Atlas 1.0.7

**In-app update checks.** Profile includes an Updates panel that checks GitHub Releases, displays release notes, and opens the appropriate download.

**Auto mode really searches now.** Auto uses the Search workflow across supported models and recognizes more requests that require current information.

**Follow-ups keep their subject.** Short follow-up questions are rewritten using visible conversation context, without including private memory or attached documents in public search queries.

**Steadier local models.**

- Increased Ollama context to 8192 tokens.
- Bounded runaway and repeating reasoning streams.
- Improved context trimming.
- Improved provider rate-limit and overload messages.

## Atlas 1.0.6

**Web search without an API key.** Set up free search from Profile → Advanced → Web search using [free-search-mcp](https://github.com/sweetcornna/free-search-mcp).

**See what the model is thinking.** Thinking models display a collapsible reasoning panel.

**Continue continues.** Retry failed responses and repeat previous search requests without restarting the conversation.

- Improved research planning with local models.
- Better citation recognition and repair.
- Improved handling of subjects and pronouns in research questions.
- Updated embedded-server build configuration.

## Atlas 1.0.5

- Research answers retain conversation context.
- Optional keyless web search through free-search-mcp.
- Calculator and source comparison tools for supported models.
- Additional bounded research rounds when evidence is insufficient.
- Improved chat greeting and code-copy controls.
- Persistent memory support in packaged desktop builds.

## Atlas 1.0.4

### Models and routing

- Local-first Auto model selection.
- Optional cloud-model routing.
- Adjustable reasoning effort across supported providers.
- Automatic web search for current information.
- Fixed provider selection failures in new conversations.

### Conversation memory

Conversation history and memory summaries survive application restarts, model switches, routing changes, and intermediate search or planning workflows.

### Chat

- Visible planning, search, and tool activity.
- In-place response regeneration.
- Interactive source citations.
- Text selection actions for Explain, Shorten, and Ask.
- Plan approval, revision, and dismissal controls.
- Interactive memory source cards.
- Refreshed Profile and Library interfaces.

### Also includes Atlas 1.0.3

- Unified intent selector.
- More informative agent error messages.
- Improved grouped citations and HTML exports.
- Refreshed onboarding with a WebGL gradient and reduced-motion support.

---

## Privacy & limitations

Atlas is local-first, not exclusively offline.

- Local conversations can use locally hosted models.
- Cloud models receive the context needed to generate responses.
- Relevant retrieved document passages may be sent to your selected cloud model.
- Web search sends queries to external search providers.
- Connected application workflows use authorized third-party services.
- Voice transcription uses the configured Groq service.
- Atlas-managed cloud inference, subscriptions, and billing are not included.
- Arbitrary shell execution and unrestricted application access are not supported.

## Install on Apple Silicon

Atlas is available for Apple Silicon Macs.

1. Download `Atlas-2.0.1-macos-arm64.dmg` from the release assets.
2. Open the DMG and drag Atlas into Applications.
3. Open Atlas from Applications.
4. If macOS displays a security warning, click **Done**.
5. Open **System Settings → Privacy & Security → Open Anyway**, then authenticate and confirm.

Atlas is not Developer ID signed or notarized. Only bypass Gatekeeper for builds downloaded from the official Atlas repository.

If a matching SHA-256 checksum is provided, verify the download before installing.

For existing users, install the new build over the previous version. Automatic installation of updates is not guaranteed.

---

**Full Changelog:** https://github.com/Subham12R/Atlas/compare/v1.0.8...v2.0.1

**License:** MIT