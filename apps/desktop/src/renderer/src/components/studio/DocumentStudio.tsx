import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import * as Popover from '@radix-ui/react-popover'
import { ArrowUp, FileText, Loader2, PencilLine, RotateCcw, Square } from 'lucide-react'
import { EmptyState, RuneIcon, type RuneIconName } from '@/components/ui/rune-icon'
import DiagramDialog from './DiagramDialog'
import type { PdfSelection } from './PdfViewer'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { composeDocument, friendlyErrorMessage, getProviderSettings, type ProviderSettingsMap } from '@/lib/api'
import {
  articleOf, documentPage, figureHtml, insertNear, loadDocuments, now, restoreAssets, saveDocuments, stashAssets, withVersion,
  type StudioComment, type StudioDocument
} from '@/lib/documents'
import { toast, GLOBAL_SCOPE } from '@/lib/toasts'
import PdfViewer from './PdfViewer'

/* Document studio: describe a document and the model writes it; it renders to a real PDF
   (Electron printToPDF) shown with pdf.js. Edit it live by instruction ("make section 2 a
   table") or by typing into the page; every change is a version you can go back to. */

type Mode = 'preview' | 'edit'
type Panel = 'comments' | 'history' | null

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
/** A run of typing within this long folds into one "Manual edit" version. */
const EDIT_MERGE_MS = 10 * 60 * 1000

function editablePage(doc: StudioDocument): string {
  return documentPage(doc.html.replace(/^<article/, '<article contenteditable="true" spellcheck="true"'), doc.title, { editable: true })
}

function MenuChip({ icon, label, onClick, disabled, title }: {
  icon: RuneIconName
  label: string
  onClick: () => void
  disabled?: boolean
  title?: string
}): React.JSX.Element {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title}
      className="flex h-7 flex-1 items-center justify-center gap-1 rounded-md text-[11px] font-medium text-[#52525B] hover:bg-[#F4F4F5] disabled:opacity-40 dark:text-muted-foreground dark:hover:bg-muted">
      <RuneIcon name={icon} size={13} /> {label}
    </button>
  )
}

function InsertItem({ icon, label, hint, onClick }: {
  icon: RuneIconName
  label: string
  hint: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button type="button" onClick={onClick}
      className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[#F4F4F5] dark:hover:bg-muted">
      <RuneIcon name={icon} size={15} className="mt-0.5 text-[#52525B] dark:text-muted-foreground" />
      <span>
        <span className="block text-xs font-medium text-[#27272A] dark:text-foreground">{label}</span>
        <span className="block text-[11px] text-[#A1A1AA]">{hint}</span>
      </span>
    </button>
  )
}

export default function DocumentStudio({ onClose, context, docId, onDocumentChange }: {
  onClose: () => void
  context?: string
  docId?: string | null
  onDocumentChange?: (doc: StudioDocument) => void
}): React.JSX.Element {
  const [docs, setDocs] = useState<StudioDocument[]>(loadDocuments)
  const [activeId, setActiveId] = useState<string | null>(() => docId ?? null)
  // The chat decides which document is open: follow it when it changes.
  const [seenDocId, setSeenDocId] = useState(docId)
  if (docId !== seenDocId) {
    setSeenDocId(docId)
    if (docId) {
      setActiveId(docId)
      setDocs(loadDocuments())
    }
  }
  // The PDF and the article HTML it was rendered from; "rendering" while they disagree.
  const [rendered, setRendered] = useState<{ pdf: Uint8Array; html: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [streamed, setStreamed] = useState(0)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(0.85)
  const [mode, setMode] = useState<Mode>('preview')
  const [panel, setPanel] = useState<Panel>(null)
  const [selection, setSelection] = useState<PdfSelection | null>(null)
  const [selectionAsk, setSelectionAsk] = useState('')
  const [lastQuote, setLastQuote] = useState<string | null>(null)
  const [editSrc, setEditSrc] = useState('')
  const [diagramOpen, setDiagramOpen] = useState(false)
  const [insertOpen, setInsertOpen] = useState(false)
  const pendingFind = useRef<string | null>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const draftTimer = useRef<number | null>(null)
  const [providers, setProviders] = useState<ProviderSettingsMap>({})
  const [provider, setProvider] = useState(() => localStorage.getItem('atlas.studio.provider') || '')
  const abort = useRef<AbortController | null>(null)
  const editor = useRef<HTMLIFrameElement>(null)

  const active = docs.find((d) => d.id === activeId) ?? null
  const configured = useMemo(() => Object.entries(providers).filter(([, s]) => s.configured).map(([id]) => id), [providers])
  const chosen = configured.includes(provider) ? provider : configured.includes('local') ? 'local' : configured[0]

  useEffect(() => {
    getProviderSettings()
      .then(setProviders)
      .catch(() => setProviders({}))

  }, [])

  useEffect(() => () => abort.current?.abort(), [])

  // Re-render the PDF whenever the active version changes.
  const activeHtml = active?.html
  const activeTitle = active?.title ?? ''
  useEffect(() => {
    if (activeHtml === undefined) return
    let current = true
    window.api.renderPdf(documentPage(activeHtml, activeTitle))
      .then((pdf) => {
        if (current) setRendered({ pdf, html: activeHtml })
      })
      .catch((err) => {
        if (current) setError(friendlyErrorMessage(err, 'Could not render the PDF.'))
      })
    return () => {
      current = false
    }
    // Title edits don't change the pages; re-render on content only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeHtml])
  const pdf = rendered && active && rendered.html === active.html ? rendered.pdf : rendered?.pdf ?? null
  const rendering = !!active && rendered?.html !== active.html && !error

  const update = (doc: StudioDocument): void => {
    const next = [doc, ...loadDocuments().filter((d) => d.id !== doc.id)]
    saveDocuments(next)
    setDocs(next)
    onDocumentChange?.(doc)
  }

  const run = async (
    text: string,
    base?: StudioDocument | null,
    scope?: string | null,
    overrideProvider?: string | null,
    overrideModel?: string | null
  ): Promise<StudioDocument | null> => {
    const ask = text.trim()
    if (!ask || busy) return null
    const runProvider = overrideProvider && configured.includes(overrideProvider) ? overrideProvider : chosen
    if (!runProvider) {
      setError('Connect a model in Settings first.')
      return null
    }
    if (overrideProvider && configured.includes(overrideProvider)) {
      setProvider(overrideProvider)
      localStorage.setItem('atlas.studio.provider', overrideProvider)
    }
    setBusy(true)
    setError('')
    setStreamed(0)
    const controller = new AbortController()
    abort.current = controller
    const editing = base !== undefined ? base : active
    const toastId = `studio-${now()}`
    toast.push({ id: toastId, scope: GLOBAL_SCOPE, title: editing ? 'Editing document' : 'Writing document',
      description: ask.slice(0, 80), glyph: { type: 'busy' } })
    let chars = 0
    // Images go to the model as short placeholders and come back after.
    const stashed = editing ? stashAssets(editing.html) : { html: '', assets: [] as string[] }
    try {
      let result: { html: string; title: string } | null = null
      let failure = ''
      await composeDocument({
        provider: runProvider,
        model: overrideModel ?? (runProvider === 'local' ? providers.local?.model : null),
        instruction: ask,
        html: editing ? stashed.html : null,
        context: context ? context.slice(-18_000) : '',
        selection: editing && scope ? scope : null
      }, (event) => {
        if ('delta' in event) {
          chars += event.delta.length
          setStreamed(chars)
        } else if ('done' in event && event.html) {
          result = { html: event.html, title: event.title }
        } else if ('error' in event) {
          failure = event.error
        }
      }, controller.signal)
      if (failure) throw new Error(failure)
      const done = result as { html: string; title: string } | null
      if (!done) throw new Error('The model stopped before finishing the document.')
      const html = restoreAssets(done.html, stashed.assets)
      const note = scope ? `${ask} (on “${scope.slice(0, 48)}${scope.length > 48 ? '…' : ''}”)` : ask
      const next = editing
        ? withVersion(editing, html, note, done.title)
        : withVersion({ id: `doc-${now()}`, title: done.title, html: '', updatedAt: now(), versions: [] }, html, ask, done.title)
      update(next)
      setActiveId(next.id)
      toast.update(toastId, { title: editing ? 'Document updated' : 'Document ready', description: done.title,
        glyph: { type: 'progress', value: 1, tone: 'green' }, ttl: 4000 })
      return next
    } catch (err) {
      const message = controller.signal.aborted ? 'Stopped.' : err instanceof Error ? err.message : friendlyErrorMessage(err, 'Writing failed.')
      setError(message)
      toast.update(toastId, { title: controller.signal.aborted ? 'Stopped' : 'Writing failed', description: message,
        glyph: { type: 'cells', cols: 1, cells: [controller.signal.aborted ? 'amber' : 'red'] }, ttl: 5000 })
      return null
    } finally {
      setBusy(false)
      abort.current = null
    }
  }

  // ---- Editing in place ----

  /** Save what's typed in the editor: consecutive typing folds into one "Manual edit" version. */
  const commitDraft = (note = 'Manual edit'): StudioDocument | null => {
    const page = editor.current?.contentDocument
    const html = page ? articleOf(page) : null
    if (!active || !html || html === active.html) return active
    const last = active.versions[active.versions.length - 1]
    const next = note === 'Manual edit' && last?.note === 'Manual edit' && now() - last.at < EDIT_MERGE_MS
      ? { ...active, html, updatedAt: now(), versions: [...active.versions.slice(0, -1), { ...last, html, at: now() }] }
      : withVersion(active, html, note)
    update(next)
    return next
  }

  const enterEdit = (find?: string): void => {
    if (!active) return
    pendingFind.current = find ?? null
    setEditSrc(editablePage(active))
    setSelection(null)
    setMode('edit')
  }

  const leaveEdit = (): void => {
    if (draftTimer.current) window.clearTimeout(draftTimer.current)
    commitDraft()
    setMode('preview')
  }

  const onEditorLoad = (): void => {
    const frame = editor.current
    const page = frame?.contentDocument
    if (!frame || !page) return
    page.addEventListener('input', () => {
      if (draftTimer.current) window.clearTimeout(draftTimer.current)
      // Re-render the PDF behind the editor shortly after typing stops.
      draftTimer.current = window.setTimeout(() => commitDraft(), 1200)
    })
    const find = pendingFind.current
    pendingFind.current = null
    const article = page.querySelector('article') as HTMLElement | null
    article?.focus()
    if (find) {
      // Chromium's window.find selects the first match, which puts the caret right there.
      const win = frame.contentWindow as (Window & { find?: (text: string) => boolean }) | null
      const probe = find.replace(/\s+/g, ' ').trim().slice(0, 80)
      if (win?.find?.(probe)) {
        win.getSelection()?.getRangeAt(0).startContainer.parentElement?.scrollIntoView({ block: 'center' })
      }
    }
  }

  // ---- Figures ----

  const insertFigure = (src: string, caption: string, alt?: string): void => {
    if (!active) return
    const fragment = figureHtml(src, caption, alt)
    const note = caption.trim() ? `Added figure: ${caption.trim().slice(0, 60)}` : 'Added image'
    if (mode === 'edit') {
      const page = editor.current?.contentDocument
      const article = page?.querySelector('article')
      const sel = page?.getSelection()
      if (page && article && sel && sel.rangeCount > 0 && article.contains(sel.anchorNode)) {
        page.execCommand('insertHTML', false, fragment)
      } else {
        article?.insertAdjacentHTML('beforeend', fragment)
      }
      commitDraft(note)
      return
    }
    update(withVersion(active, insertNear(active.html, fragment, selection?.text ?? lastQuote), note))
    setSelection(null)
  }

  const pickImage = (file: File | undefined): void => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setError('That file is not an image.')
      return
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError('Images must be under 8 MB.')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') insertFigure(reader.result, '', file.name.replace(/\.[^.]+$/, ''))
    }
    reader.readAsDataURL(file)
  }

  // ---- Comments ----

  const comments = active?.comments ?? []
  const setComments = (doc: StudioDocument, next: StudioComment[]): StudioDocument => {
    const updated = { ...doc, comments: next }
    update(updated)
    return updated
  }

  const addComment = (sel: PdfSelection, note: string): void => {
    if (!active || !note.trim()) return
    setComments(active, [...comments, { id: `c-${now()}`, quote: sel.text, note: note.trim(), page: sel.page, at: now() }])
    setPanel('comments')
    setSelection(null)
    setSelectionAsk('')
  }

  const applyComment = async (comment: StudioComment): Promise<void> => {
    if (!active) return
    const next = await run(comment.note, active, comment.quote)
    if (next) setComments(next, (next.comments ?? []).filter((c) => c.id !== comment.id))
  }

  const applyAll = async (): Promise<void> => {
    if (!active || comments.length === 0) return
    const list = comments.map((c, i) => `${i + 1}. In the passage “${c.quote.slice(0, 300)}”: ${c.note}`).join('\n')
    const next = await run(`Make these review changes, each only to its passage:\n${list}`, active)
    if (next) setComments(next, [])
  }

  const askOnSelection = (sel: PdfSelection): void => {
    if (!selectionAsk.trim()) return
    const ask = selectionAsk
    setSelection(null)
    setSelectionAsk('')
    void run(ask, active, sel.text)
  }

  const exportPdf = async (): Promise<void> => {
    if (!pdf || !active) return
    const result = await window.api.savePdf(pdf, active.title)
    if (result.ok) toast.push({ id: `saved-${now()}`, scope: GLOBAL_SCOPE, ttl: 4000, title: 'PDF saved',
      description: result.path, mono: true, glyph: { type: 'cells', cols: 1, cells: ['green'] } })
  }

  const selectionMenu = selection && (
    <motion.div initial={{ opacity: 0, y: -4, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={spring.snappy}
      className="w-[340px] rounded-xl border border-[#E4E4E7] bg-white p-1.5 shadow-xl dark:border-[#27272A] dark:bg-card">
      <form className="flex items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-2 dark:bg-muted"
        onSubmit={(e) => { e.preventDefault(); askOnSelection(selection) }}>
        <RuneIcon name="sparkles" size={14} className="text-[#A1A1AA]" />
        <input autoFocus value={selectionAsk} onChange={(e) => setSelectionAsk(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') setSelection(null) }}
          placeholder="Ask Atlas to change this…" aria-label="Change for the selected text"
          className="h-8 min-w-0 flex-1 bg-transparent text-xs text-[#27272A] outline-none placeholder:text-[#A1A1AA] dark:text-foreground" />
        <button type="submit" disabled={!selectionAsk.trim() || busy} aria-label="Apply change"
          className="flex h-6 w-6 items-center justify-center rounded-md bg-[#27272A] text-white disabled:opacity-30 dark:bg-foreground dark:text-card">
          <ArrowUp size={12} />
        </button>
      </form>
      <div className="mt-1 flex items-center gap-0.5">
        <MenuChip icon="comment" label="Comment" disabled={!selectionAsk.trim()} title="Type a note above, then add it as a comment"
          onClick={() => addComment(selection, selectionAsk)} />
        <MenuChip icon="pencil" label="Edit here" onClick={() => enterEdit(selection.text)} />
        <MenuChip icon="imagePlus" label="Diagram" onClick={() => { setLastQuote(selection.text); setDiagramOpen(true) }} />
        <MenuChip icon="copy" label="Copy" onClick={() => { void navigator.clipboard.writeText(selection.text); setSelection(null) }} />
      </div>
    </motion.div>
  )

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-chrome">
      {/* Toolbar */}
      <header className="flex h-12 shrink-0 items-center gap-1.5 px-3">
        <div className="min-w-0 flex-1">
          {active ? (
            <input
              aria-label="Document title"
              value={active.title}
              onChange={(e) => update({ ...active, title: e.target.value })}
              className="w-full truncate bg-transparent text-sm font-semibold text-[#27272A] outline-none dark:text-foreground"
            />
          ) : null}
        </div>
        {active && (
          <>
            <div role="tablist" aria-label="View" className="relative flex shrink-0 rounded-lg bg-[#E4E4E7] p-0.5 dark:bg-card">
              {(['preview', 'edit'] as Mode[]).map((m) => (
                <button key={m} role="tab" aria-selected={mode === m} type="button"
                  onClick={() => (m === mode ? undefined : m === 'preview' ? leaveEdit() : enterEdit())}
                  className={cn('relative z-10 flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors',
                    mode === m ? 'text-[#27272A] dark:text-foreground' : 'text-[#71717A] dark:text-muted-foreground')}>
                  {mode === m && (
                    <motion.span layoutId="studio-tab" transition={spring.snappy}
                      className="absolute inset-0 -z-10 rounded-md bg-white shadow-sm dark:bg-accent" />
                  )}
                  {m === 'preview' ? <FileText size={12} /> : <PencilLine size={12} />}
                  {m === 'preview' ? 'PDF' : 'Edit'}
                </button>
              ))}
            </div>
            <Popover.Root open={insertOpen} onOpenChange={setInsertOpen}>
              <Popover.Trigger asChild>
                <button type="button" title="Insert image or diagram" className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-[#71717A] hover:bg-[#E4E4E7] dark:text-muted-foreground dark:hover:bg-muted">
                  <RuneIcon name="plus" size={13} /> Insert
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content align="end" sideOffset={6}
                  className="z-50 w-56 rounded-xl border border-[#E4E4E7] bg-white p-1 shadow-xl dark:border-[#27272A] dark:bg-card">
                  <InsertItem icon="image" label="Image" hint="PNG, JPG, SVG from your Mac"
                    onClick={() => { setInsertOpen(false); imageInput.current?.click() }} />
                  <InsertItem icon="layers" label="Diagram or flowchart" hint="Describe it or write Mermaid"
                    onClick={() => { setInsertOpen(false); setDiagramOpen(true) }} />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <input ref={imageInput} type="file" accept="image/*" className="hidden" aria-hidden="true" tabIndex={-1}
              onChange={(e) => { pickImage(e.target.files?.[0]); e.target.value = '' }} />
            {([['comments', 'comment', 'Comments', comments.length], ['history', 'history', 'Version history', active.versions.length]] as const).map(([id, icon, label, count]) => (
              <button key={id} type="button" onClick={() => { setPanel((p) => (p === id ? null : id)) }} aria-pressed={panel === id} title={label} aria-label={label}
                className={cn('flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1.5 text-xs text-[#71717A] hover:bg-[#E4E4E7] dark:text-muted-foreground dark:hover:bg-muted',
                  panel === id && 'bg-[#E4E4E7] text-[#27272A] dark:bg-muted dark:text-foreground')}>
                <RuneIcon name={icon} size={14} /> {count}
              </button>
            ))}
            <motion.button type="button" whileTap={{ scale: 0.95 }} transition={spring.snappy} onClick={() => void exportPdf()}
              disabled={!pdf || rendering}
              className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[#27272A] px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-40 dark:bg-foreground dark:text-card">
              <RuneIcon name="download" size={13} /> Export
            </motion.button>
          </>
        )}
        <button type="button" onClick={onClose} aria-label="Close document panel"
          className="shrink-0 rounded-lg p-1.5 text-[#71717A] hover:bg-[#E4E4E7] hover:text-[#27272A] dark:text-muted-foreground dark:hover:bg-muted dark:hover:text-foreground">
          <RuneIcon name="close" size={16} />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Canvas */}
        <main className={cn('relative min-w-0 flex-1', active && mode === 'preview' ? 'overflow-hidden' : 'overflow-auto')}>
          {error && (
            <div role="alert" className="mx-6 mt-3 flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50/80 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
              <span>{error}</span>
              <button type="button" onClick={() => setError('')} aria-label="Dismiss error" className="shrink-0 opacity-70 hover:opacity-100">
                <RuneIcon name="close" size={12} />
              </button>
            </div>
          )}
          {!active && busy ? (
            <div className="mx-auto w-full max-w-2xl space-y-6 px-8 pt-20">
              <div className="space-y-3">
                <div className="h-6 w-2/5 animate-pulse rounded-md bg-black/[0.08] dark:bg-white/[0.1]" />
                <div className="h-3.5 w-1/3 animate-pulse rounded bg-black/[0.05] dark:bg-white/[0.06]" />
              </div>
              <div className="space-y-2.5 pt-2">
                <div className="h-3.5 w-full animate-pulse rounded bg-black/[0.055] dark:bg-white/[0.07]" />
                <div className="h-3.5 w-11/12 animate-pulse rounded bg-black/[0.055] dark:bg-white/[0.07]" />
                <div className="h-3.5 w-4/5 animate-pulse rounded bg-black/[0.055] dark:bg-white/[0.07]" />
              </div>
              <div className="space-y-2.5 pt-3">
                <div className="h-4 w-1/4 animate-pulse rounded bg-black/[0.075] dark:bg-white/[0.09]" />
                <div className="h-3.5 w-full animate-pulse rounded bg-black/[0.055] dark:bg-white/[0.07]" />
                <div className="h-3.5 w-10/12 animate-pulse rounded bg-black/[0.055] dark:bg-white/[0.07]" />
                <div className="h-3.5 w-3/4 animate-pulse rounded bg-black/[0.055] dark:bg-white/[0.07]" />
              </div>
              <div className="space-y-2.5 pt-3">
                <div className="h-3.5 w-full animate-pulse rounded bg-black/[0.055] dark:bg-white/[0.07]" />
                <div className="h-3.5 w-9/12 animate-pulse rounded bg-black/[0.055] dark:bg-white/[0.07]" />
              </div>
            </div>
          ) : !active ? (
            <EmptyState
              icon="glassFile"
              title="No document open"
              description="Ask Atlas for a PDF or Markdown file in chat."
              className="h-full"
            />
          ) : mode === 'edit' ? (
            <div className="flex justify-center py-8">
              <iframe
                ref={editor}
                title="Edit document text"
                // No allow-scripts: the page can't run code; same-origin lets us read the edits back.
                sandbox="allow-same-origin"
                srcDoc={editSrc}
                onLoad={onEditorLoad}
                className="studio-sheet h-[calc(100vh-11rem)] w-[min(816px,95%)] bg-white"
              />
            </div>
          ) : (
            <PdfViewer data={pdf} zoom={zoom} onZoom={setZoom} pending={busy || rendering}
              selection={selection} selectionMenu={selectionMenu}
              onSelect={(sel) => { setSelection(sel); if (sel) setLastQuote(sel.text) }} />
          )}
          <AnimatePresence>
            {(busy || rendering) && (
              <motion.div initial={{ opacity: 0, y: -8, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6 }}
                transition={spring.snappy}
                className={cn(
                  'absolute inset-x-0 top-4 mx-auto flex w-fit items-center gap-2 rounded-full bg-[#27272A] px-3.5 py-1.5 text-xs text-white shadow-lg dark:bg-foreground dark:text-card',
                  busy ? 'pointer-events-auto' : 'pointer-events-none'
                )}>
                <Loader2 size={12} className="animate-spin" />
                <span>{busy ? (streamed ? `Writing… ${Math.round(streamed / 5)} words` : 'Thinking…') : 'Rendering PDF…'}</span>
                {busy && (
                  <button
                    type="button"
                    onClick={() => abort.current?.abort()}
                    aria-label="Stop writing"
                    title="Stop writing"
                    className="ml-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-white/15 hover:bg-white/25 dark:bg-black/15 dark:hover:bg-black/25 cursor-pointer"
                  >
                    <Square size={8} fill="currentColor" />
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </main>

        {/* Version history */}
        <AnimatePresence initial={false}>
          {panel === 'comments' && active && (
            <motion.aside key="comments" initial={{ width: 0, opacity: 0 }} animate={{ width: 280, opacity: 1 }} exit={{ width: 0, opacity: 0 }}
              transition={spring.smooth} aria-label="Comments"
              className="shrink-0 overflow-hidden bg-chrome">
              <div className="flex h-full w-[280px] flex-col">
                <div className="flex items-center justify-between px-3 pb-2 pt-3">
                  <p className="text-xs font-semibold text-[#27272A] dark:text-foreground">Comments</p>
                  {comments.length > 1 && (
                    <button type="button" disabled={busy} onClick={() => void applyAll()}
                      className="rounded-md bg-[#27272A] px-2 py-1 text-[11px] font-medium text-white disabled:opacity-40 dark:bg-foreground dark:text-card">
                      Apply all {comments.length}
                    </button>
                  )}
                </div>
                {comments.length === 0 ? (
                  <EmptyState icon="glassBubble" title="No comments yet" className="flex-1"
                    description="Select text in the PDF, type what should change, and add it as a comment. Atlas applies comments one by one or all at once." />
                ) : (
                  <ol className="flex-1 space-y-2 overflow-y-auto px-2 pb-3">
                    <AnimatePresence initial={false}>
                      {comments.map((comment) => (
                        <motion.li key={comment.id} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 20 }}
                          transition={spring.smooth}
                          className="rounded-xl border border-[#E4E4E7] bg-white p-2.5 dark:border-[#27272A] dark:bg-card">
                          <blockquote className="line-clamp-3 border-l-2 border-[#2f6fed]/50 pl-2 text-[11px] italic text-[#71717A] dark:text-muted-foreground">{comment.quote}</blockquote>
                          <p className="mt-1.5 text-xs text-[#27272A] dark:text-foreground">{comment.note}</p>
                          <div className="mt-2 flex items-center gap-1">
                            <span className="flex-1 font-mono text-[10px] text-[#A1A1AA]">p. {comment.page}</span>
                            <button type="button" aria-label="Delete comment" onClick={() => setComments(active, comments.filter((c) => c.id !== comment.id))}
                              className="rounded-md p-1 text-[#A1A1AA] hover:text-red-600"><RuneIcon name="trash" size={12} /></button>
                            <button type="button" disabled={busy} onClick={() => void applyComment(comment)}
                              className="flex items-center gap-1 rounded-md border border-[#E4E4E7] px-2 py-0.5 text-[11px] font-medium text-[#27272A] hover:bg-[#F4F4F5] disabled:opacity-40 dark:border-[#27272A] dark:text-foreground dark:hover:bg-muted">
                              <RuneIcon name="sparkles" size={11} /> Apply
                            </button>
                          </div>
                        </motion.li>
                      ))}
                    </AnimatePresence>
                  </ol>
                )}
              </div>
            </motion.aside>
          )}
          {panel === 'history' && active && (
            <motion.aside key="history" initial={{ width: 0, opacity: 0 }} animate={{ width: 240, opacity: 1 }} exit={{ width: 0, opacity: 0 }}
              transition={spring.smooth} aria-label="Version history"
              className="shrink-0 overflow-hidden bg-chrome">
              <ol className="flex w-[240px] flex-col-reverse gap-1 p-2">
                {active.versions.map((version, index) => {
                  const current = index === active.versions.length - 1
                  return (
                    <li key={version.at + ':' + index}
                      className={cn('rounded-lg px-2.5 py-2', current ? 'bg-[#E4E4E7] dark:bg-muted' : 'hover:bg-[#F4F4F5] dark:hover:bg-muted')}>
                      <p className="line-clamp-2 text-xs text-[#27272A] dark:text-foreground">{version.note}</p>
                      <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-[#A1A1AA]">
                        <span>v{index + 1} · {new Date(version.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                        {!current && (
                          <button type="button" onClick={() => update(withVersion(active, version.html, `Restored v${index + 1}`))}
                            className="flex items-center gap-0.5 text-[#71717A] hover:text-[#27272A] dark:text-muted-foreground dark:hover:text-foreground">
                            <RotateCcw size={10} /> Restore
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ol>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      <DiagramDialog open={diagramOpen} onOpenChange={setDiagramOpen} provider={chosen}
        model={chosen === 'local' ? providers.local?.model : null}
        onInsert={(src, caption) => insertFigure(src, caption, caption || 'Diagram')} />
    </div>
  )
}
