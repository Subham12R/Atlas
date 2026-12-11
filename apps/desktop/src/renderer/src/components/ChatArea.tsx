import React, { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import * as Popover from '@radix-ui/react-popover'
import { BrainCircuit, Check, ChevronDown, ChevronRight, Download, FileText, Loader2, PanelRight, SlidersHorizontal, Search, ShieldCheck, Sparkles, Star } from 'lucide-react'
import { getDefaultModel, getFavouriteModels, setDefaultModel as saveDefaultModel, toggleFavouriteModel } from '@/lib/model-prefs'
import { AnimatePresence } from 'motion/react'
import { answerApproval } from '@/lib/api'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown,
  Share01Icon,
  Message01Icon,
} from '@hugeicons/core-free-icons'
import { cn } from '@/lib/utils'
import { documentPage, downloadMarkdown, loadDocuments } from '@/lib/documents'
import { highlightCode } from '@/lib/highlight'
import { planSteps, planWithSteps } from '@/lib/plan-steps'
import { chatToHtml } from '@/lib/exportHtml'
import { DocumentDraftReview } from '@/components/DocumentDraftReview'
import { PromptBox, fileIcon, type Attachment } from '@/components/ui/chatgpt-prompt-input'
import { LoadingState } from '@/components/LoadingState'
import { GradientAvatar } from '@/components/ui/gradient-avatar'
import { BrandLogo, RuneIcon, type BrandSlug } from '@/components/ui/rune-icon'
import { useProfile } from '@/lib/profile'
import { ReasoningTrace } from '@/components/ai-elements/reasoning'
import { ToolTrace } from '@/components/ai-elements/tool'
import { Suggestions } from '@/components/ai-elements/suggestion'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { motion } from 'motion/react'
import { ActivityToaster } from '@/components/compose/activity-toasts'
import { CitationPill, SourcesStrip } from '@/components/compose/inline-citations'
import { AiEffortSlider } from '@/components/compose/effort-slider'
import { ContextMeter, ContextRing, type ContextKind } from '@/components/compose/context-meter'
import { ReplyActions, type AgentDetails } from '@/components/compose/reply-actions'
import { estimateTokens, useContextWindow } from '@/lib/context-window'
import { compactableMessages, conversationHistory, type Compaction } from '@/lib/conversation'
import { FOCUS_COMPOSER_EVENT } from '@/lib/shortcuts'
import { buildEvidence, citedIds, groundingOf, normalizeCitations, type Evidence } from '@/lib/evidence'
import { useToasts, toastsFor } from '@/lib/toasts'
import { spring } from '@/lib/motion'
import { Task, TaskTrigger, TaskContent, TaskItem } from '@/components/ai/task'
import { Plan, PlanHeader, PlanTitle, PlanTrigger, PlanContent, PlanFooter } from '@/components/ai/plan'
import { ContextCard } from '@/components/ai/context-card'
import {
  friendlyErrorMessage,
  getLocalModels,
  getProviderSettings,
  getProviders,
  type DraftArtifact,
  type DraftKind,
  type MemoryRecall,
  type ModelFallback,
  type Grounding,
  type ProviderSettingsMap,
  type ReasoningLevel,
  type ToolPermission
} from '@/lib/api'
import type { ExecutionMode } from '@/lib/modes'
import { supportsImageGeneration, type ChatIntent, type ComposerPreference } from '@/lib/chat-intent'
import ThemeSwitch from '@/components/ui/theme-switch'
import { Switch } from '@/components/ui/switch'

export interface MessageFileAttachment {
  kind: 'file'
  name: string
  /** Characters of text the file added to the prompt, for the context meter. */
  chars?: number
}

export interface MessageImageAttachment {
  kind: 'image'
  /** file:// path on disk, or a remote URL when the provider returns one. */
  path: string
}

export type MessageAttachment = MessageFileAttachment | MessageImageAttachment

/** One saved step of an agent run (planning or a tool call), kept on the
 * message so the trace survives after streaming ends and across restarts. */
export interface TraceStep {
  label: string
  tool?: string
  callId?: string
  status: 'running' | 'done' | 'failed'
  detail?: string
}

/** Per-send model policy. provider 'auto' in onSendMessage means the router picks. */
export interface SendOptions {
  reasoning: ReasoningLevel
  /** Auto may use connected cloud providers (local models are always tried first). */
  allowCloud: boolean
  /** Provider for image generation when the model is Auto. */
  connectedApps?: string[]
  imageProvider?: string
}

export interface MessageRequest extends SendOptions {
  tool: string | null
  mode: ExecutionMode
  draftKind: DraftKind
  provider: string
  model: string | null
}

export type PlanStatus = 'approved' | 'revising' | 'dismissed'

/** Requirement-based Auto tool-call permission request shown inline before running a tool. */
export interface ToolApproval {
  id: string
  scope: ToolPermission['scope']
  label: string
  reason: string
  tool: string
  status: 'pending' | 'approved' | 'denied'
  alwaysAllowed?: boolean
}

/** A PDF created by Document Studio from a chat turn, persisted on the assistant message. */
export interface MessageDocument {
  format?: 'pdf' | 'md'
  markdown?: string
  requestId: string
  docId?: string
  title: string
  status: 'writing' | 'ready' | 'error'
  error?: string
  versionCount?: number
}

/** File name the plan-approval flow attaches the approved plan under. */
export const APPROVED_PLAN_FILE = 'approved-plan.md'

export interface Message {
  id: string
  sender: 'user' | 'assistant'
  content: string
  timestamp: string
  provider?: string
  /** Concrete model selected within a provider (primarily local servers). */
  model?: string
  memory?: MemoryRecall
  /** Set when another model answered because the selected one was unavailable. */
  modelFallback?: ModelFallback
  latencyMs?: number
  /** Marks a just-arrived assistant reply so ChatArea typewriter-reveals it
   * once; historical messages (loaded, not freshly received) render instantly. */
  isNew?: boolean
  /** Reasoning/thinking trace, when a provider exposes one. Not populated by
   * any adapter yet -- the display is ready for when one is wired up. */
  thinking?: string
  /** Uploaded/generated attachments, rendered as blocks above the text. */
  attachments?: MessageAttachment[]
  /** PDF artifact generated via Document Studio from this turn. */
  document?: MessageDocument
  /** Tool permission card requested by Auto routing before running external/app tools. */
  toolApproval?: ToolApproval
  /** The local model server was off when this turn was sent: offer to start it. */
  localOffline?: LocalOfflineCard
  /** App changes (send, create, delete) the agent asked to make in this reply. */
  appApprovals?: AppApproval[]
  /** Server-issued web sources, shown only when the final answer cites their IDs. */
  sources?: { title: string; url: string; source_id?: string; snippet?: string; host?: string; fetched?: boolean; published_date?: string; score?: number }[]
  queries?: string[]
  researchPlan?: { objective: string; freshness?: string; source_criteria?: string[] }
  runPhase?: string
  routeReason?: string
  runStatus?: 'completed' | 'partial'
  attachmentSources?: { source_id: string; filename: string; section: string }[]
  /** Agent runs: claim-level check of the answer against its cited sources. */
  grounding?: Grounding
  draft?: DraftArtifact
  trace?: TraceStep[]
  /** User messages: the exact request, so Retry replays it faithfully. */
  request?: MessageRequest
  /** Plan-mode replies: the user's decision on the plan. */
  planStatus?: PlanStatus
  /** A retry of this reply failed; the reply shown is the original. */
  retryError?: string
  /** The tool used to produce this reply (searchWeb/deepResearch/thinkLonger/
   * writeCode), if any -- picks the reply's visual treatment (Task trace,
   * Plan card, or the default plain bubble). */
  tool?: string
}

export interface AppApproval {
  runId: string
  callId: string
  tool: string
  app: string
  summary: string
  arguments: string
  status: 'pending' | 'sending' | 'approved' | 'declined'
  /** Ran without asking (permission mode "Don't ask"). */
  automatic?: boolean
}

export interface LocalOfflineCard {
  app: string
  model: string | null
  status: 'idle' | 'starting' | 'ready' | 'failed'
  detail?: string
  /** A cloud model is configured, so "Use cloud this time" can work. */
  cloudAvailable: boolean
}

export interface Chat {
  id: string
  title: string
  isPinned: boolean
  timestamp: string
  messages: Message[]
  provider: string | null
  /** Concrete model bound to the current provider session. */
  model?: string | null
  /** The user chose Auto; `provider`/`model` are just the last routed pick. */
  autoModel?: boolean
  sessionId: string | null
  threadId: string | null
  isSending?: boolean
  /** Messages accepted while a response is in progress. */
  queuedCount?: number
  /** The in-flight request is generating an image -- shows a 4:3 skeleton
   * instead of the text "Thinking..." indicator while isSending is true. */
  isGeneratingImage?: boolean
  /** Older turns folded into a brief that later turns carry instead (context compaction). */
  compaction?: Compaction | null
  /** A compaction is running. */
  isCompacting?: boolean
}

interface ChatAreaProps {
  headerSlot?: HTMLElement | null
  isSidebarCollapsed: boolean
  setIsSidebarCollapsed: (collapsed: boolean) => void
  activeChat: Chat | null
  composerPreference?: ComposerPreference
  onComposerChange?: (update: Partial<ComposerPreference>) => void
  onSendMessage: (
    content: string,
    tool: string | null,
    provider: string,
    model: string | null,
    attachments: Attachment[],
    mode: ExecutionMode,
    draftKind: DraftKind,
    options: SendOptions
  ) => void
  onNewChat: () => void
  onTogglePin: (id: string) => void
  onMessageRevealed: (messageId: string) => void
  onStopSending: (chatId: string) => void
  /** Regenerates this assistant reply in place. */
  onRetryMessage?: (messageId: string) => void
  /** Fold older messages into the chat's brief now (context compaction). */
  onCompactChat?: (chatId: string) => void
  onPlanStatus?: (messageId: string, status: PlanStatus) => void
  /** Handles user permission choice for an Auto tool approval card. */
  onToolApprovalDecision?: (messageId: string, decision: 'allow_once' | 'always_allow' | 'deny') => void
  /** The local-model card's buttons: start the local server, or answer with cloud once. */
  onLocalModelAction?: (messageId: string, action: 'load' | 'cloud') => void
  onAppApprovalStatus?: (messageId: string, callId: string, status: AppApproval['status']) => void
  /** Returns an opener when a memory recall's thread maps to another chat. */
  openThread?: (threadId: string) => (() => void) | undefined
  /** Opens Settings (the connect-tools strip needs a Composio key first). */
  onOpenSettings?: () => void
  /** Document currently displayed in the right Document Studio sidepanel. */
  documentPanelOpen?: boolean
  onToggleDocumentPanel?: () => void
  activeDocumentId?: string | null
  /** Opens a generated PDF document in the right sidepanel. */
  onOpenDocument?: (docId: string) => void
  /** Converts a draft reply into a PDF inside the Document Studio sidepanel. */
  onOpenDraftAsPdf?: (filename: string, content: string) => void
}

type ModelOption = {
  id: string
  provider: string
  model?: string
  name: string
  desc: string
}

const MODELS: ModelOption[] = [
  { id: 'openai', provider: 'openai', name: 'OpenAI', desc: 'GPT models via official API' },
  { id: 'anthropic', provider: 'anthropic', name: 'Anthropic', desc: 'Claude models via official API' },
  { id: 'gemini', provider: 'gemini', name: 'Gemini', desc: 'Google Gemini via official API' },
  { id: 'openrouter', provider: 'openrouter', name: 'OpenRouter', desc: 'Any model, routed through OpenRouter' },
  { id: 'custom', provider: 'custom', name: 'Custom endpoint', desc: 'Your OpenAI-compatible cloud API' },
  { id: 'local', provider: 'local', name: 'Local model', desc: 'Ollama, LM Studio, vLLM, or another local server' }
]

/** The router picks provider + model per turn (see server auto_route.py). */
const AUTO_MODEL: ModelOption = { id: 'auto', provider: 'auto', name: 'Auto', desc: 'Picks a model per message' }

const REASONING_LEVELS: ReasoningLevel[] = ['off', 'low', 'medium', 'high', 'max']

function storedReasoning(): ReasoningLevel {
  const value = localStorage.getItem('atlas.reasoning')
  return REASONING_LEVELS.includes(value as ReasoningLevel) ? (value as ReasoningLevel) : 'medium'
}

function localModelOption(model: string, runtime: string = 'local'): ModelOption {
  const runtimeName =
    runtime === 'lmstudio'
      ? 'LM Studio'
      : runtime === 'vllm'
        ? 'vLLM'
        : runtime === 'ollama'
          ? 'Ollama'
          : 'Local'
  return {
    id: `local:${model}`,
    provider: 'local',
    model,
    name: model,
    desc: `${runtimeName} local model`
  }
}

const PRETTY_MODEL_NAMES: Record<string, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
  'claude-fable-5-2': 'Claude Fable 5.2',
  'claude-opus-4-5': 'Claude Opus 4.5',
  'claude-sonnet-4-5': 'Claude Sonnet 4.5',
  'claude-haiku-4-5': 'Claude Haiku 4.5',
  'gemini-3.1-pro-preview': 'Gemini 3.1 Pro',
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
  'gemini-3.5-flash': 'Gemini 3.5 Flash',
  'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite',
  'gemini-3.1-flash-lite': 'Gemini 3.1 Flash-Lite',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-2.5-flash-lite': 'Gemini 2.5 Flash-Lite',
  'gpt-6.2-astra': 'GPT-6.2 Astra',
  'gpt-6.2-sol': 'GPT-6.2 Sol',
  'gpt-5': 'GPT-5',
  'gpt-5-mini': 'GPT-5 Mini',
  'gpt-4.1': 'GPT-4.1',
  'gpt-4.1-mini': 'GPT-4.1 Mini',
  'gpt-4o': 'GPT-4o',
  'gpt-4o-mini': 'GPT-4o Mini',
  'o4-mini': 'o4-mini'
}

function prettyModelName(slug: string): string {
  if (PRETTY_MODEL_NAMES[slug]) return PRETTY_MODEL_NAMES[slug]
  return slug
    .replace(/^claude-(\w+)-(\d+)-(\d+)$/, (_m, tier, maj, min) => `Claude ${tier[0].toUpperCase()}${tier.slice(1)} ${maj}.${min}`)
    .replace(/^gpt-/, 'GPT-')
    .replace(/^gemini-/, 'Gemini ')
    .replace(/-preview$/, '')
}

function brandForOption(provider: string, model?: string): BrandSlug | null {
  if (provider === 'openai') return 'openai'
  if (provider === 'anthropic') return 'claude'
  if (provider === 'gemini') return 'gemini'
  if (provider === 'openrouter') return 'openrouter'
  if (provider === 'local') {
    const lower = (model || '').toLowerCase()
    if (lower.includes('qwen')) return 'qwen'
    if (lower.includes('llama') || lower.includes('meta')) return 'meta'
    if (lower.includes('gemma') || lower.includes('google')) return 'google'
    if (lower.includes('deepseek')) return 'deepseek'
    if (lower.includes('mistral') || lower.includes('mixtral') || lower.includes('devstral')) return 'mistral-ai'
    return 'ollama'
  }
  return null
}

function ModelProviderLogo({ provider, model, size = 15 }: {
  provider: string
  model?: string
  size?: number
}): React.JSX.Element {
  const brand = brandForOption(provider, model)
  if (brand) return <BrandLogo slug={brand} size={size} />
  return <RuneIcon name="glassCloud" size={size} />
}

/** Collapsible reasoning-trace panel, shown above the reply when a provider
 * supplies one. No adapter populates `thinking` yet -- this stays inert
 * (renders nothing) until reasoning-model streaming is wired up. */
const PROVIDER_NAMES: Record<string, string> = {
  local: 'Local (on this computer)', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini',
  openrouter: 'OpenRouter', custom: 'Custom endpoint'
}

const FALLBACK_REASONS: Record<string, string> = {
  unavailable: 'was busy or rate-limited',
  model_not_found: "isn't available",
  auth: 'was refused by its provider (check the API key)',
  empty_reply: 'returned no answer'
}

function MemoryUsed({
  memory,
  openThread
}: {
  memory?: MemoryRecall
  openThread?: ChatAreaProps['openThread']
}): React.JSX.Element | null {
  if (!memory || (!memory.summary && memory.hits.length === 0 && memory.facts.length === 0)) return null
  return (
    <details className="mt-3 text-xs text-[#71717A] dark:text-muted-foreground">
      <summary className="cursor-pointer select-none font-medium">Memory used ({memory.hits.length} recall{memory.hits.length === 1 ? '' : 's'})</summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {memory.summary && (
          <ContextCard label="Conversation summary">This conversation&apos;s rolling summary.</ContextCard>
        )}
        {memory.hits.map((hit, index) => (
          <ContextCard key={`${hit.thread_id}-${index}`}
            label={`${hit.source_id ? `${hit.source_id} · ` : ''}${hit.same_thread ? 'This chat' : 'Past conversation'}${
              hit.source_id && memory.cited?.includes(hit.source_id) ? ' · cited' : ''}`}
            meta={[hit.created_at?.slice(0, 10),
              hit.via === 'recent' ? 'recent turn'
                : hit.distance === null ? 'keyword match' : `${Math.round((1 - hit.distance) * 100)}% match`]
              .filter(Boolean).join(' · ')}
            onClick={openThread?.(hit.thread_id)}>
            {hit.text}
          </ContextCard>
        ))}
        {memory.facts.map((fact) => <ContextCard key={fact} label="Saved fact">{fact}</ContextCard>)}
      </div>
    </details>
  )
}

function CodeBlockSkeleton({ language }: { language?: string }): React.JSX.Element {
  return (
    <div className="my-4 overflow-hidden rounded-xl border border-[#E4E4E7] bg-[#FFFFFF] dark:border-[#27272A] dark:bg-card">
      <div className="flex items-center justify-between pl-4 pr-2 pt-1.5 text-[10px] font-mono text-[#71717A] dark:text-muted-foreground">
        <span>{language || 'code'}</span>
        <span className="animate-pulse">Generating code...</span>
      </div>
      <div className="space-y-2 px-4 py-4">
        <div className="h-2 w-11/12 animate-pulse rounded bg-[#E4E4E7] dark:bg-muted" />
        <div className="h-2 w-8/12 animate-pulse rounded bg-[#E4E4E7] dark:bg-muted" />
        <div className="h-2 w-10/12 animate-pulse rounded bg-[#E4E4E7] dark:bg-muted" />
        <div className="h-2 w-6/12 animate-pulse rounded bg-[#E4E4E7] dark:bg-muted" />
      </div>
    </div>
  )
}


/** Row of compact blocks for a message's uploaded/generated attachments --
 * rendered above the text content, never inlined into it. Images render as
 * thumbnails; other files render as a small icon + name pill. */
function AttachmentBlocks({
  attachments
}: {
  attachments?: MessageAttachment[]
}): React.JSX.Element | null {
  if (!attachments || attachments.length === 0) return null

  return (
    <div className="flex flex-wrap gap-1.5 mb-2">
      {attachments.map((att, i) =>
        att.kind === 'image' ? (
          <img
            key={i}
            src={att.path}
            alt="attachment"
            className="h-28 w-28 rounded-xl object-cover border border-[#E4E4E7] dark:border-[#27272A]"
          />
        ) : (
          <div
            key={i}
            className="flex items-center gap-1.5 rounded-lg bg-[#E4E4E7] dark:bg-muted pl-2 pr-2.5 py-1 text-xs text-[#27272A] dark:text-foreground"
          >
            <HugeiconsIcon icon={fileIcon(att.name)} size={14} />
            <span className="max-w-[160px] truncate">{att.name}</span>
          </div>
        )
      )}
    </div>
  )
}

/** Collapsible "what was searched" trace for a Search-web/Research-mode
 * reply -- one Task step per source found, shown above the synthesized
 * answer. Complements SourcesStrip (the citation footer) rather than
 * duplicating it: this is the process, the pins are the citations. */
function SearchTrace({
  tool,
  sources,
  queries,
  researchPlan
}: {
  tool?: string
  sources?: Message['sources']
  queries?: string[]
  researchPlan?: Message['researchPlan']
}): React.JSX.Element | null {
  if ((tool !== 'searchWeb' && tool !== 'deepResearch' && tool !== 'safeTools') ||
      ((!sources || sources.length === 0) && (!queries || queries.length === 0))) {
    return null
  }
  const sourceList = (sources || []).filter((source) => /^https?:\/\//i.test(source.url))

  return (
    <Task defaultOpen={false}>
      <TaskTrigger title={tool === 'deepResearch'
        ? `Research · ${queries?.length || 0} queries · ${sourceList.filter((s) => s.fetched).length} pages read`
        : tool === 'safeTools' ? `Safe tools · ${sourceList.length} sources` : `Web search · ${sourceList.length} sources`} />
      <TaskContent>
        {researchPlan && <p className="mb-2 text-xs font-medium">{researchPlan.objective}</p>}
        {researchPlan?.freshness && <p className="mb-2 text-[10px] text-muted-foreground">Freshness: {researchPlan.freshness}</p>}
        {queries?.length ? <ul className="mb-2 list-disc pl-4 text-xs">{queries.map((query) => <li key={query}>{query}</li>)}</ul> : null}
        {sourceList.map((s, i) => (
          <TaskItem key={i}>
            <a
              href={s.url}
              target="_blank"
              rel="noreferrer"
              className="hover:text-[#27272A] dark:hover:text-foreground hover:underline"
            >
              {s.source_id ? `[${s.source_id}] ` : ''}{s.title || s.url}{s.published_date ? ` · ${s.published_date}` : ''}{s.fetched ? ' · read' : ''}
            </a>
          </TaskItem>
        ))}
      </TaskContent>
    </Task>
  )
}

/** Collapsible "Used N sources" list for a Search-web/Research-mode reply's
 * citations, shown below the response text. */
/** Reveals `text` a few characters at a time when `animate` is true (skipped
 * for historical messages), re-parsing the growing substring each tick so
 * markdown blocks assemble progressively instead of popping in whole. */
function TypewriterText({
  text,
  animate,
  isStreaming,
  onDone,
  render
}: {
  text: string
  animate: boolean
  /** Still receiving new tokens for this message -- catching up to `text`
   * doesn't mean "done" while this is true, since more text is still coming. */
  isStreaming: boolean
  onDone?: () => void
  render: (text: string) => React.ReactNode
}): React.JSX.Element {
  const [revealed, setRevealed] = useState(animate ? 0 : text.length)
  const doneRef = useRef(!animate)

  useEffect(() => {
    if (!animate || doneRef.current) return
    const CHARS_PER_TICK = 4
    const id = setInterval(() => {
      setRevealed((prev) => {
        const next = Math.min(prev + CHARS_PER_TICK, text.length)
        if (next >= text.length && !isStreaming) {
          clearInterval(id)
          if (!doneRef.current) {
            doneRef.current = true
            onDone?.()
          }
        }
        return next
      })
    }, 12)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animate, text, isStreaming])

  return <>{render(animate ? text.slice(0, revealed) : text)}</>
}

/** One-click prompts on an empty chat (AI Elements "Suggestion"). */
const SUGGESTIONS = [
  'Summarise what we discussed last week',
  'Draft a one-page project proposal',
  'Explain vector embeddings simply',
  'Which local model suits my Mac?',
  'Turn my notes into a checklist'
]

/* const STARTER_PROMPTS = [
  {
    title: 'Refactor Custom React Hook',
    prompt:
      'Can you show me how to refactor a custom React hook for handling local storage, including SSR safety and type safety?'
  },
  {
    title: 'Explain Vector Embeddings',
    prompt:
      'Explain what vector embeddings are, how they are used in similarity searches, and give a simple conceptual example.'
  },
  {
    title: 'Draft API Spec Document',
    prompt:
      'Create a clean, minimal API specification for a user authentication and registration service, including response codes.'
  },
  {
    title: 'Analyze Performance Issues',
    prompt:
      'What are the main performance bottlenecks in React applications, and how can I profile them using browser dev tools?'
  }
] */

function CopyCode({ source }: { source: string }): React.JSX.Element {
  const [feedback, setFeedback] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (feedback === 'idle') return
    const timeout = window.setTimeout(() => setFeedback('idle'), 1800)
    return () => window.clearTimeout(timeout)
  }, [feedback])

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(source)
      setFeedback('copied')
    } catch {
      setFeedback('failed')
    }
  }
  const label = feedback === 'copied' ? 'Code copied' : feedback === 'failed' ? 'Copy failed. Try again.' : 'Copy code'
  return (
    <button type="button" onClick={() => void copy()} title={label} aria-label={label}
      className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
      <RuneIcon name={feedback === 'copied' ? 'check' : 'copy'} size={15}
        className={feedback === 'copied' ? 'text-emerald-600 dark:text-emerald-400' : undefined} />
      <span role="status" className="sr-only">{feedback === 'idle' ? '' : label}</span>
    </button>
  )
}

function DocumentMessageCard({
  doc,
  isOpen,
  onOpen
}: {
  doc: MessageDocument
  isOpen: boolean
  onOpen?: (docId: string) => void
}): React.JSX.Element {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (doc.status !== 'ready') {
    return <p role="status" className="py-1 text-xs text-[#71717A]">
      {doc.status === 'error' ? doc.error || 'Writing failed.' : 'Writing…'}
    </p>
  }
  const extension = doc.format ?? 'pdf'
  const filename = doc.title.toLowerCase().endsWith('.' + extension) ? doc.title : doc.title + '.' + extension
  const download = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      if (extension === 'md') downloadMarkdown(doc.title, doc.markdown ?? '')
      else {
        const source = loadDocuments().find(d => d.id === doc.docId)
        if (!source) throw new Error('The saved document is unavailable.')
        const bytes = await window.api.renderPdf(documentPage(source.html, source.title))
        const result = await window.api.savePdf(bytes, source.title.replace(/\.pdf$/i, ''))
        if (!result.ok && !result.canceled) throw new Error('Could not save the PDF.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download the file.')
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="my-2 max-w-sm">
      <div className="flex items-center rounded-xl border border-black/10 bg-[#FAFAFA] pr-2 dark:border-white/10 dark:bg-[#202020]">
        <button type="button" onClick={() => doc.docId && onOpen?.(doc.docId)}
          aria-pressed={isOpen} title={`Open ${filename}`}
          className="group flex min-w-0 flex-1 items-center gap-3 rounded-xl px-4 py-3 text-left transition-colors hover:bg-[#F4F4F5] dark:hover:bg-[#292929]">
          <FileText size={19} className={extension === 'pdf' ? 'text-rose-500' : 'text-blue-500'} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{filename}</span>
            <span className="block text-xs text-[#71717A] dark:text-muted-foreground">{extension === 'pdf' ? 'PDF' : 'Markdown'}</span>
          </span>
          <ChevronRight size={15} className="text-[#A1A1AA] opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
        </button>
        <button type="button" disabled={saving} onClick={() => void download()} aria-label={`Download ${filename}`}
          title="Download file" className="rounded-lg p-2 text-[#71717A] hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10">
          <Download size={15} />
        </button>
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  )
}

function LocalModelCard({
  card,
  onAction
}: {
  card: LocalOfflineCard
  onAction?: (action: 'load' | 'cloud') => void
}): React.JSX.Element {
  const name = card.model ? card.model.split('/').pop() : null
  const starting = card.status === 'starting'
  return (
    <div data-testid="local-model-card"
      className="my-1.5 w-full max-w-md rounded-2xl border border-black/[0.08] bg-[#FAFAFA] p-3.5 dark:border-white/[0.09] dark:bg-background">
      <div className="flex items-start gap-2.5">
        <RuneIcon name="glassServer" size={18} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-[#18181B] dark:text-foreground">
            {card.status === 'ready' ? `${name ?? card.app} is running` : `${card.app} isn't running`}
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-[#71717A] dark:text-muted-foreground" aria-live="polite">
            {card.status === 'idle' && `Load ${name ?? 'your local model'} to answer this message${card.cloudAvailable ? ', or send it to a cloud model this time' : ''}.`}
            {starting && (card.detail || `Starting ${card.app}…`)}
            {card.status === 'ready' && 'Answering your message now.'}
            {card.status === 'failed' && (card.detail || `Couldn't start ${card.app}.`)}
          </p>
          {(card.status === 'idle' || card.status === 'failed' || starting) && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button type="button" disabled={starting} onClick={() => onAction?.('load')}
                className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#18181B] px-3 text-xs font-medium text-white disabled:opacity-60 dark:bg-white dark:text-[#18181B]">
                {starting && <Loader2 size={12} className="animate-spin" />}
                {starting ? 'Loading…' : card.status === 'failed' ? 'Try again' : `Load ${name ?? 'model'}`}
              </button>
              {card.cloudAvailable && !starting && (
                <button type="button" onClick={() => onAction?.('cloud')}
                  className="inline-flex h-7 items-center rounded-full border border-black/[0.1] px-3 text-xs font-medium text-[#27272A] hover:bg-black/[0.04] dark:border-white/[0.12] dark:text-foreground dark:hover:bg-white/[0.06]">
                  Use cloud this time
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** Pretty, bounded view of the arguments an app change will run with. */
function approvalDetails(raw: string): [string, string][] {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return Object.entries(parsed).slice(0, 8).map(([key, value]) => [
      key.replace(/_/g, ' '),
      (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 400)
    ])
  } catch {
    return raw ? [['details', raw.slice(0, 400)]] : []
  }
}

/** Expands above the composer while the agent waits for the user to allow an app change. */
function AppApprovalPanel({ approval, onStatus }: {
  approval: AppApproval
  onStatus: (status: AppApproval['status']) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const details = approvalDetails(approval.arguments)
  const answer = async (approved: boolean): Promise<void> => {
    setError(null)
    onStatus('sending')
    try {
      await answerApproval(approval.runId, approval.callId, approved)
      onStatus(approved ? 'approved' : 'declined')
    } catch (err) {
      setError(friendlyErrorMessage(err, 'Could not send your answer. Try again.'))
      onStatus('pending')
    }
  }
  const busy = approval.status === 'sending'
  return (
    <motion.div
      data-testid="app-approval-panel"
      initial={{ opacity: 0, height: 0, y: 8 }}
      animate={{ opacity: 1, height: 'auto', y: 0 }}
      exit={{ opacity: 0, height: 0, y: 8 }}
      transition={spring.smooth}
      className="overflow-hidden"
    >
      <div className="mb-2 rounded-2xl border border-amber-500/25 bg-amber-50/70 p-3 shadow-sm dark:border-amber-400/20 dark:bg-amber-400/[0.06]">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-medium uppercase tracking-wide text-amber-700/80 dark:text-amber-300/80">
              Allow a change in {approval.app ? approval.app[0].toUpperCase() + approval.app.slice(1) : 'a connected app'}?
            </p>
            <p className="mt-0.5 text-[13.5px] font-medium leading-snug text-foreground">{approval.summary}</p>
            {details.length > 0 && (
              <button type="button" onClick={() => setOpen((v) => !v)}
                className="mt-1 inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
                {open ? 'Hide details' : 'Show exactly what will be sent'}
              </button>
            )}
            <AnimatePresence initial={false}>
              {open && (
                <motion.dl
                  initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}
                  className="mt-1.5 grid max-h-48 grid-cols-[auto_1fr] gap-x-3 gap-y-1 overflow-y-auto rounded-lg bg-background/70 p-2 text-xs"
                >
                  <dt className="text-muted-foreground">tool</dt><dd className="font-mono break-all">{approval.tool}</dd>
                  {details.map(([key, value]) => (
                    <React.Fragment key={key}>
                      <dt className="text-muted-foreground">{key}</dt>
                      <dd className="whitespace-pre-wrap break-words">{value}</dd>
                    </React.Fragment>
                  ))}
                </motion.dl>
              )}
            </AnimatePresence>
            {error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" disabled={busy} onClick={() => void answer(false)}
              className="cursor-pointer rounded-lg border border-black/[0.08] px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-black/[0.04] disabled:opacity-50 dark:border-white/[0.1] dark:hover:bg-white/[0.06]">
              Decline
            </button>
            <button type="button" disabled={busy} onClick={() => void answer(true)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#18181B] px-3 py-1 text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-foreground dark:text-card dark:hover:bg-white">
              {busy && <Loader2 className="h-3 w-3 animate-spin" />}Allow
            </button>
          </div>
        </div>
      </div>
    </motion.div>
  )
}

function ToolPermissionCard({
  approval,
  onDecision
}: {
  approval: ToolApproval
  onDecision?: (decision: 'allow_once' | 'always_allow' | 'deny') => void
}): React.JSX.Element {
  const pending = approval.status === 'pending'
  const approved = approval.status === 'approved'
  return (
    <div
      data-testid="tool-permission-card"
      className="my-1.5 w-full max-w-md rounded-2xl border border-black/[0.08] bg-[#FAFAFA] p-3.5 dark:border-white/[0.09] dark:bg-background"
    >
      <div className="flex items-start gap-2.5">
        <RuneIcon name="glassShield" size={18} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-[13px] font-semibold text-[#18181B] dark:text-foreground">
              {approval.label}
            </p>
            <span
              className={cn(
                'shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                approved
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : approval.status === 'denied'
                    ? 'bg-black/[0.05] text-[#71717A] dark:bg-white/[0.07] dark:text-muted-foreground'
                    : 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
              )}
            >
              {approved
                ? approval.alwaysAllowed
                  ? 'Always allowed'
                  : 'Allowed'
                : approval.status === 'denied'
                  ? 'Skipped'
                  : 'Permission required'}
            </span>
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-[#71717A] dark:text-muted-foreground">
            {approval.reason}
          </p>
        </div>
      </div>

      {pending && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5 pt-2.5">
          <button
            type="button"
            onClick={() => onDecision?.('deny')}
            className="rounded-lg border border-black/[0.08] px-2.5 py-1 text-xs font-medium text-[#52525B] hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-muted-foreground dark:hover:bg-white/[0.06] cursor-pointer"
          >
            Skip tool
          </button>
          <button
            type="button"
            onClick={() => onDecision?.('always_allow')}
            className="rounded-lg border border-black/[0.08] px-2.5 py-1 text-xs font-medium text-[#18181B] hover:bg-black/[0.04] dark:border-white/[0.12] dark:text-foreground dark:hover:bg-white/[0.06] cursor-pointer"
          >
            Always allow
          </button>
          <button
            type="button"
            onClick={() => onDecision?.('allow_once')}
            className="rounded-lg bg-[#18181B] px-3 py-1 text-xs font-medium text-white hover:bg-[#27272A] dark:bg-foreground dark:text-card dark:hover:bg-white cursor-pointer"
          >
            Allow once
          </button>
        </div>
      )}
    </div>
  )
}

export default function ChatArea({
  headerSlot,
  activeChat,
  composerPreference,
  onComposerChange,
  onSendMessage,
  onNewChat,
  onTogglePin,
  onMessageRevealed,
  onStopSending,
  onRetryMessage,
  onCompactChat,
  onPlanStatus,
  onToolApprovalDecision,
  onLocalModelAction,
  onAppApprovalStatus,
  openThread,
  onOpenSettings,
  documentPanelOpen,
  onToggleDocumentPanel,
  activeDocumentId,
  onOpenDocument,
  onOpenDraftAsPdf
}: ChatAreaProps): React.JSX.Element {
  const [selectedModel, setSelectedModel] = useState(getDefaultModel)
  const [defaultModel, setDefaultModelState] = useState(getDefaultModel)
  const [favouriteModels, setFavouriteModels] = useState(getFavouriteModels)
  const profile = useProfile()
  const [isReasoningOpen, setIsReasoningOpen] = useState(false)
  const [reasoning, setReasoning] = useState<ReasoningLevel>(storedReasoning)
  const [allowCloud, setAllowCloud] = useState(() => localStorage.getItem('atlas.autoAllowCloud') === 'true')
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false)
  const [modelFilter, setModelFilter] = useState('')
  const [isExportingPdf, setIsExportingPdf] = useState(false)
  const [showScrollButton, setShowScrollButton] = useState(false)
  const [providerSettings, setProviderSettings] = useState<ProviderSettingsMap>({})
  const [providerLoadError, setProviderLoadError] = useState('')
  const [providerModels, setProviderModels] = useState<Record<string, string[]>>({})
  const [toolModels, setToolModels] = useState<Record<string, string[]>>({})
  const [localModels, setLocalModels] = useState<string[]>([])
  const [selection, setSelection] = useState<{ text: string; top: number; left: number } | null>(null)
  const [excludedSteps, setExcludedSteps] = useState<Record<string, number[]>>({})
  const [planNotes, setPlanNotes] = useState<Record<string, string>>({})
  const transcriptRef = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const focus = (): void => promptRef.current?.focus()
    window.addEventListener(FOCUS_COMPOSER_EVENT, focus)
    return () => window.removeEventListener(FOCUS_COMPOSER_EVENT, focus)
  }, [])

  // Only providers the user has actually connected (an API key, or "local"
  // which never needs one) show up as pickable models -- everything else
  // stays in Profile's Advanced section until it's configured there.
  useEffect(() => {
    const refresh = (): void => {
      getProviderSettings()
        .then((settings) => {
          setProviderSettings(settings)
          setProviderLoadError('')
        })
        .catch((err) => setProviderLoadError(friendlyErrorMessage(err, 'Local API unavailable.')))
      getLocalModels()
        .then((result) => setLocalModels(result.models))
        .catch(() => setLocalModels([]))
      getProviders()
        .then((items) => {
          setProviderModels(Object.fromEntries(items.map((item) => [item.provider, item.models || []])))
          setToolModels(Object.fromEntries(
            items.map((item) => [item.provider, item.capabilities?.tool_models || []])
          ))
        })
        .catch(() => {
          setProviderModels({})
          setToolModels({})
        })
    }
    refresh()
    window.addEventListener('providers:updated', refresh)
    return () => window.removeEventListener('providers:updated', refresh)
  }, [])

  const activeModels = MODELS.filter((m) => providerSettings[m.provider]?.configured).flatMap((option) => {
    if (option.provider === 'custom') return { ...option, name: providerSettings.custom?.model || option.name }
    if (option.provider === 'openai' || option.provider === 'anthropic' || option.provider === 'gemini') {
      const slugs = providerModels[option.provider] ?? []
      return slugs.length > 0
        ? slugs.map((slug) => ({
            id: `${option.provider}:${slug}`,
            provider: option.provider,
            model: slug,
            name: prettyModelName(slug),
            desc: `${option.name} · ${slug}`
          }))
        : [option]
    }
    if (option.provider !== 'local') return option
    const runtime = providerSettings.local?.runtime || 'local'
    const chatModels = localModels.filter(
      (model) => !/(embedding|embed-|unlimited-ocr|\bocr\b)/i.test(model)
    )
    return chatModels.length > 0
      ? chatModels.map((model) => localModelOption(model, runtime))
      : [option]
  })

  const handleScroll = (): void => {
    const el = scrollContainerRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    followLatest.current = distanceFromBottom <= 32
    setShowScrollButton(distanceFromBottom > 150)
    setSelection(null)
  }

  // Selection actions for text selected inside an assistant reply -- by mouse
  // or keyboard (selectionchange covers both). Escape dismisses the bar.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const update = (): void => {
      const sel = window.getSelection()
      const text = sel?.toString().trim() ?? ''
      const node = sel?.anchorNode
      const anchor = node instanceof Element ? node : node?.parentElement
      if (!sel || !text || sel.rangeCount === 0 || !anchor?.closest('[data-reply]')) {
        setSelection(null)
        return
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect()
      setSelection({ text: text.slice(0, 2000), top: Math.max(8, rect.top - 40), left: rect.left + rect.width / 2 })
    }
    const onSelectionChange = (): void => {
      clearTimeout(timer)
      timer = setTimeout(update, 150)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSelection(null)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const handleExportPdf = async (chat: Chat): Promise<void> => {
    setIsExportingPdf(true)
    try {
      const html = chatToHtml(chat.title, chat.messages)
      await window.api.exportPdf(html)
    } finally {
      setIsExportingPdf(false)
    }
  }

  // Model can be switched mid-chat; when jumping to a different chat, reflect
  // that chat's current provider instead of whatever was last picked here.
  // (Adjusting state during render on a prop change, per React's own
  // guidance, instead of a useEffect -- avoids an extra cascading render.)
  const [syncedChatId, setSyncedChatId] = useState<string | null>(null)
  const currentChatId = activeChat?.id ?? null
  if (currentChatId !== syncedChatId) {
    setSyncedChatId(currentChatId)
    if (!activeChat || (activeChat.autoModel && activeChat.messages.length === 0)) {
      // New chats start on the user's default model.
      setSelectedModel(defaultModel)
    } else if (activeChat.autoModel) {
      setSelectedModel('auto')
    } else if (activeChat.provider) {
      setSelectedModel(
        activeChat.model ? `${activeChat.provider}:${activeChat.model}` : activeChat.provider
      )
    }
  }

  // A selection that is no longer connected falls back to Auto in selectedModelObj.
  const effectiveModel = selectedModel

  // Keep scrolling inside the transcript. scrollIntoView can also move the window shell.
  useLayoutEffect(() => {
    const viewport = scrollContainerRef.current
    const transcript = transcriptRef.current
    if (!viewport || !transcript) return
    followLatest.current = true
    const scrollToLatest = (): void => {
      if (followLatest.current) viewport.scrollTop = viewport.scrollHeight
    }
    scrollToLatest()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(scrollToLatest)
    observer.observe(transcript)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [activeChat?.id])

  const handlePromptSubmit = (
    text: string,
    selectedTool: string | null,
    attachments: Attachment[],
    mode: ExecutionMode,
    draftKind: DraftKind,
    connectedApps?: string[]
  ): void => {
    onSendMessage(
      text,
      selectedTool,
      selectedModelObj.provider,
      selectedModelObj.model || null,
      attachments,
      mode,
      draftKind,
      {
        reasoning,
        allowCloud,
        ...(connectedApps?.length ? { connectedApps } : {}),
        imageProvider: activeModels.find((m) => supportsImageGeneration(m.provider))?.provider
      }
    )
  }

  const sendFollowUp = (text: string, tool: string | null = null, attachments: Attachment[] = []): void =>
    handlePromptSubmit(text, tool, attachments, 'auto', composerPreference?.draftKind ?? 'research_brief')

  const [prefill, setPrefill] = useState<{ text: string; id: number } | undefined>()

  /** instruction === null quotes the selection into the composer ("Ask"). */
  const sendSelectionAction = (instruction: string | null): void => {
    if (!selection) return
    const quote = selection.text.split('\n').map((line) => `> ${line}`).join('\n')
    setSelection(null)
    window.getSelection()?.removeAllRanges()
    if (instruction === null) setPrefill({ text: `${quote}\n\n`, id: (prefill?.id ?? 0) + 1 })
    else sendFollowUp(`${instruction}\n\n${quote}`)
  }

  const approvePlan = (message: Message, excluded: number[]): void => {
    onPlanStatus?.(message.id, 'approved')
    onComposerChange?.({ intent: 'auto' })
    const kept = planSteps(message.content)
      .filter((step) => !excluded.includes(step.number))
      .map((step) => step.number)
    const content = planWithSteps(message.content, excluded)
    const extraNote = planNotes[message.id]?.trim()
    const basePrompt = excluded.length
      ? `Approved steps ${kept.join(', ')}. Carry out only these, step by step.`
      : 'Approved. Carry out this plan now, step by step.'
    sendFollowUp(
      extraNote ? `${basePrompt}\n\nAdditional note: ${extraNote}` : basePrompt,
      // Tool-capable models execute with tools; others fall back to plain chat.
      toolCallsAvailable ? 'safeTools' : null,
      [{ kind: 'file', id: `plan-${message.id}`, name: APPROVED_PLAN_FILE, content, size: content.length }]
    )
  }

  // Custom typography parser for markdown-like formatting
  const parseMarkdownContent = (
    text: string,
    isStreaming = false,
    sources?: Message['sources'],
    attachmentSources?: Message['attachmentSources'],
    evidence?: Map<string, Evidence>
  ): React.ReactNode[] => {
    const lines = text.split('\n')
    let inCodeBlock = false
    let codeBlockLang = ''
    let codeBlockLines: string[] = []
    let listItems: string[] = []
    let listType: 'bullet' | 'number' | null = null
    let tableHeader: string[] | null = null
    let tableRows: string[][] = []
    let skipSeparatorAt = -1

    const renderedNodes: React.ReactNode[] = []

    const renderList = (key: string): React.JSX.Element | null => {
      if (listItems.length === 0) return null
      const list = (
        <ol
          key={key}
          className={cn(
            'my-3 pl-6 space-y-1 text-sm text-[#3F3F46] dark:text-foreground leading-relaxed',
            listType === 'bullet' ? 'list-disc' : 'list-decimal'
          )}
        >
          {listItems.map((item, idx) => (
            <li key={idx} className="pl-1">
              {parseInlineStyles(item)}
            </li>
          ))}
        </ol>
      )
      listItems = []
      listType = null
      return list
    }

    const renderTable = (key: string): React.JSX.Element | null => {
      if (!tableHeader) return null
      const header = tableHeader
      const rows = tableRows
      const table = (
        <div
          key={key}
          className="my-4 overflow-x-auto rounded-xl border border-[#E4E4E7] dark:border-[#27272A]"
        >
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-[#F4F4F5]/60 dark:bg-muted/60">
                {header.map((cell, i) => (
                  <th
                    key={i}
                    className="px-3 py-2 text-left font-semibold text-[#27272A] dark:text-foreground"
                  >
                    {parseInlineStyles(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri} className={ri % 2 === 1 ? 'bg-[#F4F4F5]/20 dark:bg-muted/20' : ''}>
                  {row.map((cell, ci) => (
                    <td
                      key={ci}
                      className="px-3 py-2 text-[#3F3F46] dark:text-foreground"
                    >
                      {parseInlineStyles(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      tableHeader = null
      tableRows = []
      return table
    }

    const parseInlineStyles = (content: string): React.ReactNode[] => {
      // Basic bold (**text**) and code (`code`) parser
      const parts: React.ReactNode[] = []
      let lastIndex = 0
      // While a reply streams, each new word fades up as it arrives. Keys are character
      // offsets, so words already on screen keep their node and don't animate again.
      const pushText = (text: string, offset: number): void => {
        if (!isStreaming) {
          parts.push(text)
          return
        }
        for (const word of text.matchAll(/\S+\s*|\s+/g)) {
          parts.push(<span key={`w-${offset + (word.index ?? 0)}`} className="ai-token-in">{word[0]}</span>)
        }
      }

      // Match bold, code, or a server-issued source citation.
      // S = web source, A = attached file, D = indexed-document passage, M = recalled memory.
      const regex = /(\*\*([^*]+)\*\*|`([^`]+)`|\[([SADM]\d+(?:,\s*[SADM]\d+)*)\])/g
      let match

      let index = 0
      while ((match = regex.exec(content)) !== null) {
        // Add text before match
        if (match.index > lastIndex) {
          pushText(content.substring(lastIndex, match.index), lastIndex)
        }

        const fullMatch = match[0]
        if (fullMatch.startsWith('**')) {
          // Bold
          parts.push(
            <strong key={index++} className="font-semibold text-[#18181B] dark:text-foreground">
              {match[2]}
            </strong>
          )
        } else if (fullMatch.startsWith('`')) {
          parts.push(
            <code
              key={index++}
              className="px-1.5 py-0.5 bg-[#F4F4F5] dark:bg-muted text-[#18181B] dark:text-foreground font-mono text-[11px] rounded-md border border-[#E4E4E7]/50 dark:border-[#27272A]/50"
            >
              {match[3]}
            </code>
          )
        } else if (evidence && match[4].split(/,\s*/).some((id) => evidence.has(id))) {
          const items = match[4].split(/,\s*/).map((id) => evidence.get(id)).filter((item): item is Evidence => !!item)
          const before = content.slice(0, match.index)
          const claim = before.slice(Math.max(before.search(/[^.!?]*$/), 0)).trim() || before.slice(-240)
          parts.push(<CitationPill key={`c-${match.index}`} items={items} claim={claim} onOpenThread={openThread} />)
        } else {
          for (const [position, id] of match[4].split(/,\s*/).entries()) {
            if (position) parts.push(', ')
            const source = sources?.find((s) => s.source_id === id)
            const attachment = attachmentSources?.find((s) => s.source_id === id)
            parts.push(source && /^https?:\/\//i.test(source.url) ? (
              <a key={index++} href={source.url} target="_blank" rel="noreferrer" className="text-blue-600 underline" title={source.title}>[{id}]</a>
            ) : attachment ? <span key={index++} title={`${attachment.filename}, ${attachment.section}`}>[{id}]</span> : `[${id}]`)
          }
        }
        lastIndex = regex.lastIndex
      }

      if (lastIndex < content.length) {
        pushText(content.substring(lastIndex), lastIndex)
      }

      return parts.length > 0 ? parts : [content]
    }

    const isTableRow = (l: string): boolean => /^\s*\|.*\|\s*$/.test(l)
    const isTableSeparator = (l: string): boolean =>
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l)
    const splitTableRow = (l: string): string[] =>
      l
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((cell) => cell.trim())

    lines.forEach((line, index) => {
      // Code Block trigger
      if (line.trim().startsWith('```')) {
        if (inCodeBlock) {
          // End of code block
          inCodeBlock = false
          const raw = codeBlockLines.join('\n')
          const { html, language, source } = highlightCode(raw, codeBlockLang)
          renderedNodes.push(
            <div
              key={`code-${index}`}
              className="my-4 rounded-xl border border-[#E4E4E7] dark:border-[#27272A] overflow-hidden bg-[#FFFFFF] dark:bg-card"
            >
              <div className="flex items-center justify-between pl-4 pr-2 pt-1.5 text-[10px] font-mono text-[#71717A] dark:text-muted-foreground">
                <span className=" tracking-tighter">{language}</span>
                <CopyCode source={source} />
              </div>
              <pre className="px-4 pt-2 pb-4 overflow-x-auto text-[11px] font-mono leading-relaxed">
                <code
                  className={cn('hljs', `language-${language}`)}
                  dangerouslySetInnerHTML={{ __html: html }}
                />
              </pre>
            </div>
          )
          codeBlockLines = []
          codeBlockLang = ''
        } else {
          // Start of code block -- capture the language off the fence, e.g. ```python
          inCodeBlock = true
          codeBlockLang = line.trim().slice(3).trim()
        }
        return
      }

      if (inCodeBlock) {
        codeBlockLines.push(line)
        return
      }

      // Table trigger: a "| a | b |" row immediately followed by a
      // "|---|---|" separator starts a table; keep consuming row lines
      // until one doesn't match, then flush.
      if (
        !tableHeader &&
        isTableRow(line) &&
        lines[index + 1] &&
        isTableSeparator(lines[index + 1])
      ) {
        const listNode = renderList(`list-${index}`)
        if (listNode) renderedNodes.push(listNode)
        tableHeader = splitTableRow(line)
        tableRows = []
        skipSeparatorAt = index + 1
        return
      }

      if (tableHeader) {
        if (index === skipSeparatorAt) return
        if (isTableRow(line)) {
          tableRows.push(splitTableRow(line))
          return
        }
        const tableNode = renderTable(`table-${index}`)
        if (tableNode) renderedNodes.push(tableNode)
        // fall through -- this line still needs its own normal handling
      }

      // Markdown permits up to three spaces before an ATX heading.
      const headingLine = /^ {0,3}#/.test(line) ? line.trimStart() : line
      if (headingLine.startsWith('# ')) {
        const listNode = renderList(`list-${index}`)
        if (listNode) renderedNodes.push(listNode)
        renderedNodes.push(
          <h1
            key={`h1-${index}`}
            className="text-lg font-semibold tracking-tight text-[#18181B] dark:text-foreground mt-6 mb-2"
          >
            {parseInlineStyles(headingLine.substring(2))}
          </h1>
        )
        return
      }
      if (headingLine.startsWith('## ')) {
        const listNode = renderList(`list-${index}`)
        if (listNode) renderedNodes.push(listNode)
        renderedNodes.push(
          <h2
            key={`h2-${index}`}
            className="text-base font-semibold tracking-tight text-[#18181B] dark:text-foreground mt-5 mb-2"
          >
            {parseInlineStyles(headingLine.substring(3))}
          </h2>
        )
        return
      }
      if (headingLine.startsWith('### ')) {
        const listNode = renderList(`list-${index}`)
        if (listNode) renderedNodes.push(listNode)
        renderedNodes.push(
          <h3
            key={`h3-${index}`}
            className="text-[15px] font-semibold tracking-tight text-[#18181B] dark:text-foreground mt-4 mb-1.5"
          >
            {parseInlineStyles(headingLine.substring(4))}
          </h3>
        )
        return
      }
      const deeperHeading = /^(#{4,6}) (.+)$/.exec(headingLine)
      if (deeperHeading) {
        const Tag = `h${deeperHeading[1].length}` as 'h4' | 'h5' | 'h6'
        const listNode = renderList(`list-${index}`)
        if (listNode) renderedNodes.push(listNode)
        renderedNodes.push(
          <Tag key={`h${deeperHeading[1].length}-${index}`}
            className="mt-3 mb-1.5 text-sm font-semibold text-[#18181B] dark:text-foreground">
            {parseInlineStyles(deeperHeading[2])}
          </Tag>
        )
        return
      }

      // Lists: Bullets
      if (line.trim().startsWith('- ') || line.trim().startsWith('* ')) {
        if (listType !== 'bullet') {
          const listNode = renderList(`list-${index}`)
          if (listNode) renderedNodes.push(listNode)
          listType = 'bullet'
        }
        listItems.push(line.trim().substring(2))
        return
      }

      // Lists: Numbered
      if (/^\d+\.\s/.test(line.trim())) {
        if (listType !== 'number') {
          const listNode = renderList(`list-${index}`)
          if (listNode) renderedNodes.push(listNode)
          listType = 'number'
        }
        const contentStr = line.trim().replace(/^\d+\.\s/, '')
        listItems.push(contentStr)
        return
      }

      // Regular line
      if (line.trim() === '') {
        const listNode = renderList(`list-${index}`)
        if (listNode) renderedNodes.push(listNode)
        renderedNodes.push(<div key={`empty-${index}`} className="h-2" />)
      } else {
        const listNode = renderList(`list-${index}`)
        if (listNode) renderedNodes.push(listNode)
        renderedNodes.push(
          <p
            key={`p-${index}`}
            className="text-sm md:text-sm text-[#3F3F46] dark:text-foreground leading-relaxed my-2"
          >
            {parseInlineStyles(line)}
          </p>
        )
      }
    })

    // Render any remaining list or table
    // An unfinished fenced block used to disappear until its closing fence
    // arrived, making code responses look stuck while streaming. Show a stable
    // placeholder instead, then render the highlighted block once complete.
    if (inCodeBlock && isStreaming) {
      renderedNodes.push(<CodeBlockSkeleton key="code-streaming" language={codeBlockLang} />)
    }

    const finalListNode = renderList(`list-final`)
    if (finalListNode) renderedNodes.push(finalListNode)
    const finalTableNode = renderTable(`table-final`)
    if (finalTableNode) renderedNodes.push(finalTableNode)

    return renderedNodes
  }

  /** The answer text + latency/copy footer, shared between the default
   * assistant bubble and the Plan-mode card (Plan mode only changes the
   * framing around this, not the content itself). */
  const renderReplyBody = (
    message: Message,
    isStreaming: boolean,
    retry?: { onClick?: () => void; blockedReason?: string }
  ): React.JSX.Element => {
    // Chat answers get document passages through memory recall; agent runs report them as
    // evidence. Either way they are cited [D#] and labelled with file and page.
    const documentEvidence = [
      ...(message.attachmentSources?.filter((item) => item.source_id.startsWith('D')) ?? []),
      ...(message.memory?.documents?.map((doc) => ({
        source_id: doc.source_id,
        filename: doc.name,
        section: doc.page ? `page ${doc.page}` : 'indexed document'
      })) ?? [])
    ].filter((item, index, all) => all.findIndex((other) => other.source_id === item.source_id) === index)
    const fileEvidence = message.attachmentSources?.filter((item) => item.source_id.startsWith('A'))
    // Recalled memories are cited [M#]: chat answers carry them in message.memory, agent runs as
    // attachment events. Either way the chip names the chat and the date it was said.
    const memoryEvidence = [
      ...(message.memory?.hits ?? []).filter((hit) => hit.source_id).map((hit) => ({
        source_id: hit.source_id as string,
        filename: hit.same_thread ? 'This chat' : 'Earlier chat',
        section: hit.created_at?.slice(0, 10) || 'memory',
        thread_id: hit.thread_id
      })),
      ...(message.attachmentSources?.filter((item) => item.source_id.startsWith('M'))
        .map((item) => ({ ...item, thread_id: undefined as string | undefined })) ?? [])
    ].filter((item, index, all) => all.findIndex((other) => other.source_id === item.source_id) === index)
    const evidence = buildEvidence(message)
    const citedEvidence = citedIds(normalizeCitations(message.content, evidence)).map((id) => evidence.get(id)).filter((item): item is Evidence => !!item)
    return (
    <>
      {message.localOffline && (
        <LocalModelCard card={message.localOffline}
          onAction={(action) => onLocalModelAction?.(message.id, action)} />
      )}
      {message.toolApproval && (
        <ToolPermissionCard
          approval={message.toolApproval}
          onDecision={(decision) => onToolApprovalDecision?.(message.id, decision)}
        />
      )}
      {message.content && (
        <div data-reply className="selectable-text prose prose-neutral dark:prose-invert max-w-none text-[#27272A] dark:text-foreground">
          <TypewriterText
            text={message.content}
            animate={!!message.isNew}
            isStreaming={isStreaming}
            onDone={() => onMessageRevealed(message.id)}
            render={(text) => parseMarkdownContent(normalizeCitations(text, evidence), isStreaming, message.sources,
              [...(fileEvidence ?? []), ...documentEvidence, ...memoryEvidence], evidence)}
          />
        </div>
      )}
      {message.document && (
        <DocumentMessageCard
          doc={message.document}
          isOpen={!!activeDocumentId && message.document.docId === activeDocumentId}
          onOpen={onOpenDocument}
        />
      )}
      {!isStreaming && (
        <SourcesStrip items={citedEvidence} grounding={groundingOf(message)} onOpenThread={openThread} />
      )}
      {message.draft && <DocumentDraftReview draft={message.draft} content={message.content} onOpenAsPdf={onOpenDraftAsPdf} />}
      {message.runStatus === 'partial' && (
        <p className="text-xs text-amber-700 dark:text-amber-300">Partial research: {message.runPhase || 'some evidence was unavailable'}</p>
      )}
      {message.retryError && (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
          Retry failed, showing the original reply: {message.retryError}
        </p>
      )}
      {message.modelFallback && (
        <p role="status" className="text-xs text-[#71717A] dark:text-muted-foreground"
          title={`${message.modelFallback.from} → ${message.modelFallback.to}`}>
          Answered by {message.modelFallback.to.split(':').slice(1).join(':') || message.modelFallback.to}:{' '}
          {message.modelFallback.from.split(':').slice(1).join(':') || message.modelFallback.from}{' '}
          {FALLBACK_REASONS[message.modelFallback.reason] ?? 'was unavailable'}.
        </p>
      )}
      <MemoryUsed memory={message.memory} openThread={openThread} />
      {message.appApprovals?.some((x) => x.status === 'approved' || x.status === 'declined') && (
        <ul className="space-y-0.5 text-xs text-muted-foreground" aria-label="Changes in your apps">
          {message.appApprovals.filter((x) => x.status === 'approved' || x.status === 'declined').map((x) => (
            <li key={x.callId} className="flex items-center gap-1.5">
              <span className={cn('h-1.5 w-1.5 rounded-full', x.status === 'approved' ? 'bg-emerald-500' : 'bg-zinc-400')} />
              {x.status === 'declined' ? 'Declined: ' : x.automatic ? 'Done without asking: ' : 'Approved: '}{x.summary}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1.5 flex items-center justify-between">
        <span className="text-[10px] text-[#A1A1AA] dark:text-[#71717A]">
          {typeof message.latencyMs === 'number' ? `${(message.latencyMs / 1000).toFixed(1)}s` : ''}
        </span>
        {!isStreaming && (
          <ReplyActions
            messageId={message.id}
            content={message.content}
            title={questionFor(message.id)}
            retry={retry}
            onSaveMarkdown={() => downloadMarkdown(questionFor(message.id).slice(0, 60) || 'Atlas reply', message.content)}
            details={() => agentDetails(message)}
          />
        )}
      </div>
    </>
    )
  }

  const MODE_LABELS: Record<string, string> = {
    searchWeb: 'Web search', deepResearch: 'Deep research', thinkLonger: 'Plan', writeCode: 'Write code',
    draftDocument: 'Draft document', safeTools: 'Tools and apps'
  }
  /** The user's question a reply answers (for sharing and file names). */
  const questionFor = (messageId: string): string => {
    const messages = activeChat?.messages ?? []
    const index = messages.findIndex((m) => m.id === messageId)
    return [...messages.slice(0, Math.max(0, index))].reverse().find((m) => m.sender === 'user')?.content.trim() ?? ''
  }
  /** Everything the "View agent details" dialog shows for one reply. */
  const agentDetails = (message: Message): AgentDetails => {
    const messages = activeChat?.messages ?? []
    const index = messages.findIndex((m) => m.id === message.id)
    const ask = [...messages.slice(0, Math.max(0, index))].reverse().find((m) => m.sender === 'user')
    const grounding = groundingOf(message)
    const reasoningMatch = message.routeReason?.match(/\b(none|low|medium|high|max)\s+reasoning\b/i)
    return {
      model: message.model || message.provider || 'unknown',
      provider: PROVIDER_NAMES[message.provider ?? ''] ?? message.provider ?? 'unknown',
      route: message.routeReason,
      mode: MODE_LABELS[message.tool ?? ''] ?? (ask?.request?.mode === 'auto' || !ask?.request ? 'Chat' : String(ask.request.mode)),
      reasoning: reasoningMatch?.[1] ?? ask?.request?.reasoning,
      latencyMs: message.latencyMs,
      fallback: message.modelFallback
        ? `${message.modelFallback.from} → ${message.modelFallback.to} (${FALLBACK_REASONS[message.modelFallback.reason] ?? 'was unavailable'})`
        : undefined,
      status: message.runStatus === 'partial' ? `Partial: ${message.runPhase || 'some evidence was unavailable'}` : message.runStatus ? 'Completed' : undefined,
      context: { kinds: contextKinds, used: contextUsed, window: meterWindow },
      memory: {
        hits: (message.memory?.hits ?? []).map((h) => ({ id: h.source_id, text: h.text, when: h.created_at })),
        facts: message.memory?.facts ?? [],
        documents: (message.memory?.documents ?? []).map((d) => `${d.name}${d.page ? `, page ${d.page}` : ''}`)
      },
      sources: [
        ...(message.sources ?? []).map((src) => ({ id: src.source_id, title: src.title, host: src.host })),
        ...(message.attachmentSources ?? []).map((a) => ({ id: a.source_id, title: a.filename, host: a.section }))
      ],
      queries: message.queries ?? [],
      steps: (message.trace ?? []).map((t) => ({ label: t.label, status: t.status, detail: t.detail })),
      grounding: grounding && grounding.checked
        ? `${grounding.supported} of ${grounding.checked} cited claims supported${grounding.unsupported ? `, ${grounding.unsupported} not found in sources` : ''}`
        : undefined
    }
  }

  // What the next turn sends, per kind: the same history window Home sends (not the whole
  // chat), the files and recall the last turn carried, and tool definitions plus results.
  const contextKinds: ContextKind[] = (() => {
    const messages = activeChat?.messages ?? []
    const sent = conversationHistory(messages, activeChat?.compaction)
    const lastReply = [...messages].reverse().find((m) => m.sender === 'assistant')
    const lastAsk = [...messages].reverse().find((m) => m.sender === 'user')
    const memory = lastReply?.memory
    const images = (lastAsk?.attachments ?? []).filter((a) => a.kind === 'image').length
    const fileChars = (lastAsk?.attachments ?? []).reduce((n, a) => n + (a.kind === 'file' ? a.chars ?? 0 : 0), 0)
    const usedTools = !!(lastReply?.trace?.length || lastReply?.sources?.length || lastReply?.tool)
    const toolResults = (lastReply?.sources ?? []).map((s) => `${s.title} ${s.snippet ?? ''}`).join(' ') +
      (lastReply?.trace ?? []).map((t) => `${t.label} ${t.detail ?? ''}`).join(' ')
    return [
      { id: 'sys', name: 'System', tokens: messages.length ? 900 : 0 },
      { id: 'tools', name: 'Tools', tokens: usedTools ? 1400 + estimateTokens(toolResults) : 0 },
      { id: 'mem', name: 'Memory', tokens: estimateTokens([...(memory?.hits ?? []).map((h) => h.text), ...(memory?.facts ?? [])].join(' ')) },
      { id: 'files', name: 'Files', tokens: Math.ceil(fileChars / 4) + estimateTokens((memory?.documents ?? []).map((d) => d.excerpt).join(' ')) + images * 800 },
      { id: 'chat', name: 'Chat', tokens: estimateTokens(sent.map((t) => t.content).join(' ')) }
    ]
  })()
  const contextUsed = contextKinds.reduce((sum, kind) => sum + kind.tokens, 0)
  const canCompact = !!activeChat && !activeChat.isSending && !activeChat.isCompacting &&
    compactableMessages(activeChat.messages, activeChat.compaction).length >= 2
  const allToasts = useToasts((state) => state.toasts)
  const dismissToast = useToasts((state) => state.dismiss)
  const chatToasts = toastsFor(allToasts, activeChat?.id)

  const selectedModelObj = effectiveModel === 'auto'
    ? AUTO_MODEL
    : activeModels.find((m) => m.id === effectiveModel) ||
      activeModels.find((m) => m.provider === effectiveModel) ||
      AUTO_MODEL
  const isAuto = selectedModelObj.id === 'auto'
  // The newest app change still waiting on the user, shown above the composer.
  const pendingApproval = (() => {
    const messages = activeChat?.messages ?? []
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - 4); i -= 1) {
      const approval = messages[i].appApprovals?.find((a) => a.status === 'pending' || a.status === 'sending')
      if (approval) return { messageId: messages[i].id, approval }
    }
    return null
  })()
  // Auto has no window of its own: measure against the model that answered last.
  const lastRouted = [...(activeChat?.messages ?? [])].reverse().find((m) => m.sender === 'assistant' && m.provider)
  const meterProvider = isAuto ? (lastRouted?.provider ?? activeChat?.provider ?? 'local') : selectedModelObj.provider
  const meterModel = isAuto ? (lastRouted?.model ?? activeChat?.model ?? null) : (selectedModelObj.model || activeChat?.model || null)
  const meterWindow = useContextWindow(meterProvider, meterModel)
  const visibleModels = activeModels.filter((model) =>
    `${model.name} ${model.model ?? ''} ${model.desc}`.toLowerCase().includes(modelFilter.trim().toLowerCase())
  )
  const favouriteVisible = visibleModels.filter((m) => favouriteModels.includes(m.id))
  const otherVisible = visibleModels.filter((m) => !favouriteModels.includes(m.id))
  const makeDefault = (id: string): void => {
    const next = defaultModel === id ? 'auto' : id
    saveDefaultModel(next)
    setDefaultModelState(next)
  }
  const modelRow = (model: (typeof activeModels)[number]): React.JSX.Element => {
    const favourite = favouriteModels.includes(model.id)
    const isDefault = defaultModel === model.id
    return (
      <div key={model.id} className="group relative flex items-center rounded-lg hover:bg-[#F4F4F5] dark:hover:bg-muted">
        <button
          type="button"
          aria-label={model.name}
          aria-pressed={selectedModelObj.id === model.id}
          onClick={() => {
            setSelectedModel(model.id)
            setIsModelDropdownOpen(false)
            setModelFilter('')
          }}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 p-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ModelProviderLogo provider={model.provider} model={model.model} size={16} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate">{model.name}</span>
              {isDefault && <span className="shrink-0 rounded bg-[#E4E4E7] px-1 py-px text-[9.5px] font-medium text-[#52525B] dark:bg-white/10 dark:text-muted-foreground">Default</span>}
            </span>
            {model.model && model.model !== model.name && (
              <span className="block truncate font-mono text-[10.5px] text-[#A1A1AA]">{model.model}</span>
            )}
          </span>
          {selectedModelObj.id === model.id && <Check size={14} aria-hidden="true" className="shrink-0" />}
        </button>
        <span className="flex shrink-0 items-center pr-1">
          <button type="button" onClick={() => makeDefault(model.id)}
            aria-label={isDefault ? 'Stop using as default model' : 'Set as default model'}
            title={isDefault ? 'Default for new chats (click to use Auto)' : 'Set as default for new chats'}
            className="hidden cursor-pointer rounded-md px-1.5 py-1 text-[10.5px] font-medium text-[#71717A] hover:bg-black/[0.06] hover:text-foreground group-hover:block group-focus-within:block dark:hover:bg-white/10">
            {isDefault ? 'Unset' : 'Set default'}
          </button>
          <button type="button" onClick={() => setFavouriteModels(toggleFavouriteModel(model.id))}
            aria-label={favourite ? 'Remove from favourites' : 'Add to favourites'}
            aria-pressed={favourite} title={favourite ? 'Remove from favourites' : 'Add to favourites'}
            className={cn('cursor-pointer rounded-md p-1 hover:bg-black/[0.06] dark:hover:bg-white/10',
              favourite ? 'text-amber-500' : 'text-[#A1A1AA] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100')}>
            <Star size={13} fill={favourite ? 'currentColor' : 'none'} />
          </button>
        </span>
      </div>
    )
  }
  const modelPicker = (
    <Popover.Root
      open={isModelDropdownOpen}
      onOpenChange={(open) => {
        setIsModelDropdownOpen(open)
        if (!open) setModelFilter('')
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          onClick={() => setIsModelDropdownOpen(true)}
          aria-label={`Model: ${activeModels.length ? selectedModelObj.name : 'Choose model'}`}
          title="Switch model for the next message"
          className="flex h-8 min-w-0 max-w-48 border border-border/60 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-sm text-[#27272A] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-[state=open]:bg-[#F4F4F5] dark:text-foreground dark:hover:bg-muted dark:data-[state=open]:bg-[#27272A]"
        >
          {activeModels.length > 0 && (
            isAuto
              ? <Sparkles size={13} aria-hidden="true" className="shrink-0 text-[#71717A] dark:text-muted-foreground" />
              : <ModelProviderLogo provider={selectedModelObj.provider} model={selectedModelObj.model} size={14} />
          )}
          <span className="truncate">{activeModels.length ? selectedModelObj.name : 'Choose model'}</span>
          <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-[#71717A]" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-label="Choose model"
          className="no-scrollbar z-50 max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-[#E4E4E7] bg-[#FFFFFF] p-2 shadow-[0_12px_40px_rgba(0,0,0,0.08)] text-[#27272A] shadow-md outline-none dark:border-[#27272A] dark:bg-card dark:text-foreground motion-safe:animate-in motion-safe:fade-in"
        >
          <p className="px-2 pb-2 text-xs font-medium text-[#71717A] dark:text-muted-foreground">Model</p>
          <button
            type="button"
            aria-label="Auto"
            aria-pressed={isAuto}
            disabled={activeModels.length === 0}
            onClick={() => setSelectedModel('auto')}
            className="group mb-1 flex w-full items-center gap-2 rounded-lg p-2 text-left text-sm hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 dark:hover:bg-muted"
          >
            <Sparkles size={16} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">Auto
                {defaultModel === 'auto' && <span className="rounded bg-[#E4E4E7] px-1 py-px text-[9.5px] font-medium text-[#52525B] dark:bg-white/10 dark:text-muted-foreground">Default</span>}
              </span>
              <span className="block text-[11px] text-[#71717A] dark:text-muted-foreground">
                {allowCloud ? 'Local first, then connected cloud models' : 'Local models only'}
              </span>
            </span>
            {isAuto && <Check size={14} aria-hidden="true" />}
          </button>
          {isAuto && (
            <label className="mb-2 flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs">
              <span>Allow cloud models in Auto</span>
              <Switch
                aria-label="Allow cloud models in Auto"
                checked={allowCloud}
                onCheckedChange={(checked) => {
                  setAllowCloud(checked)
                  localStorage.setItem('atlas.autoAllowCloud', String(checked))
                }}
              />
            </label>
          )}
          <div className="flex items-center gap-2 rounded-lg border border-[#E4E4E7] px-2 dark:border-[#4d4d4d]">
            <Search size={15} className="shrink-0 text-[#71717A]" aria-hidden="true" />
            <input
              type="search"
              aria-label="Filter models"
              placeholder="Filter models"
              value={modelFilter}
              onChange={(event) => setModelFilter(event.target.value)}
              className="min-w-0 w-full bg-transparent py-2 text-sm outline-none"
            />
          </div>
          <div className="thin-scrollbar -mr-1 mt-1 max-h-72 overflow-y-auto pr-1">
            {visibleModels.length > 0 ? (
              <>
                {favouriteVisible.length > 0 && (
                  <>
                    <p className="px-2 pb-0.5 pt-1.5 text-[10.5px] font-medium uppercase tracking-wide text-[#A1A1AA]">Favourites</p>
                    {favouriteVisible.map(modelRow)}
                    {otherVisible.length > 0 && <p className="px-2 pb-0.5 pt-2 text-[10.5px] font-medium uppercase tracking-wide text-[#A1A1AA]">All models</p>}
                  </>
                )}
                {otherVisible.map(modelRow)}
              </>
            ) : (
              <p className="p-2 text-xs text-[#71717A] dark:text-muted-foreground">
                {activeModels.length === 0 ? 'No providers connected — add one in Profile > Advanced.' : 'No matching models.'}
              </p>
            )}
          </div>
          <div className="mt-1 pt-1">
            <Popover.Root open={isReasoningOpen} onOpenChange={setIsReasoningOpen}>
              <Popover.Trigger asChild>
                <button type="button" aria-label="Reasoning"
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg p-2 text-left text-sm hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-[#F4F4F5] dark:hover:bg-muted dark:data-[state=open]:bg-[#27272A]">
                  <BrainCircuit size={16} aria-hidden="true" />
                  <span className="flex-1">{isAuto ? 'Reasoning limit' : 'Reasoning'}</span>
                  <span className="text-xs capitalize text-[#71717A] dark:text-muted-foreground">{reasoning}</span>
                  <ChevronRight size={14} aria-hidden="true" className="text-[#A1A1AA]" />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content side="right" align="end" sideOffset={10} collisionPadding={12} aria-label="Reasoning effort"
                  className="z-50 w-80 rounded-2xl border border-[#E4E4E7] bg-white p-2 shadow-[0_12px_40px_rgba(0,0,0,0.08)] outline-none dark:border-[#27272A] dark:bg-card motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-left-1">
                  <AiEffortSlider
                    value={reasoning}
                    title={isAuto ? 'Reasoning limit' : 'Reasoning effort'}
                    note={isAuto ? 'Auto picks less for simple messages and never goes above this.' : undefined}
                    onChange={(level) => {
                      setReasoning(level)
                      localStorage.setItem('atlas.reasoning', level)
                    }}
                  />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
  const providerDefaults: Record<string, string> = {
    openai: 'gpt-4o', anthropic: 'claude-sonnet-4-5', gemini: 'gemini-2.5-flash'
  }
  const supportsTools = (option: ModelOption): boolean =>
    (toolModels[option.provider] || []).includes(option.model || providerDefaults[option.provider] || '')
  // Auto can only reach a tool-capable model when cloud is allowed (local has no verified tool contract).
  const toolCallsAvailable = isAuto
    ? allowCloud && activeModels.some(supportsTools)
    : supportsTools(selectedModelObj)
  const imageGenerationAvailable = isAuto
    ? activeModels.some((m) => supportsImageGeneration(m.provider))
    : supportsImageGeneration(selectedModelObj.provider)

  // The context-window ring lives in the composer, next to the model it describes.
  const contextMeterNode = activeChat && activeChat.messages.length > 0 ? (
            <PopoverPrimitive.Root>
              <PopoverPrimitive.Trigger asChild>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.92 }}
                  transition={spring.snappy}
                  aria-label="Context window usage"
                  title="Context window"
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[11px] tabular-nums text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#27272A] dark:text-muted-foreground dark:hover:bg-muted dark:hover:text-foreground"
                >
                  <ContextRing used={contextUsed} window={meterWindow} />
                </motion.button>
              </PopoverPrimitive.Trigger>
              <PopoverPrimitive.Portal>
                <PopoverPrimitive.Content side="top" align="end" sideOffset={8} className="z-50 outline-none">
                  <motion.div initial={{ opacity: 0, y: 6, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={spring.snappy}>
                    <ContextMeter
                      kinds={contextKinds}
                      window={meterWindow}
                      modelLabel={isAuto ? `Auto · ${meterModel?.split('/').pop() ?? meterProvider}` : selectedModelObj.name}
                      actions={[
                        ...(onCompactChat && activeChat ? [{
                          label: activeChat.isCompacting ? 'Compacting…' : 'Compact',
                          quiet: true,
                          disabled: !canCompact,
                          title: canCompact
                            ? 'Summarize older messages into a short brief to free up context'
                            : 'Nothing older to compact yet',
                          onClick: () => onCompactChat(activeChat.id)
                        }] : []),
                        { label: 'New chat', onClick: onNewChat }
                      ]}
                      note={activeChat?.compaction
                        ? `${activeChat.compaction.messages} earlier messages are summarized into a brief.`
                        : 'Older messages are summarized automatically when the chat outgrows its history.'}
                    />
                  </motion.div>
                </PopoverPrimitive.Content>
              </PopoverPrimitive.Portal>
            </PopoverPrimitive.Root>
  ) : null

  const header = (
    <header className="window-header flex h-11 min-w-0 w-full shrink-0 items-center gap-2">
      <Popover.Root>
        <Popover.Trigger asChild>
          <button className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/5">
            <span className="truncate">{activeChat?.title || 'New Session'}</span><ChevronDown size={13} className="shrink-0 opacity-60" />
          </button>
        </Popover.Trigger>
        <Popover.Portal><Popover.Content align="start" sideOffset={5} className="window-menu">
          <Popover.Close asChild><button onClick={onNewChat}>New Chat</button></Popover.Close>
          {activeChat && <Popover.Close asChild><button onClick={() => onTogglePin(activeChat.id)}>{activeChat.isPinned ? 'Unpin Chat' : 'Pin Chat'}</button></Popover.Close>}
        </Popover.Content></Popover.Portal>
      </Popover.Root>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <button className="window-tool" title="Export as PDF" aria-label="Export as PDF"
          disabled={!activeChat?.messages.length || isExportingPdf} onClick={() => activeChat && void handleExportPdf(activeChat)}>
          <HugeiconsIcon icon={Share01Icon} size={16} />
        </button>
        <Popover.Root>
          <Popover.Trigger asChild><button className="window-tool" title="Appearance" aria-label="Appearance"><SlidersHorizontal size={16} /></button></Popover.Trigger>
          <Popover.Portal><Popover.Content align="end" sideOffset={8} collisionPadding={12}
            className="z-50 flex w-44 items-center justify-between gap-4 rounded-xl bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg">
            <span className="font-medium">Theme</span>
            <ThemeSwitch className="size-8 bg-secondary hover:bg-accent dark:hover:bg-accent" />
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <button type="button" className="window-tool" onClick={onToggleDocumentPanel} aria-label="Toggle file panel"
          title="Toggle file panel" aria-expanded={!!documentPanelOpen}><PanelRight size={16} /></button>
      </div>
    </header>
  )

  return (
    <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-clip bg-white dark:bg-background">
      {headerSlot ? createPortal(header, headerSlot) : header}
      {providerLoadError && (
        <p role="alert" className="px-4 py-2 text-xs text-red-600">
          {providerLoadError}
        </p>
      )}

      {/* Activity toasts for this chat, top-right under the header */}
      <div className="pointer-events-none absolute right-4 top-2 z-30 [&>*]:pointer-events-auto">
        <ActivityToaster
          placement="top"
          width={340}
          toasts={chatToasts}
          onDismiss={(id) => dismissToast(id)}
        />
      </div>

      {/* Main Messaging Area */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain no-scrollbar py-6 md:py-4 px-4 md:px-8"
      >
        <div ref={transcriptRef} className="mx-auto flex min-h-full max-w-3xl flex-col">
          {!activeChat || activeChat.messages.length === 0 ? (
            /* Empty State: Premium Minimal Welcome Screen */
            <div className="flex-1 flex flex-col justify-center items-center text-center w-full space-y-4 select-none">
              <div className="max-w-xl space-y-4">
                {/* Clean large icon logo */}

                <h1 className="mb-6 text-[28px] font-normal tracking-tight text-[#18181B] dark:text-foreground">
                  {profile.name ? `How can I help, ${profile.name.split(' ')[0]}?` : 'How can I help you?'}
                </h1>
              </div>

              {/* Render centered PromptBox when chat has no messages */}
              <div className="w-full max-w-3xl">
                <PromptBox
                  onSubmitPrompt={handlePromptSubmit}
                  modelPicker={modelPicker}
                  contextMeter={contextMeterNode}
                  canSend={activeModels.length > 0}
                  toolCallsAvailable={toolCallsAvailable}
                  imageGenerationAvailable={imageGenerationAvailable}
                  intent={composerPreference?.intent}
                  draftKind={composerPreference?.draftKind}
                  onIntentChange={(intent: ChatIntent) => onComposerChange?.({ intent })}
                  onDraftKindChange={(draftKind) => onComposerChange?.({ draftKind })}
                  onOpenConnections={() => onOpenSettings?.()}
                />
                <Suggestions items={SUGGESTIONS} onPick={(prompt) => sendFollowUp(prompt)} />
              </div>

              {/* Grid of Starters
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full text-left pt-2">
                {STARTER_PROMPTS.map((starter, idx) => (
                  <button
                    key={idx}
                    onClick={() => {
                      if (!activeChat) {
                        onNewChat()
                        // Small timeout to let new chat instantiate before sending
                        setTimeout(() => onSendMessage(starter.prompt, false), 50)
                      } else {
                        onSendMessage(starter.prompt, false)
                      }
                    }}
                    className="p-3.5 rounded-xl border border-[#E4E4E7] hover:border-[#D1CFCB] bg-[#FFFFFF] hover:bg-[#F4F4F5]/40 transition-all cursor-pointer flex flex-col text-left group"
                  >
                    <span className="text-sm font-semibold text-[#27272A] group-hover:underline">
                      {starter.title}
                    </span>
                    <span className="text-[10px] text-[#71717A] mt-1.5 line-clamp-2 leading-relaxed">
                      {starter.prompt}
                    </span>
                  </button>
                ))}
              </div> */}
            </div>
          ) : (
            /* Messages List */
            <div className="flex-1 space-y-6">
              {/* The streaming assistant message is pushed (with empty
                  content) before any tokens arrive, then grows in place --
                  once it has real content, the "still thinking" placeholder
                  below would just be a redundant second "response" sitting
                  under the one already streaming in, so hide it as soon as
                  real text starts showing. */}
              {(() => {
                const lastMessage = activeChat.messages[activeChat.messages.length - 1]
                const showPendingIndicator =
                  activeChat.isSending &&
                  (!lastMessage || lastMessage.sender !== 'assistant' || (lastMessage.content === '' && !lastMessage.thinking))

                return (
                  <>
                    {activeChat.messages.map((message, messageIndex) => {
                      const isStreamingMessage =
                        !!activeChat.isSending &&
                        message.sender === 'assistant' &&
                        message.id === lastMessage?.id
                      const isSettledLast = !activeChat.isSending && message.id === lastMessage?.id
                      const prompt = activeChat.messages[messageIndex - 1]
                      const retry = isSettledLast && message.sender === 'assistant' && prompt?.sender === 'user'
                        ? prompt.attachments?.length
                          // Attachment contents aren't stored with the chat, so this
                          // turn can't be replayed faithfully.
                          ? { blockedReason: "Can't retry: attachments aren't stored with the chat" }
                          : { onClick: onRetryMessage && (() => onRetryMessage(message.id)) }
                        : undefined
                      const runsApprovedPlan = prompt?.attachments?.some(
                        (att) => att.kind === 'file' && att.name === APPROVED_PLAN_FILE
                      )
                      const steps = message.tool === 'thinkLonger' ? planSteps(message.content) : []
                      const excluded = excludedSteps[message.id] || []

                      // The empty placeholder pushed before any tokens arrive would
                      // otherwise render as its own near-empty bubble alongside the
                      // "Thinking..." indicator below -- skip it until real content
                      // (or an error) lands, since the indicator already covers this state.
                      if (isStreamingMessage && message.content === '' && !message.thinking && !message.document && !message.toolApproval && !message.localOffline) return null

                      return (
                        <div
                          key={message.id}
                          className={cn(
                            'flex gap-3.5 md:gap-5 pb-4',
                            message.sender === 'user' ? 'justify-end' : 'justify-start',
                            // Only turns of the live exchange animate, not history on chat switch.
                            messageIndex >= activeChat.messages.length - 2 && (activeChat.isSending || message.isNew) && 'message-in'
                          )}
                        >
                          {message.sender === 'assistant' && (
                            <div className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 select-none">
                              <HugeiconsIcon icon={Message01Icon} size={16} className="text-[#71717A] dark:text-muted-foreground" />
                            </div>
                          )}

                          <div
                            className={cn(
                              'max-w-[85%] md:max-w-[75%]',
                              message.sender === 'user'
                                ? 'bg-[#F4F4F5] dark:bg-muted border border-[#E4E4E7]/50 dark:border-[#27272A] px-4 py-2 rounded-2xl text-[#27272A] dark:text-foreground'
                                : 'flex-1'
                            )}
                          >
                            {message.sender === 'user' ? (
                              <>
                                <AttachmentBlocks attachments={message.attachments} />
                                {message.content && (
                                  <p className="selectable-text text-sm md:text-sm leading-relaxed whitespace-pre-wrap">
                                    {message.content.replace(/^\[Use connected apps: [^\]\n]+\]\r?\n/, '')}
                                  </p>
                                )}
                              </>
                            ) : message.tool === 'thinkLonger' ? (
                              <>
                                <AttachmentBlocks attachments={message.attachments} />
                                <ToolTrace steps={message.trace} streaming={isStreamingMessage} />
                                <ReasoningTrace text={message.thinking} running={isStreamingMessage && !message.content} />
                                <Plan key={message.planStatus === 'dismissed' ? 'closed' : 'open'}
                                  defaultOpen={message.planStatus !== 'dismissed'} isStreaming={isStreamingMessage}>
                                  <PlanHeader className="items-center gap-2 pb-3">
                                    <div className="flex min-w-0 items-center gap-2">
                                      <RuneIcon name="glassClipboard" size={16} />
                                      <PlanTitle>{message.planStatus ? `Plan \u00b7 ${message.planStatus}` : 'Plan mode'}</PlanTitle>
                                      <span
                                        className={cn(
                                          'rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                                          message.planStatus === 'approved'
                                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                            : message.planStatus === 'dismissed'
                                              ? 'bg-black/[0.05] text-[#71717A] dark:bg-white/[0.07] dark:text-muted-foreground'
                                              : message.planStatus === 'revising'
                                                ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                                : 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
                                        )}
                                      >
                                        {message.planStatus === 'approved'
                                          ? 'Approved'
                                          : message.planStatus === 'dismissed'
                                            ? 'Dismissed'
                                            : message.planStatus === 'revising'
                                              ? 'Revising'
                                              : isStreamingMessage
                                                ? 'Drafting'
                                                : 'Awaiting approval'}
                                      </span>
                                    </div>
                                    <PlanTrigger />
                                  </PlanHeader>
                                  <PlanContent className="pt-3">
                                    {renderReplyBody(message, isStreamingMessage, retry)}
                                  </PlanContent>
                                  {isSettledLast && !message.planStatus && message.content &&
                                    !message.content.startsWith('**Error:**') && (
                                    <PlanFooter className="flex-col items-stretch gap-3">
                                      {steps.length > 1 && (
                                        <fieldset className="space-y-1">
                                          <legend className="mb-1.5 text-[11px] font-medium text-[#71717A] dark:text-muted-foreground">Steps to run</legend>
                                          {steps.map((step) => (
                                            <label key={step.number} className="flex cursor-pointer items-start gap-2.5 rounded-xl px-2.5 py-1.5 text-xs transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
                                              <input type="checkbox" className="mt-0.5 accent-[#18181B] dark:accent-[#FAFAFA]"
                                                checked={!excluded.includes(step.number)}
                                                onChange={(event) => setExcludedSteps((prev) => ({
                                                  ...prev,
                                                  [message.id]: event.target.checked
                                                    ? excluded.filter((n) => n !== step.number)
                                                    : [...excluded, step.number]
                                                }))} />
                                              <span className={cn('line-clamp-2 leading-relaxed', excluded.includes(step.number) && 'text-[#A1A1AA] line-through')}>{step.number}. {step.text}</span>
                                            </label>
                                          ))}
                                        </fieldset>
                                      )}
                                      <input
                                        type="text"
                                        value={planNotes[message.id] ?? ''}
                                        onChange={(e) => setPlanNotes((prev) => ({ ...prev, [message.id]: e.target.value }))}
                                        placeholder="Something else… add an adjustment or note"
                                        aria-label="Additional note for plan"
                                        className="h-8 w-full rounded-xl border border-black/[0.07] bg-black/[0.025] px-3 text-xs text-[#18181B] outline-none placeholder:text-[#A1A1AA] focus:border-black/[0.18] dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-foreground dark:focus:border-white/[0.2]"
                                      />
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="text-[11px] tabular-nums text-[#71717A] dark:text-muted-foreground">
                                          {steps.length > 0 ? `${steps.length - excluded.length}/${steps.length} steps selected` : 'Ready to execute'}
                                        </span>
                                        <div className="flex flex-wrap items-center gap-2">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              onPlanStatus?.(message.id, 'dismissed')
                                              onComposerChange?.({ intent: 'auto' })
                                            }}
                                            className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#71717A] hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:text-muted-foreground dark:hover:bg-white/[0.06] cursor-pointer"
                                          >
                                            Dismiss
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              onPlanStatus?.(message.id, 'revising')
                                              onComposerChange?.({ intent: 'plan' })
                                              promptRef.current?.focus()
                                            }}
                                            className="rounded-lg border border-black/[0.08] px-3 py-1.5 text-xs font-medium hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:border-white/[0.1] dark:hover:bg-white/[0.06] cursor-pointer"
                                          >
                                            Revise plan
                                          </button>
                                          <button
                                            type="button"
                                            disabled={steps.length > 0 && excluded.length >= steps.length}
                                            onClick={() => approvePlan(message, excluded)}
                                            className="rounded-lg bg-[#18181B] px-3.5 py-1.5 text-xs font-medium text-[#FFFFFF] hover:bg-[#27272A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40 dark:bg-foreground dark:text-background dark:hover:bg-white cursor-pointer"
                                          >
                                            Approve &amp; run
                                          </button>
                                        </div>
                                      </div>
                                    </PlanFooter>
                                  )}
                                </Plan>
                              </>
                            ) : (
                              <>
                                <AttachmentBlocks attachments={message.attachments} />
                                {runsApprovedPlan && (
                                  <p className="mb-2 text-xs text-muted-foreground">
                                    {message.tool === 'safeTools'
                                      ? 'Running plan with tools'
                                      : "Running plan as chat (model can't use tools)"}
                                  </p>
                                )}
                                <SearchTrace tool={message.tool} sources={message.sources}
                                  queries={message.queries} researchPlan={message.researchPlan} />
                                <ToolTrace steps={message.trace} streaming={isStreamingMessage} />
                                <ReasoningTrace text={message.thinking} running={isStreamingMessage && !message.content} />
                                {renderReplyBody(message, isStreamingMessage, retry)}
                              </>
                            )}
                          </div>

                          {message.sender === 'user' && (
                            <GradientAvatar name={profile.name || 'Atlas'} src={profile.avatarDataUrl} size={32} className="select-none" />
                          )}
                        </div>
                      )
                    })}

                    {showPendingIndicator && (
                      <div className="flex gap-3.5 md:gap-5 pb-4 justify-start">
                        <div className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 select-none">
                          <HugeiconsIcon icon={Message01Icon} size={16} className="text-[#71717A] dark:text-muted-foreground" />
                        </div>
                        <div className="flex-1 flex items-center py-2">
                          {activeChat.isGeneratingImage ? (
                            <div className="w-full max-w-56 aspect-[4/3] rounded-xl bg-[#E4E4E7] dark:bg-muted overflow-hidden relative">
                              <div className="skeleton-shimmer absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/40 dark:via-white/10 to-transparent" />
                            </div>
                          ) : lastMessage?.runPhase ? (
                            <span className="text-sm text-muted-foreground">{lastMessage.runPhase}</span>
                          ) : (
                            <LoadingState key={activeChat.id} />
                          )}
                        </div>
                      </div>
                    )}
                  </>
                )
              })()}

            </div>
          )}
        </div>
      </div>

      {selection && (
        <div role="toolbar" aria-label="Selection actions"
          style={{ top: selection.top, left: selection.left }}
          className="fixed z-30 flex -translate-x-1/2 gap-0.5 rounded-lg border border-[#E4E4E7] bg-[#FFFFFF] p-0.5 shadow-md dark:border-[#27272A] dark:bg-card">
          {([
            ['Explain', 'Explain this part of your reply in simpler terms:'],
            ['Shorten', 'Rewrite this part of your reply more concisely:'],
            ['Ask', null]
          ] as const).map(([label, instruction]) => (
            <button key={label} type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => sendSelectionAction(instruction)}
              className="rounded-md px-2.5 py-1 text-xs font-medium text-[#27272A] hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-ring dark:text-foreground dark:hover:bg-muted cursor-pointer">
              {label}
            </button>
          ))}
        </div>
      )}

      {activeChat && activeChat.messages.length > 0 && showScrollButton && (
        <button
          onClick={() => scrollContainerRef.current?.scrollTo({ top: scrollContainerRef.current.scrollHeight, behavior: 'smooth' })}
          className="absolute bottom-40 left-1/2 -translate-x-1/2 z-20 w-9 h-9 rounded-full bg-[#FFFFFF]/10 dark:bg-card/10 backdrop-blur-md shadow-[inset_0_0_4px_4px_rgba(23,23,23,0.1)] border border-[#E4E4E7] dark:border-[#27272A]  flex items-center justify-center text-[#71717A] dark:text-muted-foreground hover:text-[#27272A] dark:hover:text-foreground hover:bg-[#F4F4F5]/10 dark:hover:bg-muted/10 transition-colors cursor-pointer"
          title="Scroll to bottom"
        >
          <HugeiconsIcon icon={ArrowDown} size={16} />
        </button>
      )}

      {/* Floating Chat Input Section (only shown when chat has messages) */}
      {activeChat && activeChat.messages.length > 0 && (
        <div className="shrink-0 z-10 pt-4 pb-6 px-4 md:px-8">
          <div className="max-w-3xl mx-auto">
            <AnimatePresence>
              {pendingApproval && (
                <AppApprovalPanel
                  key={pendingApproval.approval.callId}
                  approval={pendingApproval.approval}
                  onStatus={(status) => onAppApprovalStatus?.(pendingApproval.messageId, pendingApproval.approval.callId, status)}
                />
              )}
            </AnimatePresence>
            <PromptBox
              ref={promptRef}
              prefill={prefill}
              onSubmitPrompt={handlePromptSubmit}
              modelPicker={modelPicker}
              contextMeter={contextMeterNode}
              canSend={activeModels.length > 0}
              isBusy={activeChat.isSending}
              toolCallsAvailable={toolCallsAvailable}
              imageGenerationAvailable={imageGenerationAvailable}
              intent={composerPreference?.intent}
              draftKind={composerPreference?.draftKind}
              onIntentChange={(intent: ChatIntent) => onComposerChange?.({ intent })}
              onDraftKindChange={(draftKind) => onComposerChange?.({ draftKind })}
              onOpenConnections={() => onOpenSettings?.()}
              onStop={() => onStopSending(activeChat.id)}
            />
          </div>
        </div>
      )}
      {/* Ambient glowing bar at the absolute bottom
      <div className="absolute bottom-0 left-0 right-0 h-[5px]  ambient-glow-line z-0 pointer-events-none" /> */}
    </main>
  )
}
