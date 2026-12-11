import { useCallback, useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  ArrowDownToLine, Check, Cpu, ExternalLink, HardDrive, Heart, Link2, Loader2, MemoryStick,
  Play, RefreshCw, Search, SlidersHorizontal, Sparkles, Square, Trash2, Wrench, X, Zap
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { BrandLogo, EmptyState, type BrandSlug } from '@/components/ui/rune-icon'
import {
  friendlyErrorMessage, getInstalledModels, getLatestModels, getModelCatalog, removeModel,
  resolveHubModel, stopModel,
  type CatalogModel, type HubModel, type InstalledModel, type ModelCatalog, type ModelFit,
  type ResolvedModel, type RunningModel, type SystemSpecs
} from '@/lib/api'
import { etaOf, fmtBytes, keyOf, useDownloads, type DownloadJob } from '@/lib/downloads'
import ModelCustomizer from './ModelCustomizer'
import ModelFolders from './ModelFolders'
import { SettingsSection } from '../settings/SettingsLayout'

const FIT: Record<ModelFit, { label: string; className: string; hint: string }> = {
  great: { label: 'Runs great', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300', hint: 'Fits comfortably, with room for a long context.' },
  ok: { label: 'Runs', className: 'bg-sky-500/10 text-sky-700 dark:text-sky-300', hint: 'Fits in memory; keep other heavy apps closed.' },
  tight: { label: 'Tight fit', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300', hint: 'May swap to disk and run slowly.' },
  too_big: { label: 'Too large', className: 'bg-red-500/10 text-red-700 dark:text-red-300', hint: 'Needs more memory than this machine has.' },
  unknown: { label: 'Size unknown', className: 'bg-[#E4E4E7] text-[#71717A] dark:bg-muted dark:text-muted-foreground', hint: 'Open it to see exact sizes.' }
}

function FitBadge({ fit }: { fit?: ModelFit }): React.JSX.Element | null {
  if (!fit) return null
  const look = FIT[fit]
  return <span title={look.hint} className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium', look.className)}>{look.label}</span>
}

function brandForModel(ref: string, runtime?: 'ollama' | 'mlx'): BrandSlug {
  const lower = ref.toLowerCase()
  if (lower.includes('qwen')) return 'qwen'
  if (lower.includes('llama') || lower.includes('meta')) return 'meta'
  if (lower.includes('gemma') || lower.includes('google')) return 'google'
  if (lower.includes('deepseek')) return 'deepseek'
  if (lower.includes('mistral') || lower.includes('mixtral') || lower.includes('devstral')) return 'mistral-ai'
  return runtime === 'mlx' ? 'hugging-face' : 'ollama'
}

function ModelBrandTile({ refName, runtime, size = 34 }: {
  refName: string
  runtime?: 'ollama' | 'mlx'
  size?: number
}): React.JSX.Element {
  return (
    <span
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] dark:border-[#27272A] dark:bg-muted"
    >
      <BrandLogo slug={brandForModel(refName, runtime)} size={Math.round(size * 0.52)} />
    </span>
  )
}

const compact = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n)

const primaryButton =
  'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[#27272A] px-2.5 text-[11px] font-medium text-white hover:bg-[#18181B] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-foreground dark:text-card dark:hover:bg-white'
const ghostButton =
  'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#18181B] disabled:opacity-50 dark:text-muted-foreground dark:hover:bg-muted dark:hover:text-foreground'

/* ---------------------------------------------------------------- this machine */

function SpecsCard({ specs, runningCount, installedCount }: {
  specs: SystemSpecs
  runningCount: number
  installedCount: number
}): React.JSX.Element {
  const cores = specs.performance_cores && specs.efficiency_cores
    ? `${specs.performance_cores}P + ${specs.efficiency_cores}E cores` : `${specs.cpu_cores} cores`
  const share = Math.min(1, specs.model_budget_gb / specs.memory_gb)
  const sweetSpot = Math.round(specs.model_budget_gb / 1.2 * 0.6)
  const maxRun = Math.round(specs.model_budget_gb / 1.2)
  const items = [
    { icon: Cpu, label: 'Chip', value: specs.cpu, sub: cores },
    { icon: MemoryStick, label: specs.unified_memory ? 'Unified memory' : 'Memory', value: `${specs.memory_gb} GB`, sub: specs.gpu ?? 'No dedicated GPU' },
    { icon: Zap, label: 'Model budget', value: `${specs.model_budget_gb} GB`, sub: specs.unified_memory ? 'GPU can address this' : specs.vram_gb ? 'VRAM' : 'CPU inference' },
    { icon: HardDrive, label: 'Free disk', value: specs.disk_free_gb != null ? `${specs.disk_free_gb} GB` : '—', sub: 'For weights' }
  ]
  return (
    <div className="rounded-2xl border border-[#E4E4E7] bg-white p-4 dark:border-[#27272A] dark:bg-card">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {specs.mlx_supported && (
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#F4F4F5] dark:bg-muted">
              <BrandLogo slug="apple" size={14} />
            </span>
          )}
          <div>
            <p className="text-xs font-semibold text-[#18181B] dark:text-foreground">
              {specs.mlx_supported ? 'Apple Silicon · MLX & Ollama ready' : 'Local inference hardware'}
            </p>
            <p className="text-[11px] text-[#71717A] dark:text-muted-foreground">
              Recommendations below are sized automatically for your memory.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="rounded-full bg-[#F4F4F5] px-2.5 py-0.5 text-[10.5px] font-medium text-[#52525B] dark:bg-muted dark:text-muted-foreground">
            {installedCount} installed
          </span>
          <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium',
            runningCount > 0 ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-[#F4F4F5] text-[#71717A] dark:bg-muted dark:text-muted-foreground')}>
            {runningCount > 0 && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
            {runningCount} loaded
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {items.map((item) => (
          <div key={item.label} className="min-w-0 rounded-xl bg-[#F4F4F5]/70 px-3 py-2.5 dark:bg-muted/50">
            <p className="flex items-center gap-1.5 text-[10.5px] text-[#71717A] dark:text-muted-foreground">
              <item.icon size={11} /> {item.label}
            </p>
            <p className="mt-1 truncate text-[13px] font-semibold tabular-nums text-[#18181B] dark:text-foreground">{item.value}</p>
            <p className="truncate text-[10.5px] text-[#71717A] dark:text-muted-foreground">{item.sub}</p>
          </div>
        ))}
      </div>

      <div className="mt-3.5">
        <div className="relative h-2 overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-muted">
          <motion.div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-500"
            initial={{ width: 0 }} animate={{ width: `${share * 100}%` }} transition={spring.smooth} />
        </div>
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#71717A] dark:text-muted-foreground">
          <span>
            Sweet spot: up to <strong className="font-medium text-[#27272A] dark:text-foreground">{sweetSpot} GB</strong> · max ~{maxRun} GB
          </span>
          <span className="tabular-nums">{Math.round(share * 100)}% of {specs.memory_gb} GB usable</span>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ downloads */

function DownloadRow({ job }: { job: DownloadJob }): React.JSX.Element {
  const { cancel, clear } = useDownloads()
  const ratio = job.progress.total ? (job.progress.completed ?? 0) / job.progress.total : null
  const pct = ratio !== null ? Math.min(100, Math.round(ratio * 100)) : null
  const failed = job.progress.phase === 'error'
  const eta = etaOf(job)
  return (
    <motion.div layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }}
      transition={spring.smooth} className="rounded-2xl border border-[#E4E4E7] bg-white p-3.5 dark:border-[#27272A] dark:bg-card">
      <div className="flex items-center gap-2.5">
        <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-xl',
          failed ? 'bg-red-500/10 text-red-600' : job.running ? 'bg-sky-500/10 text-sky-600' : 'bg-emerald-500/10 text-emerald-600')}>
          {failed ? <X size={15} /> : job.running ? <ArrowDownToLine size={15} /> : <Check size={15} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-xs font-semibold text-[#27272A] dark:text-foreground">{job.label}</p>
            {pct !== null && job.running && (
              <span className="rounded-full bg-sky-500/10 px-1.5 py-px font-mono text-[10px] font-medium tabular-nums text-sky-700 dark:text-sky-300">
                {pct}%
              </span>
            )}
          </div>
          <p className={cn('truncate text-[11px]', failed ? 'text-red-600 dark:text-red-400' : 'text-[#71717A] dark:text-muted-foreground')}>
            {ratio !== null && job.running
              ? `${fmtBytes(job.progress.completed ?? 0)} of ${fmtBytes(job.progress.total ?? 0)}${job.rate > 0 ? ` · ${fmtBytes(job.rate)}/s` : ''}${eta ? ` · ${eta}` : ''}`
              : job.progress.message}
          </p>
        </div>
        {job.running ? (
          <button type="button" className={ghostButton} onClick={() => cancel(job.key)} aria-label={`Cancel ${job.label}`}><X size={12} /> Cancel</button>
        ) : (
          <button type="button" className={ghostButton} onClick={() => clear(job.key)} aria-label={`Dismiss ${job.label}`}><X size={12} /></button>
        )}
      </div>
      {job.running && (
        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-muted" role="progressbar"
          aria-label={`${job.label} download`} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={pct ?? undefined}>
          {ratio !== null ? (
            <motion.div className="h-full rounded-full bg-[#27272A] dark:bg-foreground" initial={false}
              animate={{ width: `${Math.max(2, ratio * 100)}%` }} transition={spring.smooth} />
          ) : (
            <div className="h-full w-1/3 animate-[skeleton-shimmer_1.2s_ease-in-out_infinite] rounded-full bg-[#27272A]/60 dark:bg-foreground/60" />
          )}
        </div>
      )}
    </motion.div>
  )
}

/* ---------------------------------------------------------- hugging face paste */

const HUB_EXAMPLES = [
  'unsloth/Qwen3-4B-GGUF',
  'mlx-community/Qwen3-8B-4bit',
  'bartowski/Meta-Llama-3.1-8B-Instruct-GGUF'
]

function HubLookup({ initial, onClear }: { initial: string; onClear: () => void }): React.JSX.Element {
  const [text, setText] = useState(initial)
  const [result, setResult] = useState<ResolvedModel | null>(null)
  const [quant, setQuant] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const start = useDownloads((s) => s.start)
  const jobs = useDownloads((s) => s.jobs)

  const lookup = useCallback(async (value: string): Promise<void> => {
    if (!value.trim()) return
    setBusy(true)
    setError('')
    setResult(null)
    try {
      const resolved = await resolveHubModel(value.trim())
      setResult(resolved)
      setQuant(resolved.default_quant ?? '')
    } catch (err) {
      setError(friendlyErrorMessage(err, 'Could not look that model up.'))
    } finally {
      setBusy(false)
    }
  }, [])

  const [seen, setSeen] = useState(initial)
  if (initial !== seen) {
    setSeen(initial)
    setText(initial)
    if (initial) void lookup(initial)
  }

  const chosen = result?.quants?.find((q) => q.quant === quant)
  const pullRef = result ? (result.runtime === 'ollama' ? chosen?.pull ?? '' : result.ref) : ''
  const job = pullRef ? jobs[keyOf(result!.runtime, pullRef)] : undefined

  return (
    <div className="space-y-3 rounded-2xl border border-[#E4E4E7] bg-white p-4 dark:border-[#27272A] dark:bg-card">
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#F4F4F5] dark:bg-muted">
          <BrandLogo slug="hugging-face" size={16} />
        </span>
        <div>
          <p className="text-xs font-semibold text-[#18181B] dark:text-foreground">Resolve any Hugging Face repo</p>
          <p className="text-[11px] text-[#71717A] dark:text-muted-foreground">
            Paste a URL or <code className="rounded bg-[#F4F4F5] px-1 py-px text-[10px] dark:bg-muted">org/model</code> to inspect quantizations and memory fit.
          </p>
        </div>
      </div>

      <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void lookup(text) }}>
        <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-[#E4E4E7] bg-[#F4F4F5]/70 px-3 dark:border-[#27272A] dark:bg-muted/70">
          <Link2 size={14} className="shrink-0 text-[#A1A1AA]" />
          <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Hugging Face model"
            placeholder="Paste a Hugging Face link or org/model, e.g. unsloth/Qwen3-4B-GGUF"
            className="min-w-0 flex-1 bg-transparent text-xs text-[#27272A] outline-none placeholder:text-[#A1A1AA] dark:text-foreground" />
          {text && <button type="button" aria-label="Clear" onClick={() => { setText(''); setResult(null); setError(''); onClear() }} className="text-[#A1A1AA] hover:text-[#27272A]"><X size={12} /></button>}
        </div>
        <button type="submit" className={cn(primaryButton, 'h-9 px-3.5')} disabled={busy || !text.trim()}>
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />} Look up
        </button>
      </form>

      {!result && !busy && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10.5px] text-[#A1A1AA]">Try:</span>
          {HUB_EXAMPLES.map((ex) => (
            <button key={ex} type="button" onClick={() => { setText(ex); void lookup(ex) }}
              className="rounded-md bg-[#F4F4F5] px-2 py-0.5 font-mono text-[10px] text-[#52525B] hover:bg-[#E4E4E7] dark:bg-muted dark:text-muted-foreground">
              {ex}
            </button>
          ))}
        </div>
      )}

      {error && <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">{error}</p>}
      <AnimatePresence>
        {result && (
          <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={spring.smooth}
            className="rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-3.5 dark:border-[#27272A] dark:bg-muted/40">
            <div className="flex items-start gap-2.5">
              <ModelBrandTile refName={result.ref} runtime={result.runtime} size={36} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-[#27272A] dark:text-foreground">{result.ref}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[#71717A] dark:text-muted-foreground">
                  <span className="font-mono uppercase">{result.kind}</span>
                  <span>via {result.runtime === 'ollama' ? 'Ollama' : 'MLX-LM'}</span>
                  <span className="inline-flex items-center gap-0.5"><ArrowDownToLine size={10} /> {compact(result.downloads)}</span>
                  <span className="inline-flex items-center gap-0.5"><Heart size={10} /> {compact(result.likes)}</span>
                  {result.license && <span>{result.license}</span>}
                </p>
              </div>
              <button type="button" className={ghostButton} onClick={() => window.open(`https://huggingface.co/${result.ref}`, '_blank', 'noopener')}>
                <ExternalLink size={12} /> Hub
              </button>
            </div>
            {result.quants && (
              <div className="mt-3">
                <p className="mb-1.5 text-[11px] font-medium text-[#71717A] dark:text-muted-foreground">Quantization</p>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Quantization">
                  {result.quants.map((q) => (
                    <button key={q.quant} type="button" role="radio" aria-checked={q.quant === quant} onClick={() => setQuant(q.quant)}
                      className={cn('flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition-colors',
                        q.quant === quant ? 'border-[#27272A] bg-[#27272A] text-white dark:border-[#FAFAFA] dark:bg-foreground dark:text-card'
                          : 'border-[#E4E4E7] bg-white text-[#27272A] hover:bg-[#F4F4F5] dark:border-[#27272A] dark:bg-card dark:text-foreground dark:hover:bg-muted')}>
                      <span className="font-mono font-medium">{q.quant}</span>
                      <span className="opacity-70">{q.size_gb} GB</span>
                      <span className={cn('h-1.5 w-1.5 rounded-full', { great: 'bg-emerald-500', ok: 'bg-sky-500', tight: 'bg-amber-500', too_big: 'bg-red-500', unknown: 'bg-zinc-400' }[q.fit])} />
                    </button>
                  ))}
                </div>
              </div>
            )}
            {result.note && <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">{result.note}</p>}
            <div className="mt-3 flex items-center gap-2 pt-3">
              <FitBadge fit={chosen?.fit ?? result.fit} />
              <span className="text-[11px] text-[#71717A] dark:text-muted-foreground">
                {chosen ? `${chosen.size_gb} GB download` : result.size_gb ? `${result.size_gb} GB download` : ''}
              </span>
              <span className="flex-1" />
              <button type="button" className={primaryButton} disabled={!pullRef || !!job?.running}
                onClick={() => void start(result.runtime, pullRef, result.runtime === 'ollama' ? `${result.ref.split('/')[1]} ${quant}` : result.ref.split('/')[1])}>
                {job?.running ? <><Loader2 size={12} className="animate-spin" /> Downloading</> : <><Play size={12} /> Download &amp; launch</>}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/* ---------------------------------------------------------------------- page */

type DiscoverTab = 'recommended' | 'trending' | 'hub'
type CatalogFilter = 'all' | 'great' | 'tools' | 'mlx' | 'ollama'

export default function ModelsPage(): React.JSX.Element {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [installed, setInstalled] = useState<InstalledModel[]>([])
  const [running, setRunning] = useState<RunningModel[]>([])
  const [discoverTab, setDiscoverTab] = useState<DiscoverTab>('recommended')
  const [catalogQuery, setCatalogQuery] = useState('')
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('all')
  const [installedQuery, setInstalledQuery] = useState('')
  const [latestKind, setLatestKind] = useState<'gguf' | 'mlx'>('gguf')
  const [latest, setLatest] = useState<HubModel[] | null>(null)
  const [latestError, setLatestError] = useState('')
  const [error, setError] = useState('')
  const [lookupRef, setLookupRef] = useState('')
  const [customizing, setCustomizing] = useState<{ ref: string; runtime: 'ollama' | 'mlx' } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [busyRef, setBusyRef] = useState<string | null>(null)
  const jobs = useDownloads((s) => s.jobs)
  const start = useDownloads((s) => s.start)

  const refresh = useCallback((): void => {
    getModelCatalog().then(setCatalog).catch((err) => setError(friendlyErrorMessage(err, 'Could not load models.')))
    getInstalledModels().then((r) => { setInstalled(r.models); setRunning(r.running) }).catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    const timer = window.setInterval(() => getInstalledModels().then((r) => setRunning(r.running)).catch(() => undefined), 5000)
    window.addEventListener('models:changed', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('models:changed', refresh)
    }
  }, [refresh])

  useEffect(() => {
    let live = true
    getLatestModels(latestKind)
      .then((r) => { if (live) { setLatest(r.models); setLatestError('') } })
      .catch((err) => { if (live) setLatestError(friendlyErrorMessage(err, 'Could not reach Hugging Face.')) })
    return () => { live = false }
  }, [latestKind])

  const jobList = useMemo(() => Object.values(jobs).sort((a, b) => b.startedAt - a.startedAt), [jobs])
  const specs = catalog?.specs
  const runningRefs = new Set(running.map((r) => r.ref))

  const filteredInstalled = useMemo(() => {
    const q = installedQuery.trim().toLowerCase()
    return installed.filter((m) => !q || m.ref.toLowerCase().includes(q))
  }, [installed, installedQuery])

  const filteredCatalog = useMemo(() => {
    if (!catalog) return []
    const q = catalogQuery.trim().toLowerCase()
    return catalog.models.filter((m) => {
      if (!m.available) return false
      if (catalogFilter === 'great' && m.fit !== 'great') return false
      if (catalogFilter === 'tools' && !m.tools) return false
      if (catalogFilter === 'mlx' && m.runtime !== 'mlx') return false
      if (catalogFilter === 'ollama' && m.runtime !== 'ollama') return false
      if (q && !`${m.name} ${m.about} ${m.ref}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [catalog, catalogFilter, catalogQuery])

  const act = async (ref: string, work: () => Promise<unknown>): Promise<void> => {
    setBusyRef(ref)
    try {
      await work()
    } catch (err) {
      setError(friendlyErrorMessage(err, 'That did not work.'))
    } finally {
      setBusyRef(null)
      refresh()
    }
  }

  const catalogCard = (model: CatalogModel): React.JSX.Element => {
    const job = jobs[keyOf(model.runtime, model.ref)]
    return (
      <div key={model.id}
        className="flex flex-col justify-between rounded-2xl border border-[#E4E4E7] bg-white p-4 transition-colors hover:border-[#D4D4D8] dark:border-[#27272A] dark:bg-card dark:hover:border-[#3F3F46]">
        <div>
          <div className="flex items-start gap-2.5">
            <ModelBrandTile refName={model.ref} runtime={model.runtime} size={36} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <p className="truncate text-[13px] font-semibold text-[#18181B] dark:text-foreground">{model.name}</p>
                <FitBadge fit={model.fit} />
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {model.recommended && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-500/10 px-1.5 py-px text-[10px] font-medium text-violet-700 dark:text-violet-300">
                    <Sparkles size={9} /> Recommended
                  </span>
                )}
                {model.tools && (
                  <span title="Supports tool calling" className="inline-flex items-center gap-0.5 rounded-full bg-sky-500/10 px-1.5 py-px text-[10px] font-medium text-sky-700 dark:text-sky-300">
                    <Wrench size={9} /> Tools
                  </span>
                )}
              </div>
            </div>
          </div>
          <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-[#71717A] dark:text-muted-foreground">
            {model.about}
          </p>
        </div>
        <div className="mt-3.5 flex items-center justify-between gap-2 pt-3">
          <span className="font-mono text-[10.5px] text-[#A1A1AA]">
            {model.runtime === 'mlx' ? 'MLX' : 'Ollama'} · {model.size_gb} GB
          </span>
          <button type="button" className={primaryButton} disabled={!model.available || !!job?.running}
            onClick={() => void start(model.runtime, model.ref, model.name)}>
            {job?.running ? <Loader2 size={12} className="animate-spin" /> : model.installed ? <Play size={12} /> : <ArrowDownToLine size={12} />}
            {model.installed ? 'Launch' : 'Get'}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-9">
      {error && <p role="alert" className="rounded-xl bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">{error}</p>}

      <SettingsSection title="This machine" description="Atlas sizes model recommendations to your memory and chip.">
        {specs ? <SpecsCard specs={specs} runningCount={running.length} installedCount={installed.length} /> : <p className="text-xs text-[#A1A1AA]">Reading system specs…</p>}
      </SettingsSection>

      <AnimatePresence>
        {jobList.length > 0 && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <SettingsSection title="Downloads">
              <div className="space-y-2 pt-1">
                <AnimatePresence initial={false}>{jobList.map((job) => <DownloadRow key={job.key} job={job} />)}</AnimatePresence>
              </div>
            </SettingsSection>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Running + Installed */}
      <SettingsSection title="My models" description="Manage loaded models in memory and downloaded weights on disk."
        action={
          <div className="flex items-center gap-2">
            {installed.length > 4 && (
              <div className="flex h-7 items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-2 dark:bg-muted">
                <Search size={12} className="text-[#A1A1AA]" />
                <input value={installedQuery} onChange={(e) => setInstalledQuery(e.target.value)}
                  placeholder="Filter installed…" aria-label="Filter installed models"
                  className="w-28 bg-transparent text-[11px] outline-none placeholder:text-[#A1A1AA]" />
              </div>
            )}
            <button type="button" className={ghostButton} onClick={refresh}><RefreshCw size={12} /> Refresh</button>
          </div>
        }>
        <div className="space-y-3 pt-1">
          {running.length > 0 && (
            <div className="space-y-2">
              <p className="text-[11px] font-medium text-[#71717A] dark:text-muted-foreground">Running now</p>
              {running.map((model) => (
                <div key={`run:${model.runtime}:${model.ref}`}
                  className="flex items-center gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.04] p-3 dark:border-emerald-500/20">
                  <ModelBrandTile refName={model.ref} runtime={model.runtime} />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate text-xs font-semibold text-[#18181B] dark:text-foreground">
                      <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
                      {model.ref.split('/').pop()}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#71717A] dark:text-muted-foreground">
                      {model.runtime === 'mlx' ? `MLX server · port ${model.port}`
                        : `${model.vram_gb ?? 0} GB on GPU${model.context ? ` · ${model.context.toLocaleString()} ctx` : ''}`}
                    </p>
                  </div>
                  <button type="button" className={ghostButton} disabled={busyRef === model.ref}
                    onClick={() => void act(model.ref, () => stopModel(model.runtime, model.ref))}>
                    {busyRef === model.ref ? <Loader2 size={12} className="animate-spin" /> : <Square size={11} />} Stop
                  </button>
                </div>
              ))}
            </div>
          )}

          {installed.length === 0 ? (
            <EmptyState icon="glassServer" title="No local models yet"
              description="Download a recommended model below or look up any GGUF or MLX repo from Hugging Face." />
          ) : filteredInstalled.length === 0 ? (
            <p className="py-4 text-center text-xs text-[#A1A1AA]">No installed models match “{installedQuery}”.</p>
          ) : (
            <div className="space-y-2">
              {running.length > 0 && (
                <p className="text-[11px] font-medium text-[#71717A] dark:text-muted-foreground">On this Mac</p>
              )}
              {filteredInstalled.map((model) => (
                <div key={`${model.runtime}:${model.ref}`}
                  className="flex items-center gap-3 rounded-2xl border border-[#E4E4E7] bg-white p-3 transition-colors hover:border-[#D4D4D8] dark:border-[#27272A] dark:bg-card dark:hover:border-[#3F3F46]">
                  <ModelBrandTile refName={model.ref} runtime={model.runtime} />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate text-[13px] font-medium text-[#18181B] dark:text-foreground">
                      <span className="truncate">{model.ref.replace(/^hf\.co\//, '')}</span>
                      {runningRefs.has(model.ref) && (
                        <span className="shrink-0 rounded-full bg-emerald-500/10 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:text-emerald-300">Loaded</span>
                      )}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#71717A] dark:text-muted-foreground">
                      {[model.runtime === 'mlx' ? 'MLX' : 'Ollama', `${model.size_gb} GB`, model.params, model.quant].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {confirmDelete === model.ref ? (
                      <>
                        <button type="button" className={cn(ghostButton, 'text-red-600 dark:text-red-400')}
                          onClick={() => { setConfirmDelete(null); void act(model.ref, () => removeModel(model.runtime, model.ref)) }}>
                          Delete {model.size_gb} GB
                        </button>
                        <button type="button" className={ghostButton} onClick={() => setConfirmDelete(null)}>Keep</button>
                      </>
                    ) : (
                      <>
                        <button type="button" className={ghostButton} aria-label={`Customise ${model.ref}`} onClick={() => setCustomizing({ ref: model.ref, runtime: model.runtime })}>
                          <SlidersHorizontal size={12} /> Customise
                        </button>
                        <button type="button" className={ghostButton} aria-label={`Delete ${model.ref}`} onClick={() => setConfirmDelete(model.ref)}>
                          {busyRef === model.ref ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                        </button>
                        <button type="button" className={primaryButton} disabled={!!jobs[keyOf(model.runtime, model.ref)]?.running}
                          onClick={() => void start(model.runtime, model.ref, model.ref.split('/').pop())}>
                          <Play size={12} /> Launch
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </SettingsSection>

      <ModelFolders onImported={refresh} />

      {/* Discover */}
      <SettingsSection title="Discover models" description="Browse curated picks, trending releases, or paste any Hugging Face repo."
        action={
          <div className="flex rounded-lg bg-[#F4F4F5] p-0.5 dark:bg-muted" role="tablist" aria-label="Discover models">
            {([
              ['recommended', 'Recommended'],
              ['trending', 'Trending HF'],
              ['hub', 'From URL']
            ] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={discoverTab === id}
                onClick={() => setDiscoverTab(id)}
                className={cn('relative rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                  discoverTab === id ? 'text-[#18181B] dark:text-foreground' : 'text-[#71717A] dark:text-muted-foreground')}>
                {discoverTab === id && <motion.span layoutId="discover-tab" transition={spring.snappy} className="absolute inset-0 rounded-md bg-white shadow-sm dark:bg-accent" />}
                <span className="relative">{label}</span>
              </button>
            ))}
          </div>
        }>
        <div className="pt-1">
          {discoverTab === 'recommended' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex h-8 min-w-[180px] flex-1 items-center gap-2 rounded-lg border border-[#E4E4E7] bg-[#F4F4F5]/70 px-2.5 dark:border-[#27272A] dark:bg-muted/70">
                  <Search size={13} className="text-[#A1A1AA]" />
                  <input value={catalogQuery} onChange={(e) => setCatalogQuery(e.target.value)}
                    placeholder="Search recommended models…" aria-label="Search recommended models"
                    className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-[#A1A1AA]" />
                </div>
                <div className="flex flex-wrap gap-1">
                  {([
                    ['all', 'All'],
                    ['great', 'Runs great'],
                    ['tools', 'Tools'],
                    ['ollama', 'Ollama'],
                    ...(specs?.mlx_supported ? [['mlx', 'MLX'] as const] : [])
                  ] as const).map(([id, label]) => (
                    <button key={id} type="button" onClick={() => setCatalogFilter(id as CatalogFilter)}
                      className={cn('rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors',
                        catalogFilter === id
                          ? 'bg-[#27272A] text-white dark:bg-foreground dark:text-card'
                          : 'bg-[#F4F4F5] text-[#52525B] hover:bg-[#E4E4E7] dark:bg-muted dark:text-muted-foreground')}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {!catalog ? (
                <p className="flex items-center gap-1.5 py-4 text-xs text-[#A1A1AA]"><Loader2 size={12} className="animate-spin" /> Loading…</p>
              ) : filteredCatalog.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#A1A1AA]">No recommended models match this filter.</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {filteredCatalog.map(catalogCard)}
                </div>
              )}
            </div>
          )}

          {discoverTab === 'trending' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-xs text-[#71717A] dark:text-muted-foreground">
                  <BrandLogo slug="hugging-face" size={14} /> Trending text models graded for this machine
                </p>
                <div className="flex rounded-lg bg-[#F4F4F5] p-0.5 dark:bg-muted" role="tablist">
                  {(['gguf', 'mlx'] as const).map((kind) => (
                    <button key={kind} type="button" role="tab" aria-selected={latestKind === kind}
                      disabled={kind === 'mlx' && specs && !specs.mlx_supported}
                      onClick={() => { setLatest(null); setLatestKind(kind) }}
                      className={cn('relative rounded-md px-2.5 py-1 text-[11px] font-medium disabled:opacity-40',
                        latestKind === kind ? 'text-[#18181B] dark:text-foreground' : 'text-[#71717A] dark:text-muted-foreground')}>
                      {latestKind === kind && <motion.span layoutId="latest-kind" transition={spring.snappy} className="absolute inset-0 rounded-md bg-white shadow-sm dark:bg-accent" />}
                      <span className="relative">{kind === 'gguf' ? 'GGUF · Ollama' : 'MLX'}</span>
                    </button>
                  ))}
                </div>
              </div>
              {latestError ? <p className="text-xs text-red-600 dark:text-red-400">{latestError}</p>
                : !latest ? <p className="flex items-center gap-1.5 py-4 text-xs text-[#A1A1AA]"><Loader2 size={12} className="animate-spin" /> Loading…</p>
                : (
                  <div className="space-y-2">
                    {latest.slice(0, 12).map((model) => (
                      <div key={model.ref}
                        className="flex items-center gap-3 rounded-2xl border border-[#E4E4E7] bg-white p-3 transition-colors hover:border-[#D4D4D8] dark:border-[#27272A] dark:bg-card dark:hover:border-[#3F3F46]">
                        <ModelBrandTile refName={model.ref} runtime={latestKind === 'mlx' ? 'mlx' : 'ollama'} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-[#18181B] dark:text-foreground">{model.ref}</p>
                          <p className="mt-0.5 inline-flex flex-wrap items-center gap-2 text-[11px] text-[#71717A] dark:text-muted-foreground">
                            <span className="inline-flex items-center gap-0.5"><ArrowDownToLine size={10} /> {compact(model.downloads)}</span>
                            <span className="inline-flex items-center gap-0.5"><Heart size={10} /> {compact(model.likes)}</span>
                            {model.size_gb ? <span>~{model.size_gb} GB</span> : null}
                            {model.updated && <span>updated {new Date(model.updated).toLocaleDateString()}</span>}
                          </p>
                        </div>
                        <FitBadge fit={model.fit} />
                        <button type="button" className={ghostButton}
                          onClick={() => { setLookupRef(model.ref); setDiscoverTab('hub') }}>
                          Open
                        </button>
                      </div>
                    ))}
                  </div>
                )}
            </div>
          )}

          {discoverTab === 'hub' && (
            <HubLookup initial={lookupRef} onClear={() => setLookupRef('')} />
          )}
        </div>
      </SettingsSection>

      <ModelCustomizer target={customizing} onClose={() => setCustomizing(null)} />
    </div>
  )
}
