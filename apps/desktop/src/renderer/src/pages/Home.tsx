import React, { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import DocumentStudio from '@/components/studio/DocumentStudio'
import { createChatFile, downloadMarkdown, loadDocuments, type StudioDocument } from '@/lib/documents'
import { spring } from '@/lib/motion'
import { toast } from '@/lib/toasts'
import TitleBar from '@/components/TitleBar'
import Sidebar from '@/components/Sidebar'
import ChatArea, { Chat, Message, MessageAttachment, type PlanStatus, type SendOptions } from '@/components/ChatArea'
import Library from '@/components/Library'
import Profile, { type SettingsPage } from '@/components/Profile'
import Help from '@/components/Help'
import type { Attachment, FileAttachment } from '@/components/ui/chatgpt-prompt-input'
import { modeForTool, type AgentEvent } from '@/lib/agent-events.mjs'
import type { ExecutionMode } from '@/lib/modes'
import { supportsImageGeneration, type ChatIntent, type ComposerPreference } from '@/lib/chat-intent'
import { compactableMessages, conversationHistory, followsSearch, isContinuation, overflowMessages, resolveSearchPrompt, type Compaction } from '@/lib/conversation'

interface UserProfile {
  name: string
  avatarDataUrl: string | null
  memoryPrompt?: string
  responseStyle?: string
  email?: string
}

type View = 'chat' | 'library' | 'profile' | 'help'
import {
  ApiAborted,
  ApiError,
  LocalOfflineError,
  localOfflineFrom,
  startLocalModel,
  getProviderSettings,
  getPermissionMode,
  compactChat,
  closeSession,
  deleteMemoryThread,
  createSession,
  friendlyErrorMessage,
  generateImage,
  routeTurn,
  sendMessageStream,
  sendAgentStream,
  type DraftKind,
  type ImagePayload,
  type MemoryRecall,
  type ModelFallback,
  type RouteDecision,
  type ToolPermission
} from '@/lib/api'
import { FOCUS_COMPOSER_EVENT } from '@/lib/shortcuts'

const TOOL_PERMISSIONS_KEY = 'atlas.toolPermissions'

function readToolPermissions(): Partial<Record<ToolPermission['scope'], 'allow' | 'ask'>> {
  try {
    const parsed = JSON.parse(localStorage.getItem(TOOL_PERMISSIONS_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function saveToolPermission(scope: ToolPermission['scope'], policy: 'allow' | 'ask'): void {
  try {
    const next = { ...readToolPermissions(), [scope]: policy }
    localStorage.setItem(TOOL_PERMISSIONS_KEY, JSON.stringify(next))
  } catch {
    // ignore storage errors
  }
}

function timestamp(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

// A plain-text image request ("draw me a cat", "generate an image of...")
// still needs to route to real image generation -- otherwise a text model
// just hallucinates a bracketed description ("[Image of a cat...]") since it
// has no way to render an image inline. Not exhaustive; anything phrased
// differently still needs the explicit Generate Image button.
const IMAGE_INTENT_RE =
  /\b(generate|create|make|draw|paint|design|render)\b[^.!?\n]{0,40}\b(image|picture|photo|photograph|illustration|artwork|drawing|wallpaper|icon|logo)\b/i

function detectImageIntent(content: string): boolean {
  return IMAGE_INTENT_RE.test(content)
}

const MARKDOWN_INTENT_RE =
  /\b(create|make|write|generate|export|prepare|draft|save|turn|convert)\b[^!?\n]{0,90}(?:\bmarkdown\b|\.md\b|\bmd file\b)/i

const PDF_INTENT_RE =
  // Verb stems and common slips ("createa pdf", "Create odf", "pfd") still mean a PDF.
  /\b(generat\w*|creat\w*|make|mak|write|build|export|prepare|draft|turn\s+(?:this|it|that)\s+into)\b[^.!?\n]{0,50}\b(pdf|odf|pfd|pdg|printable\s+pdf)\b/i

function detectPdfIntent(content: string): boolean {
  return PDF_INTENT_RE.test(content)
}

/** Inlines attached text files as fenced blocks after the prompt text -- the
 * only channel a non-vision file's content can reach the model through.
 * Images are handled separately (sent as real vision content, see `images`
 * in handleSendMessage) and never inlined here. */
function applyAttachments(content: string, attachments: Attachment[]): string {
  const files = attachments.filter((a): a is FileAttachment => a.kind === 'file')
  if (files.length === 0) return content
  const blocks = files.map((a) => `File: ${a.name}\n\`\`\`\n${a.content}\n\`\`\``).join('\n\n')
  return `${content}\n\n${blocks}`
}

/** Splits a data: URL into base64 + mime for the wire payload. */
function splitDataUrl(dataUrl: string): { data: string; mime: string } {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl)
  return match ? { mime: match[1], data: match[2] } : { mime: 'image/png', data: '' }
}

/** Baseline style rules applied to every request regardless of profile
 * settings -- keeps replies free of stylistic tics that read as AI-generated. */
function buildFormattingRules(): string {
  return (
    `[System Instruction - Formatting]\n` +
    `Do not use em dashes (—) anywhere in your response. Do not use emojis.\n\n`
  )
}

function buildPersonalizationContext(profile: UserProfile | null): string {
  if (!profile) return ''

  let instructions = ''

  if (profile.name && profile.name.trim() !== '') {
    instructions += `User's Name: ${profile.name.trim()}\n`
    instructions += `Please address the user by name when appropriate.\n\n`
  }

  if (profile.email && profile.email.trim() !== '') {
    instructions += `User's Email: ${profile.email.trim()}\n\n`
  }

  if (profile.memoryPrompt && profile.memoryPrompt.trim() !== '') {
    instructions += `Custom background & memory context:\n${profile.memoryPrompt.trim()}\n\n`
  }

  if (profile.responseStyle && profile.responseStyle !== 'default') {
    const styleDescriptions: Record<string, string> = {
      technical:
        'Provide highly technical responses that are precise, detailed, code-heavy, structured, and use correct terminology.',
      casual:
        'Provide casual, friendly, simple, and concise responses. Keep explanations brief and approachable.',
      teacher:
        'Respond like an educational teacher. Start with high-level conceptual summaries, build up step-by-step, use helpful analogies, and explain the "why" behind concepts.',
      creative:
        'Respond with a creative and expressive tone. Focus on brainstorming, listing alternative options, and styling recommendations.'
    }
    const styleDesc = styleDescriptions[profile.responseStyle]
    if (styleDesc) {
      instructions += `Response Style: ${styleDesc}\n\n`
    }
  }

  if (instructions) {
    return (
      `[System Instruction - Personalization Settings]\n` +
      `Please adhere to the following user preferences for this conversation:\n\n` +
      instructions +
      `---\n\n`
    )
  }

  return ''
}

function Home(): React.JSX.Element {
  const [chats, setChats] = useState<Chat[]>([])
  const [chatsLoaded, setChatsLoaded] = useState(false)
  const hasLoadedStoredChats = useRef(false)
  const [activeChatId, setActiveChatId] = useState<string | null>(null)
  // UI preference only; never persisted as an approval or inherited by a new chat.
  const [composerByChat, setComposerByChat] = useState<Record<string, ComposerPreference>>({})
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeView, setActiveView] = useState<View>('chat')
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('account')
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null)
  const openSettings = (page: SettingsPage = 'account'): void => {
    setSettingsPage(page)
    setActiveView('profile')
  }
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [studioOpen, setStudioOpen] = useState(false)
  const [studioDocId, setStudioDocId] = useState<string | null>(null)
  const [studioWidth, setStudioWidth] = useState(() =>
    typeof window !== 'undefined' ? Math.max(440, Math.min(760, Math.round(window.innerWidth * 0.48))) : 560
  )
  /** Sends held back because the local model server was off, keyed by their card's message id. */
  const pendingLocalStarts = useRef(new Map<string, {
    chatId: string; content: string; tool: string | null; provider: string; model: string | null
    attachments: Attachment[]; mode: ExecutionMode; draftKind: DraftKind; options: SendOptions
  }>())
  const pendingToolApprovals = useRef(
    new Map<
      string,
      {
        chatId: string
        content: string
        provider: string
        model: string | null
        attachments: Attachment[]
        mode: ExecutionMode
        draftKind: DraftKind
        options: SendOptions
        route: RouteDecision
        tool: string
        scope: ToolPermission['scope']
      }
    >()
  )

  const activeChat = chats.find((chat) => chat.id === activeChatId) || null
  const [panelChatId, setPanelChatId] = useState<string | null>(null)
  const panelVisible = studioOpen && panelChatId === activeChatId
  const selectedDocId = studioDocId ?? [...activeChat?.messages ?? []].reverse().find(m => m.document?.docId)?.document?.docId
  const panelDocument = selectedDocId ? activeChat?.messages.find(m => m.document?.docId === selectedDocId)?.document : undefined
  const abortControllers = useRef(new Map<string, AbortController>())
  const queuedMessages = useRef(
    new Map<
      string,
      {
        content: string
        tool: string | null
        provider: string
        model: string | null
        attachments: Attachment[]
        mode: ExecutionMode
        draftKind: DraftKind
        options: SendOptions
      }[]
    >()
  )
  const processingQueued = useRef(new Set<string>())
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveInFlight = useRef<Promise<void>>(Promise.resolve())

  // Restore chat history saved to disk from a previous session.
  useEffect(() => {
    window.api.getChats().then((stored) => {
      setChats((stored as Chat[]).map(chat => ({
        ...chat, isSending: false, queuedCount: 0,
        messages: (chat.messages ?? []).map(m => m.document?.status === 'writing'
          ? { ...m, content: 'File creation was interrupted. Retry this message to finish it.', document: undefined }
          : m)
      })))
      hasLoadedStoredChats.current = true
      setChatsLoaded(true)
    })
  }, [])

  // Fetch user profile settings
  useEffect(() => {
    window.api.getProfile().then(setProfile)
  }, [])

  // Listen to profile updates
  useEffect(() => {
    const handleProfileUpdate = (): void => {
      window.api.getProfile().then(setProfile)
    }
    window.addEventListener('profile:updated', handleProfileUpdate)
    return () => window.removeEventListener('profile:updated', handleProfileUpdate)
  }, [])

  // Streaming updates arrive per token. Debounce and serialize snapshots so
  // a slow full-library SQLite write cannot race a newer snapshot or make
  // large chats disappear after a restart.
  useEffect(() => {
    if (!chatsLoaded || !hasLoadedStoredChats.current || chats.length === 0) return
    if (saveTimer.current) clearTimeout(saveTimer.current)
    const snapshot = chats
    saveTimer.current = setTimeout(() => {
      saveInFlight.current = saveInFlight.current
        .catch(() => {})
        .then(() => window.api.setChats(snapshot))
        .catch(() => {})
    }, 500)
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
    }
  }, [chats, chatsLoaded])

  const handleNewChat = (): void => {
    const newId = `chat-${Date.now()}`
    const newChat: Chat = {
      id: newId,
      title: 'New Session',
      isPinned: false,
      timestamp: 'Just now',
      messages: [],
      provider: null,
      sessionId: null,
      threadId: null
    }
    setChats((prev) => [newChat, ...prev])
    setActiveChatId(newId)
    setSearchQuery('')
    setActiveView('chat')
  }

  const handleStartFromTemplate = (opts: { intent: ChatIntent; draftKind?: DraftKind }): void => {
    const newId = `chat-${Date.now()}`
    const newChat: Chat = {
      id: newId,
      title: 'New Session',
      isPinned: false,
      timestamp: 'Just now',
      messages: [],
      provider: null,
      sessionId: null,
      threadId: null
    }
    setChats((prev) => [newChat, ...prev])
    setComposerByChat((prev) => ({
      ...prev,
      [newId]: {
        intent: opts.intent,
        draftKind: opts.draftKind ?? 'research_brief'
      }
    }))
    setActiveChatId(newId)
    setSearchQuery('')
    setActiveView('chat')
  }

  const handleTogglePin = (id: string): void => {
    setChats((prev) =>
      prev.map((chat) => (chat.id === id ? { ...chat, isPinned: !chat.isPinned } : chat))
    )
  }

  const handleDeleteChat = (id: string): void => {
    const chat = chats.find((c) => c.id === id)
    // Close first so the session can't write to the thread being deleted.
    const closed = chat?.sessionId
      ? closeSession(chat.sessionId).catch(() => {
          // session may already be gone (e.g. server restarted) -- nothing to do
        })
      : Promise.resolve()
    const threadId = chat?.threadId
    if (threadId) {
      // A deleted chat must not keep resurfacing in other chats' recall.
      void closed.then(() => deleteMemoryThread(threadId)).catch(() => {})
    }
    setChats((prev) => prev.filter((c) => c.id !== id))
    setComposerByChat((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    if (activeChatId === id) {
      const remaining = chats.filter((c) => c.id !== id)
      setActiveChatId(remaining.length > 0 ? remaining[0].id : null)
    }
  }

  const handleRenameChat = (id: string, newTitle: string): void => {
    setChats((prev) => prev.map((chat) => (chat.id === id ? { ...chat, title: newTitle } : chat)))
  }

  const handleMessageRevealed = (messageId: string): void => {
    setChats((prev) =>
      prev.map((chat) => ({
        ...chat,
        messages: chat.messages.map((m) => (m.id === messageId ? { ...m, isNew: false } : m))
      }))
    )
  }

  const handleStopSending = (chatId: string): void => {
    abortControllers.current.get(chatId)?.abort()
    abortControllers.current.delete(chatId)
    setChats((prev) =>
      prev.map((chat) => (chat.id === chatId ? { ...chat, isSending: false } : chat))
    )
  }

  // App-wide shortcuts (listed in Settings > Shortcuts): ⌘, settings, ⌘. stop, ⌘/ focus composer.
  const shortcutState = useRef({ activeChatId, openSettings, stop: handleStopSending })
  useEffect(() => {
    shortcutState.current = { activeChatId, openSettings, stop: handleStopSending }
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
      const { activeChatId: chatId, openSettings: open, stop } = shortcutState.current
      if (e.key === ',') {
        e.preventDefault()
        open('account')
      } else if (e.key === '.' && chatId) {
        e.preventDefault()
        stop(chatId)
      } else if (e.key === '/') {
        e.preventDefault()
        window.dispatchEvent(new Event(FOCUS_COMPOSER_EVENT))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const handlePlanStatus = (messageId: string, planStatus: PlanStatus): void => {
    setChats((prev) =>
      prev.map((chat) => ({
        ...chat,
        messages: chat.messages.map((m) => (m.id === messageId ? { ...m, planStatus } : m))
      }))
    )
  }

  /** Regenerates an assistant reply in place, replaying its prompt's saved request.
   * Returns false when the turn can't be replayed (e.g. its attachments weren't stored). */
  const handleRetryMessage = (messageId: string): boolean => {
    const chat = chats.find((c) => c.id === activeChatId)
    const index = chat?.messages.findIndex((m) => m.id === messageId) ?? -1
    const reply = chat?.messages[index]
    const prompt = chat?.messages[index - 1]
    if (!chat || !reply || chat.isSending || prompt?.sender !== 'user' || prompt.attachments?.length) return false
    const r = prompt.request
    void handleSendMessage(
      prompt.content,
      r ? r.tool : (reply.tool ?? null),
      r?.provider ?? reply.provider ?? chat.provider ?? 'local',
      r ? r.model : (reply.model ?? chat.model ?? null),
      [],
      r?.mode ?? 'auto',
      r?.draftKind ?? 'research_brief',
      { reasoning: r?.reasoning ?? 'medium', allowCloud: r?.allowCloud ?? false, connectedApps: r?.connectedApps },
      reply
    )
    return true
  }

  const openThread = (threadId: string): (() => void) | undefined => {
    const target = chats.find((c) => c.threadId === threadId && c.id !== activeChatId)
    return target ? () => setActiveChatId(target.id) : undefined
  }

  const handleStudioDocumentChange = (doc: StudioDocument): void => {
    setChats((prev) =>
      prev.map((chat) => {
        if (!chat.messages.some((m) => m.document?.docId === doc.id)) return chat
        return {
          ...chat,
          messages: chat.messages.map((m) =>
            m.document?.docId === doc.id
              ? {
                  ...m,
                  document: {
                    ...m.document,
                    title: doc.title,
                    versionCount: doc.versions.length
                  }
                }
              : m
          )
        }
      })
    )
  }

  const startStudioResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = studioWidth
    const onMove = (ev: MouseEvent): void => {
      const max = Math.max(420, Math.round(window.innerWidth * 0.72))
      const next = Math.max(420, Math.min(max, startWidth - (ev.clientX - startX)))
      setStudioWidth(next)
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  /** Fold these messages (and the chat's earlier brief) into a new brief and save it on the
   * chat. Returns the new compaction, or null when the model could not summarize. */
  const foldIntoBrief = async (chatId: string, fold: Message[], previous: Compaction | null,
    provider: string | null, model: string | null | undefined): Promise<Compaction | null> => {
    const last = fold[fold.length - 1]
    if (!last) return null
    setChats((prev) => prev.map((chat) => chat.id === chatId ? { ...chat, isCompacting: true } : chat))
    try {
      const result = await compactChat(provider && provider !== 'auto' ? provider : 'local', model ?? null,
        fold.map((m) => ({ role: m.sender, content: m.content })), previous?.summary ?? '')
      const next: Compaction = {
        summary: result.summary, throughId: last.id,
        messages: (previous?.messages ?? 0) + fold.length, at: new Date().toISOString()
      }
      setChats((prev) => prev.map((chat) => chat.id === chatId ? { ...chat, compaction: next, isCompacting: false } : chat))
      return next
    } catch (err) {
      setChats((prev) => prev.map((chat) => chat.id === chatId ? { ...chat, isCompacting: false } : chat))
      toast.push({ id: `compact-${chatId}`, scope: chatId, ttl: 7000, title: 'Could not compact this chat', description: friendlyErrorMessage(err, 'The model did not return a summary.'),
        glyph: { type: 'cells', cols: 1, cells: ['red'] } })
      return null
    }
  }

  /** Manual "Compact now": everything but the newest few messages goes into the brief. */
  const handleCompactChat = (chatId: string): void => {
    const chat = chats.find((c) => c.id === chatId)
    if (!chat || chat.isSending || chat.isCompacting) return
    const fold = compactableMessages(chat.messages, chat.compaction)
    if (fold.length < 2) return
    const lastReply = [...chat.messages].reverse().find((m) => m.sender === 'assistant' && m.provider)
    void foldIntoBrief(chatId, fold, chat.compaction ?? null, lastReply?.provider ?? chat.provider, lastReply?.model ?? chat.model)
  }

  const handleSendMessage = async (
    content: string,
    tool: string | null,
    provider: string,
    model: string | null,
    attachments: Attachment[],
    mode: ExecutionMode,
    draftKind: DraftKind = 'research_brief',
    /** Reasoning level and Auto's cloud policy; provider === 'auto' lets the router pick. */
    options: SendOptions = { reasoning: 'medium', allowCloud: false },
    /** Regenerate this assistant reply in place instead of appending a turn. */
    retryOf?: Message,
    /** Internal continuation after user resolves an Auto tool permission card. */
    approvedToolOverride?: {
      skipUserMessage?: boolean
      skipAutoTools?: boolean
      grantedTool?: string | null
      route?: RouteDecision | null
      approvalMessageId?: string
    }
  ): Promise<void> => {
    let chatId = activeChatId
    let baseChat = chatId ? chats.find((c) => c.id === chatId) : undefined

    if (baseChat?.isSending && chatId && !processingQueued.current.has(chatId)) {
      const queue = queuedMessages.current.get(chatId) || []
      queue.push({ content, tool, provider, model, attachments, mode, draftKind, options })
      queuedMessages.current.set(chatId, queue)
      setChats((prev) =>
        prev.map((chat) =>
          chat.id === chatId ? { ...chat, queuedCount: queue.length } : chat
        )
      )
      return
    }

    // "continue" / "try again" right after a failed reply means: run that request again.
    const lastMessage = baseChat?.messages[baseChat.messages.length - 1]
    if (!retryOf && attachments.length === 0 && isContinuation(content) &&
        lastMessage?.sender === 'assistant' && lastMessage.content.startsWith('**Error:**') &&
        handleRetryMessage(lastMessage.id)) {
      return
    }

    if (!chatId || !baseChat) {
      chatId = `chat-${Date.now()}`
      baseChat = {
        id: chatId,
        title: 'New Session',
        isPinned: false,
        timestamp: 'Just now',
        messages: [],
        provider: null,
        sessionId: null,
        threadId: null
      }
      setChats((prev) => [baseChat as Chat, ...prev])
      const newId = chatId
      setComposerByChat((prev) => {
        const { new: blank, ...rest } = prev
        return blank ? { ...rest, [newId]: blank } : rest
      })
      if (panelVisible) setPanelChatId(chatId)
      setActiveChatId(chatId)
    }

    const targetChatId = chatId
    processingQueued.current.delete(targetChatId)
    // A plain-text image request with no tool explicitly picked (and nothing
    // attached, since an attachment implies vision/file context instead)
    // still routes to real image generation -- see detectImageIntent above.
    const lastFile = baseChat.messages.at(-1)?.document
    const revisingFile = lastFile?.status === 'ready' &&
      /^(?:(?:please|can you|could you)\s+)?(?:revise|update|shorten|expand|rewrite|add|remove|replace|make (?:it|this|that))\b/i.test(content.trim())
    let resolvedTool = tool
    if (!tool && mode === 'auto') {
      if (detectPdfIntent(content)) resolvedTool = 'createPdf'
      else if (MARKDOWN_INTENT_RE.test(content)) resolvedTool = 'createMarkdown'
      else if (attachments.length === 0 && detectImageIntent(content)) resolvedTool = 'generateImage'
      else if (revisingFile) resolvedTool = lastFile.format === 'md' ? 'createMarkdown' : 'createPdf'
    }

    // Images are saved to disk up front (so chat history stores a small file
    // path, not a multi-MB base64 blob) and also kept as base64 to hand the
    // provider for vision. Text-file attachments stay display-only blocks;
    // their content reaches the model via applyAttachments below.
    const messageAttachments: MessageAttachment[] = []
    const imagePayloads: ImagePayload[] = []
    for (const att of attachments) {
      if (att.kind === 'image') {
        const { data, mime } = splitDataUrl(att.dataUrl)
        imagePayloads.push({ data, mime })
        const path = await window.api.saveImage(data, mime)
        const formattedPath = path.replace(/\\/g, '/')
        const fileUrl = formattedPath.startsWith('/')
          ? `file://${formattedPath}`
          : `file:///${formattedPath}`
        messageAttachments.push({ kind: 'image', path: fileUrl })
      } else {
        messageAttachments.push({ kind: 'file', name: att.name, chars: att.content.length })
      }
    }

    const userMsg: Message = {
      id: `msg-${Date.now()}-u`,
      sender: 'user',
      content,
      timestamp: timestamp(),
      attachments: messageAttachments.length ? messageAttachments : undefined,
      request: { tool, mode, draftKind, provider, model, ...options }
    }
    // A retry replays against the history before its own prompt, and swaps
    // the reply in place; on failure/stop the original comes back (never lost).
    const retryIndex = retryOf ? baseChat.messages.findIndex((m) => m.id === retryOf.id) : -1
    const rawHistory = retryIndex > 0 ? baseChat.messages.slice(0, retryIndex - 1) : baseChat.messages
    const history = approvedToolOverride?.approvalMessageId
      ? rawHistory.filter((m) => m.id !== approvedToolOverride.approvalMessageId)
      : rawHistory
    let assistantMsgId: string | null = null
    const putReply = (messages: Message[], reply: Message): Message[] =>
      retryOf && messages.some((m) => m.id === retryOf.id)
        ? messages.map((m) => (m.id === retryOf.id ? reply : m))
        : [...messages, reply]
    const restoreOriginal = (messages: Message[], retryError?: string): Message[] =>
      messages.map((m) =>
        retryOf && (m.id === retryOf.id || m.id === assistantMsgId) ? { ...retryOf, retryError, isNew: false } : m
      )

    setChats((prev) =>
      prev.map((chat) => {
        if (chat.id !== targetChatId) return chat
        const title =
          chat.title === 'New Session'
            ? content.length > 25
              ? content.substring(0, 22) + '...'
              : content
            : chat.title
        return {
          ...chat,
          title,
          messages:
            retryOf || approvedToolOverride?.skipUserMessage
              ? chat.messages
              : [...chat.messages, userMsg],
          autoModel: provider === 'auto',
          isSending: true,
          isGeneratingImage: resolvedTool === 'generateImage'
        }
      })
    )

    const startedAt = Date.now()
    const controller = new AbortController()
    abortControllers.current.set(targetChatId, controller)

    // Image generation is a standalone request -- no conversation state, the
    // reply IS the image(s) -- so it never touches sessions/adapters at all.
    if (resolvedTool === 'generateImage') {
      const imageProvider = provider === 'auto' ? options.imageProvider || '' : provider
      if (!supportsImageGeneration(imageProvider)) {
        const unsupported = 'Image generation requires OpenAI or Gemini. Choose one of those providers.'
        setChats((prev) => prev.map((chat) => chat.id === targetChatId
          ? { ...chat, isSending: false, isGeneratingImage: false, messages: retryOf
              ? restoreOriginal(chat.messages, unsupported)
              : [...chat.messages, {
                  id: `msg-${Date.now()}-e`, sender: 'assistant', timestamp: timestamp(),
                  content: `**Error:** ${unsupported}`
                }] }
          : chat))
        abortControllers.current.delete(targetChatId)
        return
      }
      try {
        const result = await generateImage(imageProvider, content)
        const replyAttachments: MessageAttachment[] = []
        for (const img of result.images) {
          if (img.data && img.mime) {
            const path = await window.api.saveImage(img.data, img.mime)
            const formattedPath = path.replace(/\\/g, '/')
            const fileUrl = formattedPath.startsWith('/')
              ? `file://${formattedPath}`
              : `file:///${formattedPath}`
            replyAttachments.push({ kind: 'image', path: fileUrl })
          } else if (img.url) {
            replyAttachments.push({ kind: 'image', path: img.url })
          }
        }
        const assistantMsg: Message = {
          id: `msg-${Date.now()}-a`,
          sender: 'assistant',
          content: '',
          timestamp: timestamp(),
          provider,
          latencyMs: Date.now() - startedAt,
          isNew: true,
          attachments: replyAttachments
        }
        setChats((prev) =>
          prev.map((chat) =>
            chat.id === targetChatId
              ? {
                  ...chat,
                  messages: putReply(chat.messages, assistantMsg),
                  isSending: false,
                  isGeneratingImage: false
                }
              : chat
          )
        )
      } catch (err) {
        const detail = friendlyErrorMessage(
          err,
          'Image generation failed. Please try again in a moment.'
        )
        const errorMsg: Message = {
          id: `msg-${Date.now()}-e`,
          sender: 'assistant',
          content: `**Error:** ${detail}`,
          timestamp: timestamp()
        }
        setChats((prev) =>
          prev.map((chat) =>
            chat.id === targetChatId
              ? {
                  ...chat,
                  messages: retryOf ? restoreOriginal(chat.messages, detail) : [...chat.messages, errorMsg],
                  isSending: false,
                  isGeneratingImage: false
                }
              : chat
          )
        )
      } finally {
        abortControllers.current.delete(targetChatId)
      }
      return
    }

    if (resolvedTool === 'createPdf' || resolvedTool === 'createMarkdown') {
      const format = resolvedTool === 'createPdf' ? 'pdf' : 'md'
      const label = format === 'pdf' ? 'PDF' : 'Markdown file'
      const id = crypto.randomUUID()
      assistantMsgId = id
      const reply: Message = {
        id, sender: 'assistant', timestamp: timestamp(), tool: resolvedTool,
        content: `I’ll create the ${label} and attach it here.`,
        document: { requestId: id, format, title: '', status: 'writing' }
      }
      setChats(prev => prev.map(chat => chat.id === targetChatId
        ? { ...chat, messages: putReply(chat.messages, reply) } : chat))
      let finished: Message
      try {
        const docs = loadDocuments()
        const chatContext = history.map(m => {
          const source = m.document?.markdown ?? docs.find(d => d.id === m.document?.docId)?.html
          return `${m.sender}: ${source ?? m.content}`
        }).join('\n\n').slice(-18000)
        // Attached files are source material: they go in the context (which the server trims
        // to the model's window), not in the instruction, which is capped at 8,000 characters.
        const files = applyAttachments('', attachments).trim().slice(0, 120_000)
        const context = files ? `Attached files:\n${files}\n\nConversation:\n${chatContext}` : chatContext
        const document = await createChatFile({
          id, format, provider, model, context, instruction: content.trim().slice(0, 8000) || 'Write the document from the attached files.'
        }, controller.signal)
        finished = { ...reply, document }
      } catch (error) {
        const detail = controller.signal.aborted ? 'Stopped.' : error instanceof Error ? error.message : 'Writing failed.'
        finished = { ...reply, content: detail, document: undefined }
      }
      const superseded = abortControllers.current.has(targetChatId) && abortControllers.current.get(targetChatId) !== controller
      setChats(prev => prev.map(chat => chat.id === targetChatId ? {
        ...chat, isSending: superseded && chat.isSending,
        messages: retryOf && !finished.document ? restoreOriginal(chat.messages, finished.content)
          : chat.messages.map(m => m.id === id ? finished : m)
      } : chat))
      if (abortControllers.current.get(targetChatId) === controller) abortControllers.current.delete(targetChatId)
      return
    }

    // assistantMsgId (declared above) is set once the (empty) placeholder is
    // pushed, so a failure partway through streaming can turn that same
    // bubble into the error instead of leaving a blank one beside it.

    try {
      const autoModel = provider === 'auto'
      const requestedAgentMode = modeForTool(resolvedTool)
      // Auto model: the router picks provider/model (cloud only with opt-in). Auto intent:
      // it also classifies the mode and may add a tool call based on prompt requirements.
      // A tool-approval continuation brings its route; a resend after starting the local
      // model brings none, so Auto must still route it (the provider is still 'auto').
      const route = approvedToolOverride?.route
        ? approvedToolOverride.route
        : autoModel || (mode === 'auto' && requestedAgentMode === 'chat')
          ? await routeTurn(content.trim() || 'Describe the attached image.', mode,
              autoModel ? undefined : { provider, model: model || '' },
              controller.signal,
              { allowCloud: options.allowCloud, reasoning: options.reasoning, agentMode: requestedAgentMode,
                followsSearch: followsSearch(content, history),
                hasAttachments: attachments.some((a) => a.kind === 'file') })
          : null
      if (route?.state === 'local_offline' && route.local_offline) throw new LocalOfflineError(route.local_offline)
      if (route && (
        !['ready', 'degraded'].includes(route.state) || !route.model || !route.provider ||
        (!autoModel && route.provider !== provider) ||
        (autoModel && !options.allowCloud && route.provider !== 'local')
      )) {
        throw new ApiError(409, route.reason || 'No permitted model is available')
      }
      if (!approvedToolOverride && !resolvedTool && route?.tool && route.tool_permission && imagePayloads.length === 0) {
        const perm = route.tool_permission
        const saved = readToolPermissions()[perm.scope]
        if (saved !== 'allow' && (perm.level === 'ask' || saved === 'ask')) {
          const approvalId = `perm-${Date.now()}`
          const approvalMsg: Message = {
            id: approvalId,
            sender: 'assistant',
            content: '',
            timestamp: timestamp(),
            provider: route.provider ?? provider,
            model: route.model ?? undefined,
            toolApproval: {
              id: approvalId,
              scope: perm.scope,
              label: perm.label,
              reason: perm.reason,
              tool: route.tool,
              status: 'pending'
            }
          }
          pendingToolApprovals.current.set(approvalId, {
            chatId: targetChatId,
            content,
            provider,
            model,
            attachments,
            mode,
            draftKind,
            options,
            route,
            tool: route.tool,
            scope: perm.scope
          })
          setChats((prev) =>
            prev.map((chat) =>
              chat.id === targetChatId
                ? { ...chat, messages: putReply(chat.messages, approvalMsg), isSending: false }
                : chat
            )
          )
          abortControllers.current.delete(targetChatId)
          return
        }
      }
      // Safe-tool runs reject images, so a vision turn keeps plain chat.
      const routedTool = approvedToolOverride
        ? (approvedToolOverride.skipAutoTools ? null : (approvedToolOverride.grantedTool ?? null))
        : resolvedTool || (imagePayloads.length ? null : route?.tool) || null
      const agentMode = modeForTool(routedTool)
      const reasoning = route?.reasoning ?? options.reasoning
      // Only an explicitly selected cloud model can leave the loopback-only Auto path.
      const turnMode = route?.provider && route.provider !== 'local' ? route.mode : mode
      const routedProvider = route?.provider ?? provider
      const routedModel = route?.model ?? model
      // A new route gets a new session. It keeps the chat's memory thread, and every
      // turn carries the chat's own transcript, so switching models never drops context.
      const switchingProvider = !!baseChat.provider &&
        (baseChat.provider !== routedProvider || baseChat.model !== routedModel)
      let sessionId = baseChat.sessionId
      let threadId = baseChat.threadId
      let chatProvider = baseChat.provider ?? routedProvider
      let chatModel = baseChat.model ?? routedModel

      const previousSessionId = switchingProvider ? sessionId : null
      if (switchingProvider) {
        sessionId = null
        chatProvider = routedProvider
        chatModel = routedModel
      }

      const appContext = options.connectedApps?.length ? `[Use connected apps: ${options.connectedApps.join(', ')}]\n` : ''
      let promptToSend = appContext + buildFormattingRules() + applyAttachments(content, attachments)
      if (profile) {
        promptToSend = buildPersonalizationContext(profile) + promptToSend
      }
      // Older turns that no longer fit are folded into the chat's brief first (automatic
      // context compaction), so the model keeps their substance instead of losing them.
      let compaction = baseChat.compaction ?? null
      const overflow = overflowMessages(history, compaction)
      if (overflow.length >= 2) {
        compaction = await foldIntoBrief(targetChatId, overflow, compaction, chatProvider, chatModel) ?? compaction
        if (controller.signal.aborted) throw new ApiAborted('request aborted')
      }
      // Bounded transcript of this chat before the current prompt (a retry excludes the
      // reply it replaces); the server resets the session's conversation to it.
      const transcript = conversationHistory(history, compaction)
      // A search-mode continuation searches the previous search question, not the word itself.
      const agentPrompt = appContext + resolveSearchPrompt(content, history)

      if (controller.signal.aborted) throw new ApiAborted('request aborted')
      if (!sessionId) {
        const session = await createSession(chatProvider, false, chatModel, threadId)
        if (controller.signal.aborted) {
          closeSession(session.session_id).catch(() => {})
          throw new ApiAborted('request aborted')
        }
        sessionId = session.session_id
        threadId = session.thread_id
        chatProvider = session.provider
        if (previousSessionId) void closeSession(previousSessionId).catch(() => {})
        setChats((prev) =>
          prev.map((chat) =>
            chat.id === targetChatId
              ? { ...chat, sessionId, threadId, provider: chatProvider, model: chatModel }
              : chat
          )
        )
      }

      assistantMsgId = `msg-${Date.now()}-a`
      const assistantMsg: Message = {
        id: assistantMsgId,
        sender: 'assistant',
        content: '',
        timestamp: timestamp(),
        provider: chatProvider,
        model: chatModel || undefined,
        isNew: true,
        tool: routedTool || undefined,
        routeReason: route
          ? `${route.mode} · ${route.model} · ${reasoning} reasoning${routedTool ? ` · ${routedTool === 'safeTools' ? 'tools' : routedTool === 'deepResearch' ? 'deep research' : 'web search'}` : ''} · ${route.reason}`
          : undefined
      }

      setChats((prev) =>
        prev.map((chat) =>
          chat.id === targetChatId
            ? { ...chat, messages: putReply(chat.messages, assistantMsg), isSending: true }
            : chat
        )
      )

      const handleModelFallback = (modelFallback: ModelFallback): void => {
        toast.push({ id: `fallback-${assistantMsgId}`, scope: targetChatId, ttl: 7000, title: 'Switched model',
          description: `${modelFallback.from.split(':').slice(1).join(':')} → ${modelFallback.to.split(':').slice(1).join(':')}`,
          mono: true, glyph: { type: 'cells', cols: 2, cells: ['red', 'green'] } })
        setChats((prev) =>
          prev.map((chat) => {
            if (chat.id !== targetChatId) return chat
            return {
              ...chat,
              messages: chat.messages.map((message) =>
                message.id === assistantMsgId ? { ...message, modelFallback } : message
              )
            }
          })
        )
      }

      const handleMemoryRecall = (memory: MemoryRecall): void => {
        const scored = [...memory.hits, ...(memory.documents ?? [])]
          .map((hit) => hit.score).filter((score): score is number => typeof score === 'number')
        if (scored.length) {
          const docs = memory.documents?.length ?? 0
          const notes = scored.length - docs
          toast.push({ id: `recall-${assistantMsgId}`, scope: targetChatId, ttl: 5000,
            title: `Recalled ${[notes && `${notes} memor${notes === 1 ? 'y' : 'ies'}`, docs && `${docs} passage${docs === 1 ? '' : 's'}`].filter(Boolean).join(' and ')}`,
            description: `best match ${Math.round(Math.max(...scored) * 100)}%`,
            glyph: { type: 'bars', values: scored.slice(0, 7), highlight: scored.indexOf(Math.max(...scored.slice(0, 7))) } })
        }
        setChats((prev) =>
          prev.map((chat) => {
            if (chat.id !== targetChatId) return chat
            return {
              ...chat,
              messages: chat.messages.map((message) =>
                message.id === assistantMsgId ? { ...message, memory } : message
              )
            }
          })
        )
      }

      const handleStreamToken = (token: string): void => {
        setChats((prev) =>
          prev.map((chat) => {
            if (chat.id !== targetChatId) return chat
            const nextMessages = chat.messages.map((m) => {
              if (m.id !== assistantMsgId) return m
              return { ...m, content: m.content + token }
            })
            return { ...chat, messages: nextMessages }
          })
        )
      }

      const handleThinking = (text: string): void => {
        setChats((prev) => prev.map((chat) => chat.id !== targetChatId ? chat : {
          ...chat,
          messages: chat.messages.map((m) =>
            m.id === assistantMsgId ? { ...m, thinking: (m.thinking || '') + text } : m)
        }))
      }

      const handleAgentEvent = (event: AgentEvent): void => {
        if (event.type === 'approval.required' || event.type === 'approval.resolved') {
          setChats((prev) => prev.map((chat) => chat.id !== targetChatId ? chat : {
            ...chat,
            messages: chat.messages.map((m) => {
              if (m.id !== assistantMsgId) return m
              const approvals = m.appApprovals ?? []
              if (event.type === 'approval.required') {
                return { ...m, runPhase: 'Waiting for your approval', appApprovals: [...approvals, {
                  runId: event.run_id ?? '', callId: event.call_id, tool: event.tool ?? '', app: event.app ?? '',
                  summary: event.summary || 'Make a change in a connected app', arguments: event.arguments ?? '', status: 'pending' as const
                }] }
              }
              if (event.automatic) {
                // Permission mode "Don't ask": the change already ran; list it in the reply.
                return { ...m, appApprovals: [...approvals, {
                  runId: event.run_id ?? '', callId: event.call_id, tool: event.tool ?? '', app: '',
                  summary: event.summary || 'Changed something in a connected app', arguments: '', status: 'approved' as const, automatic: true
                }] }
              }
              return { ...m, appApprovals: approvals.map((a) => a.callId === event.call_id
                ? { ...a, status: event.approved ? 'approved' as const : 'declined' as const } : a) }
            })
          }))
          return
        }
        if (event.type === 'assistant.delta') {
          handleStreamToken(event.text)
          return
        }
        if (event.type === 'reasoning.delta') {
          handleThinking(event.text)
          return
        }
        setChats((prev) =>
          prev.map((chat) => {
            if (chat.id !== targetChatId) return chat
            return {
              ...chat,
              messages: chat.messages.map((message) => {
                if (message.id !== assistantMsgId) return message
                if (event.type === 'source.found') {
                  return {
                    ...message,
                    sources: [...(message.sources || []).filter((source) =>
                      source.source_id !== event.source.source_id
                    ), event.source]
                  }
                }
                if (event.type === 'attachment.found') {
                  return {
                    ...message,
                    attachmentSources: [...(message.attachmentSources || []), event.attachment]
                  }
                }
                if (event.type === 'run.completed') {
                  return {
                    ...message,
                    trace: message.trace?.map((step) =>
                      step.status === 'running' ? { ...step, status: 'done' as const } : step),
                    sources: event.sources || message.sources,
                    queries: event.queries || message.queries,
                    attachmentSources: event.attachments || message.attachmentSources,
                    draft: event.draft || undefined,
                    grounding: event.grounding || undefined,
                    runStatus: event.status,
                    runPhase: event.reason || undefined
                  }
                }
                if (event.type === 'plan.ready') return {
                  ...message,
                  trace: [...(message.trace || []), {
                    label: `Planned ${event.queries.length} ${event.queries.length === 1 ? 'query' : 'queries'}`,
                    status: 'done', detail: event.objective
                  }],
                  queries: event.queries,
                  researchPlan: { objective: event.objective, freshness: event.freshness,
                    source_criteria: event.source_criteria },
                  runPhase: 'Searching'
                }
                if (event.type === 'plan.degraded') return {
                  ...message, runPhase: 'Planning degraded',
                  trace: [...(message.trace || []), { label: 'Planning degraded', status: 'failed', detail: event.reason }]
                }
                if (event.type === 'tool.started') {
                  return {
                    ...message,
                    runPhase: event.tool === 'fetch_page' ? 'Reading sources' : 'Searching',
                    trace: [...(message.trace || []), {
                      label: event.query ? `${event.tool.replace(/_/g, ' ')}: ${event.query}` : event.tool.replace(/_/g, ' '),
                      tool: event.tool, callId: event.call_id, status: 'running', detail: event.query
                    }]
                  }
                }
                if (event.type === 'tool.progress') return { ...message, runPhase: event.phase }
                if (event.type === 'tool.completed' || event.type === 'tool.failed') {
                  const trace = [...(message.trace || [])]
                  const index = trace.findLastIndex((step) => step.tool === event.tool && step.status === 'running' && (!event.call_id || step.callId === event.call_id))
                  const status = event.type === 'tool.failed' ? 'failed' as const : 'done' as const
                  if (index >= 0) trace[index] = { ...trace[index], status, detail: event.reason || trace[index].detail }
                  else trace.push({ label: event.tool.replace(/_/g, ' '), tool: event.tool, status, detail: event.reason })
                  return event.type === 'tool.failed'
                    ? { ...message, trace, runPhase: event.reason || 'Partial results' }
                    : { ...message, trace }
                }
                return message
              })
            }
          })
        )
      }

      const runTurn = (): Promise<void> => agentMode !== 'chat'
        ? sendAgentStream(sessionId as string, {
            prompt: agentPrompt,
            mode: agentMode,
            draft_kind: agentMode === 'draft' ? draftKind : undefined,
            instructions: buildFormattingRules() + (profile ? buildPersonalizationContext(profile) : ''),
            images: imagePayloads,
            recent: transcript,
            reasoning,
            apps: 'write',
            confirm_changes: getPermissionMode() === 'ask',
            attachments: attachments
              .filter((att): att is FileAttachment => att.kind === 'file')
              .map((att) => ({ id: att.id, name: att.name, mime: 'text/plain', content: att.content }))
          }, handleAgentEvent, controller.signal)
        : sendMessageStream(sessionId as string, promptToSend, imagePayloads, handleStreamToken,
            handleMemoryRecall, controller.signal, turnMode, reasoning, transcript, handleThinking,
            handleModelFallback)

      try {
        await runTurn()
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) throw err
        // Session vanished (e.g. server restarted): recreate it on the same memory thread
        // and replay the turn; the transcript restores the conversation.
        const session = await createSession(chatProvider, false, chatModel, threadId)
        sessionId = session.session_id
        threadId = session.thread_id
        setChats((prev) => prev.map((chat) => chat.id === targetChatId
          ? {
              ...chat, sessionId, threadId,
              messages: chat.messages.map((m) => (m.id === assistantMsgId ? { ...m, content: '', thinking: undefined } : m))
            }
          : chat))
        await runTurn()
      }

      setChats((prev) =>
        prev.map((chat) => {
          if (chat.id !== targetChatId) return chat
          const nextMessages = chat.messages.map((m) => {
            if (m.id !== assistantMsgId) return m
            return { ...m, latencyMs: Date.now() - startedAt }
          })
          return { ...chat, messages: nextMessages, isSending: false }
        })
      )
    } catch (err) {
      // Deliberately stopped by the user -- handleStopSending() already reset
      // isSending, so there's nothing further to do here.
      if (err instanceof ApiAborted || controller.signal.aborted) {
        if (retryOf) {
          setChats((prev) => prev.map((chat) =>
            chat.id === targetChatId ? { ...chat, messages: restoreOriginal(chat.messages) } : chat))
        }
        return
      }

      const detail = friendlyErrorMessage(
        err,
        'Could not reach the model. Check that the Atlas server is running.'
      )
      const pendingId = assistantMsgId

      // The local model server is off: offer to start it (or use cloud once) instead of an error.
      const offline = err instanceof LocalOfflineError ? err.server
        : err instanceof Error && !retryOf ? localOfflineFrom(err.message) : null
      if (offline) {
        const settings = await getProviderSettings().catch(() => ({} as Awaited<ReturnType<typeof getProviderSettings>>))
        const cardId = pendingId ?? `msg-${Date.now()}-local`
        pendingLocalStarts.current.set(cardId, {
          chatId: targetChatId, content, tool, provider, model, attachments, mode, draftKind, options
        })
        const card: Message = {
          id: cardId, sender: 'assistant', content: '', timestamp: timestamp(),
          localOffline: {
            app: offline.app, model: offline.model, status: 'idle',
            cloudAvailable: Object.entries(settings).some(([id, s]) => id !== 'local' && s.configured)
          }
        }
        setChats((prev) => prev.map((chat) => chat.id !== targetChatId ? chat : {
          ...chat, isSending: false,
          messages: chat.messages.some((m) => m.id === cardId)
            ? chat.messages.map((m) => m.id === cardId ? card : m) : [...chat.messages, card]
        }))
        return
      }
      const errorText = `**Error:** ${detail}`

      setChats((prev) =>
        prev.map((chat) => {
          if (chat.id !== targetChatId) return chat
          if (retryOf) return { ...chat, messages: restoreOriginal(chat.messages, detail), isSending: false }
          // The streaming placeholder is already sitting in the messages
          // array (possibly still empty) -- turn that same bubble into the
          // error instead of leaving a permanently blank one next to a
          // separate error message.
          if (pendingId && chat.messages.some((m) => m.id === pendingId)) {
            return {
              ...chat,
              messages: chat.messages.map((m) =>
                m.id === pendingId ? { ...m, content: errorText } : m
              ),
              isSending: false
            }
          }
          const errorMsg: Message = {
            id: `msg-${Date.now()}-e`,
            sender: 'assistant',
            content: errorText,
            timestamp: timestamp()
          }
          return { ...chat, messages: [...chat.messages, errorMsg], isSending: false }
        })
      )
    } finally {
      abortControllers.current.delete(targetChatId)
      const next = queuedMessages.current.get(targetChatId)?.shift()
      const remaining = queuedMessages.current.get(targetChatId) || []
      if (remaining.length === 0) queuedMessages.current.delete(targetChatId)
      setChats((prev) =>
        prev.map((chat) =>
          chat.id === targetChatId ? { ...chat, queuedCount: remaining.length } : chat
        )
      )
      if (next) {
        processingQueued.current.add(targetChatId)
        void handleSendMessage(
          next.content,
          next.tool,
          next.provider,
          next.model,
          next.attachments,
          next.mode,
          next.draftKind,
          next.options
        )
      }
    }
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white dark:bg-chrome">
      <div className="flex h-11 shrink-0">
        <div className={isSidebarCollapsed && activeView !== 'profile' ? 'w-[124px] shrink-0' : 'w-64 shrink-0'}>
          <TitleBar sidebarCollapsed={isSidebarCollapsed}
            onToggleSidebar={activeView === 'profile' ? undefined : () => setIsSidebarCollapsed(v => !v)} />
        </div>
        <div ref={setHeaderSlot} className="window-header flex min-w-0 flex-1 items-center rounded-tl-xl bg-white px-3 dark:bg-background">
          {activeView !== 'chat' && <span className="text-sm font-medium">{{ library: 'My Library', help: 'Help', profile: 'Settings' }[activeView]}</span>}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden bg-white dark:bg-background">
      {/* One shared left rail: Settings swaps its own navigation into this column. */}
      {activeView !== 'profile' && <Sidebar
        isCollapsed={isSidebarCollapsed}
        setIsCollapsed={setIsSidebarCollapsed}
        activeChatId={activeChatId}
        setActiveChatId={(id) => {
          setActiveChatId(id)
          setActiveView('chat')
        }}
        chats={chats}
        onNewChat={handleNewChat}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onTogglePin={handleTogglePin}
        onDeleteChat={handleDeleteChat}
        onRenameChat={handleRenameChat}
        onOpenLibrary={() => setActiveView('library')}
        onOpenProfile={openSettings}
        onOpenHelp={() => setActiveView('help')}
        activeView={activeView}
      />}

      {activeView === 'library' && (
        <Library
          chats={chats}
          onSelectChat={(id) => {
            setActiveChatId(id)
            setActiveView('chat')
          }}
          onClose={() => setActiveView('chat')}
          onTogglePin={handleTogglePin}
          onDeleteChat={handleDeleteChat}
          onRenameChat={handleRenameChat}
          onNewChat={handleNewChat}
          onCreateFromTemplate={handleStartFromTemplate}
          onOpenStudioDocument={(docId, chatId) => {
            if (chatId) setActiveChatId(chatId)
            setPanelChatId(chatId ?? activeChatId)
            setStudioDocId(docId)
            setStudioOpen(true)
            setActiveView('chat')
          }}
        />
      )}
      {activeView === 'profile' && <Profile initialSection={settingsPage} onClose={() => setActiveView('chat')} />}
      {activeView === 'help' && <Help onClose={() => setActiveView('chat')} />}
      {activeView === 'chat' && (
        <div className="flex min-w-0 flex-1 overflow-hidden">
          <ChatArea
            headerSlot={headerSlot}
            isSidebarCollapsed={isSidebarCollapsed}
            setIsSidebarCollapsed={setIsSidebarCollapsed}
            activeChat={activeChat}
            composerPreference={composerByChat[activeChatId ?? 'new']}
            onComposerChange={(update) => {
              const key = activeChatId ?? 'new'
              setComposerByChat((prev) => ({ ...prev, [key]: {
                intent: update.intent ?? prev[key]?.intent ?? 'auto',
                draftKind: update.draftKind ?? prev[key]?.draftKind ?? 'research_brief'
              } }))
            }}
            onSendMessage={handleSendMessage}
            onNewChat={handleNewChat}
            onTogglePin={handleTogglePin}
            onMessageRevealed={handleMessageRevealed}
            onStopSending={handleStopSending}
            onRetryMessage={handleRetryMessage}
            onCompactChat={handleCompactChat}
            onPlanStatus={handlePlanStatus}
            onToolApprovalDecision={(messageId, decision) => {
              const pending = pendingToolApprovals.current.get(messageId)
              if (!pending) return
              pendingToolApprovals.current.delete(messageId)
              if (decision === 'always_allow') {
                saveToolPermission(pending.scope, 'allow')
              }
              setChats((prev) =>
                prev.map((chat) =>
                  chat.id === pending.chatId
                    ? {
                        ...chat,
                        messages: chat.messages.map((m) =>
                          m.id === messageId && m.toolApproval
                            ? {
                                ...m,
                                toolApproval: {
                                  ...m.toolApproval,
                                  status: decision === 'deny' ? 'denied' : 'approved',
                                  alwaysAllowed: decision === 'always_allow'
                                }
                              }
                            : m
                        )
                      }
                    : chat
                )
              )
              void handleSendMessage(
                pending.content,
                null,
                pending.provider,
                pending.model,
                pending.attachments,
                pending.mode,
                pending.draftKind,
                pending.options,
                undefined,
                {
                  skipUserMessage: true,
                  skipAutoTools: decision === 'deny',
                  grantedTool: decision === 'deny' ? null : pending.tool,
                  route: pending.route,
                  approvalMessageId: messageId
                }
              )
            }}
            onAppApprovalStatus={(messageId, callId, status) => {
              setChats((prev) => prev.map((chat) => ({
                ...chat,
                messages: chat.messages.map((m) => m.id !== messageId ? m : {
                  ...m, appApprovals: m.appApprovals?.map((a) => a.callId === callId ? { ...a, status } : a)
                })
              })))
            }}
            onLocalModelAction={(messageId, action) => {
              const pending = pendingLocalStarts.current.get(messageId)
              if (!pending) return
              const setCard = (patch: Partial<NonNullable<Message['localOffline']>>): void =>
                setChats((prev) => prev.map((chat) => chat.id !== pending.chatId ? chat : {
                  ...chat, messages: chat.messages.map((m) => m.id === messageId && m.localOffline
                    ? { ...m, localOffline: { ...m.localOffline, ...patch } } : m)
                }))
              const resend = (provider: string, options: SendOptions): void => {
                pendingLocalStarts.current.delete(messageId)
                void handleSendMessage(pending.content, pending.tool, provider, pending.model,
                  pending.attachments, pending.mode, pending.draftKind, options, undefined,
                  { skipUserMessage: true })
              }
              if (action === 'cloud') {
                setCard({ status: 'ready', detail: undefined })
                resend('auto', { ...pending.options, allowCloud: true })
                return
              }
              setCard({ status: 'starting', detail: undefined })
              let failed: string | null = null
              void startLocalModel((event) => {
                if (event.phase === 'error') failed = event.message
                else setCard({ status: 'starting', detail: event.message })
              }).then(() => {
                if (failed) setCard({ status: 'failed', detail: failed })
                else {
                  setCard({ status: 'ready', detail: undefined })
                  resend(pending.provider, pending.options)
                }
              }, (error: unknown) => setCard({ status: 'failed', detail: friendlyErrorMessage(error, 'Could not start the local model.') }))
            }}
            openThread={openThread}
            onOpenSettings={() => openSettings('connections')}
            documentPanelOpen={panelVisible}
            onToggleDocumentPanel={() => {
              setPanelChatId(activeChatId)
              if (!panelVisible) setStudioDocId(null)
              setStudioOpen(!panelVisible)
            }}
            activeDocumentId={panelVisible ? selectedDocId : null}
            onOpenDocument={(docId) => {
              setPanelChatId(activeChatId)
              setStudioDocId(docId)
              setStudioOpen(true)
            }}
            onOpenDraftAsPdf={(filename, draftContent) => {
              void handleSendMessage(
                `Turn this draft (${filename}) into a formatted printable PDF:\n\n${draftContent}`,
                'createPdf',
                activeChat?.provider ?? 'auto',
                activeChat?.model ?? null,
                [],
                'auto',
                'research_brief',
                { reasoning: 'medium', allowCloud: true }
              )
            }}
          />
          <AnimatePresence initial={false}>
            {panelVisible && (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize document panel"
                  onMouseDown={startStudioResize}
                  onDoubleClick={() => setStudioWidth(Math.round(window.innerWidth * 0.48))}
                  className="w-1.5 shrink-0 cursor-col-resize bg-transparent"
                />
                <motion.section
                  key="doc-studio-panel"
                  aria-label="File panel"
                  initial={{ width: 0, opacity: 0 }}
                  animate={{ width: studioWidth, opacity: 1 }}
                  exit={{ width: 0, opacity: 0 }}
                  transition={spring.gentle}
                  className="my-2 mr-2 flex max-w-[65%] shrink-0 overflow-hidden rounded-2xl bg-chrome p-1.5"
                >
                  {panelDocument?.format === 'md' ? (
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                      <header className="flex h-12 items-center gap-3 px-4 text-sm">
                        <strong className="min-w-0 flex-1 truncate">{panelDocument.title.replace(/\.md$/i, '')}.md</strong>
                        <button className="rounded-md px-2 py-1 hover:bg-black/5 dark:hover:bg-white/10"
                          onClick={() => downloadMarkdown(panelDocument.title, panelDocument.markdown ?? '')}>Export</button>
                        <button className="window-tool" aria-label="Close document panel" onClick={() => setStudioOpen(false)}>×</button>
                      </header>
                      <pre className="flex-1 overflow-auto whitespace-pre-wrap break-words p-6 font-mono text-sm leading-6">{panelDocument.markdown}</pre>
                    </div>
                  ) : <DocumentStudio key={selectedDocId}
                    onClose={() => setStudioOpen(false)}
                    docId={selectedDocId}
                    onDocumentChange={handleStudioDocumentChange}
                    context={activeChat?.messages.map((m) => `${m.sender === 'user' ? 'User' : 'Atlas'}: ${m.content}`).join('\n\n') || undefined}
                  />}
                </motion.section>
              </>
            )}
          </AnimatePresence>
        </div>
      )}
      </div>
    </div>
  )
}

export default Home
