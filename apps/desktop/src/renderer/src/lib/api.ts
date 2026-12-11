// Thin client for the Atlas FastAPI backend (server/api.py).
import { decodeAgentEvent, type AgentEvent } from './agent-events.mjs'
import type { HistoryTurn } from './conversation'
import type { ExecutionMode } from './modes'

const DEVELOPMENT_API_BASE = import.meta.env.DEV
  ? import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000'
  : undefined

export interface ProviderInfo {
  provider: string
  anonymous: boolean
  models: string[]
  capabilities?: { tool_calls: boolean; streamed_arguments: boolean; tool_models: string[] }
}

export interface Reply {
  text: string
  provider: string
  meta: unknown
}

export interface SessionInfo {
  session_id: string
  provider: string
  thread_id: string | null
}

export type ReasoningLevel = 'off' | 'low' | 'medium' | 'high' | 'max'

export interface ToolPermission {
  scope: 'web_search' | 'deep_research' | 'apps' | 'local_tools'
  label: string
  reason: string
  level: 'auto' | 'ask'
}

export interface RouteDecision {
  state: 'ready' | 'degraded' | 'no_eligible_model' | 'local_offline'
  mode: 'research' | 'coding' | 'documentation'
  /** The configured local server didn't answer; the app offers to start it. */
  local_offline?: LocalServer
  provider: string | null
  model: string | null
  reason: string
  /** Auto tool call the server chose for this turn (current web/app/local task), if any. */
  tool?: 'searchWeb' | 'deepResearch' | 'safeTools' | null
  /** Permission metadata explaining why the tool was selected and whether user approval is required. */
  tool_permission?: ToolPermission | null
  /** Level to send: exact for a picked model, policy-capped for Auto. */
  reasoning?: ReasoningLevel | null
}

export interface LocalServer {
  url: string
  model: string | null
  app: string
}

/** The local model server isn't running: the chat offers to start it instead of failing. */
export class LocalOfflineError extends Error {
  server: LocalServer
  constructor(server: LocalServer) {
    super(`${server.app} isn't running`)
    this.server = server
  }
}

/** Parses the server's "Couldn't reach LM Studio at http://localhost:1234…" message. */
export function localOfflineFrom(message: string): LocalServer | null {
  const match = /^Couldn't reach (LM Studio|Ollama|MLX|your local model server) at (\S+?)\.?\s/.exec(message)
  return match ? { app: match[1], url: match[2], model: null } : null
}

export interface LocalStartEvent { phase: string; message: string }

/** Starts LM Studio or Ollama and loads the configured model; streams progress. */
export function startLocalModel(onEvent: (event: LocalStartEvent) => void, signal?: AbortSignal): Promise<void> {
  return postEvents('/models/local/start', {}, onEvent, signal)
}

export interface RouteOptions {
  allowCloud?: boolean
  reasoning?: ReasoningLevel
  agentMode?: AgentTurnRequest['mode']
  followsSearch?: boolean
  hasAttachments?: boolean
}

export function routeTurn(
  prompt: string,
  mode: ExecutionMode,
  preference?: { provider: string; model: string },
  signal?: AbortSignal,
  options: RouteOptions = {}
): Promise<RouteDecision> {
  return request('/routing/turn', {
    method: 'POST',
    body: JSON.stringify({
      prompt, mode, preference,
      allow_cloud: options.allowCloud, reasoning: options.reasoning, agent_mode: options.agentMode,
      follows_search: options.followsSearch,
      has_attachments: options.hasAttachments,
      apps: 'write'
    }),
    signal
  })
}

export interface ImagePayload {
  data: string // base64, no "data:" prefix
  mime: string
}

export class ApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function getApiConnection(): Promise<{ url: string; token: string }> {
  let connection: { url: string; token: string } | null
  try {
    connection = await window.api.getBackendConnection()
  } catch {
    throw new ApiError(503, 'Local API authentication is unavailable; check ATLAS_API_TOKEN in development.')
  }
  if (!connection?.url || !connection.token) {
    throw new ApiError(503, 'Local API authentication is unavailable; check ATLAS_API_TOKEN in development.')
  }
  const url = DEVELOPMENT_API_BASE || connection.url
  let backend: URL
  try {
    backend = new URL(url)
  } catch {
    throw new ApiError(403, 'Local API credentials cannot be sent to a non-local backend.')
  }
  const isLoopback =
    backend.protocol === 'http:' &&
    !backend.username &&
    !backend.password &&
    backend.pathname === '/' &&
    !backend.search &&
    !backend.hash &&
    (import.meta.env.DEV
      ? backend.port === '8000' && ['127.0.0.1', 'localhost'].includes(backend.hostname)
      : backend.port !== '' && backend.hostname === '127.0.0.1')
  if (!isLoopback) {
    throw new ApiError(403, 'Local API credentials cannot be sent to a non-local backend.')
  }
  return { url: backend.href.replace(/\/$/, ''), token: connection.token }
}

/** Thrown instead of ApiError when the request was deliberately aborted
 * (e.g. the user clicked Stop) -- callers should treat this as a silent,
 * expected outcome rather than a real failure. */
export class ApiAborted extends Error {}

/** Turns a request failure into a short, user-safe message. The server
 * already unwraps SDK exceptions down to their clean human-readable text
 * (see _err_detail in api.py) -- e.g. "You exceeded your current quota" or
 * "API key not valid" -- which is worth showing as-is. Only an empty or
 * implausibly long message (a raw dump some exception slipped through
 * unclean) falls back to `fallback` instead. */
export function friendlyErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    return err.message && err.message.length <= 300 ? err.message : fallback
  }
  return fallback
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const { url, token } = await getApiConnection()
  let res: Response | undefined
  let lastError: unknown
  // The packaged Electron app may render shortly before its embedded FastAPI
  // process opens the localhost port. Retry transient connection failures so
  // saved provider settings load automatically on first launch.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (options.signal?.aborted) throw new ApiAborted('request aborted')
    try {
      res = await fetch(`${url}${path}`, {
        ...options,
        headers: { 'Content-Type': 'application/json', ...options.headers,
          Authorization: `Bearer ${token}` }
      })
      break
    } catch (err) {
      if (options.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw new ApiAborted('request aborted')
      }
      lastError = err
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
  if (options.signal?.aborted) throw new ApiAborted('request aborted')
  if (!res) {
    throw new ApiError(
      0,
      lastError
        ? 'Could not reach the Atlas server. Is it running?'
        : 'Could not reach the Atlas server.'
    )
  }

  if (!res.ok) {
    let detail = res.statusText
    try {
      const body = await res.json()
      if (body?.detail) {
        detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail)
      }
    } catch {
      // response had no JSON body
    }
    throw new ApiError(res.status, detail)
  }

  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}

export function getProviders(): Promise<ProviderInfo[]> {
  return request('/providers')
}

export function createSession(
  provider: string,
  anonymous = false,
  model: string | null = null,
  /** Resume this chat's memory thread (summary + recall) instead of an empty one. */
  threadId: string | null = null
): Promise<SessionInfo> {
  return request('/sessions', {
    method: 'POST',
    // Only well-formed server-issued thread IDs; anything else starts a fresh thread.
    body: JSON.stringify({
      provider, anonymous, model,
      thread_id: threadId && /^[0-9a-f]{32}$/.test(threadId) ? threadId : undefined
    })
  })
}

export function sendMessage(
  sessionId: string,
  prompt: string,
  images?: ImagePayload[],
  signal?: AbortSignal,
  mode: ExecutionMode = 'auto'
): Promise<Reply> {
  return request(`/sessions/${sessionId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ prompt, images: images?.length ? images : undefined, mode }),
    signal
  })
}

/** A passage from the user's indexed documents, cited in the answer as [D1], [D2], ... */
export interface DocumentCitation {
  source_id: string
  document_id: string
  name: string
  page: number | null
  chunk_id: number
  /** Which retrieval signals found it: 'meaning' (vector), 'keywords' (BM25), 'graph'. */
  via: string[]
  excerpt: string
  /** 0-1 relevance; see server brain/scoring.py. */
  score?: number | null
  confidence?: Confidence | null
}

export type Confidence = 'high' | 'medium' | 'low' | 'context'

export interface GroundingClaim {
  claim: string
  ids: string[]
  support: number
  label: 'supported' | 'partial' | 'unsupported'
}

/** How many cited claims the cited sources actually contain. */
export interface Grounding {
  checked: number
  supported: number
  partial: number
  unsupported: number
  rate: number | null
  claims: GroundingClaim[]
}

export interface MemoryRecall {
  summary: boolean
  /** distance is null for keyword-only matches (e.g. while the embedding model loads). */
  hits: MemoryHit[]
  facts: string[]
  documents?: DocumentCitation[]
  /** [M#] IDs the answer cited, and any it cited that were never recalled. */
  cited?: string[]
  invalid_citations?: string[]
  /** A short follow-up was searched together with the chat's previous question. */
  query_expanded?: boolean
  grounding?: Grounding
}

export interface MemoryHit {
  text: string
  thread_id: string
  distance: number | null
  /** Citation ID for this turn, e.g. "M1". */
  source_id?: string
  role?: 'user' | 'assistant' | null
  created_at?: string | null
  via?: 'semantic' | 'keyword' | 'semantic+keyword' | 'recent'
  same_thread?: boolean
  score?: number | null
  confidence?: Confidence | null
  signals?: { semantic: number; lexical: number; recency: number; graph: boolean } | null
}

/** The selected model failed before answering and another one answered instead. */
export interface ModelFallback {
  /** "provider:model" */
  from: string
  to: string
  reason: 'unavailable' | 'model_not_found' | 'auth' | 'empty_reply' | string
}

export interface MemoryStatus {
  state: 'idle' | 'loading' | 'ready' | 'failed'
  model: string
  detail: string
  pending_document_chunks?: number
}

export function getMemoryStatus(): Promise<MemoryStatus> {
  return request('/memory/status')
}

export async function sendMessageStream(
  sessionId: string,
  prompt: string,
  images: { data: string; mime: string }[] | undefined,
  onToken: (token: string) => void,
  onMemory?: (memory: MemoryRecall) => void,
  signal?: AbortSignal,
  mode: ExecutionMode = 'auto',
  reasoning?: ReasoningLevel,
  /** The chat's prior turns; the server rebuilds the conversation from them each turn. */
  history?: HistoryTurn[],
  /** The model's thinking, streamed separately from the answer. */
  onThinking?: (text: string) => void,
  /** Another model answered because the selected one was unavailable. */
  onFallback?: (fallback: ModelFallback) => void
): Promise<void> {
  const { url, token } = await getApiConnection()
  const res = await fetch(`${url}/sessions/${sessionId}/messages/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ prompt, images: images?.length ? images : undefined, mode, reasoning, history }),
    signal
  })

  if (!res.ok) {
    let detail = res.statusText
    try {
      const body = await res.json()
      if (body?.detail) {
        detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail)
      }
    } catch {
      // ignore
    }
    throw new ApiError(res.status, detail)
  }

  const reader = res.body?.getReader()
  if (!reader) throw new Error('No response body')

  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data: ')) continue

        const dataStr = trimmed.slice(6)
        let parsed: {
          text?: string
          thinking?: string
          error?: string
          memory?: MemoryRecall
          fallback?: ModelFallback
        }
        try {
          parsed = JSON.parse(dataStr)
        } catch (e) {
          console.error('Failed to parse stream event', e)
          continue
        }

        // A real server-side failure -- must propagate, not be swallowed
        // alongside JSON-parse errors, or the caller silently gets an empty
        // reply with no indication anything went wrong.
        if (parsed.error) {
          throw new ApiError(502, parsed.error)
        }
        if (parsed.thinking) {
          onThinking?.(parsed.thinking)
        }
        if (parsed.text) {
          onToken(parsed.text)
        }
        if (parsed.memory) {
          onMemory?.(parsed.memory)
        }
        if (parsed.fallback) {
          onFallback?.(parsed.fallback)
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

export type DraftKind = 'research_brief' | 'comparison' | 'decision_memo' | 'readme'

export interface DraftArtifact {
  id: string
  filename: string
  kind: DraftKind
}

export interface AgentTurnRequest {
  prompt: string
  mode: 'chat' | 'search_web' | 'research' | 'plan' | 'write' | 'draft' | 'tools'
  draft_kind?: DraftKind
  instructions?: string
  images?: ImagePayload[]
  recent?: { role: 'user' | 'assistant'; content: string }[]
  attachments?: { id: string; name: string; mime: string; content: string }[]
  reasoning?: ReasoningLevel
  /** Connected apps for this turn ('write' lets the agent propose changes). */
  apps?: 'off' | 'read' | 'write'
  /** Ask before each app change (send, create, delete); false runs them without asking. */
  confirm_changes?: boolean
}

/** Connected apps are always readable. This decides whether changes (send, create, delete)
 * ask first ('ask', the default) or run without asking ('auto'). */
export type PermissionMode = 'ask' | 'auto'
const PERMISSION_MODE_KEY = 'atlas.permissionMode'
export const PERMISSION_MODE_EVENT = 'permission-mode:updated'

export function getPermissionMode(): PermissionMode {
  return localStorage.getItem(PERMISSION_MODE_KEY) === 'auto' ? 'auto' : 'ask'
}

export function setPermissionMode(value: PermissionMode): void {
  localStorage.setItem(PERMISSION_MODE_KEY, value)
  window.dispatchEvent(new Event(PERMISSION_MODE_EVENT))
}

/** Fold a chat's older turns (and any earlier brief) into one brief: context compaction. */
export function compactChat(provider: string, model: string | null, turns: { role: 'user' | 'assistant'; content: string }[],
  previousSummary = ''): Promise<{ summary: string; turns: number }> {
  return request('/chats/compact', {
    method: 'POST',
    body: JSON.stringify({ provider, model, previous_summary: previousSummary.slice(0, 12000),
      turns: turns.slice(-400).map((t) => ({ role: t.role, content: t.content.slice(0, 8000) })) })
  })
}

/** Answer an app change the agent is waiting on (approval.required). */
export function answerApproval(runId: string, callId: string, approved: boolean): Promise<{ ok: boolean }> {
  return request(`/agent/runs/${encodeURIComponent(runId)}/approvals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ call_id: callId, approved })
  })
}

export async function sendAgentStream(
  sessionId: string,
  body: AgentTurnRequest,
  onEvent: (event: AgentEvent) => void,
  signal: AbortSignal
): Promise<void> {
  const { url, token } = await getApiConnection()
  if (signal.aborted) throw new ApiAborted('request aborted')
  const res = await fetch(`${url}/sessions/${sessionId}/agent/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal
  })
  if (!res.ok) {
    let detail = res.statusText
    try {
      const parsed = await res.json()
      detail = typeof parsed.detail === 'string' ? parsed.detail : detail
    } catch {
      // Non-JSON error response.
    }
    throw new ApiError(res.status, detail)
  }
  const reader = res.body?.getReader()
  if (!reader) throw new ApiError(502, 'No agent response body')
  const decoder = new TextDecoder()
  let buffer = ''
  let completed = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) {
        const event = decodeAgentEvent(line.trim())
        if (!event) continue
        if (event.type === 'run.failed') throw new ApiError(502, event.reason || 'Agent run failed')
        if (event.type === 'run.cancelled') throw new ApiAborted('request aborted')
        onEvent(event)
        if (event.type === 'run.completed') completed = true
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (signal.aborted) throw new ApiAborted('request aborted')
  if (!completed) throw new ApiError(502, 'Agent run ended without a result')
}

export function resetSession(sessionId: string): Promise<{ ok: boolean }> {
  return request(`/sessions/${sessionId}/new_chat`, { method: 'POST' })
}

export function closeSession(sessionId: string): Promise<{ ok: boolean }> {
  return request(`/sessions/${sessionId}`, { method: 'DELETE' })
}

/** Forget what memory learned from one chat (its recall chunks, summary and facts). */
export function deleteMemoryThread(threadId: string): Promise<void> {
  return request(`/threads/${encodeURIComponent(threadId)}`, { method: 'DELETE' })
}

export interface IndexedDocument {
  source_id: string
  name: string
  byte_size: number
}

export interface DocumentHit {
  source_id: string
  name: string
  chunk_id: number
  text: string
  score: number
}

export function listDocuments(): Promise<IndexedDocument[]> {
  return request('/documents')
}

export function ingestDocument(name: string, text: string): Promise<{ source_id: string }> {
  return request('/documents', { method: 'POST', body: JSON.stringify({ name, text }) })
}

export function searchDocuments(query: string): Promise<DocumentHit[]> {
  return request(`/documents/search?q=${encodeURIComponent(query)}`)
}

export function deleteDocument(sourceId: string): Promise<void> {
  return request(`/documents/${encodeURIComponent(sourceId)}`, { method: 'DELETE' })
}

// ---- provider settings (API keys + local LLM connection) ------------------
export interface ProviderSettings {
  configured: boolean
  base_url?: string | null
  model?: string | null
  runtime?: 'ollama' | 'lmstudio' | 'vllm' | 'local'
  api_key_configured?: boolean
}
export type ProviderSettingsMap = Record<string, ProviderSettings>

export interface LocalModelsResponse {
  base_url: string
  runtime: 'ollama' | 'lmstudio' | 'vllm' | 'local'
  models: string[]
}

export function getProviderSettings(): Promise<ProviderSettingsMap> {
  return request('/settings/providers')
}

export function getLocalModels(): Promise<LocalModelsResponse> {
  return request('/settings/providers/local/models')
}

export function setProviderSettings(
  provider: string,
  body: {
    api_key?: string
    base_url?: string
    model?: string
    runtime?: 'ollama' | 'lmstudio' | 'vllm' | 'local'
  }
): Promise<{ ok: boolean }> {
  return request(`/settings/providers/${provider}`, {
    method: 'PUT',
    body: JSON.stringify(body)
  })
}

export function testProviderConnection(provider: string): Promise<{ ok: boolean; reply: string }> {
  return request(`/settings/providers/${provider}/test`, { method: 'POST' })
}

export function deleteProviderSettings(provider: string): Promise<{ ok: boolean }> {
  return request(`/settings/providers/${provider}`, { method: 'DELETE' })
}

// ---- account -----------------------------------------------------------
export function resetAccount(): Promise<{ ok: boolean }> {
  return request('/account/reset', { method: 'POST' })
}

// ---- image generation ---------------------------------------------------
export interface GeneratedImage {
  data?: string // base64, when the provider returns one inline
  mime?: string
  url?: string // when the provider returns a hosted URL instead
}

export function generateImage(
  provider: string,
  prompt: string,
  model?: string
): Promise<{ images: GeneratedImage[] }> {
  return request('/images/generate', {
    method: 'POST',
    body: JSON.stringify({ provider, prompt, model })
  })
}

// ---- web search (Tavily) -------------------------------------------------
export type SearchProvider = 'tavily' | 'free-search-mcp'

export interface SearchSettings {
  /** A Tavily key is saved. */
  configured: boolean
  provider?: SearchProvider
  /** The selected provider can search right now. */
  available?: boolean
  free_search?: { installed: boolean }
}

export function getSearchSettings(): Promise<SearchSettings> {
  return request('/settings/search')
}

/** One click: installs free-search-mcp in the background, test-searches, then selects it. */
export function installFreeSearch(): Promise<{ installed: boolean; provider: SearchProvider }> {
  return request('/settings/search/free-search/install', { method: 'POST' })
}

export function setSearchProvider(provider: SearchProvider): Promise<{ provider: SearchProvider }> {
  return request('/settings/search/provider', { method: 'PUT', body: JSON.stringify({ provider }) })
}

export function setSearchSettings(apiKey: string): Promise<{ ok: boolean }> {
  return request('/settings/search', {
    method: 'PUT',
    body: JSON.stringify({ api_key: apiKey })
  })
}

export function deleteSearchSettings(): Promise<{ ok: boolean }> {
  return request('/settings/search', { method: 'DELETE' })
}

// ---- voice typing: macOS speech, local Whisper, or Groq Whisper ------------
export type VoiceEngine = 'apple' | 'whisper' | 'groq'
export interface VoiceSettings {
  /** A Groq key is saved. */
  configured: boolean
  engine: VoiceEngine
  default_engine: VoiceEngine
  platform: string
  whisper: { installed: boolean; runtime: 'mlx' | 'whisper.cpp'; model: string; size_mb: number }
}
export const VOICE_SETTINGS_EVENT = 'voice-settings:updated'

export function getVoiceSettings(): Promise<VoiceSettings> {
  return request('/settings/voice')
}

export async function setVoiceEngine(engine: VoiceEngine): Promise<void> {
  await request('/settings/voice/engine', { method: 'PUT', body: JSON.stringify({ engine }) })
  window.dispatchEvent(new Event(VOICE_SETTINGS_EVENT))
}

/** Download Whisper to run on this computer, reporting progress. */
export function installWhisper(onProgress: (event: DeployProgress) => void, signal?: AbortSignal): Promise<void> {
  return postEvents('/voice/whisper/install', {}, onProgress, signal)
}

export function setVoiceSettings(apiKey: string): Promise<{ ok: boolean }> {
  return request('/settings/voice', {
    method: 'PUT',
    body: JSON.stringify({ api_key: apiKey })
  })
}

export function deleteVoiceSettings(): Promise<{ ok: boolean }> {
  return request('/settings/voice', { method: 'DELETE' })
}

export function transcribeAudio(data: string, mime: string, engine?: 'whisper' | 'groq'): Promise<{ text: string }> {
  return request('/audio/transcribe', {
    method: 'POST',
    body: JSON.stringify({ data, mime, ...(engine ? { engine } : {}) })
  })
}

// ---- One-click local models (Ollama, MLX) ----

export interface CatalogModel {
  id: string
  name: string
  runtime: 'ollama' | 'mlx'
  ref: string
  size_gb: number
  tools: boolean
  about: string
  installed: boolean
  available: boolean
  fit?: ModelFit
  recommended?: boolean
}

export interface ModelCatalog {
  models: CatalogModel[]
  specs?: SystemSpecs
  ollama_running: boolean
  mlx_supported: boolean
  mlx_running: boolean
}

export interface DeployProgress {
  phase: 'runtime' | 'download' | 'verify' | 'starting' | 'ready' | 'error'
  message: string
  completed?: number
  total?: number
}

export type ModelFit = 'great' | 'ok' | 'tight' | 'too_big' | 'unknown'

export interface SystemSpecs {
  os: string
  arch: string
  cpu: string
  cpu_cores: number
  performance_cores: number | null
  efficiency_cores: number | null
  memory_gb: number
  gpu: string | null
  vram_gb: number | null
  unified_memory: boolean
  model_budget_gb: number
  mlx_supported: boolean
  disk_free_gb: number | null
}

export interface HubModel {
  ref: string
  runtime: 'ollama' | 'mlx'
  kind: 'gguf' | 'mlx'
  downloads: number
  likes: number
  updated: string | null
  size_gb: number | null
  fit: ModelFit
}

export interface HubQuant {
  quant: string
  size_gb: number
  fit: ModelFit
  pull: string
}

export interface ResolvedModel {
  ref: string
  kind: 'gguf' | 'mlx' | 'safetensors'
  runtime: 'ollama' | 'mlx'
  downloads: number
  likes: number
  pipeline: string | null
  license: string | null
  updated: string | null
  quants?: HubQuant[]
  default_quant?: string
  size_gb?: number
  fit?: ModelFit
  note?: string | null
}

export interface InstalledModel {
  runtime: 'ollama' | 'mlx'
  ref: string
  size_gb: number
  params?: string
  quant?: string
  family?: string
}

export interface RunningModel {
  runtime: 'ollama' | 'mlx'
  ref: string
  size_gb?: number
  vram_gb?: number
  context?: number
  expires?: string
  port?: number
}

export interface ModelSettings {
  temperature?: number
  top_p?: number
  top_k?: number
  max_tokens?: number
  num_ctx?: number
  repeat_penalty?: number
  system_prompt?: string
}

export function getSystemSpecs(): Promise<SystemSpecs> {
  return request('/models/system')
}

export function getLatestModels(kind: 'gguf' | 'mlx'): Promise<{ models: HubModel[] }> {
  return request(`/models/latest?kind=${kind}`)
}

export function resolveHubModel(ref: string): Promise<ResolvedModel> {
  return request(`/models/resolve?ref=${encodeURIComponent(ref)}`)
}

export function getInstalledModels(): Promise<{ models: InstalledModel[]; running: RunningModel[] }> {
  return request('/models/installed')
}

export function stopModel(runtime: 'ollama' | 'mlx', ref: string): Promise<{ ok: boolean }> {
  return request('/models/stop', { method: 'POST', body: JSON.stringify({ runtime, ref }) })
}

export function removeModel(runtime: 'ollama' | 'mlx', ref: string): Promise<{ ok: boolean }> {
  return request('/models/remove', { method: 'POST', body: JSON.stringify({ runtime, ref }) })
}

export function getModelSettings(): Promise<{ settings: Record<string, ModelSettings>; limits: Record<string, [number, number]> }> {
  return request('/models/settings')
}

export function saveModelSettings(model: string, settings: ModelSettings): Promise<{ model: string; settings: ModelSettings }> {
  return request('/models/settings', { method: 'PUT', body: JSON.stringify({ model, ...settings }) })
}

export function getModelCatalog(): Promise<ModelCatalog> {
  return request('/models/catalog')
}

export function stopMlxServer(): Promise<{ ok: boolean }> {
  return request('/models/mlx/stop', { method: 'POST' })
}

/** POST a JSON body and read back `data: {...}` server-sent events. */
/** FastAPI validation errors arrive as a list; say which field was rejected instead of "Unprocessable Content". */
function validationDetail(detail: unknown): string | undefined {
  if (!Array.isArray(detail) || !detail.length) return undefined
  const first = detail[0] as { loc?: unknown[]; msg?: string }
  const field = first.loc?.filter((part) => part !== 'body').join('.')
  return first.msg ? `The request was rejected${field ? ` (${field})` : ''}: ${first.msg}` : undefined
}

async function postEvents<T>(path: string, body: unknown, onEvent: (event: T) => void, signal?: AbortSignal): Promise<void> {
  const { url, token } = await getApiConnection()
  const res = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal
  })
  if (!res.ok) {
    let detail = res.statusText
    try {
      const parsed = await res.json()
      detail = typeof parsed.detail === 'string' ? parsed.detail : validationDetail(parsed.detail) ?? detail
    } catch {
      // Non-JSON error response.
    }
    throw new ApiError(res.status, detail)
  }
  const reader = res.body?.getReader()
  if (!reader) throw new ApiError(502, 'No response body')
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        try {
          onEvent(JSON.parse(line.slice(6)) as T)
        } catch {
          // Ignore a malformed event line.
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

export interface DiscoveryFolder { path: string; label: string; exists: boolean }
export interface DiscoveredModel {
  path: string
  name: string
  folder: string
  size_gb: number
  quant: string | null
  ollama_name: string
  imported: boolean
}

/** Folders Atlas scans for models: built-in defaults, the user's own, and what is in them. */
export function getModelDiscovery(): Promise<{ default: DiscoveryFolder[]; custom: string[]; found: DiscoveredModel[] }> {
  return request('/models/discovery')
}

export function saveModelFolders(dirs: string[]): Promise<{ custom: string[] }> {
  return request('/models/discovery', { method: 'PUT', body: JSON.stringify({ dirs }) })
}

/** Add a GGUF from a model folder to Ollama and select it, reporting progress. */
export function importDiscoveredModel(path: string, onProgress: (event: DeployProgress) => void,
  signal?: AbortSignal): Promise<void> {
  return postEvents('/models/discovery/import', { path }, onProgress, signal)
}

/** Download (if needed), start and select a local model, reporting progress. */
export function deployModel(
  runtime: 'ollama' | 'mlx',
  ref: string,
  onProgress: (event: DeployProgress) => void,
  signal?: AbortSignal
): Promise<void> {
  return postEvents('/models/deploy', { runtime, ref, activate: true }, onProgress, signal)
}

// ---- Document studio ----

export type ComposeEvent =
  | { delta: string }
  | { done: true; title: string; html: string; markdown?: never }
  | { done: true; title: string; markdown: string; html?: never }
  | { error: string }

/** Write a new document, or revise `html` by `instruction`; streams deltas then the article. */
export function composeDocument(
  body: { provider: string; model?: string | null; instruction: string; format?: 'pdf' | 'md'; html?: string | null; context?: string; selection?: string | null },
  onEvent: (event: ComposeEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  return postEvents('/docs/compose', body, onEvent, signal)
}

/** Mermaid source for a described diagram; the app renders it to SVG. */
export function generateDiagram(body: { provider: string; model?: string | null; description: string }): Promise<{ code: string }> {
  return request('/docs/diagram', { method: 'POST', body: JSON.stringify(body) })
}

// ---- App connections (Composio) ----

export interface Toolkit {
  slug: string
  name: string
  connected: boolean
}

export interface ConnectionsStatus {
  configured: boolean
  toolkits: Toolkit[]
}

export function getConnections(): Promise<ConnectionsStatus> {
  return request('/connections')
}

export function setComposioKey(apiKey: string): Promise<ConnectionsStatus> {
  return request('/settings/composio', { method: 'PUT', body: JSON.stringify({ api_key: apiKey }) })
}

export function clearComposioKey(): Promise<{ ok: boolean }> {
  return request('/settings/composio', { method: 'DELETE' })
}

export function startConnection(toolkit: string): Promise<{ redirect_url: string; connected_account_id: string | null }> {
  return request(`/connections/${encodeURIComponent(toolkit)}/link`, { method: 'POST' })
}

export function connectionStatus(accountId: string): Promise<{ status: string }> {
  return request(`/connections/accounts/${encodeURIComponent(accountId)}`)
}

export function disconnectToolkit(toolkit: string): Promise<{ removed: number }> {
  return request(`/connections/${encodeURIComponent(toolkit)}`, { method: 'DELETE' })
}
