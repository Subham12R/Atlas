import { useEffect, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import * as Dialog from '@radix-ui/react-dialog'
import { motion } from 'motion/react'
import {
  Check, Copy, Download, FileText, Info, MoreHorizontal, RotateCcw, Share, ThumbsDown, ThumbsUp,
  Volume2, VolumeX, X
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import type { ContextKind } from './context-meter'

/* ChatGPT-style actions under a reply: copy, rate, read aloud, share, and a ··· menu whose
   "View agent details" opens everything about how the reply was made. */

export interface AgentDetails {
  model: string
  provider: string
  route?: string
  mode: string
  reasoning?: string
  latencyMs?: number
  fallback?: string
  status?: string
  context: { kinds: ContextKind[]; used: number; window: number }
  memory: { hits: { id?: string; text: string; when?: string | null }[]; facts: string[]; documents: string[] }
  sources: { id?: string; title: string; host?: string }[]
  queries: string[]
  steps: { label: string; status: string; detail?: string }[]
  grounding?: string
}

const FEEDBACK_KEY = 'atlas.replyFeedback'
type Rating = 'good' | 'bad'
const readRatings = (): Record<string, Rating> => {
  try { return JSON.parse(localStorage.getItem(FEEDBACK_KEY) || '{}') as Record<string, Rating> } catch { return {} }
}

const iconButton = 'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#18181B] dark:text-[#A1A1AA] dark:hover:bg-white/[0.08] dark:hover:text-foreground data-[state=open]:bg-[#F4F4F5] dark:data-[state=open]:bg-white/[0.08]'
const menu = 'z-50 min-w-44 rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.12)] outline-none dark:border-white/[0.08] dark:bg-[#232323] motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95'
const menuItem = 'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-[#27272A] hover:bg-[#F4F4F5] dark:text-foreground dark:hover:bg-white/[0.07]'

export function ReplyActions({ messageId, content, title, details, retry, onSaveMarkdown }: {
  messageId: string
  content: string
  title: string
  details: () => AgentDetails
  retry?: { onClick?: () => void; blockedReason?: string }
  onSaveMarkdown: () => void
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const [rating, setRating] = useState<Rating | undefined>(() => readRatings()[messageId])
  const [speaking, setSpeaking] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [rateOpen, setRateOpen] = useState(false)

  useEffect(() => () => { if (speaking) speechSynthesis.cancel() }, [speaking])

  const copy = async (text: string): Promise<void> => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }
  const rate = (value: Rating): void => {
    const all = readRatings()
    if (all[messageId] === value) delete all[messageId]
    else all[messageId] = value
    localStorage.setItem(FEEDBACK_KEY, JSON.stringify(all))
    setRating(all[messageId])
    setRateOpen(false)
  }
  const speak = (): void => {
    if (speaking) {
      speechSynthesis.cancel()
      setSpeaking(false)
      return
    }
    const plain = content.replace(/\[(?:[SADM]\d+(?:,\s*)?)+\]/g, '').replace(/[#*_`>|]/g, '').replace(/\s+/g, ' ').trim()
    const utterance = new SpeechSynthesisUtterance(plain)
    utterance.lang = navigator.language
    utterance.onend = () => setSpeaking(false)
    utterance.onerror = () => setSpeaking(false)
    speechSynthesis.cancel()
    speechSynthesis.speak(utterance)
    setSpeaking(true)
  }
  const RateIcon = rating === 'bad' ? ThumbsDown : ThumbsUp

  return (
    <div className="flex items-center gap-0.5" role="toolbar" aria-label="Reply actions">
      <button type="button" className={iconButton} aria-label="Copy response" title={copied ? 'Copied' : 'Copy'} onClick={() => void copy(content)}>
        {copied ? <Check size={15} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={15} />}
      </button>

      <Popover.Root open={rateOpen} onOpenChange={setRateOpen}>
        <Popover.Trigger asChild>
          <button type="button" className={cn(iconButton, rating && 'text-[#18181B] dark:text-foreground')} aria-label="Rate this response" title="Rate">
            <RateIcon size={15} fill={rating ? 'currentColor' : 'none'} fillOpacity={rating ? 0.15 : 0} />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content side="bottom" align="start" sideOffset={6} className={menu}>
            <button type="button" className={menuItem} onClick={() => rate('good')}>
              <ThumbsUp size={15} /> Good response {rating === 'good' && <Check size={13} className="ml-auto" />}
            </button>
            <button type="button" className={menuItem} onClick={() => rate('bad')}>
              <ThumbsDown size={15} /> Bad response {rating === 'bad' && <Check size={13} className="ml-auto" />}
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <button type="button" className={cn(iconButton, speaking && 'text-[#18181B] dark:text-foreground')} onClick={speak}
        aria-label={speaking ? 'Stop reading aloud' : 'Read aloud'} title={speaking ? 'Stop' : 'Read aloud'}>
        {speaking ? <VolumeX size={15} /> : <Volume2 size={15} />}
      </button>

      <Popover.Root>
        <Popover.Trigger asChild>
          <button type="button" className={iconButton} aria-label="Share" title="Share"><Share size={15} /></button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content side="bottom" align="start" sideOffset={6} className={menu}>
            <button type="button" className={menuItem} onClick={() => void copy(content)}><Copy size={15} /> Copy as Markdown</button>
            <button type="button" className={menuItem} onClick={onSaveMarkdown}><Download size={15} /> Save as Markdown file</button>
            <button type="button" className={menuItem} onClick={() => void copy(`${title}\n\n${content}`)}><FileText size={15} /> Copy with question</button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      {retry && (
        <button type="button" onClick={retry.onClick} aria-disabled={!retry.onClick} aria-label="Retry response"
          title={retry.blockedReason || 'Try again'}
          className={cn(iconButton, !retry.onClick && 'cursor-not-allowed opacity-40 hover:bg-transparent')}>
          <RotateCcw size={14} />
        </button>
      )}

      <Popover.Root>
        <Popover.Trigger asChild>
          <button type="button" className={iconButton} aria-label="More actions" title="More"><MoreHorizontal size={16} /></button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content side="bottom" align="start" sideOffset={6} className={menu}>
            <Popover.Close asChild>
              <button type="button" className={menuItem} onClick={() => setDetailsOpen(true)}><Info size={15} /> View agent details</button>
            </Popover.Close>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      {detailsOpen && <AgentDetailsDialog details={details()} onClose={() => setDetailsOpen(false)} />}
    </div>
  )
}

const KIND_COLOURS: Record<string, string> = {
  sys: 'bg-zinc-400', tools: 'bg-sky-500', mem: 'bg-violet-500', files: 'bg-amber-500', chat: 'bg-emerald-500', draft: 'bg-zinc-300'
}
const fmt = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K` : String(n))

function Row({ label, value }: { label: string; value?: React.ReactNode }): React.JSX.Element | null {
  if (value === undefined || value === null || value === '') return null
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 text-[13px]">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right text-foreground">{value}</span>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className="space-y-1.5">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      <div className="rounded-xl border border-black/[0.06] bg-[#FAFAFA] px-3 py-1.5 dark:border-white/[0.07] dark:bg-white/[0.03]">{children}</div>
    </section>
  )
}

function AgentDetailsDialog({ details: d, onClose }: { details: AgentDetails; onClose: () => void }): React.JSX.Element {
  const pct = d.context.window ? Math.min(100, (d.context.used / d.context.window) * 100) : 0
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content asChild aria-describedby={undefined}>
          <motion.div initial={{ opacity: 0, scale: 0.97, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={spring.smooth}
            className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[560px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-black/[0.08] bg-white shadow-2xl outline-none dark:border-white/[0.08] dark:bg-[#1F1F1F]">
            <div className="flex items-center justify-between px-5 pb-2 pt-4">
              <Dialog.Title className="text-[15px] font-semibold text-foreground">Agent details</Dialog.Title>
              <Dialog.Close aria-label="Close" className="cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]"><X size={16} /></Dialog.Close>
            </div>
            <div className="thin-scrollbar flex-1 space-y-4 overflow-y-auto px-5 pb-5">
              <Section title="Run">
                <Row label="Model" value={<span className="font-mono text-xs">{d.model}</span>} />
                <Row label="Provider" value={d.provider} />
                <Row label="Mode" value={d.mode} />
                <Row label="Reasoning" value={d.reasoning && <span className="capitalize">{d.reasoning}</span>} />
                <Row label="Route" value={d.route} />
                <Row label="Fallback" value={d.fallback} />
                <Row label="Status" value={d.status} />
                <Row label="Time" value={typeof d.latencyMs === 'number' ? `${(d.latencyMs / 1000).toFixed(1)} s` : undefined} />
              </Section>

              <Section title="Context window">
                <div className="py-2">
                  <div className="flex items-baseline justify-between text-[13px]">
                    <span className="text-foreground">{fmt(d.context.used)} of {fmt(d.context.window)} tokens</span>
                    <span className="text-muted-foreground">{pct.toFixed(0)}% full</span>
                  </div>
                  <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
                    {d.context.kinds.filter((k) => k.tokens > 0).map((k) => (
                      <span key={k.id} className={KIND_COLOURS[k.id] ?? 'bg-zinc-400'} style={{ width: `${(k.tokens / Math.max(d.context.window, d.context.used)) * 100}%` }} />
                    ))}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                    {d.context.kinds.map((k) => (
                      <span key={k.id} className="flex items-center gap-1.5 text-muted-foreground">
                        <span className={cn('h-2 w-2 rounded-full', KIND_COLOURS[k.id] ?? 'bg-zinc-400')} />
                        {k.name}<span className="ml-auto tabular-nums text-foreground">{fmt(k.tokens)}</span>
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 text-[11px] text-muted-foreground">Estimated for the next message in this chat (about 4 characters per token).</p>
                </div>
              </Section>

              <Section title={`Memory used (${d.memory.hits.length + d.memory.facts.length + d.memory.documents.length})`}>
                {d.memory.hits.length + d.memory.facts.length + d.memory.documents.length === 0 ? (
                  <p className="py-1.5 text-[13px] text-muted-foreground">No memory was recalled for this reply.</p>
                ) : (
                  <ul className="space-y-1.5 py-1.5 text-[13px]">
                    {d.memory.facts.map((f, i) => <li key={`f${i}`}><span className="mr-1.5 text-[11px] text-violet-600 dark:text-violet-400">Fact</span>{f}</li>)}
                    {d.memory.hits.map((h, i) => (
                      <li key={`h${i}`} className="line-clamp-2">
                        <span className="mr-1.5 font-mono text-[11px] text-violet-600 dark:text-violet-400">{h.id ?? 'M'}</span>{h.text}
                        {h.when && <span className="ml-1 text-[11px] text-muted-foreground">· {h.when.slice(0, 10)}</span>}
                      </li>
                    ))}
                    {d.memory.documents.map((doc, i) => <li key={`d${i}`}><span className="mr-1.5 text-[11px] text-amber-600">Doc</span>{doc}</li>)}
                  </ul>
                )}
              </Section>

              {(d.sources.length > 0 || d.queries.length > 0) && (
                <Section title={`Sources (${d.sources.length})`}>
                  {d.queries.length > 0 && <Row label="Searched" value={d.queries.join(' · ')} />}
                  <ul className="space-y-1 py-1.5 text-[13px]">
                    {d.sources.map((s, i) => (
                      <li key={i} className="truncate"><span className="mr-1.5 font-mono text-[11px] text-sky-600 dark:text-sky-400">{s.id}</span>{s.title}
                        {s.host && <span className="ml-1 text-[11px] text-muted-foreground">· {s.host}</span>}</li>
                    ))}
                  </ul>
                  <Row label="Grounding" value={d.grounding} />
                </Section>
              )}

              {d.steps.length > 0 && (
                <Section title={`Steps (${d.steps.length})`}>
                  <ol className="space-y-1 py-1.5 text-[13px]">
                    {d.steps.map((s, i) => (
                      <li key={i} className="flex gap-2">
                        <span className={cn('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', s.status === 'failed' ? 'bg-red-500' : s.status === 'running' ? 'bg-sky-500' : 'bg-emerald-500')} />
                        <span className="min-w-0">{s.label}{s.detail && <span className="block truncate text-[11px] text-muted-foreground">{s.detail}</span>}</span>
                      </li>
                    ))}
                  </ol>
                </Section>
              )}
            </div>
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
