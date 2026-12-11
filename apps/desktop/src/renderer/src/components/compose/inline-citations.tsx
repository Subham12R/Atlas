import { useEffect, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion } from 'motion/react'
import { Brain, ChevronLeft, ChevronRight, FileText, Paperclip, ShieldCheck, ShieldAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { highlight, type Evidence } from '@/lib/evidence'
import type { Grounding } from '@/lib/api'

/* Inline citations, after ComposeUI's Inline Citations: each [S1]-style marker becomes a
   pill naming its source; hovering it opens a card with the passage the claim rests on,
   the cited sentence highlighted, and a pager when a claim cites several sources. */

export function SourceBadge({ item, size = 'sm', className }: {
  item: Evidence; size?: 'xs' | 'sm' | 'md'; className?: string
}): React.JSX.Element {
  const dims = size === 'xs' ? 'h-3.5 w-3.5 rounded-[4px] text-[8px]' : size === 'md' ? 'h-5 w-5 rounded-[6px] text-[10px]' : 'h-4 w-4 rounded-[4.5px] text-[9px]'
  const icon = size === 'xs' ? 9 : size === 'md' ? 12 : 10
  const tone = {
    web: 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950',
    document: 'bg-sky-600 text-white dark:bg-sky-400 dark:text-zinc-950',
    memory: 'bg-violet-600 text-white dark:bg-violet-400 dark:text-zinc-950',
    file: 'border border-black/10 bg-white text-zinc-800 dark:border-white/15 dark:bg-zinc-800 dark:text-zinc-100'
  }[item.kind]
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center font-semibold leading-none', dims, tone, className)}>
      {item.kind === 'web' ? (item.label[0] || '•').toUpperCase()
        : item.kind === 'memory' ? <Brain size={icon} strokeWidth={2.2} />
        : item.kind === 'document' ? <FileText size={icon} strokeWidth={2.2} />
        : <Paperclip size={icon} strokeWidth={2.2} />}
    </span>
  )
}

const VERDICT = {
  supported: { label: 'Verified quote', className: 'text-emerald-600 dark:text-emerald-400' },
  partial: { label: 'Partly supported', className: 'text-amber-600 dark:text-amber-400' },
  unsupported: { label: 'Not found in source', className: 'text-rose-600 dark:text-rose-400' }
} as const

export function CitationPill({ items, claim, onOpenThread }: {
  items: Evidence[]
  /** The sentence the citation follows, used to highlight the matching passage. */
  claim: string
  onOpenThread?: (threadId: string) => (() => void) | undefined
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(0)
  const closeTimer = useRef<number | null>(null)
  useEffect(() => () => { if (closeTimer.current) window.clearTimeout(closeTimer.current) }, [])
  const hold = (): void => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current)
    closeTimer.current = null
    setOpen(true)
  }
  const release = (): void => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => setOpen(false), 140)
  }
  const current = items[Math.min(page, items.length - 1)]
  const parts = current ? highlight(current.excerpt, claim) : null
  const openThread = current?.threadId ? onOpenThread?.(current.threadId) : undefined

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <motion.button
          type="button"
          onMouseEnter={hold}
          onMouseLeave={release}
          onFocus={hold}
          onBlur={release}
          whileTap={{ scale: 0.94 }}
          transition={spring.snappy}
          initial={{ opacity: 0, scale: 0.85 }}
          animate={{ opacity: 1, scale: 1 }}
          aria-label={`Sources: ${items.map((i) => `${i.id} ${i.label}`).join(', ')}`}
          className={cn(
            'mx-0.5 inline-flex -translate-y-[1px] cursor-pointer items-center gap-1.5 rounded-[7px] px-1.5 py-[1.5px] align-baseline text-[11.5px] font-medium leading-tight ring-1 transition-colors',
            open
              ? 'bg-zinc-900/10 text-zinc-950 ring-black/15 dark:bg-white/15 dark:text-white dark:ring-white/25'
              : 'bg-zinc-100/95 text-zinc-700 ring-black/[0.06] hover:bg-zinc-200/80 dark:bg-zinc-800/90 dark:text-zinc-200 dark:ring-white/[0.09] dark:hover:bg-zinc-700/90'
          )}
        >
          <span className="inline-flex items-center -space-x-1">
            {items.slice(0, 2).map((item) => (
              <SourceBadge key={item.id} item={item} size="xs" className="ring-1 ring-white dark:ring-zinc-900" />
            ))}
          </span>
          <span className="max-w-[9rem] truncate">{items[0]?.label}</span>
          {items.length > 1 && <span className="font-mono text-[10.5px] text-zinc-400">+{items.length - 1}</span>}
        </motion.button>
      </Popover.Trigger>
      <AnimatePresence>
        {open && current && parts && (
          <Popover.Portal forceMount>
            <Popover.Content
              side="top"
              align="center"
              sideOffset={8}
              collisionPadding={12}
              onOpenAutoFocus={(e) => e.preventDefault()}
              onMouseEnter={hold}
              onMouseLeave={release}
              asChild
            >
              <motion.div
                role="dialog"
                aria-label={`${current.label} citation preview`}
                initial={{ opacity: 0, y: 6, scale: 0.97, filter: 'blur(4px)' }}
                animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
                exit={{ opacity: 0, y: 4, scale: 0.98, filter: 'blur(2px)' }}
                transition={spring.snappy}
                className="z-50 w-[min(340px,calc(100vw-24px))] rounded-[14px] border border-black/[0.08] bg-white/98 p-3.5 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.18),0_2px_6px_rgba(0,0,0,0.06)] backdrop-blur-xl dark:border-white/[0.11] dark:bg-background/98 dark:shadow-[0_22px_46px_-10px_rgba(0,0,0,0.75)]"
              >
                <div className="flex items-center gap-2">
                  <SourceBadge item={current} />
                  <span className="truncate text-xs font-medium text-zinc-600 dark:text-zinc-300">{current.label}</span>
                  <span className="ml-auto font-mono text-[10px] text-zinc-400">
                    {current.id}{current.meta ? ` · ${current.meta}` : ''}
                  </span>
                </div>
                <h4 className="mt-2 text-[13.5px] font-semibold leading-snug tracking-tight text-zinc-950 dark:text-zinc-50">
                  {current.title}
                </h4>
                {current.excerpt ? (
                  <p className="mt-1.5 line-clamp-6 text-[12px] leading-[1.55] text-zinc-500 dark:text-zinc-400">
                    {parts.before}
                    {parts.mark && (
                      <mark className="rounded-[4px] bg-amber-200/55 px-1 py-[0.5px] font-medium text-zinc-900 dark:bg-amber-400/20 dark:text-amber-100">
                        {parts.mark}
                      </mark>
                    )}
                    {parts.after}
                  </p>
                ) : null}
                {current.url ? (
                  <a href={current.url} target="_blank" rel="noreferrer"
                    className="mt-2.5 block truncate rounded-[7px] bg-zinc-100 px-2.5 py-1.5 font-mono text-[10.5px] text-zinc-500 transition-colors hover:bg-zinc-200/75 hover:text-zinc-900 dark:bg-zinc-800/85 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100">
                    {current.url.replace(/^https?:\/\//i, '')}
                  </a>
                ) : openThread ? (
                  <button type="button" onClick={openThread}
                    className="mt-2.5 block w-full truncate rounded-[7px] bg-zinc-100 px-2.5 py-1.5 text-left font-mono text-[10.5px] text-zinc-500 transition-colors hover:bg-zinc-200/75 hover:text-zinc-900 dark:bg-zinc-800/85 dark:text-zinc-400 dark:hover:text-zinc-100">
                    Open the chat this came from →
                  </button>
                ) : null}
                <div className="mt-2.5 flex items-center justify-between">
                  {items.length > 1 ? (
                    <div className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                      <button type="button" aria-label="Previous source"
                        onClick={() => setPage((p) => (p - 1 + items.length) % items.length)}
                        className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-md text-zinc-400 hover:bg-black/[0.05] hover:text-zinc-900 dark:hover:bg-white/[0.08] dark:hover:text-zinc-100">
                        <ChevronLeft size={12} />
                      </button>
                      <span><strong className="font-semibold text-zinc-900 dark:text-zinc-100">{page + 1}</strong>/{items.length}</span>
                      <button type="button" aria-label="Next source"
                        onClick={() => setPage((p) => (p + 1) % items.length)}
                        className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-md text-zinc-400 hover:bg-black/[0.05] hover:text-zinc-900 dark:hover:bg-white/[0.08] dark:hover:text-zinc-100">
                        <ChevronRight size={12} />
                      </button>
                    </div>
                  ) : <span />}
                  <span className="flex items-center gap-2 font-mono text-[10px] text-zinc-400">
                    {typeof current.score === 'number' && <span title="Relevance score">{Math.round(current.score * 100)}% match</span>}
                    {current.verdict && <span className={VERDICT[current.verdict].className}>{VERDICT[current.verdict].label}</span>}
                  </span>
                </div>
              </motion.div>
            </Popover.Content>
          </Popover.Portal>
        )}
      </AnimatePresence>
    </Popover.Root>
  )
}

/** "4 sources ›" with stacked badges; expands into a grid of source cards. */
export function SourcesStrip({ items, grounding, onOpenThread }: {
  items: Evidence[]
  grounding?: Grounding
  onOpenThread?: (threadId: string) => (() => void) | undefined
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (!items.length && !grounding?.checked) return null
  const verified = grounding && grounding.checked > 0
  const allGood = verified && grounding.unsupported === 0 && grounding.partial === 0
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2">
        {items.length > 0 && (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
            className="group/src inline-flex cursor-pointer items-center gap-2 rounded-full py-1 pl-1 pr-2.5 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]">
            <span className="flex items-center -space-x-1.5">
              {items.slice(0, 5).map((item) => (
                <SourceBadge key={item.id} item={item} className="ring-2 ring-[#FFFFFF] dark:ring-background" />
              ))}
            </span>
            <span className="text-xs font-medium text-zinc-500 transition-colors group-hover/src:text-zinc-900 dark:text-zinc-400 dark:group-hover/src:text-zinc-100">
              {items.length} source{items.length === 1 ? '' : 's'}
            </span>
            <motion.span animate={{ rotate: open ? 90 : 0 }} transition={spring.snappy} className="text-zinc-400">
              <ChevronRight size={12} />
            </motion.span>
          </button>
        )}
        {verified && (
          <span
            title={grounding.claims.map((c) => `${c.label === 'supported' ? '✓' : c.label === 'partial' ? '~' : '✗'} ${c.claim}`).join('\n')}
            className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
              allGood ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : grounding.unsupported ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  : 'bg-amber-500/10 text-amber-700 dark:text-amber-300')}>
            {allGood ? <ShieldCheck size={12} /> : <ShieldAlert size={12} />}
            {grounding.supported}/{grounding.checked} claims verified in sources
          </span>
        )}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={spring.smooth}
            className="overflow-hidden"
          >
            <div className="grid grid-cols-1 gap-1.5 pt-2.5 sm:grid-cols-2">
              {items.map((item, index) => {
                const openThread = item.threadId ? onOpenThread?.(item.threadId) : undefined
                const body = (
                  <>
                    <SourceBadge item={item} size="md" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                        <span className="mr-1 font-mono text-[10px] text-zinc-400">{item.id}</span>{item.title}
                      </p>
                      <p className="truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                        {item.url ? item.url.replace(/^https?:\/\//i, '') : [item.label, item.meta].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    {item.confidence && item.confidence !== 'context' && (
                      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full',
                        item.confidence === 'high' ? 'bg-emerald-500' : item.confidence === 'medium' ? 'bg-amber-500' : 'bg-zinc-400')}
                        title={`${item.confidence} relevance`} />
                    )}
                  </>
                )
                const cls = 'flex items-center gap-2.5 rounded-[10px] border border-black/[0.06] bg-white/70 px-3 py-2 text-left transition-transform hover:-translate-y-0.5 dark:border-white/[0.08] dark:bg-white/[0.03]'
                return (
                  <motion.div key={item.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
                    transition={{ ...spring.smooth, delay: index * 0.03 }}>
                    {item.url ? <a href={item.url} target="_blank" rel="noreferrer" className={cls}>{body}</a>
                      : openThread ? <button type="button" onClick={openThread} className={cn(cls, 'w-full cursor-pointer')}>{body}</button>
                        : <div className={cls}>{body}</div>}
                  </motion.div>
                )
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
