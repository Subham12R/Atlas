import './context-meter.css'
import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'

/* Context meter, after bencho.dev's block: the model's context window as one stacked bar,
   a segment per kind of content, with the room left as a faint tail. Pointing at a chip or
   a segment lights that kind and the big number rolls to its share. */

export type ContextKindId = 'sys' | 'tools' | 'mem' | 'files' | 'chat' | 'draft'

export interface ContextKind {
  id: ContextKindId
  name: string
  /** Tokens. */
  tokens: number
}

const fmt = (tokens: number): string =>
  tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}K` : `${Math.round(tokens)}`

function Roll({ text, up }: { text: string; up: boolean }): React.JSX.Element {
  const chars = text.split('')
  return (
    <span className="ctx-roll" aria-hidden="true">
      {chars.map((c, i) => {
        const place = chars.length - 1 - i
        if (!/[0-9]/.test(c)) return <span key={`s${place}`} className="ctx-sym">{c}</span>
        return (
          <span key={`p${place}`} className="ctx-wheel">
            <AnimatePresence initial={false} mode="popLayout">
              <motion.span
                key={c}
                className="ctx-digit"
                initial={{ y: up ? '0.18em' : '-0.18em', opacity: 0, filter: 'blur(2px)' }}
                animate={{ y: '0em', opacity: 1, filter: 'blur(0px)' }}
                exit={{ opacity: 0, filter: 'blur(2px)', transition: { duration: 0.16 } }}
                transition={{ duration: 0.5, ease: [0.34, 1.45, 0.64, 1], delay: i * 0.07 }}
              >
                {c}
              </motion.span>
            </AnimatePresence>
          </span>
        )
      })}
    </span>
  )
}

const OUTER = 6
const INNER = 2
const corners = (first: boolean, last: boolean): React.CSSProperties => ({
  borderTopLeftRadius: first ? OUTER : INNER,
  borderBottomLeftRadius: first ? OUTER : INNER,
  borderTopRightRadius: last ? OUTER : INNER,
  borderBottomRightRadius: last ? OUTER : INNER
})

export function ContextMeter({ kinds, window: windowTokens, modelLabel, actions = [], note }: {
  kinds: ContextKind[]
  window: number
  modelLabel?: string
  actions?: { label: string; onClick: () => void; quiet?: boolean; disabled?: boolean; title?: string }[]
  /** One line under the figures, e.g. what compaction has folded away. */
  note?: string
}): React.JSX.Element {
  const [hot, setHot] = useState<ContextKindId | null>(null)
  const shown = kinds.filter((k) => k.tokens > 0)
  const used = kinds.reduce((sum, k) => sum + k.tokens, 0)
  const hotKind = hot ? kinds.find((k) => k.id === hot) : undefined
  const target = hotKind ? hotKind.tokens : used
  // Digits roll up when the number grows and down when it shrinks.
  const [last, setLast] = useState(target)
  const [up, setUp] = useState(true)
  if (target !== last) {
    setUp(target > last)
    setLast(target)
  }
  const room = Math.max(0, windowTokens - used)
  const share = Math.min(100, Math.round((used / Math.max(1, windowTokens)) * 100))

  return (
    <div className="ctx" data-hot={hot || undefined} onPointerLeave={() => setHot(null)}>
      <div className="ctx-head">
        <span className="ctx-title">Context</span>
        {actions.length > 0 && (
          <span className="ctx-acts">
            {actions.map((a) => (
              <button key={a.label} type="button" className="ctx-act" data-quiet={a.quiet || undefined}
                disabled={a.disabled} title={a.title} onClick={a.onClick}>{a.label}</button>
            ))}
          </span>
        )}
      </div>
      <div className="ctx-figure" aria-live="polite">
        <span className="ctx-num">
          <span className="ctx-sr">{fmt(target)}</span>
          <Roll text={fmt(target)} up={up} />
        </span>
        <span className="ctx-of">{hotKind ? hotKind.name : `of ${fmt(windowTokens)}`}</span>
      </div>
      <div className="ctx-bar" aria-hidden="true" onPointerLeave={() => setHot(null)}>
        {shown.map((k, n) => (
          <i
            key={k.id}
            className="ctx-seg"
            data-kind={k.id}
            data-dim={(hot !== null && k.id !== hot) || undefined}
            style={{ flexGrow: k.tokens, ...corners(n === 0, false) }}
            onPointerEnter={() => setHot(k.id)}
          />
        ))}
        <i className="ctx-seg ctx-seg-room" style={{ flexGrow: room, ...corners(shown.length === 0, true) }}
          data-dim={hot !== null || undefined} onPointerEnter={() => setHot(null)} />
      </div>
      <div className="ctx-chips" onPointerLeave={() => setHot(null)}>
        {kinds.map((k) => (
          <button key={k.id} type="button" className="ctx-chip" data-on={hot === k.id || undefined}
            onPointerEnter={() => setHot(k.id)} onFocus={() => setHot(k.id)} onBlur={() => setHot(null)}>
            <i className="ctx-swatch" data-kind={k.id} />
            {k.name}
          </button>
        ))}
      </div>
      <div className="ctx-foot">
        <span>{share}% used{modelLabel ? ` · ${modelLabel}` : ''}</span>
        <span>{fmt(room)} left</span>
      </div>
      {note && <p className="ctx-note">{note}</p>}
    </div>
  )
}

/** A small ring for the composer: how full the context window is. */
export function ContextRing({ used, window: windowTokens, size = 18 }: {
  used: number; window: number; size?: number
}): React.JSX.Element {
  const ratio = Math.min(1, used / Math.max(1, windowTokens))
  const r = size / 2 - 2
  const c = 2 * Math.PI * r
  const color = ratio > 0.85 ? '#e5484d' : ratio > 0.6 ? '#f5a524' : 'currentColor'
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity={0.18} strokeWidth={2} />
      <motion.circle
        cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round"
        strokeDasharray={c}
        initial={false}
        animate={{ strokeDashoffset: c * (1 - Math.max(0.02, ratio)) }}
        transition={{ type: 'spring', visualDuration: 0.5, bounce: 0.2 }}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  )
}
