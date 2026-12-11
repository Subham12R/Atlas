import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import '@/lib/upsert-polyfill'
import PdfWorker from '@/lib/pdf-worker?worker'
import type { PDFDocumentLoadingTask } from 'pdfjs-dist'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { RuneIcon } from '@/components/ui/rune-icon'

/* Renders a PDF with pdf.js: a canvas per page plus an invisible text layer, so text can be
   selected and commented on. New bytes render off-screen first and swap in when done, so a live
   edit cross-fades instead of flashing blank. A thumbnail rail and a page/zoom bar sit beside it. */

export interface PdfSelection {
  text: string
  page: number
  /** Position of the selection's bottom-centre inside the scroll area, in px. */
  x: number
  y: number
}

interface Props {
  data: Uint8Array | null
  zoom: number
  onZoom: (zoom: number) => void
  /** Dim the pages while a newer version is being produced. */
  pending?: boolean
  onSelect?: (selection: PdfSelection | null) => void
  /** Drawn over the pages at the current selection, e.g. an "Ask AI" menu. */
  selectionMenu?: React.ReactNode
  selection?: PdfSelection | null
}

interface Rendered {
  sheets: HTMLDivElement[]
  thumbs: string[]
}

const THUMB_SCALE = 0.2
const MAX_THUMBS = 80

export default function PdfViewer({ data, zoom, onZoom, pending, onSelect, selectionMenu, selection }: Props): React.JSX.Element {
  const [rendered, setRendered] = useState<Rendered>({ sheets: [], thumbs: [] })
  const [error, setError] = useState('')
  const [page, setPage] = useState(1)
  const [showThumbs, setShowThumbs] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!data) return
    let cancelled = false
    let task: PDFDocumentLoadingTask | null = null
    ;(async () => {
      const pdfjs = await import('pdfjs-dist')
      // One worker for the whole app, started with the polyfill pdf.js 6 needs.
      pdfjs.GlobalWorkerOptions.workerPort ??= new PdfWorker()
      // pdf.js may transfer the buffer to its worker; give it a copy.
      task = pdfjs.getDocument({ data: data.slice() })
      const doc = await task.promise
      const ratio = window.devicePixelRatio || 1
      const sheets: HTMLDivElement[] = []
      const thumbs: string[] = []
      for (let n = 1; n <= doc.numPages && !cancelled; n += 1) {
        const pdfPage = await doc.getPage(n)
        const viewport = pdfPage.getViewport({ scale: zoom })
        const sheet = document.createElement('div')
        sheet.className = 'studio-sheet'
        sheet.dataset.page = String(n)
        sheet.style.width = `${Math.floor(viewport.width)}px`
        sheet.style.height = `${Math.floor(viewport.height)}px`
        for (const [name, value] of [['--scale-factor', zoom], ['--total-scale-factor', zoom], ['--user-unit', 1]] as const) {
          sheet.style.setProperty(name, String(value))
        }
        sheet.style.setProperty('--scale-round-x', '1px')
        sheet.style.setProperty('--scale-round-y', '1px')

        const canvas = document.createElement('canvas')
        canvas.width = Math.floor(viewport.width * ratio)
        canvas.height = Math.floor(viewport.height * ratio)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        canvas.setAttribute('aria-hidden', 'true')
        await pdfPage.render({
          canvas,
          canvasContext: canvas.getContext('2d') as CanvasRenderingContext2D,
          viewport,
          transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined
        }).promise
        sheet.appendChild(canvas)

        const textLayer = document.createElement('div')
        textLayer.className = 'textLayer'
        textLayer.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`)
        sheet.appendChild(textLayer)
        await new pdfjs.TextLayer({ textContentSource: pdfPage.streamTextContent(), container: textLayer, viewport }).render()
        const end = document.createElement('div')
        end.className = 'endOfContent'
        textLayer.appendChild(end)
        sheets.push(sheet)

        if (n <= MAX_THUMBS) {
          // Thumbnails reuse the full render, scaled down, rather than drawing each page twice.
          const thumb = document.createElement('canvas')
          thumb.width = Math.floor((viewport.width / zoom) * THUMB_SCALE * 2)
          thumb.height = Math.floor((viewport.height / zoom) * THUMB_SCALE * 2)
          thumb.getContext('2d')?.drawImage(canvas, 0, 0, thumb.width, thumb.height)
          thumbs.push(thumb.toDataURL('image/jpeg', 0.8))
        }
      }
      if (!cancelled) {
        setRendered({ sheets, thumbs })
        setError('')
      }
    })().catch((err) => {
      console.error('PDF render failed', err)
      if (!cancelled) setError('This version could not be shown as a PDF.')
    })
    return () => {
      cancelled = true
      void (task as PDFDocumentLoadingTask | null)?.destroy()
    }
  }, [data, zoom])

  // Mount the finished pages and track which one is in view.
  useEffect(() => {
    const el = host.current
    const root = scroller.current
    if (!el || !root) return
    el.replaceChildren(...rendered.sheets)
    if (typeof IntersectionObserver === 'undefined') return
    const seen = new Map<number, number>()
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) seen.set(Number((entry.target as HTMLElement).dataset.page), entry.intersectionRatio)
      let best = 1
      let ratio = -1
      for (const [n, r] of seen) if (r > ratio) { best = n; ratio = r }
      setPage(best)
    }, { root, threshold: [0, 0.25, 0.5, 0.75, 1] })
    rendered.sheets.forEach((sheet) => observer.observe(sheet))
    return () => observer.disconnect()
  }, [rendered])

  const pageCount = rendered.sheets.length

  const goTo = (n: number): void => {
    const target = rendered.sheets[Math.min(Math.max(n, 1), pageCount) - 1]
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const readSelection = (): void => {
    if (!onSelect) return
    const sel = window.getSelection()
    const root = scroller.current
    const text = sel?.toString().replace(/\s+/g, ' ').trim() ?? ''
    if (!sel || !root || sel.rangeCount === 0 || text.length < 2) {
      onSelect(null)
      return
    }
    const range = sel.getRangeAt(0)
    const anchor = range.startContainer.parentElement?.closest('.studio-sheet') as HTMLElement | null
    if (!anchor || !root.contains(anchor)) {
      onSelect(null)
      return
    }
    const box = range.getBoundingClientRect()
    const frame = root.getBoundingClientRect()
    onSelect({
      text: text.slice(0, 4000),
      page: Number(anchor.dataset.page) || 1,
      x: box.left + box.width / 2 - frame.left + root.scrollLeft,
      y: box.bottom - frame.top + root.scrollTop
    })
  }

  if (error) return <p role="alert" className="p-6 text-sm text-red-600">{error}</p>

  const barButton = 'flex h-7 w-7 items-center justify-center rounded-md text-[#52525B] hover:bg-[#F4F4F5] disabled:opacity-30 dark:text-muted-foreground dark:hover:bg-muted'
  return (
    <div className="relative flex h-full min-h-0">
      <AnimatePresence initial={false}>
        {showThumbs && pageCount > 1 && (
          <motion.nav aria-label="Pages" initial={{ width: 0, opacity: 0 }} animate={{ width: 132, opacity: 1 }} exit={{ width: 0, opacity: 0 }}
            transition={spring.smooth}
            className="no-scrollbar shrink-0 overflow-y-auto bg-[#FFFFFF] dark:bg-background">
            <ol className="flex w-[132px] flex-col items-center gap-3 px-3 py-4">
              {rendered.thumbs.map((src, i) => (
                <li key={i} className="flex flex-col items-center gap-1">
                  <button type="button" onClick={() => goTo(i + 1)} aria-label={`Go to page ${i + 1}`} aria-current={page === i + 1 ? 'page' : undefined}
                    className={cn('overflow-hidden rounded-[3px] bg-white ring-1 transition-shadow',
                      page === i + 1 ? 'ring-2 ring-[#2f6fed]' : 'ring-black/10 hover:ring-black/25')}>
                    <img src={src} alt="" className="block w-[84px]" draggable={false} />
                  </button>
                  <span className={cn('text-[10px] tabular-nums', page === i + 1 ? 'text-[#2f6fed]' : 'text-[#A1A1AA]')}>{i + 1}</span>
                </li>
              ))}
            </ol>
          </motion.nav>
        )}
      </AnimatePresence>

      <div ref={scroller} className="relative min-w-0 flex-1 overflow-auto"
        onMouseUp={(e) => { if (!(e.target as Element).closest('[data-selection-menu]')) window.setTimeout(readSelection, 0) }}
        onKeyUp={(e) => { if (e.shiftKey && !(e.target as Element).closest('[data-selection-menu]')) readSelection() }}>
        <div
          ref={host}
          aria-busy={pending}
          className="studio-pages flex w-max min-w-full flex-col gap-6 px-6 pb-20 pt-8 transition-[opacity,filter] duration-300"
          // "safe center": centred when the page fits, left-aligned (not clipped) when zoomed past the width.
          style={{ alignItems: 'safe center', opacity: pending ? 0.55 : 1, filter: pending ? 'saturate(0.6) blur(0.5px)' : 'none' }}
        />
        {selection && selectionMenu && (
          <div data-selection-menu className="absolute z-20" style={{ left: selection.x, top: selection.y + 8, transform: 'translateX(-50%)' }}>
            {selectionMenu}
          </div>
        )}
      </div>

      {pageCount > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
          <div className="pointer-events-auto flex items-center gap-0.5 rounded-xl border border-[#E4E4E7] bg-white/95 p-1 text-xs shadow-lg backdrop-blur dark:border-[#27272A] dark:bg-card/95">
            <button type="button" className={barButton} onClick={() => setShowThumbs((v) => !v)} aria-pressed={showThumbs} aria-label="Toggle page thumbnails" title="Pages">
              <RuneIcon name="panelLeft" size={15} />
            </button>

            <button type="button" className={barButton} disabled={page <= 1} onClick={() => goTo(page - 1)} aria-label="Previous page">
              <RuneIcon name="chevronRight" size={14} className="rotate-180" />
            </button>
            <span className="min-w-[48px] text-center font-mono text-[11px] tabular-nums text-[#3F3F46] dark:text-secondary-foreground">{page} / {pageCount}</span>
            <button type="button" className={barButton} disabled={page >= pageCount} onClick={() => goTo(page + 1)} aria-label="Next page">
              <RuneIcon name="chevronRight" size={14} />
            </button>

            <button type="button" className={barButton} onClick={() => onZoom(Math.max(0.6, +(zoom - 0.15).toFixed(2)))} aria-label="Zoom out">
              <span className="text-base leading-none">−</span>
            </button>
            <span className="w-10 text-center font-mono text-[11px] tabular-nums text-[#3F3F46] dark:text-secondary-foreground">{Math.round(zoom * 100)}%</span>
            <button type="button" className={barButton} onClick={() => onZoom(Math.min(2.2, +(zoom + 0.15).toFixed(2)))} aria-label="Zoom in">
              <span className="text-base leading-none">+</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
