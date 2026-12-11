import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { motion } from 'motion/react'
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { friendlyErrorMessage, getModelSettings, saveModelSettings, type ModelSettings } from '@/lib/api'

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

export default function ModelCustomizer({ target, onClose }: {
  target: { ref: string; runtime: 'ollama' | 'mlx' } | null
  onClose: () => void
}): React.JSX.Element {
  const [values, setValues] = useState<ModelSettings>({})
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const customizedCount = Object.entries(values).filter(([, v]) => v !== undefined && v !== '').length

  useEffect(() => {
    if (!target) return
    let live = true
    getModelSettings()
      .then((r) => { if (live) { setValues(r.settings[target.ref] ?? {}); setStatus('') } })
      .catch(() => { if (live) setValues({}) })
    return () => { live = false }
  }, [target])

  const save = async (): Promise<void> => {
    if (!target) return
    setSaving(true)
    try {
      const result = await saveModelSettings(target.ref, values)
      setValues(result.settings)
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
            className="fixed inset-y-3 right-3 z-50 flex w-[400px] max-w-[calc(100vw-1.5rem)] flex-col rounded-2xl border border-[#E4E4E7] bg-[#FFFFFF] shadow-2xl outline-none dark:border-[#27272A] dark:bg-card">
            <div className="flex items-start gap-3 p-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#F4F4F5] text-[#27272A] dark:bg-muted dark:text-foreground"><SlidersHorizontal size={15} /></span>
              <div className="min-w-0 flex-1">
                <Dialog.Title className="text-sm font-semibold text-[#18181B] dark:text-foreground">Customise model</Dialog.Title>
                <p className="truncate font-mono text-[11px] text-[#71717A] dark:text-muted-foreground">{target?.ref}</p>
              </div>
              <Dialog.Close aria-label="Close" className="rounded-md p-1 text-[#A1A1AA] hover:bg-[#F4F4F5] hover:text-[#18181B] dark:hover:bg-muted"><X size={15} /></Dialog.Close>
            </div>
            <div className="no-scrollbar flex-1 space-y-5 overflow-y-auto p-4">
              <div>
                <p className="mb-1.5 text-[11px] font-medium text-[#71717A] dark:text-muted-foreground">Quick presets</p>
                <div className="grid grid-cols-3 gap-1.5">
                  {PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setValues((v) => ({
                        ...v,
                        ...preset.settings,
                        ...(target?.runtime === 'mlx' ? { repeat_penalty: undefined } : {})
                      }))}
                      className="rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-2.5 py-2 text-left transition-colors hover:border-[#D4D4D8] hover:bg-[#F4F4F5] dark:border-[#27272A] dark:bg-muted/50 dark:hover:bg-muted"
                    >
                      <span className="block text-xs font-semibold text-[#18181B] dark:text-foreground">{preset.label}</span>
                      <span className="block text-[10px] text-[#71717A] dark:text-muted-foreground">{preset.hint}</span>
                    </button>
                  ))}
                </div>
              </div>
              {FIELDS.map((field) => {
                const disabled = field.ollamaOnly && target?.runtime === 'mlx'
                const value = values[field.key] as number | undefined
                const shown = value ?? field.fallback
                return (
                  <div key={field.key} className={cn(disabled && 'opacity-40')}>
                    <div className="flex items-center justify-between">
                      <label htmlFor={`ms-${field.key}`} className="text-xs font-medium text-[#27272A] dark:text-foreground">{field.label}</label>
                      <span className="flex items-center gap-1.5">
                        {value !== undefined && (
                          <button type="button" aria-label={`Reset ${field.label}`} title="Use default"
                            onClick={() => setValues((v) => { const next = { ...v }; delete next[field.key]; return next })}
                            className="text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-foreground"><RotateCcw size={11} /></button>
                        )}
                        <input type="number" aria-label={`${field.label} value`} min={field.min} max={field.max} step={field.step}
                          value={shown} disabled={disabled}
                          onChange={(e) => setValues((v) => ({ ...v, [field.key]: Number(e.target.value) }))}
                          className={cn('h-6 w-20 rounded-md bg-[#F4F4F5] px-1.5 text-right font-mono text-[11px] outline-none dark:bg-muted',
                            value === undefined && 'text-[#A1A1AA]')} />
                      </span>
                    </div>
                    <input id={`ms-${field.key}`} type="range" min={field.min} max={field.max} step={field.step} value={shown} disabled={disabled}
                      onChange={(e) => setValues((v) => ({ ...v, [field.key]: Number(e.target.value) }))}
                      className="mt-2 w-full accent-[#27272A] dark:accent-[#FAFAFA]" />
                    <p className="mt-1 text-[11px] text-[#71717A] dark:text-muted-foreground">{field.hint}{disabled ? ' Ollama models only.' : ''}</p>
                  </div>
                )
              })}
              <div>
                <label htmlFor="ms-system" className="text-xs font-medium text-[#27272A] dark:text-foreground">System prompt</label>
                <p className="text-[11px] text-[#71717A] dark:text-muted-foreground">Added after Atlas&apos;s own instructions whenever this model answers.</p>
                <textarea id="ms-system" rows={5} value={values.system_prompt ?? ''} maxLength={4000}
                  onChange={(e) => setValues((v) => ({ ...v, system_prompt: e.target.value }))}
                  placeholder="e.g. Answer in British English. Prefer short bullet points."
                  className="mt-2 w-full resize-none rounded-lg bg-[#F4F4F5] p-2.5 text-xs outline-none placeholder:text-[#A1A1AA] dark:bg-muted" />
              </div>
            </div>
            <div className="flex items-center gap-2 p-3">
              <p className="min-w-0 flex-1 truncate text-[11px] text-[#71717A] dark:text-muted-foreground" role="status">{status}</p>
              <button type="button" onClick={() => setValues({})}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-[#52525B] hover:bg-[#F4F4F5] dark:text-muted-foreground dark:hover:bg-muted">
                Reset all
                {customizedCount > 0 && (
                  <span className="rounded-full bg-[#E4E4E7] px-1.5 py-px text-[10px] font-semibold tabular-nums text-[#27272A] dark:bg-muted dark:text-foreground">
                    {customizedCount}
                  </span>
                )}
              </button>
              <button type="button" onClick={() => void save()} disabled={saving}
                className="h-8 rounded-lg bg-[#27272A] px-3 text-xs font-medium text-white hover:bg-[#18181B] disabled:opacity-50 dark:bg-foreground dark:text-card">
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
