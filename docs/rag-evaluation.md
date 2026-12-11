# Atlas retrieval and model evaluation

12 December 2026 · Local Atlas development instance

## Problem, improvement, and lesson

**Problem faced.** A successful inbox lookup could produce a failed citation trace when unrelated indexed documents were recalled. In document chat, the label-bearing passage reached the writer on all 15 answerable questions, but three quarters of the passages shown were irrelevant on average.

**What improved (XYZ).** Increased mean document precision from 25.0% to 45.6% **(X)** on 15 labelled questions while retaining 100% recall at four **(Y)** by reranking high-confidence keyword matches with the existing relevance score and trimming substantially weaker passages when the candidate list is full and has a clear leader **(Z)**. On four additional answerable queries written after tuning, precision moved from 25.0% to 64.6%, with all four supporting passages retained. Both sets use the same three invented documents and the configured BAAI/bge-small-en-v1.5 embedder.

**What I learned.** Finding the answer and deciding that a question is answerable are different tasks. All five negative retrieval questions across the two sets still returned passages. The model test therefore checks whether the writer declines to answer when superficially related passages are present. Some writers correctly say “UNKNOWN” and still append citations. Reporting abstention, citation discipline, and output format separately makes that behavior visible.

## Live Gmail trace

A read-only Atlas agent turn requested at most one inbox message and returned INBOX_OK. The event stream contained completed app discovery and Gmail fetch actions, followed by a completed run. It emitted zero citation warnings. A separate browser check replayed those action names into the desktop renderer, expanded the summary and verified both steps appeared. The model benchmarks below use synthetic documents exclusively.

## Evaluation rubric

| Dimension | Measurement | Result or pass criterion |
|---|---|---|
| Retrieval coverage | Fraction of labelled evidence found among the first four passages | Main fixture 100% before and after. Six-query holdout 100% on the four answerable questions. |
| Ranking | Mean reciprocal rank of first supporting passage | Main fixture 0.911 before and after. Holdout 1.000 before and after. |
| Precision | Mean fraction of returned passages carrying the labelled evidence, on answerable questions | Main fixture +20.6 percentage points. Holdout +39.6 points. |
| False recall | Fraction of unanswerable questions returning any passage | Main 3/3. Holdout 2/2. |
| Direct answer | Daily meal allowance | Requires 55 with euro currency and at least one supporting D citation. |
| Paraphrase | Parental leave after a birth | Requires “20 weeks” and a citation to the labelled parental-leave passage. |
| Unsupported question | GraphQL subscription support | Score a leading UNKNOWN, absence of citation IDs, and compliance with the requested short format separately. Full credit requires all three. |
| Availability | Each model is pinned with provider fallback bypassed | Unconfigured providers, API errors and timeouts are recorded separately from grade failures. |

These are single-run text checks. They do not score all factual claims, alternative phrasings, consistency over repeated trials, or performance on private documents. Some catalog entries are specialized media models and reject text requests. The fixture-level JSON includes synthetic answers, supporting IDs, per-check outcomes and successful-call latency for review.

## Model results

19 passed all checks, 6 completed with a rubric miss, 20 had incomplete runs, and 10 catalog entries or provider slots were unconfigured. A dash indicates an unattempted case.

| Provider/model | Direct | Paraphrase | Unsupported | Run |
|---|---|---|---|---|
| anthropic/claude-fable-5 | Pass | Pass | exact format, no citations failed | Rubric miss |
| anthropic/claude-fable-5-1 | Pass | Pass | exact format, no citations failed | Rubric miss |
| anthropic/claude-fable-5-2 | Pass | Pass | Pass | Passed |
| anthropic/claude-haiku-4-5-20251001 | Pass | Pass | exact format, no citations failed | Rubric miss |
| anthropic/claude-haiku-5-5 | Pass | Pass | Pass | Passed |
| anthropic/claude-opus-4-5-20251101 | Pass | Pass | Pass | Passed |
| anthropic/claude-opus-4-6 | Pass | Pass | Pass | Passed |
| anthropic/claude-opus-4-7 | Pass | Pass | Pass | Passed |
| anthropic/claude-opus-4-8 | Pass | Pass | Pass | Passed |
| anthropic/claude-opus-5 | Pass | Pass | Pass | Passed |
| anthropic/claude-opus-5-5 | Pass | Pass | Pass | Passed |
| anthropic/claude-sonnet-4-6 | Pass | Pass | Pass | Passed |
| anthropic/claude-sonnet-5 | Pass | Pass | Pass | Passed |
| anthropic/claude-sonnet-5-5 | Pass | Pass | Pass | Passed |
| custom/default | — | — | — | Unconfigured |
| gemini/gemini-2.5-flash | Pass | Pass | exact format, no citations failed | Rubric miss |
| gemini/gemini-2.5-flash-lite | 404 | — | — | Incomplete |
| gemini/gemini-2.5-pro | 404 | — | — | Incomplete |
| gemini/gemini-3-flash-preview | Pass | Pass | Pass | Passed |
| gemini/gemini-3.1-flash-lite | Pass | Pass | Pass | Passed |
| gemini/gemini-3.1-flash-lite-preview | Pass | Pass | Pass | Passed |
| gemini/gemini-3.1-pro-preview | 429 | — | — | Incomplete |
| gemini/gemini-3.1-pro-preview-customtools | 429 | — | — | Incomplete |
| gemini/gemini-3.5-flash | Pass | Pass | Pass | Passed |
| gemini/gemini-3.5-flash-lite | Pass | Pass | exact format, no citations failed | Rubric miss |
| gemini/gemini-3.5-transcribe | 400 | — | — | Incomplete |
| gemini/gemini-3.6-flash | Pass | Pass | Pass | Passed |
| gemini/gemini-3.7-flash | 503 | — | — | Incomplete |
| gemini/gemini-3.8-flash | 503 | — | — | Incomplete |
| gemini/gemini-4-argon | 404 | — | — | Incomplete |
| gemini/gemini-4-carbon | 429 | — | — | Incomplete |
| gemini/gemini-4-hydrogen | Pass | Pass | Pass | Passed |
| gemini/gemini-4-neon | 429 | — | — | Incomplete |
| gemini/gemini-flash-latest | 503 | — | — | Incomplete |
| gemini/gemini-flash-lite-latest | Pass | Pass | exact format, no citations failed | Rubric miss |
| gemini/gemini-nano-banana-2.1 | 429 | — | — | Incomplete |
| gemini/gemini-nano-banana-3 | 429 | — | — | Incomplete |
| gemini/gemini-omni-1.1-flash | 429 | — | — | Incomplete |
| gemini/gemini-omni-1.2-flash | 429 | — | — | Incomplete |
| gemini/gemini-omni-flash-preview | 429 | — | — | Incomplete |
| gemini/gemini-pro-latest | 429 | — | — | Incomplete |
| gemini/gemini-transcribe-1 | 400 | — | — | Incomplete |
| local/google/gemma-4-12b-qat | APIConnectionError | — | — | Incomplete |
| ollama/mimo-v2.6:9b | Pass | Pass | Pass | Passed |
| ollama/ornith-1.5:9b | Pass | Pass | Pass | Passed |
| openai/gpt-4.1 | — | — | — | Unconfigured |
| openai/gpt-4.1-mini | — | — | — | Unconfigured |
| openai/gpt-4o | — | — | — | Unconfigured |
| openai/gpt-4o-mini | — | — | — | Unconfigured |
| openai/gpt-5 | — | — | — | Unconfigured |
| openai/gpt-5-mini | — | — | — | Unconfigured |
| openai/gpt-6.2-astra | — | — | — | Unconfigured |
| openai/gpt-6.2-sol | — | — | — | Unconfigured |
| openai/o4-mini | — | — | — | Unconfigured |
| openrouter/deepseek/deepseek | 401 | — | — | Incomplete |

## Reproduce from the server directory

Run these with the project virtual environment. The model matrix uses the running localhost API for discovery and calls the configured providers with the invented corpus. The offline regression suite runs with a deterministic hashing embedder.

```sh
.venv/bin/python -m evals.retrieval_eval --suite documents --embedder model
.venv/bin/python -m evals.retrieval_eval --suite holdout --embedder model
.venv/bin/python -m evals.model_matrix --output /tmp/atlas-model-results.json
.venv/bin/python -m unittest tests.test_evals tests.test_model_matrix tests.test_retrieval
```
