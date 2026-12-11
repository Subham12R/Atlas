import { useCallback, useEffect, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'motion/react'
import { Check, Download, Loader2, Square, Wrench, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { GLOBAL_SCOPE, toast } from '@/lib/toasts'
import {
  deployModel,
  friendlyErrorMessage,
  getModelCatalog,
  stopMlxServer,
  type CatalogModel,
  type DeployProgress,
  type ModelCatalog
} from '@/lib/api'

/* One-click local models: pick one, and Atlas downloads it (Ollama pull, or the MLX weights
   from Hugging Face), starts its runtime and selects it, showing progress as it goes. */

const fmtBytes = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0, Math.round(bytes / 1e6))} MB`

const clock = (): number => performance.now()

interface Job {
  progress: DeployProgress
  running: boolean
  /** Bytes per second, smoothed. */
  rate: number
}

export default function ModelLibrary({ onDeployed }: { onDeployed?: () => void }): React.JSX.Element {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [loadError, setLoadError] = useState('')
  const [jobs, setJobs] = useState<Record<string, Job>>({})
  const aborts = useRef(new Map<string, AbortController>())

  const refresh = useCallback((): void => {
    getModelCatalog()
      .then((result) => {
        setCatalog(result)
        setLoadError('')
      })
      .catch((err) => setLoadError(friendlyErrorMessage(err, 'Could not load the model list.')))
  }, [])

  useEffect(() => {
    refresh()
    const controllers = aborts.current
    return () => controllers.forEach((controller) => controller.abort())
  }, [refresh])

  const deploy = async (model: CatalogModel): Promise<void> => {
    const controller = new AbortController()
    aborts.current.set(model.id, controller)
    const toastId = `deploy-${model.id}`
    const start: DeployProgress = { phase: 'runtime', message: 'Preparing' }
    setJobs((prev) => ({ ...prev, [model.id]: { progress: start, rate: 0, running: true } }))
    toast.push({ id: toastId, scope: GLOBAL_SCOPE, title: `Installing ${model.name}`, description: 'Preparing', glyph: { type: 'busy' } })
    let last = { at: clock(), bytes: 0 }
    try {
      // Ollama has to be running before it can pull; the app manages it on macOS.
      if (model.runtime === 'ollama' && !catalog?.ollama_running) {
        setJobs((prev) => ({ ...prev, [model.id]: { progress: { phase: 'runtime', message: 'Starting Ollama' }, rate: 0, running: true } }))
        const status = await window.api.startLocalRuntime('ollama').catch(() => null)
        if (status && status.state !== 'ready' && status.state !== 'starting') {
          throw new Error(status.message || 'Ollama is not installed. Get it from ollama.com, then try again.')
        }
      }
      let failure = ''
      await deployModel(model.runtime, model.ref, (event) => {
        if (event.phase === 'error') failure = event.message
        let rate = 0
        if (event.completed !== undefined) {
          const now = clock()
          const dt = (now - last.at) / 1000
          if (dt > 0.25) {
            rate = Math.max(0, (event.completed - last.bytes) / dt)
            last = { at: now, bytes: event.completed }
          }
        }
        setJobs((prev) => ({
          ...prev,
          [model.id]: { progress: event, rate: rate || prev[model.id]?.rate || 0, running: event.phase !== 'ready' && event.phase !== 'error' }
        }))
        const ratio = event.total ? (event.completed ?? 0) / event.total : undefined
        toast.update(toastId, {
          description: ratio !== undefined
            ? `${Math.round(ratio * 100)}% · ${fmtBytes(event.completed ?? 0)} of ${fmtBytes(event.total ?? 0)}`
            : event.message,
          glyph: ratio !== undefined ? { type: 'progress', value: ratio } : { type: 'busy' }
        })
      }, controller.signal)
      if (failure) throw new Error(failure)
      toast.update(toastId, {
        title: `${model.name} is ready`, description: 'Selected in the model picker',
        glyph: { type: 'progress', value: 1, tone: 'green' }, ttl: 6000
      })
      window.dispatchEvent(new Event('providers:updated'))
      onDeployed?.()
    } catch (err) {
      const aborted = controller.signal.aborted
      const reason = aborted ? 'Cancelled' : err instanceof Error ? err.message : friendlyErrorMessage(err, 'Install failed')
      setJobs((prev) => ({ ...prev, [model.id]: { progress: { phase: 'error', message: reason }, rate: 0, running: false } }))
      toast.update(toastId, {
        title: aborted ? `${model.name} cancelled` : `Couldn't install ${model.name}`,
        description: reason, glyph: { type: 'cells', cols: 1, cells: [aborted ? 'amber' : 'red'] }, ttl: 7000
      })
    } finally {
      aborts.current.delete(model.id)
      refresh()
    }
  }

  if (!catalog) {
    return (
      <p className="text-[11px] text-[#71717A] dark:text-muted-foreground">
        {loadError || 'Loading models…'}
      </p>
    )
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-[#27272A] dark:text-foreground">Download a model</h3>
        {catalog.mlx_running && (
          <button type="button" onClick={() => void stopMlxServer().then(refresh)}
            className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[#71717A] hover:text-[#27272A] dark:text-muted-foreground dark:hover:text-foreground">
            <Square size={10} /> Stop MLX server
          </button>
        )}
      </div>
      <p className="text-[11px] leading-relaxed text-[#71717A] dark:text-muted-foreground">
        One click downloads the model, starts it and selects it. Models run on this Mac; nothing is sent anywhere.
        {!catalog.mlx_supported && ' MLX models need an Apple Silicon Mac.'}
      </p>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {catalog.models.map((model, index) => {
          const job = jobs[model.id]
          const busy = !!job?.running
          const ratio = job?.progress.total ? (job.progress.completed ?? 0) / job.progress.total : null
          const done = model.installed || job?.progress.phase === 'ready'
          return (
            <motion.li
              key={model.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...spring.smooth, delay: index * 0.025 }}
              className={cn(
                'relative overflow-hidden rounded-xl border p-3 transition-colors',
                done ? 'border-emerald-500/30 bg-emerald-500/[0.04]' : 'border-[#E4E4E7] bg-[#FFFFFF] dark:border-[#27272A] dark:bg-card',
                !model.available && 'opacity-50'
              )}
            >
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-[#27272A] dark:text-foreground">
                    {model.name}
                    {model.tools && (
                      <span title="Supports tool calling" className="inline-flex items-center gap-0.5 rounded-full bg-sky-500/10 px-1.5 py-px text-[9.5px] font-medium text-sky-700 dark:text-sky-300">
                        <Wrench size={9} /> tools
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 font-mono text-[10px] text-[#A1A1AA]">
                    {model.runtime === 'mlx' ? 'MLX' : 'Ollama'} · {model.size_gb} GB
                  </p>
                </div>
                {busy ? (
                  <button type="button" aria-label={`Cancel ${model.name}`} onClick={() => aborts.current.get(model.id)?.abort()}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#71717A] hover:bg-[#F4F4F5] dark:text-muted-foreground dark:hover:bg-muted">
                    <X size={14} />
                  </button>
                ) : (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    transition={spring.snappy}
                    disabled={!model.available}
                    onClick={() => void deploy(model)}
                    className={cn(
                      'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium disabled:cursor-not-allowed',
                      done
                        ? 'bg-emerald-600/10 text-emerald-700 hover:bg-emerald-600/15 dark:text-emerald-300'
                        : 'bg-[#27272A] text-white hover:bg-[#18181B] dark:bg-foreground dark:text-card'
                    )}
                  >
                    {done ? <><Check size={12} /> Use</> : <><Download size={12} /> Get</>}
                  </motion.button>
                )}
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-[#71717A] dark:text-muted-foreground">{model.about}</p>
              <AnimatePresence initial={false}>
                {job && (busy || job.progress.phase === 'error') && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={spring.smooth}
                    className="overflow-hidden"
                  >
                    <div className="pt-2.5">
                      {job.progress.phase === 'error' ? (
                        <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">{job.progress.message}</p>
                      ) : (
                        <>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-muted"
                            role="progressbar" aria-label={`${model.name} download`}
                            aria-valuenow={ratio !== null ? Math.round(ratio * 100) : undefined} aria-valuemin={0} aria-valuemax={100}>
                            {ratio !== null ? (
                              <motion.div className="h-full rounded-full bg-[#27272A] dark:bg-foreground"
                                initial={false} animate={{ width: `${Math.max(2, ratio * 100)}%` }} transition={spring.smooth} />
                            ) : (
                              <div className="h-full w-1/3 animate-[skeleton-shimmer_1.2s_ease-in-out_infinite] rounded-full bg-[#27272A]/60 dark:bg-foreground/60" />
                            )}
                          </div>
                          <p className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[10px] text-[#71717A] dark:text-muted-foreground">
                            <span className="flex min-w-0 items-center gap-1 truncate">
                              <Loader2 size={10} className="shrink-0 animate-spin" />
                              {ratio !== null ? `${fmtBytes(job.progress.completed ?? 0)} / ${fmtBytes(job.progress.total ?? 0)}` : job.progress.message}
                            </span>
                            {ratio !== null && job.rate > 0 && <span className="shrink-0">{fmtBytes(job.rate)}/s</span>}
                          </p>
                        </>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.li>
          )
        })}
      </ul>
    </div>
  )
}
