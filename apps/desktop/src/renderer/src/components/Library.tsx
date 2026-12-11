import React, { useMemo, useRef, useState } from 'react'
import { motion } from 'motion/react'
import {
  ArrowUpDown,
  FileText,
  Image as ImageIcon,
  LayoutGrid,
  List,
  ListChecks,
  MessageSquare,
  Pencil,
  Pin,
  Plus,
  Search,
  X
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import type { Chat } from './ChatArea'
import type { DraftKind } from '@/lib/api'
import type { ChatIntent } from '@/lib/chat-intent'
import { loadDocuments, saveDocuments, type StudioDocument } from '@/lib/documents'
import { EmptyState, RuneIcon, type RuneIconName } from '@/components/ui/rune-icon'
import DocumentLibrary from './DocumentLibrary'

interface LibraryProps {
  chats: Chat[]
  onSelectChat: (id: string) => void
  onClose: () => void
  onTogglePin: (id: string) => void
  onDeleteChat: (id: string) => void
  onRenameChat: (id: string, newTitle: string) => void
  onOpenStudioDocument?: (docId: string, chatId?: string) => void
  onCreateFromTemplate?: (opts: { intent: ChatIntent; draftKind?: DraftKind }) => void
  onNewChat?: () => void
}

type LibraryTab = 'all' | 'artifacts' | 'chats' | 'pinned' | 'indexed'
type SortMode = 'recent' | 'pinned' | 'alpha'
type ViewMode = 'grid' | 'list'
type ItemKind = 'pdf' | 'draft' | 'plan' | 'image' | 'chat'

interface CardPreview {
  heading: string
  subheading?: string
  body: string
  tableRows?: string[][]
  imageSrc?: string
  isMinimal: boolean
}

interface LibraryItem {
  id: string
  kind: ItemKind
  title: string
  dateLabel: string
  sortAt: number
  isPinned: boolean
  metaLabel: string
  searchableText: string
  preview: CardPreview
  chat?: Chat
  docId?: string
  standaloneDoc?: StudioDocument
}

const KIND_LABELS: Record<ItemKind, string> = {
  pdf: 'PDF',
  draft: 'Draft',
  plan: 'Plan',
  image: 'Image',
  chat: 'Chat'
}

const SORT_LABELS: Record<SortMode, string> = {
  recent: 'Recent',
  pinned: 'Pinned first',
  alpha: 'A–Z'
}

function formatCardDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'Recently'
  const diff = Date.now() - ms
  if (diff >= 0 && diff < 60_000) return 'Just now'
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

function chatTimestampMs(chat: Chat): number {
  const m = /^chat-(\d{10,})/.exec(chat.id)
  return m ? Number(m[1]) : 0
}

function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseMarkdownTable(text: string): string[][] | undefined {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length - 1; i++) {
    const header = lines[i].trim()
    const sep = lines[i + 1].trim()
    if (!header.includes('|') || !/^\|?[\s:|-]+\|[\s:|-]*$/.test(sep)) continue
    const parseRow = (line: string): string[] =>
      line
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => stripMarkdown(c).slice(0, 48))
        .filter((_, idx, arr) => arr.length > 0 && idx < 3)
    const rows: string[][] = [parseRow(header)]
    for (let j = i + 2; j < lines.length && rows.length < 4; j++) {
      const rowLine = lines[j].trim()
      if (!rowLine.includes('|')) break
      const cells = parseRow(rowLine)
      if (cells.length >= 2) rows.push(cells)
    }
    if (rows.length >= 2 && rows[0].length >= 2) return rows
  }
  return undefined
}

function extractHtmlPreview(html: string, fallbackTitle: string): CardPreview {
  if (!html.trim()) {
    return { heading: fallbackTitle, body: '', isMinimal: true }
  }
  try {
    if (typeof DOMParser !== 'undefined') {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      const table = doc.querySelector('table')
      let tableRows: string[][] | undefined
      if (table) {
        const parsed = Array.from(table.querySelectorAll('tr'))
          .slice(0, 4)
          .map((tr) =>
            Array.from(tr.querySelectorAll('th, td'))
              .slice(0, 3)
              .map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 48))
          )
          .filter((r) => r.length >= 2)
        if (parsed.length >= 2) tableRows = parsed
      }
      const h1 = doc.querySelector('h1, h2')?.textContent?.replace(/\s+/g, ' ').trim()
      const allHeadings = Array.from(doc.querySelectorAll('h2, h3'))
        .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() || '')
        .filter((t) => t && t !== h1)
      const subheading = allHeadings[0]
      const bodyParts = Array.from(doc.querySelectorAll('p, li'))
        .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() || '')
        .filter(Boolean)
      const body = bodyParts.join(' ').slice(0, 260)
      const heading = h1 || fallbackTitle
      return {
        heading,
        subheading,
        body,
        tableRows,
        isMinimal: !body && !tableRows && !subheading
      }
    }
  } catch {
    // Fall back to plain tag stripping below.
  }
  const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return {
    heading: fallbackTitle,
    body: plain.slice(0, 260),
    isMinimal: plain.length < 12
  }
}

function extractMarkdownPreview(
  title: string,
  markdown: string,
  imageSrc?: string
): CardPreview {
  if (imageSrc) {
    return {
      heading: title,
      body: stripMarkdown(markdown).slice(0, 140),
      imageSrc,
      isMinimal: false
    }
  }
  const tableRows = parseMarkdownTable(markdown)
  const headingMatch = /^#{1,3}\s+(.+)$/m.exec(markdown)
  const subheading = headingMatch ? stripMarkdown(headingMatch[1]) : undefined
  const withoutTable = markdown
    .split('\n')
    .filter((line) => !/^\|.*\|/.test(line.trim()))
    .join('\n')
  const cleaned = stripMarkdown(withoutTable)
  const body =
    subheading && cleaned.startsWith(subheading)
      ? cleaned.slice(subheading.length).trim()
      : cleaned
  return {
    heading: title,
    subheading: subheading && subheading !== title ? subheading : undefined,
    body: body.slice(0, 260),
    tableRows,
    isMinimal: !tableRows && cleaned.length < 24
  }
}

function classifyChat(chat: Chat, docsById: Map<string, StudioDocument>): LibraryItem {
  const docMsg = [...chat.messages].reverse().find((m) => m.document?.docId || m.document)
  const draftMsg = [...chat.messages].reverse().find((m) => m.draft)
  const planMsg = [...chat.messages]
    .reverse()
    .find((m) => m.tool === 'plan' || m.tool === 'thinkLonger' || Boolean(m.planStatus))
  let imageSrc: string | undefined
  for (let i = chat.messages.length - 1; i >= 0 && !imageSrc; i--) {
    const img = chat.messages[i].attachments?.find((a) => a.kind === 'image')
    if (img && img.kind === 'image') imageSrc = img.path
  }

  const linkedDocId = docMsg?.document?.docId
  const linkedDoc = linkedDocId ? docsById.get(linkedDocId) : undefined

  const assistantMsgs = chat.messages.filter((m) => m.sender === 'assistant' && m.content.trim())
  const lastAssistant = assistantMsgs[assistantMsgs.length - 1]
  const lastUser = [...chat.messages].reverse().find((m) => m.sender === 'user' && m.content.trim())

  let kind: ItemKind = 'chat'
  let metaLabel = `${chat.messages.length} msg${chat.messages.length === 1 ? '' : 's'}`
  let preview: CardPreview

  if (docMsg?.document) {
    kind = docMsg.document.format === 'md' ? 'draft' : 'pdf'
    const versions = linkedDoc?.versions?.length ?? docMsg.document.versionCount
    metaLabel = versions && versions > 1 ? `PDF · v${versions}` : 'PDF'
    if (docMsg.document.format === 'md') metaLabel = 'Markdown'
    preview = linkedDoc
      ? extractHtmlPreview(linkedDoc.html, docMsg.document.title || chat.title)
      : extractMarkdownPreview(
          docMsg.document.title || chat.title,
          docMsg.document.markdown || lastAssistant?.content || docMsg.content || ''
        )
  } else if (draftMsg?.draft) {
    kind = 'draft'
    metaLabel = `Draft · ${draftMsg.draft.filename}`
    preview = extractMarkdownPreview(
      chat.title,
      draftMsg.content || lastAssistant?.content || ''
    )
  } else if (planMsg) {
    kind = 'plan'
    metaLabel = planMsg.planStatus === 'approved' ? 'Plan · Approved' : 'Plan'
    preview = extractMarkdownPreview(chat.title, planMsg.content)
  } else if (imageSrc) {
    kind = 'image'
    metaLabel = 'Image'
    preview = extractMarkdownPreview(chat.title, lastAssistant?.content || lastUser?.content || '', imageSrc)
  } else {
    kind = 'chat'
    const text = lastAssistant?.content || lastUser?.content || ''
    const totalChars = chat.messages.reduce((sum, m) => sum + m.content.trim().length, 0)
    preview = extractMarkdownPreview(chat.title, text)
    if (!lastAssistant && totalChars < 24) {
      preview = { ...preview, isMinimal: true }
    }
  }

  const sortAt = linkedDoc?.updatedAt || chatTimestampMs(chat)
  const searchableText = [
    chat.title,
    preview.heading,
    preview.subheading,
    preview.body,
    ...chat.messages.slice(-4).map((m) => m.content.slice(0, 200))
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  return {
    id: chat.id,
    kind,
    title: chat.title,
    dateLabel: chat.timestamp || formatCardDate(sortAt),
    sortAt,
    isPinned: chat.isPinned,
    metaLabel,
    searchableText,
    preview,
    chat,
    docId: linkedDocId
  }
}

interface TemplateAction {
  id: string
  label: string
  tint: string
  icon: RuneIconName
  intent?: ChatIntent
  draftKind?: DraftKind
  tab?: LibraryTab
}

const TEMPLATES: TemplateAction[] = [
  {
    id: 'pdf',
    label: 'PDF Doc',
    tint: 'bg-blue-500/[0.09] dark:bg-blue-400/[0.09]',
    icon: 'glassFile',
    intent: 'createPdf'
  },
  {
    id: 'research',
    label: 'Research',
    tint: 'bg-amber-500/[0.09] dark:bg-amber-400/[0.09]',
    icon: 'glassSearch',
    intent: 'deepResearch'
  },
  {
    id: 'comparison',
    label: 'Comparison',
    tint: 'bg-emerald-500/[0.09] dark:bg-emerald-400/[0.09]',
    icon: 'glassChart',
    intent: 'draftDocument',
    draftKind: 'comparison'
  },
  {
    id: 'memo',
    label: 'Memo',
    tint: 'bg-violet-500/[0.09] dark:bg-violet-400/[0.09]',
    icon: 'glassEdit',
    intent: 'draftDocument',
    draftKind: 'decision_memo'
  },
  {
    id: 'plan',
    label: 'Plan',
    tint: 'bg-red-500/[0.09] dark:bg-red-400/[0.09]',
    icon: 'glassClipboard',
    intent: 'plan'
  },
  {
    id: 'code',
    label: 'Code',
    tint: 'bg-pink-500/[0.09] dark:bg-pink-400/[0.09]',
    icon: 'glassCode',
    intent: 'coding'
  },
  {
    id: 'indexed',
    label: 'Index Files',
    tint: 'bg-zinc-500/[0.09] dark:bg-zinc-400/[0.09]',
    icon: 'glassFolder',
    tab: 'indexed'
  }
]

function KindBadgeIcon({ kind }: { kind: ItemKind }): React.JSX.Element {
  const cls = 'h-3.5 w-3.5 text-[#A1A1AA] dark:text-[#71717A]'
  if (kind === 'pdf' || kind === 'draft') return <FileText className={cls} />
  if (kind === 'plan') return <ListChecks className={cls} />
  if (kind === 'image') return <ImageIcon className={cls} />
  return <MessageSquare className={cls} />
}

function minimalRune(kind: ItemKind): RuneIconName {
  if (kind === 'pdf' || kind === 'draft') return 'glassFile'
  if (kind === 'plan') return 'glassClipboard'
  if (kind === 'image') return 'glassImages'
  return 'glassBubble'
}

export default function Library({
  chats,
  onSelectChat,
  onClose,
  onTogglePin,
  onDeleteChat,
  onRenameChat,
  onOpenStudioDocument,
  onCreateFromTemplate,
  onNewChat
}: LibraryProps): React.JSX.Element {
  const [studioDocs, setStudioDocs] = useState<StudioDocument[]>(() => loadDocuments())
  const [activeTab, setActiveTab] = useState<LibraryTab>('all')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [sortMode, setSortMode] = useState<SortMode>('recent')
  const [viewMode, setViewMode] = useState<ViewMode>('grid')
  const [editingChatId, setEditingChatId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  const items = useMemo<LibraryItem[]>(() => {
    const docsById = new Map(studioDocs.map((d) => [d.id, d]))
    const linkedDocIds = new Set<string>()
    const chatItems = chats.map((chat) => {
      const item = classifyChat(chat, docsById)
      if (item.docId) linkedDocIds.add(item.docId)
      return item
    })

    const standaloneDocItems: LibraryItem[] = studioDocs
      .filter((doc) => !linkedDocIds.has(doc.id))
      .map((doc) => {
        const preview = extractHtmlPreview(doc.html, doc.title)
        return {
          id: `doc-${doc.id}`,
          kind: 'pdf',
          title: doc.title,
          dateLabel: formatCardDate(doc.updatedAt),
          sortAt: doc.updatedAt,
          isPinned: false,
          metaLabel:
            doc.versions?.length > 1 ? `PDF · v${doc.versions.length}` : 'PDF Document',
          searchableText: [doc.title, preview.heading, preview.subheading, preview.body]
            .filter(Boolean)
            .join(' ')
            .toLowerCase(),
          preview,
          docId: doc.id,
          standaloneDoc: doc
        }
      })

    return [...chatItems, ...standaloneDocItems]
  }, [chats, studioDocs])

  const counts = useMemo(() => {
    const artifacts = items.filter((i) => i.kind !== 'chat').length
    const onlyChats = items.filter((i) => i.kind === 'chat').length
    const pinned = items.filter((i) => i.isPinned).length
    return { all: items.length, artifacts, chats: onlyChats, pinned }
  }, [items])

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const byTab = items.filter((item) => {
      if (activeTab === 'artifacts') return item.kind !== 'chat'
      if (activeTab === 'chats') return item.kind === 'chat'
      if (activeTab === 'pinned') return item.isPinned
      return true
    })
    const byQuery = q ? byTab.filter((item) => item.searchableText.includes(q)) : byTab
    return [...byQuery].sort((a, b) => {
      if (sortMode === 'alpha') return a.title.localeCompare(b.title)
      if (sortMode === 'pinned') {
        if (a.isPinned !== b.isPinned) return Number(b.isPinned) - Number(a.isPinned)
        return b.sortAt - a.sortAt
      }
      if (a.isPinned !== b.isPinned) return Number(b.isPinned) - Number(a.isPinned)
      return b.sortAt - a.sortAt
    })
  }, [items, activeTab, searchQuery, sortMode])

  const openItem = (item: LibraryItem): void => {
    if (editingChatId && editingChatId === item.chat?.id) return
    if (item.docId && onOpenStudioDocument) {
      onOpenStudioDocument(item.docId, item.chat?.id)
      return
    }
    if (item.chat) {
      onSelectChat(item.chat.id)
    }
  }

  const startRename = (chat: Chat): void => {
    setEditingChatId(chat.id)
    setEditTitle(chat.title)
  }

  const saveRename = (id: string): void => {
    if (editTitle.trim()) onRenameChat(id, editTitle.trim())
    setEditingChatId(null)
  }

  const deleteStandaloneDoc = (docId: string): void => {
    const next = studioDocs.filter((d) => d.id !== docId)
    saveDocuments(next)
    setStudioDocs(next)
  }

  const cycleSort = (): void => {
    setSortMode((prev) => (prev === 'recent' ? 'pinned' : prev === 'pinned' ? 'alpha' : 'recent'))
  }

  const handleTemplateClick = (tpl: TemplateAction): void => {
    if (tpl.tab) {
      setActiveTab(tpl.tab)
      return
    }
    if (tpl.intent && onCreateFromTemplate) {
      onCreateFromTemplate({ intent: tpl.intent, draftKind: tpl.draftKind })
      return
    }
    onNewChat?.()
  }

  const tabs: { id: LibraryTab; label: string; count?: number }[] = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'artifacts', label: 'Artifacts', count: counts.artifacts },
    { id: 'chats', label: 'Chats', count: counts.chats },
    { id: 'pinned', label: 'Pinned', count: counts.pinned },
    { id: 'indexed', label: 'Indexed Files' }
  ]

  return (
    <main className="flex-1 h-full flex flex-col bg-[#FFFFFF] dark:bg-background overflow-hidden">
      {/* Header + filter tabs */}
      <header className="shrink-0 px-6 md:px-10 pt-6">
        <div className="mx-auto w-full max-w-5xl space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h1 className="text-2xl font-semibold tracking-tight text-[#18181B] dark:text-foreground">
              Library
            </h1>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[#F4F4F5] dark:hover:bg-muted text-[#71717A] dark:text-muted-foreground hover:text-[#18181B] dark:hover:text-foreground transition-colors cursor-pointer"
              title="Back to chat"
              aria-label="Back to chat"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav aria-label="Library sections" className="flex items-center gap-5">
              {tabs.map((tab) => {
                const selected = activeTab === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    aria-pressed={selected}
                    className={cn(
                      'relative pb-2.5 text-[13px] font-medium transition-colors cursor-pointer flex items-center gap-1.5',
                      selected
                        ? 'text-[#18181B] dark:text-foreground'
                        : 'text-[#71717A] dark:text-muted-foreground hover:text-[#18181B] dark:hover:text-foreground'
                    )}
                  >
                    <span>{tab.label}</span>
                    {typeof tab.count === 'number' && tab.count > 0 && (
                      <span className="rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-1.5 py-0.2 text-[10.5px] tabular-nums text-[#71717A] dark:text-muted-foreground">
                        {tab.count}
                      </span>
                    )}
                    {selected && (
                      <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#18181B] dark:bg-foreground" />
                    )}
                  </button>
                )
              })}
            </nav>

            <div className="flex items-center gap-1 pb-1.5">
              {(searchOpen || searchQuery) && activeTab !== 'indexed' && (
                <div className="flex items-center gap-1.5 h-8 rounded-lg bg-[#F4F4F5] dark:bg-[#1C1C20] border border-black/[0.06] dark:border-white/[0.08] px-2.5 mr-1">
                  <Search className="h-3.5 w-3.5 text-[#71717A] dark:text-muted-foreground shrink-0" />
                  <input
                    ref={searchInputRef}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search chats & artifacts…"
                    aria-label="Search library"
                    className="w-40 sm:w-52 bg-transparent outline-none text-xs text-[#18181B] dark:text-foreground placeholder:text-[#A1A1AA]"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-foreground cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}

              {activeTab !== 'indexed' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchOpen((prev) => {
                        const next = !prev
                        if (next) setTimeout(() => searchInputRef.current?.focus(), 0)
                        return next
                      })
                    }}
                    title="Search library"
                    aria-label="Toggle library search"
                    className={cn(
                      'h-8 w-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer',
                      searchOpen || searchQuery
                        ? 'bg-[#F4F4F5] dark:bg-muted text-[#18181B] dark:text-foreground'
                        : 'text-[#71717A] dark:text-muted-foreground hover:bg-[#F4F4F5] dark:hover:bg-muted hover:text-[#18181B] dark:hover:text-foreground'
                    )}
                  >
                    <Search className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={cycleSort}
                    title={`Sort: ${SORT_LABELS[sortMode]}`}
                    aria-label={`Sort: ${SORT_LABELS[sortMode]}`}
                    className="h-8 px-2 rounded-lg flex items-center gap-1 text-xs font-medium text-[#71717A] dark:text-muted-foreground hover:bg-[#F4F4F5] dark:hover:bg-muted hover:text-[#18181B] dark:hover:text-foreground transition-colors cursor-pointer"
                  >
                    <ArrowUpDown className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{SORT_LABELS[sortMode]}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
                    title={viewMode === 'grid' ? 'Switch to list view' : 'Switch to card view'}
                    aria-label={viewMode === 'grid' ? 'Switch to list view' : 'Switch to card view'}
                    className="h-8 w-8 rounded-lg flex items-center justify-center text-[#71717A] dark:text-muted-foreground hover:bg-[#F4F4F5] dark:hover:bg-muted hover:text-[#18181B] dark:hover:text-foreground transition-colors cursor-pointer"
                  >
                    {viewMode === 'grid' ? <List className="h-4 w-4" /> : <LayoutGrid className="h-4 w-4" />}
                  </button>
                </>
              )}

              {(onNewChat || onCreateFromTemplate) && (
                <button
                  type="button"
                  onClick={() => (onNewChat ? onNewChat() : onCreateFromTemplate?.({ intent: 'auto' }))}
                  title="New chat"
                  aria-label="New chat"
                  className="h-8 w-8 rounded-lg flex items-center justify-center text-[#71717A] dark:text-muted-foreground hover:bg-[#F4F4F5] dark:hover:bg-muted hover:text-[#18181B] dark:hover:text-foreground transition-colors cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main scrollable body */}
      <div className="flex-1 overflow-y-auto no-scrollbar px-6 md:px-10 py-6">
        <div className="mx-auto w-full max-w-5xl space-y-8">
          {activeTab === 'indexed' ? (
            <DocumentLibrary />
          ) : (
            <>
              {/* "Make something new" horizontal starter tiles */}
              {!searchQuery && activeTab !== 'pinned' && (
                <section aria-labelledby="make-new-heading">
                  <h2
                    id="make-new-heading"
                    className="text-xs font-medium text-[#71717A] dark:text-muted-foreground mb-3"
                  >
                    Make something new
                  </h2>
                  <div className="flex items-start gap-3 overflow-x-auto no-scrollbar pb-1">
                    {TEMPLATES.map(tpl => (
                      <button key={tpl.id} type="button" onClick={() => handleTemplateClick(tpl)}
                        className="group w-[104px] shrink-0 cursor-pointer rounded-2xl text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring">
                        <span className={cn('grid h-[70px] place-items-center rounded-2xl', tpl.tint)}>
                          <RuneIcon name={tpl.icon} size={39}
                            className="drop-shadow-sm motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover:-translate-y-0.5 motion-safe:group-focus-visible:-translate-y-0.5" />
                        </span>
                        <span className="mt-2 block truncate text-xs font-medium text-[#52525B] dark:text-secondary-foreground">{tpl.label}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Empty state */}
              {visibleItems.length === 0 && (
                <EmptyState
                  icon="glassFolder"
                  title={
                    searchQuery
                      ? 'No matching chats or artifacts'
                      : activeTab === 'pinned'
                        ? 'No pinned items yet'
                        : activeTab === 'artifacts'
                          ? 'No artifacts yet'
                          : 'Your library is empty'
                  }
                  description={
                    searchQuery
                      ? 'Try a different keyword or clear the search filter.'
                      : 'Create a PDF, Draft, Plan, or conversation to see preview cards here.'
                  }
                />
              )}

              {/* Grid view (Claude Artifacts style preview cards) */}
              {visibleItems.length > 0 && viewMode === 'grid' && (
                <div
                  data-testid="library-card-grid"
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-7"
                >
                  {visibleItems.map((item, idx) => {
                    const isEditing = item.chat && editingChatId === item.chat.id
                    return (
                      <motion.article
                        key={item.id}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ ...spring.smooth, delay: Math.min(idx * 0.02, 0.16) }}
                        className="group relative flex flex-col"
                      >
                        {/* Preview window */}
                        <div
                          onClick={() => openItem(item)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              openItem(item)
                            }
                          }}
                          aria-label={`Open ${item.title}`}
                          className="relative h-[172px] rounded-2xl bg-[#F4F4F5] dark:bg-[#1B1B1E] border border-black/[0.06] dark:border-white/[0.07] pt-4 px-4 pb-0 overflow-hidden cursor-pointer transition-all duration-150 group-hover:border-black/[0.15] dark:group-hover:border-white/[0.18] group-hover:shadow-[0_8px_24px_rgba(0,0,0,0.06)] dark:group-hover:shadow-[0_10px_28px_rgba(0,0,0,0.38)]"
                        >
                          {item.preview.imageSrc ? (
                            <div className="h-full w-full rounded-t-xl overflow-hidden border border-b-0 border-black/[0.07] dark:border-white/[0.08] bg-white dark:bg-background">
                              <img
                                src={item.preview.imageSrc}
                                alt={item.title}
                                className="h-full w-full object-cover object-top"
                              />
                            </div>
                          ) : item.preview.tableRows ? (
                            <div className="h-full rounded-t-xl bg-white dark:bg-background border border-b-0 border-black/[0.07] dark:border-white/[0.08] p-2.5 overflow-hidden">
                              <table className="w-full border-collapse text-[8.5px] leading-tight text-left">
                                <thead>
                                  <tr className="text-[#71717A] dark:text-muted-foreground">
                                    {item.preview.tableRows[0].map((cell, ci) => (
                                      <th key={ci} className="pb-1.5 pr-1.5 font-semibold truncate max-w-[80px]">
                                        {cell}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {item.preview.tableRows.slice(1).map((row, ri) => (
                                    <tr
                                      key={ri}
                                      className="text-[#27272A] dark:text-[#E4E4E7]"
                                    >
                                      {row.map((cell, ci) => (
                                        <td key={ci} className="py-1.5 pr-1.5 truncate max-w-[80px]">
                                          {cell}
                                        </td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          ) : item.preview.isMinimal ? (
                            <div className="mx-auto mt-1 h-[132px] w-[62%] rounded-t-xl bg-white/85 dark:bg-background border border-b-0 border-black/[0.06] dark:border-white/[0.08] flex items-center justify-center">
                              <RuneIcon name={minimalRune(item.kind)} size={28} className="opacity-70" />
                            </div>
                          ) : (
                            <div className="h-full rounded-t-xl bg-white dark:bg-background border border-b-0 border-black/[0.07] dark:border-white/[0.08] p-3.5 overflow-hidden shadow-[0_2px_8px_rgba(0,0,0,0.03)]">
                              <p className="font-serif text-[12px] font-medium leading-snug text-[#18181B] dark:text-[#F4F4F5] line-clamp-2">
                                {item.preview.heading}
                              </p>
                              <p className="mt-0.5 text-[8.5px] text-[#A1A1AA] dark:text-[#71717A]">
                                {item.dateLabel} · {KIND_LABELS[item.kind]}
                              </p>
                              {item.preview.subheading && (
                                <p className="mt-2 text-[9.5px] font-semibold text-[#27272A] dark:text-[#E4E4E7] truncate">
                                  {item.preview.subheading}
                                </p>
                              )}
                              {item.preview.body && (
                                <p className="mt-1 text-[9px] leading-[1.48] text-[#52525B] dark:text-muted-foreground line-clamp-4">
                                  {item.preview.body}
                                </p>
                              )}
                            </div>
                          )}

                          {/* Soft bottom gradient fade */}
                          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[#F4F4F5] dark:from-[#1B1B1E] to-transparent" />
                        </div>

                        {/* Floating hover controls (siblings, not nested inside preview button) */}
                        <div className="absolute top-2.5 right-2.5 z-10 flex items-center gap-0.5 rounded-lg bg-white/90 dark:bg-card/90 backdrop-blur-md border border-black/[0.08] dark:border-white/[0.1] p-0.5 shadow-sm opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          {item.chat && (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onTogglePin(item.chat!.id)
                                }}
                                title={item.isPinned ? 'Unpin' : 'Pin'}
                                aria-label={item.isPinned ? 'Unpin' : 'Pin'}
                                className={cn(
                                  'p-1.5 rounded-md hover:bg-black/[0.06] dark:hover:bg-white/[0.1] transition-colors cursor-pointer',
                                  item.isPinned
                                    ? 'text-[#18181B] dark:text-foreground'
                                    : 'text-[#71717A] dark:text-muted-foreground'
                                )}
                              >
                                <Pin className={cn('h-3.5 w-3.5', item.isPinned && 'fill-current')} />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  startRename(item.chat!)
                                }}
                                title="Rename"
                                aria-label="Rename"
                                className="p-1.5 rounded-md text-[#71717A] dark:text-muted-foreground hover:bg-black/[0.06] dark:hover:bg-white/[0.1] hover:text-[#18181B] dark:hover:text-foreground transition-colors cursor-pointer"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onDeleteChat(item.chat!.id)
                                }}
                                title="Delete"
                                aria-label="Delete"
                                className="p-1.5 rounded-md text-[#71717A] dark:text-muted-foreground hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                          {item.standaloneDoc && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                deleteStandaloneDoc(item.standaloneDoc!.id)
                              }}
                              title="Delete document"
                              aria-label={`Delete ${item.title}`}
                              className="p-1.5 rounded-md text-[#71717A] dark:text-muted-foreground hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>

                        {/* Card footer metadata */}
                        <div className="mt-2.5 px-0.5">
                          {isEditing ? (
                            <input
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                              onBlur={() => saveRename(item.chat!.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') saveRename(item.chat!.id)
                                if (e.key === 'Escape') setEditingChatId(null)
                              }}
                              autoFocus
                              aria-label="Rename title"
                              className="w-full text-[13.5px] font-medium text-[#18181B] dark:text-foreground bg-[#FFFFFF] dark:bg-card border border-black/[0.15] dark:border-white/[0.18] rounded-md px-1.5 py-0.5 outline-none"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => openItem(item)}
                              className="block w-full text-left truncate text-[13.5px] font-medium text-[#18181B] dark:text-foreground cursor-pointer hover:underline underline-offset-2"
                            >
                              {item.title}
                            </button>
                          )}
                          <div className="mt-0.5 flex items-center justify-between gap-2 text-[12px] text-[#71717A] dark:text-muted-foreground">
                            <span className="truncate">
                              {item.dateLabel} · {item.metaLabel}
                            </span>
                            <span className="flex items-center gap-1.5 shrink-0">
                              {item.isPinned && <Pin className="h-3 w-3 text-[#71717A] dark:text-muted-foreground" />}
                              <KindBadgeIcon kind={item.kind} />
                            </span>
                          </div>
                        </div>
                      </motion.article>
                    )
                  })}
                </div>
              )}

              {/* Compact list view */}
              {visibleItems.length > 0 && viewMode === 'list' && (
                <div data-testid="library-list-view" className="rounded-2xl border border-black/[0.06] dark:border-white/[0.07] overflow-hidden">
                  {visibleItems.map((item) => {
                    const isEditing = item.chat && editingChatId === item.chat.id
                    return (
                      <div
                        key={item.id}
                        onClick={() => openItem(item)}
                        className="group flex items-center justify-between gap-4 px-4 py-3 hover:bg-[#F4F4F5]/70 dark:hover:bg-[#1B1B1E] cursor-pointer transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="h-8 w-8 rounded-lg bg-[#F4F4F5] dark:bg-muted flex items-center justify-center shrink-0">
                            <KindBadgeIcon kind={item.kind} />
                          </div>
                          <div className="min-w-0">
                            {isEditing ? (
                              <input
                                value={editTitle}
                                onChange={(e) => setEditTitle(e.target.value)}
                                onBlur={() => saveRename(item.chat!.id)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') saveRename(item.chat!.id)
                                  if (e.key === 'Escape') setEditingChatId(null)
                                }}
                                onClick={(e) => e.stopPropagation()}
                                autoFocus
                                className="text-sm font-medium text-[#18181B] dark:text-foreground bg-[#FFFFFF] dark:bg-card border border-black/[0.15] dark:border-white/[0.18] rounded px-1.5 py-0.5 outline-none"
                              />
                            ) : (
                              <div className="flex items-center gap-1.5 min-w-0">
                                {item.isPinned && <Pin className="h-3 w-3 shrink-0 text-[#71717A]" />}
                                <span className="truncate text-sm font-medium text-[#18181B] dark:text-foreground">
                                  {item.title}
                                </span>
                              </div>
                            )}
                            {item.preview.body && (
                              <p className="truncate text-xs text-[#71717A] dark:text-muted-foreground">
                                {item.preview.body}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <span className="text-xs text-[#71717A] dark:text-muted-foreground">
                            {item.dateLabel} · {KIND_LABELS[item.kind]}
                          </span>
                          {item.chat && (
                            <div className="hidden group-hover:flex items-center gap-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onTogglePin(item.chat!.id)
                                }}
                                title={item.isPinned ? 'Unpin' : 'Pin'}
                                aria-label={item.isPinned ? 'Unpin' : 'Pin'}
                                className="p-1 rounded-md text-[#71717A] hover:bg-black/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
                              >
                                <Pin className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  startRename(item.chat!)
                                }}
                                title="Rename"
                                aria-label="Rename"
                                className="p-1 rounded-md text-[#71717A] hover:bg-black/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onDeleteChat(item.chat!.id)
                                }}
                                title="Delete"
                                aria-label="Delete"
                                className="p-1 rounded-md text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  )
}
