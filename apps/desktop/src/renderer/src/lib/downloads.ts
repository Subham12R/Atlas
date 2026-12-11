import { create } from 'zustand'
import { deployModel, friendlyErrorMessage, type DeployProgress } from '@/lib/api'
import { GLOBAL_SCOPE, toast } from '@/lib/toasts'

/* Model downloads live here, not in a component, so they keep running (and keep reporting
   progress) while the user moves between pages. Each job downloads a model, starts its
   runtime and selects it, like LM Studio's "Download & load". */

export interface DownloadJob {
  key: string
  label: string
  runtime: 'ollama' | 'mlx'
  ref: string
  progress: DeployProgress
  running: boolean
  /** Bytes per second, smoothed. */
  rate: number
  startedAt: number
}

interface DownloadsState {
  jobs: Record<string, DownloadJob>
  start: (runtime: 'ollama' | 'mlx', ref: string, label?: string) => Promise<boolean>
  cancel: (key: string) => void
  clear: (key: string) => void
}

const aborts = new Map<string, AbortController>()
const clock = (): number => performance.now()

export const fmtBytes = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0, Math.round(bytes / 1e6))} MB`

export function etaOf(job: DownloadJob): string | null {
  const { completed, total } = job.progress
  if (!total || !completed || job.rate <= 0) return null
  const seconds = (total - completed) / job.rate
  if (seconds < 60) return `${Math.ceil(seconds)}s left`
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min left`
  return `${(seconds / 3600).toFixed(1)} h left`
}

export const keyOf = (runtime: string, ref: string): string => `${runtime}:${ref}`

export const useDownloads = create<DownloadsState>((set, get) => {
  const patch = (key: string, change: Partial<DownloadJob>): void =>
    set((state) => state.jobs[key] ? { jobs: { ...state.jobs, [key]: { ...state.jobs[key], ...change } } } : state)

  return {
    jobs: {},
    cancel: (key) => aborts.get(key)?.abort(),
    clear: (key) => set((state) => {
      const jobs = { ...state.jobs }
      delete jobs[key]
      return { jobs }
    }),
    start: async (runtime, ref, label = ref) => {
      const key = keyOf(runtime, ref)
      if (get().jobs[key]?.running) return false
      const controller = new AbortController()
      aborts.set(key, controller)
      const toastId = `deploy-${key}`
      set((state) => ({
        jobs: {
          ...state.jobs,
          [key]: { key, label, runtime, ref, rate: 0, running: true, startedAt: Date.now(),
            progress: { phase: 'runtime', message: 'Preparing' } }
        }
      }))
      toast.push({ id: toastId, scope: GLOBAL_SCOPE, title: `Installing ${label}`, description: 'Preparing', glyph: { type: 'busy' } })
      let last = { at: clock(), bytes: 0 }
      try {
        // Ollama has to be running before it can pull; the app manages it on macOS.
        if (runtime === 'ollama') {
          patch(key, { progress: { phase: 'runtime', message: 'Starting Ollama' } })
          const status = await window.api.startLocalRuntime('ollama').catch(() => null)
          if (status && status.state !== 'ready' && status.state !== 'starting') {
            throw new Error(status.message || 'Ollama is not installed. Get it from ollama.com, then try again.')
          }
        }
        let failure = ''
        await deployModel(runtime, ref, (event) => {
          if (event.phase === 'error') failure = event.message
          let rate = get().jobs[key]?.rate ?? 0
          if (event.completed !== undefined) {
            const now = clock()
            const dt = (now - last.at) / 1000
            if (dt > 0.5) {
              const instant = Math.max(0, (event.completed - last.bytes) / dt)
              rate = rate ? rate * 0.7 + instant * 0.3 : instant
              last = { at: now, bytes: event.completed }
            }
          }
          patch(key, { progress: event, rate, running: event.phase !== 'ready' && event.phase !== 'error' })
          const ratio = event.total ? (event.completed ?? 0) / event.total : undefined
          toast.update(toastId, {
            description: ratio !== undefined
              ? `${Math.round(ratio * 100)}% · ${fmtBytes(event.completed ?? 0)} of ${fmtBytes(event.total ?? 0)}`
              : event.message,
            glyph: ratio !== undefined ? { type: 'progress', value: ratio } : { type: 'busy' }
          })
        }, controller.signal)
        if (failure) throw new Error(failure)
        patch(key, { running: false, progress: { phase: 'ready', message: 'Ready' } })
        toast.update(toastId, {
          title: `${label} is ready`, description: 'Loaded and selected in the model picker',
          glyph: { type: 'progress', value: 1, tone: 'green' }, ttl: 6000
        })
        window.dispatchEvent(new Event('providers:updated'))
        return true
      } catch (err) {
        const aborted = controller.signal.aborted
        const reason = aborted ? 'Cancelled' : err instanceof Error ? err.message : friendlyErrorMessage(err, 'Install failed')
        patch(key, { running: false, progress: { phase: 'error', message: reason } })
        toast.update(toastId, {
          title: aborted ? `${label} cancelled` : `Couldn't install ${label}`,
          description: reason, glyph: { type: 'cells', cols: 1, cells: [aborted ? 'amber' : 'red'] }, ttl: 7000
        })
        return false
      } finally {
        aborts.delete(key)
        window.dispatchEvent(new Event('models:changed'))
      }
    }
  }
})
