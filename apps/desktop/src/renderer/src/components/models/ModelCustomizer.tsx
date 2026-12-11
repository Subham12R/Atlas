import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronRight, RotateCcw, SlidersHorizontal, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { friendlyErrorMessage, getModelSettings, saveModelSettings, type ModelSettings } from '@/lib/api'
import { MODEL_SETTINGS_EVENT } from '@/lib/context-window'

/* LM Studio-style per-model settings. Saved on the server and applied by the local adapter to
   every request made with this model. */

interface Field {
  key: keyof ModelSettings
  label: string
  hint: string
  min: number
  max: number
  step: number
  fallback: number
  ollamaOnly?: boolean
}

const FIELDS: Field[] = [
  { key: 'temperature', label: 'Temperature', hint: 'Higher is more varied; lower is more focused.', min: 0, max: 2, step: 0.05, fallback: 0.4 },
  { key: 'top_p', label: 'Top P', hint: 'Samples from the smallest set of words whose odds add up to this.', min: 0, max: 1, step: 0.01, fallback: 1 },
  { key: 'top_k', label: 'Top K', hint: 'Samples only from the K likeliest next words.', min: 0, max: 200, step: 1, fallback: 40, ollamaOnly: true },
  { key: 'max_tokens', label: 'Max answer length', hint: 'Tokens per reply.', min: 64, max: 32768, step: 64, fallback: 4096 },
  { key: 'num_ctx', label: 'Context length', hint: 'How much conversation the model sees. Larger uses more memory.', min: 1024, max: 131072, step: 1024, fallback: 8192, ollamaOnly: true },
  { key: 'repeat_penalty', label: 'Repeat penalty', hint: 'Discourages loops in small models.', min: 0.8, max: 2, step: 0.01, fallback: 1.15, ollamaOnly: true }
]

const PRESETS: { label: string; hint: string; settings: Partial<ModelSettings> }[] = [
  { label: 'Balanced', hint: 'Default general chat', settings: { temperature: 0.4, top_p: 0.95, repeat_penalty: 1.15 } },
  { label: 'Precise', hint: 'Code, math & facts', settings: { temperature: 0.1, top_p: 0.85, repeat_penalty: 1.1 } },
  { label: 'Creative', hint: 'Writing & brainstorming', settings: { temperature: 0.85, top_p: 0.98, repeat_penalty: 1.05 } }
]

const field = (key: keyof ModelSettings): Field => FIELDS.find((f) => f.key === key) as Field

const LENGTHS = [1024, 2048, 4096, 8192, 16384]
const CONTEXTS = [4096, 8192, 16384, 32768, 65536, 131072]
const short = (n: number): string => (n >= 1024 ? `${Math.round(n / 1024)}K` : String(n))
/** Rough reading size of a token count, so the numbers mean something. */
const pages = (tokens: number): string => {
  const p = Math.round((tokens * 0.75) / 500)
  return p < 1 ? 'under a page' : `about ${p} page${p === 1 ? '' : 's'} of text`
}

function Slider({ f, value, set, disabled }: {
  f: Field
  value: number | undefined
  set: (v: number | undefined) => void
  disabled?: boolean
}): React.JSX.Element {
  const shown = value ?? f.fallback
  const pct = ((shown - f.min) / (f.max - f.min)) * 100
  return (
    <div className={cn('rounded-xl px-3 py-2.5', disabled && 'opacity-40')}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`ms-${f.key}`} className="text-xs font-medium text-foreground">{f.label}</label>
        <span className="flex items-center gap-1">
          {value !== undefined && (
            <button type="button" aria-label={`Reset ${f.label}`} title="Use default" onClick={() => set(undefined)}
              className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"><RotateCcw size={11} /></button>
          )}
          <input type="number" aria-label={`${f.label} value`} min={f.min} max={f.max} step={f.step} value={shown}
            disabled={disabled} onChange={(e) => set(Number(e.target.value))}
            className={cn('h-6 w-16 rounded-md bg-[#F4F4F5] px-1.5 text-right font-mono text-[11px] tabular-nums outline-none focus:ring-1 focus:ring-foreground/20 dark:bg-muted',
              value === undefined && 'text-muted-foreground')} />
        </span>
      </div>
      <input id={`ms-${f.key}`} type="range" min={f.min} max={f.max} step={f.step} value={shown} disabled={disabled}
        onChange={(e) => set(Number(e.target.value))}
        style={{ background: `linear-gradient(to right, var(--foreground) ${pct}%, color-mix(in oklab, var(--foreground) 12%, transparent) ${pct}%)` }}
        className="mt-2 h-1 w-full cursor-pointer appearance-none rounded-full [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-background [&::-webkit-slider-thumb]:bg-foreground [&::-webkit-slider-thumb]:shadow" />
      <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">{f.hint}{disabled ? ' Ollama models only.' : ''}</p>
    </div>
  )
}

function Chips({ label, hint, options, value, fallback, set, disabled }: {
  label: string
  hint: string
  options: number[]
  value: number | undefined
  fallback: number
  set: (v: number | undefined) => void
  disabled?: boolean
}): React.JSX.Element {
  const shown = value ?? fallback
  return (
    <div className={cn('px-3 py-2.5', disabled && 'pointer-events-none opacity-40')}>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs font-medium text-foreground">{label}</p>
        <p className="text-[11px] tabular-nums text-muted-foreground">{shown.toLocaleString()} tokens · {pages(shown)}</p>
      </div>
      <div className="mt-2 flex flex-wrap gap-1" role="radiogroup" aria-label={label}>
        {options.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={shown === n} onClick={() => set(n === fallback && value === undefined ? undefined : n)}
            className={cn('min-w-[2.75rem] cursor-pointer rounded-lg px-2 py-1 text-xs font-medium tabular-nums transition-colors',
              shown === n ? 'bg-foreground text-background' : 'bg-[#F4F4F5] text-muted-foreground hover:text-foreground dark:bg-muted')}>
            {short(n)}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">{hint}{disabled ? ' Ollama models only.' : ''}</p>
    </div>
  )
}

function Group({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section>
      <p className="mb-1 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      <div className="divide-y divide-black/[0.05] rounded-2xl border border-black/[0.06] bg-[#FAFAFA] dark:divide-white/[0.05] dark:border-white/[0.07] dark:bg-muted/30">
        {children}
      </div>
    </section>
  )
}

export default function ModelCustomizer({ target, onClose }: {
  target: { ref: string; runtime: 'ollama' | 'mlx' } | null
  onClose: () => void
}): React.JSX.Element {
  const [values, setValues] = useState<ModelSettings>({})
  const [saved, setSaved] = useState<ModelSettings>({})
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const mlx = target?.runtime === 'mlx'
  const clean = (v: ModelSettings): string => JSON.stringify(Object.entries(v).filter(([, x]) => x !== undefined && x !== '').sort())
  const dirty = clean(values) !== clean(saved)
  const customizedCount = Object.entries(values).filter(([, v]) => v !== undefined && v !== '').length
  const set = (key: keyof ModelSettings) => (v: number | undefined): void => setValues((prev) => {
    const next = { ...prev }
    if (v === undefined) delete next[key]
    else next[key] = v as never
    return next
  })
  const activePreset = PRESETS.find((p) => Object.entries(p.settings)
    .every(([k, v]) => (k === 'repeat_penalty' && mlx) || values[k as keyof ModelSettings] === v))?.label

  useEffect(() => {
    if (!target) return
    let live = true
    getModelSettings()
      .then((r) => { if (live) { const s = r.settings[target.ref] ?? {}; setValues(s); setSaved(s); setStatus('') } })
      .catch(() => { if (live) { setValues({}); setSaved({}) } })
    return () => { live = false }
  }, [target])

  const save = async (): Promise<void> => {
    if (!target) return
    setSaving(true)
    try {
      const result = await saveModelSettings(target.ref, values)
      setValues(result.settings)
      setSaved(result.settings)
      window.dispatchEvent(new Event(MODEL_SETTINGS_EVENT))
      setStatus('Saved. Applies to your next message.')
    } catch (err) {
      setStatus(friendlyErrorMessage(err, 'Could not save.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open={!!target} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content asChild aria-describedby={undefined}>
          <motion.div initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={spring.smooth}
            className="fixed inset-y-3 right-3 z-50 flex w-[420px] max-w-[calc(100vw-1.5rem)] flex-col rounded-2xl border border-[#E4E4E7] bg-white shadow-2xl outline-none dark:border-[#27272A] dark:bg-card">
            <div className="flex items-start gap-3 p-4 pb-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#F4F4F5] text-foreground dark:bg-muted"><SlidersHorizontal size={16} /></span>
              <div className="min-w-0 flex-1">
                <Dialog.Title className="text-sm font-semibold text-foreground">Customise model</Dialog.Title>
                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="truncate font-mono">{target?.ref}</span>
                  <span className="shrink-0 rounded bg-[#F4F4F5] px-1 py-px text-[10px] font-medium uppercase dark:bg-muted">{target?.runtime}</span>
                </p>
              </div>
              <Dialog.Close aria-label="Close" className="cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-[#F4F4F5] hover:text-foreground dark:hover:bg-muted"><X size={15} /></Dialog.Close>
            </div>

            <div className="no-scrollbar flex-1 space-y-5 overflow-y-auto px-4 pb-4">
              <section>
                <p className="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Style</p>
                <div className="grid grid-cols-3 gap-1.5">
                  {PRESETS.map((preset) => {
                    const on = activePreset === preset.label
                    return (
                      <button key={preset.label} type="button" aria-pressed={on}
                        onClick={() => setValues((v) => ({ ...v, ...preset.settings, ...(mlx ? { repeat_penalty: undefined } : {}) }))}
                        className={cn('relative cursor-pointer rounded-xl border px-2.5 py-2 text-left transition-colors',
                          on ? 'border-foreground bg-foreground/[0.04]' : 'border-[#E4E4E7] bg-[#FAFAFA] hover:border-[#D4D4D8] dark:border-[#27272A] dark:bg-muted/40')}>
                        {on && <Check size={12} className="absolute right-2 top-2" />}
                        <span className="block text-xs font-semibold text-foreground">{preset.label}</span>
                        <span className="block text-[10.5px] text-muted-foreground">{preset.hint}</span>
                      </button>
                    )
                  })}
                </div>
              </section>

              <Group title="Creativity">
                <Slider f={field('temperature')} value={values.temperature} set={set('temperature')} />
              </Group>

              <Group title="Length & memory">
                <Chips label="Longest answer" hint="The most the model writes in one reply." options={LENGTHS}
                  value={values.max_tokens} fallback={field('max_tokens').fallback} set={set('max_tokens')} />
                <Chips label="Context window" hint="How much of the chat, files and memory the model can see at once. Larger uses more RAM; Atlas's context ring follows this."
                  options={CONTEXTS} value={values.num_ctx} fallback={field('num_ctx').fallback} set={set('num_ctx')} disabled={mlx} />
              </Group>

              <section>
                <button type="button" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}
                  className="mb-1 flex w-full cursor-pointer items-center gap-1 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground">
                  <ChevronRight size={12} className={cn('transition-transform', advanced && 'rotate-90')} /> Advanced sampling
                </button>
                <AnimatePresence initial={false}>
                  {advanced && (
                    <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                      <div className="divide-y divide-black/[0.05] rounded-2xl border border-black/[0.06] bg-[#FAFAFA] dark:divide-white/[0.05] dark:border-white/[0.07] dark:bg-muted/30">
                        <Slider f={field('top_p')} value={values.top_p} set={set('top_p')} />
                        <Slider f={field('top_k')} value={values.top_k} set={set('top_k')} disabled={mlx} />
                        <Slider f={field('repeat_penalty')} value={values.repeat_penalty} set={set('repeat_penalty')} disabled={mlx} />
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </section>

              <section>
                <label htmlFor="ms-system" className="mb-1 block px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">System prompt</label>
                <textarea id="ms-system" rows={4} value={values.system_prompt ?? ''} maxLength={4000}
                  onChange={(e) => setValues((v) => ({ ...v, system_prompt: e.target.value }))}
                  placeholder="e.g. Answer in British English. Prefer short bullet points."
                  className="w-full resize-none rounded-2xl border border-black/[0.06] bg-[#FAFAFA] p-3 text-xs outline-none placeholder:text-muted-foreground/70 focus:border-foreground/20 dark:border-white/[0.07] dark:bg-muted/30" />
                <p className="mt-1 px-1 text-[11px] text-muted-foreground">Added after Atlas&apos;s own instructions whenever this model answers.</p>
              </section>
            </div>

            <div className="flex items-center gap-2 border-t border-black/[0.06] p-3 dark:border-white/[0.07]">
              <p className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground" role="status">
                {status || (dirty ? 'Unsaved changes' : customizedCount ? `${customizedCount} setting${customizedCount === 1 ? '' : 's'} customised` : 'Using defaults')}
              </p>
              <button type="button" onClick={() => setValues({})} disabled={!customizedCount}
                className="h-8 cursor-pointer rounded-lg px-3 text-xs font-medium text-muted-foreground hover:bg-[#F4F4F5] disabled:cursor-default disabled:opacity-40 dark:hover:bg-muted">
                Reset all
              </button>
              <button type="button" onClick={() => void save()} disabled={saving || !dirty}
                className="h-8 cursor-pointer rounded-lg bg-foreground px-3.5 text-xs font-medium text-background hover:opacity-90 disabled:cursor-default disabled:opacity-40">
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
