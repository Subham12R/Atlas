import { useEffect, useState } from 'react'
import { Check, Download, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  friendlyErrorMessage,
  getVoiceSettings,
  installWhisper,
  setVoiceEngine,
  VOICE_SETTINGS_EVENT,
  type VoiceEngine as Engine,
  type VoiceSettings
} from '@/lib/api'

/** Which engine turns speech into text: macOS's own (default on a Mac), Whisper on this
 * computer (default on Windows, one download), or Groq's cloud Whisper. */
export default function VoiceEngine({ groqConfigured }: { groqConfigured: boolean }): React.JSX.Element | null {
  const [settings, setSettings] = useState<VoiceSettings | null>(null)
  const [progress, setProgress] = useState<{ message: string; pct: number | null } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const load = (): void => { getVoiceSettings().then((s) => { if (live) setSettings(s) }).catch(() => undefined) }
    load()
    window.addEventListener(VOICE_SETTINGS_EVENT, load)
    return () => { live = false; window.removeEventListener(VOICE_SETTINGS_EVENT, load) }
  }, [groqConfigured])

  if (!settings) return null
  const mac = settings.platform === 'darwin'
  const choose = async (engine: Engine): Promise<void> => {
    setError(null)
    try {
      await setVoiceEngine(engine)
    } catch (e) {
      setError(friendlyErrorMessage(e, 'Could not change the voice engine.'))
    }
  }
  const download = async (): Promise<void> => {
    setError(null)
    setProgress({ message: 'Starting…', pct: null })
    let failed: string | null = null
    try {
      await installWhisper((event) => {
        if (event.phase === 'error') failed = event.message
        else setProgress({ message: event.message, pct: event.total ? Math.round(((event.completed ?? 0) / event.total) * 100) : null })
      })
      if (failed) throw new Error(failed)
      await setVoiceEngine('whisper')
    } catch (e) {
      setError(failed ?? friendlyErrorMessage(e, 'Whisper could not be downloaded.'))
    } finally {
      setProgress(null)
    }
  }

  const options: { id: Engine; title: string; detail: string; ready: boolean; note?: string }[] = [
    ...(mac ? [{ id: 'apple' as const, title: 'macOS speech recognition', detail: 'Built into your Mac, the engine behind Dictation and Siri. Runs on your Mac when supported. No download.', ready: true }] : []),
    { id: 'whisper', title: 'Whisper on this computer', detail: `OpenAI Whisper, fully offline (${settings.whisper.runtime === 'mlx' ? 'MLX' : 'whisper.cpp'}, about ${settings.whisper.size_mb} MB).`,
      ready: settings.whisper.installed, note: settings.whisper.installed ? undefined : 'Download first' },
    { id: 'groq', title: 'Groq Whisper (cloud)', detail: 'Fast and accurate; audio is sent to Groq. Needs the Groq key below.', ready: groqConfigured, note: groqConfigured ? undefined : 'Add a key below' }
  ]

  return (
    <div className="space-y-2 rounded-2xl border border-[#E4E4E7] bg-white p-4 dark:border-[#27272A] dark:bg-card">
      <div>
        <h3 className="text-[13px] font-semibold text-[#18181B] dark:text-foreground">Voice engine</h3>
        <p className="text-[11px] text-[#71717A] dark:text-muted-foreground">What turns your voice into text for the microphone and voice mode.</p>
      </div>
      <div role="radiogroup" aria-label="Voice engine" className="space-y-1.5">
        {options.map((o) => {
          const on = settings.engine === o.id
          return (
            <div key={o.id} className={cn('flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors',
              on ? 'border-foreground/60 bg-foreground/[0.03]' : 'border-[#E4E4E7] dark:border-[#27272A]')}>
              <button type="button" role="radio" aria-checked={on} disabled={!o.ready} onClick={() => void choose(o.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left disabled:cursor-default">
                <span className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                  on ? 'border-foreground bg-foreground text-background' : 'border-[#D4D4D8] dark:border-[#3F3F46]')}>
                  {on && <Check size={10} strokeWidth={3} />}
                </span>
                <span className={cn('min-w-0', !o.ready && 'opacity-60')}>
                  <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    {o.title}
                    {settings.default_engine === o.id && <span className="rounded bg-[#F4F4F5] px-1 py-px text-[10px] font-normal text-muted-foreground dark:bg-muted">Default</span>}
                  </span>
                  <span className="block text-[11px] leading-snug text-muted-foreground">{o.detail}</span>
                </span>
              </button>
              {o.id === 'whisper' && !o.ready && (
                <button type="button" onClick={() => void download()} disabled={!!progress}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[#18181B] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-foreground dark:text-card">
                  {progress ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                  {progress ? (progress.pct !== null ? `${progress.pct}%` : 'Working…') : 'Download'}
                </button>
              )}
              {o.note && !(o.id === 'whisper') && <span className="shrink-0 text-[11px] text-muted-foreground">{o.note}</span>}
            </div>
          )
        })}
      </div>
      {progress && <p className="truncate text-[11px] text-muted-foreground" role="status">{progress.message}</p>}
      {error && <p className="text-[11px] text-red-600 dark:text-red-400">{error}</p>}
    </div>
  )
}
