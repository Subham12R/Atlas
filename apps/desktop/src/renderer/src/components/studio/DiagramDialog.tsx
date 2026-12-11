import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { motion } from 'motion/react'
import { spring } from '@/lib/motion'
import { friendlyErrorMessage, generateDiagram } from '@/lib/api'
import { RuneIcon } from '@/components/ui/rune-icon'
import { renderMermaid, svgDataUrl } from '@/lib/mermaid'

/* Draw a flowchart or other diagram for a document: describe it and let the model write the
   Mermaid, or type Mermaid yourself. It renders here as you type and goes into the PDF as an SVG. */

const EXAMPLE = `flowchart TD
  A[Request] --> B{Rule match?}
  B -- yes --> C[Block]
  B -- no --> D[Score with model]
  D --> E[Report]`

export default function DiagramDialog({ open, onOpenChange, provider, model, onInsert }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  provider?: string
  model?: string | null
  onInsert: (dataUrl: string, caption: string) => void
}): React.JSX.Element {
  const [description, setDescription] = useState('')
  const [code, setCode] = useState(EXAMPLE)
  const [caption, setCaption] = useState('')
  const [svg, setSvg] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)

  // Re-render the preview a moment after typing stops.
  useEffect(() => {
    if (!open) return
    const ticket = ++latest.current
    const timer = window.setTimeout(() => {
      renderMermaid(code)
        .then((out) => {
          if (ticket === latest.current) {
            setSvg(out)
            setError('')
          }
        })
        .catch((err) => {
          if (ticket === latest.current) setError(err instanceof Error ? err.message.split('\n')[0] : 'This diagram has a syntax error.')
        })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [code, open])

  const generate = async (): Promise<void> => {
    if (!provider || description.trim().length < 3) return
    setBusy(true)
    setError('')
    try {
      const out = await generateDiagram({ provider, model, description })
      setCode(out.code)
      if (!caption.trim()) setCaption(description.trim().slice(0, 120))
    } catch (err) {
      setError(friendlyErrorMessage(err, 'Could not draw that diagram.'))
    } finally {
      setBusy(false)
    }
  }

  const field = 'w-full rounded-lg bg-[#F4F4F5] px-3 py-2 text-sm text-[#27272A] outline-none placeholder:text-[#A1A1AA] dark:bg-muted dark:text-foreground'
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content asChild aria-describedby={undefined}>
          <motion.div initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={spring.smooth}
            className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[min(920px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E4E4E7] bg-[#FFFFFF] shadow-2xl dark:border-[#27272A] dark:bg-card">
            <header className="flex items-center gap-3 px-5 py-3.5">
              <RuneIcon name="glassChart" size={28} />
              <div className="flex-1">
                <Dialog.Title className="text-sm font-semibold text-[#18181B] dark:text-foreground">Insert a diagram</Dialog.Title>
                <p className="text-xs text-[#71717A] dark:text-muted-foreground">Flowcharts, sequences, timelines. Describe it, or write Mermaid.</p>
              </div>
              <Dialog.Close aria-label="Close" className="rounded-lg p-1.5 text-[#71717A] hover:bg-[#E4E4E7] dark:hover:bg-muted">
                <RuneIcon name="close" size={16} />
              </Dialog.Close>
            </header>
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 overflow-auto md:grid-cols-2">
              <div className="flex flex-col gap-3 p-5">
                <label className="text-xs font-medium text-[#3F3F46] dark:text-secondary-foreground" htmlFor="diagram-ask">Describe it</label>
                <div className="flex gap-2">
                  <input id="diagram-ask" value={description} onChange={(e) => setDescription(e.target.value)} className={field}
                    placeholder="e.g. how an email is scored: rules first, then the ML model"
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void generate() } }} />
                  <button type="button" onClick={() => void generate()} disabled={!provider || busy || description.trim().length < 3}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[#27272A] px-3 text-xs font-medium text-white disabled:opacity-40 dark:bg-foreground dark:text-card">
                    <RuneIcon name="sparkles" size={13} /> {busy ? 'Drawing…' : 'Generate'}
                  </button>
                </div>
                <label className="text-xs font-medium text-[#3F3F46] dark:text-secondary-foreground" htmlFor="diagram-code">Mermaid</label>
                <textarea id="diagram-code" value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} rows={12}
                  className={`${field} min-h-[220px] flex-1 resize-none font-mono text-[12px] leading-relaxed`} />
                <label className="text-xs font-medium text-[#3F3F46] dark:text-secondary-foreground" htmlFor="diagram-caption">Caption</label>
                <input id="diagram-caption" value={caption} onChange={(e) => setCaption(e.target.value)} className={field} placeholder="Figure 1. Scoring pipeline" />
              </div>
              <div className="flex min-h-[320px] flex-col p-5">
                <p className="mb-2 text-xs font-medium text-[#3F3F46] dark:text-secondary-foreground">Preview</p>
                <div className="flex flex-1 items-center justify-center overflow-auto rounded-xl bg-white p-4 ring-1 ring-black/5">
                  {svg ? <img src={svgDataUrl(svg)} alt="Diagram preview" className="max-h-[48vh] max-w-full" /> : <span className="text-xs text-[#A1A1AA]">Rendering…</span>}
                </div>
                {error && <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
              </div>
            </div>
            <footer className="flex items-center justify-end gap-2 px-5 py-3">
              <Dialog.Close className="h-8 rounded-lg px-3 text-xs font-medium text-[#52525B] hover:bg-[#E4E4E7] dark:text-muted-foreground dark:hover:bg-muted">Cancel</Dialog.Close>
              <button type="button" disabled={!svg || !!error}
                onClick={() => { onInsert(svgDataUrl(svg), caption); onOpenChange(false) }}
                className="h-8 rounded-lg bg-[#27272A] px-4 text-xs font-medium text-white disabled:opacity-40 dark:bg-foreground dark:text-card">
                Insert diagram
              </button>
            </footer>
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
