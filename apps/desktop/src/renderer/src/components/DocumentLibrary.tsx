import { useEffect, useState, type FormEvent } from 'react'
import { RuneIcon } from '@/components/ui/rune-icon'
import { cn } from '@/lib/utils'
import {
  deleteDocument,
  friendlyErrorMessage,
  getMemoryStatus,
  ingestDocument,
  listDocuments,
  searchDocuments,
  type DocumentHit,
  type IndexedDocument,
  type MemoryStatus
} from '@/lib/api'
import { MAX_PDF_BYTES, PdfTextError, extractPdfText, isPdf } from '@/lib/pdf-text'

const MAX_BYTES = 1024 * 1024

/** Text files from other apps are often UTF-16 (with a BOM) or Windows-1252
 * rather than UTF-8; decode those instead of rejecting them. */
export function decodeTextFile(bytes: ArrayBuffer): { text: string; encoding: string } {
  const view = new Uint8Array(bytes)
  if (view[0] === 0xff && view[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(view), encoding: 'UTF-16' }
  }
  if (view[0] === 0xfe && view[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(view), encoding: 'UTF-16' }
  }
  try {
    // TextDecoder drops a UTF-8 BOM by default.
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(view), encoding: 'UTF-8' }
  } catch {
    return { text: new TextDecoder('windows-1252').decode(view), encoding: 'Windows-1252' }
  }
}

function semanticStatus(status: MemoryStatus | null): string {
  if (!status) return ''
  const model = status.model === 'google/embeddinggemma-2' ? 'EmbeddingGemma 2' : status.model
  if (status.state === 'loading') {
    return `Preparing ${model} for semantic search (one-time download of about 350 MB). Keyword search works meanwhile.`
  }
  if (status.state === 'failed') {
    return `${model} could not be loaded, so documents are matched by keywords only. Atlas retries on next launch.`
  }
  if (status.pending_document_chunks) {
    return `Embedding ${status.pending_document_chunks} passage${status.pending_document_chunks === 1 ? '' : 's'} with ${model}…`
  }
  return status.state === 'ready' ? `Semantic search ready (${model}).` : ''
}

export default function DocumentLibrary(): React.JSX.Element {
  const [documents, setDocuments] = useState<IndexedDocument[]>([])
  const [results, setResults] = useState<DocumentHit[]>([])
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [memoryStatus, setMemoryStatus] = useState<MemoryStatus | null>(null)

  // Poll while the model loads or passages are still being embedded.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = true
    const poll = (): void => {
      getMemoryStatus().then(
        (next) => {
          if (!active) return
          setMemoryStatus(next)
          if (next.state === 'loading' || next.pending_document_chunks) timer = setTimeout(poll, 3000)
        },
        () => {}
      )
    }
    poll()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [documents.length])

  useEffect(() => {
    let mounted = true
    listDocuments().then(
      (docs) => {
        if (mounted) setDocuments(docs)
      },
      (err) => {
        if (mounted) setError(friendlyErrorMessage(err, 'Document index unavailable.'))
      }
    )
    return () => {
      mounted = false
    }
  }, [])

  const upload = async (file: File | undefined): Promise<void> => {
    if (!file) return
    setError('')
    const pdf = isPdf(file)
    if (
      !(pdf || /\.(txt|md)$/i.test(file.name)) ||
      file.size === 0 ||
      file.size > (pdf ? MAX_PDF_BYTES : MAX_BYTES)
    ) {
      setError('Select a .pdf (up to 25 MiB) or a .txt/.md file (up to 1 MiB).')
      return
    }
    setBusy(true)
    try {
      const { text, encoding } = pdf
        ? { ...(await extractPdfText(await file.arrayBuffer())), encoding: 'PDF' }
        : decodeTextFile(await file.arrayBuffer())
      if (!text.trim() || text.includes('\u0000')) {
        setError(`${file.name} does not look like a text file.`)
        return
      }
      const { source_id } = await ingestDocument(file.name, text)
      setDocuments((previous) =>
        previous.some((doc) => doc.source_id === source_id)
          ? previous
          : [{ source_id, name: file.name, byte_size: file.size }, ...previous]
      )
      setStatus(
        encoding === 'UTF-8' || encoding === 'PDF'
          ? `${file.name} indexed.`
          : `${file.name} indexed (read as ${encoding}).`
      )
    } catch (err) {
      setError(
        err instanceof PdfTextError
          ? `${file.name}: ${err.message}`
          : friendlyErrorMessage(err, `Could not index ${file.name}.`)
      )
    } finally {
      setBusy(false)
    }
  }

  const search = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!query.trim()) return
    setError('')
    try {
      setResults(await searchDocuments(query.trim()))
    } catch (err) {
      setError(friendlyErrorMessage(err, 'Document search unavailable.'))
    }
  }

  const remove = async (document: IndexedDocument): Promise<void> => {
    setError('')
    try {
      await deleteDocument(document.source_id)
      setDocuments((previous) => previous.filter((item) => item.source_id !== document.source_id))
      setResults((previous) => previous.filter((hit) => hit.source_id !== document.source_id))
      setStatus(`${document.name} removed from index. The original file is unchanged.`)
    } catch (err) {
      setError(friendlyErrorMessage(err, 'Could not remove this document.'))
    }
  }

  return (
    <section aria-labelledby="documents-heading" className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2
            id="documents-heading"
            className="text-base font-semibold tracking-tight text-foreground"
          >
            Selected documents
          </h2>
          <p className="text-xs text-[#71717A] dark:text-muted-foreground">
            PDF up to 25 MiB · Markdown or text up to 1 MiB
          </p>
        </div>
        {/* The label mirrors keyboard focus on the native file input. */}
        <input
          id="document-file"
          type="file"
          accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
          disabled={busy}
          onChange={(event) => {
            void upload(event.target.files?.[0])
            event.target.value = ''
          }}
          className="peer sr-only"
        />
        <label htmlFor="document-file" aria-disabled={busy || undefined}
          className={cn('inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg bg-secondary px-3 text-xs font-medium text-secondary-foreground transition-colors hover:bg-accent peer-focus-visible:ring-2 peer-focus-visible:ring-ring',
            busy && 'pointer-events-none opacity-50')}>
          <RuneIcon name="filePlus" size={15} />
          {busy ? 'Indexing…' : 'Select a document'}
        </label>

      </div>

      {error && (
        <p role="alert" className="text-xs text-[#E0533C] dark:text-[#F87171]">
          {error}
        </p>
      )}
      <p aria-live="polite" className="text-xs text-[#71717A] empty:hidden dark:text-muted-foreground">
        {status}
      </p>

      {documents.length > 0 ? (
        <ul className="space-y-1">
          {documents.map((document) => (
            <li key={document.source_id} className="group flex min-h-12 items-center gap-3 rounded-xl bg-secondary/50 px-3 py-2">
              <RuneIcon name="glassFile" size={25} />
              <span className="min-w-0 flex-1 truncate text-sm text-[#27272A] dark:text-foreground">
                {document.name}
              </span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#A1A1AA]">
                {(document.byte_size / 1024).toFixed(1)} KB
              </span>
              <button type="button" onClick={() => void remove(document)}
                aria-label={`Remove index for ${document.name}`} title="Remove from index. Your file stays on disk."
                className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-500 focus-visible:ring-2 focus-visible:ring-ring">
                <RuneIcon name="trash" size={15} />
              </button>

            </li>
          ))}
        </ul>
      ) : (
        <p className="flex items-center justify-center gap-2 rounded-xl bg-secondary/50 px-3 py-6 text-sm text-muted-foreground">
          <RuneIcon name="glassFolder" size={22} /> No documents indexed yet.
        </p>
      )}

      <form onSubmit={(event) => void search(event)} className="space-y-2">
        <label htmlFor="document-search" className="sr-only">
          Search documents
        </label>
        <div className="flex h-10 items-center gap-2 rounded-xl bg-secondary/70 pl-3 pr-1.5 focus-within:ring-1 focus-within:ring-ring">
          <RuneIcon name="glassSearch" size={19} />
          <input
            id="document-search"
            type="search"
            maxLength={512}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search indexed text…"
            className="min-w-0 flex-1 bg-transparent text-sm text-[#27272A] outline-none placeholder:text-[#A1A1AA] dark:text-foreground"
          />
          <button type="submit" aria-label="Search documents" disabled={!query.trim()}
            className="h-7 rounded-lg bg-background px-3 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-45">
            Search
          </button>

        </div>
        <p className="px-1 text-[11px] text-[#A1A1AA]">
          Search by keyword here. In chat, ask about a passage to see its file and page.
        </p>
        {semanticStatus(memoryStatus) && (
          <p role="status" className="px-1 text-[11px] text-[#71717A] dark:text-muted-foreground">
            {semanticStatus(memoryStatus)}
          </p>
        )}
      </form>

      {results.length > 0 && (
        <ul className="space-y-2">
          {results.map((hit) => (
            <li
              key={hit.chunk_id}
              className="overflow-hidden rounded-xl bg-secondary/50 p-1"
            >
              <div className="flex items-center gap-2 px-3 py-1.5">
                <span className="min-w-0 truncate text-xs font-medium text-[#27272A] dark:text-foreground">
                  {hit.name} · chunk {hit.chunk_id}
                </span>
                <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums text-[#A1A1AA]">
                  {hit.source_id.slice(0, 8)} · {hit.score.toFixed(3)}
                </span>
              </div>
              <p className="line-clamp-3 px-3 py-2 text-xs leading-relaxed text-[#71717A] dark:text-muted-foreground">
                {hit.text}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
