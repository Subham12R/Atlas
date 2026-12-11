import { useCallback, useEffect, useState } from 'react'
import { FolderOpen, FolderPlus, Loader2, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { SettingsSection } from '../settings/SettingsLayout'
import {
  friendlyErrorMessage,
  getModelDiscovery,
  importDiscoveredModel,
  saveModelFolders,
  type DiscoveredModel,
  type DiscoveryFolder
} from '@/lib/api'

const home = (path: string): string => path.replace(/^\/Users\/[^/]+|^C:\\Users\\[^\\]+/i, '~')

/** "Model folders": the default places Atlas scans, folders the user adds, and GGUF files found. */
export default function ModelFolders({ onImported }: { onImported?: () => void }): React.JSX.Element {
  const [defaults, setDefaults] = useState<DiscoveryFolder[]>([])
  const [custom, setCustom] = useState<string[]>([])
  const [found, setFound] = useState<DiscoveredModel[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [importing, setImporting] = useState<{ path: string; message: string } | null>(null)

  const load = useCallback((): void => {
    getModelDiscovery()
      .then((d) => { setDefaults(d.default); setCustom(d.custom); setFound(d.found); setError(null) })
      .catch((e) => setError(friendlyErrorMessage(e, 'Could not read your model folders.')))
      .finally(() => setLoading(false))
  }, [])
  useEffect(load, [load])

  const save = async (dirs: string[]): Promise<void> => {
    try {
      await saveModelFolders(dirs)
      setLoading(true)
      load()
    } catch (e) {
      setError(friendlyErrorMessage(e, 'Could not save that folder.'))
    }
  }

  const add = async (): Promise<void> => {
    const folder = await window.api.chooseFolder('Choose a folder with GGUF models')
    if (folder && !custom.includes(folder)) await save([...custom, folder])
  }

  const importModel = async (model: DiscoveredModel): Promise<void> => {
    setImporting({ path: model.path, message: 'Starting…' })
    setError(null)
    try {
      let failed: string | null = null
      await importDiscoveredModel(model.path, (event) => {
        if (event.phase === 'error') failed = event.message
        else setImporting({ path: model.path, message: event.message })
      })
      if (failed) throw new Error(failed)
      onImported?.()
      load()
    } catch (e) {
      setError(friendlyErrorMessage(e, `Could not add ${model.name}.`))
    } finally {
      setImporting(null)
    }
  }

  return (
    <SettingsSection title="Model folders"
      description="Atlas looks for GGUF models in these folders. Add your own to use models you downloaded elsewhere."
      action={
        <button type="button" onClick={() => void add()}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-black/[0.08] px-2.5 py-1 text-xs font-medium hover:bg-black/[0.04] dark:border-white/[0.1] dark:hover:bg-white/[0.06]">
          <FolderPlus className="h-3.5 w-3.5" /> Add folder
        </button>
      }>
      <div className="space-y-1.5">
        {defaults.map((folder) => (
          <div key={folder.path} className="flex items-center gap-2.5 rounded-xl bg-[#F4F4F5]/70 px-3 py-2 dark:bg-muted/50">
            <FolderOpen className={cn('h-4 w-4 shrink-0', folder.exists ? 'text-muted-foreground' : 'text-muted-foreground/40')} />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium">{folder.label}</p>
              <p className="truncate font-mono text-[11px] text-muted-foreground" title={folder.path}>{home(folder.path)}</p>
            </div>
            <span className="shrink-0 rounded-md bg-background px-1.5 py-px text-[10.5px] text-muted-foreground">
              {folder.exists ? 'Default' : 'Not created yet'}
            </span>
          </div>
        ))}
        {custom.map((path) => (
          <div key={path} className="flex items-center gap-2.5 rounded-xl border border-dashed border-black/[0.1] px-3 py-2 dark:border-white/[0.1]">
            <FolderOpen className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
            <p className="min-w-0 flex-1 truncate font-mono text-[11px]" title={path}>{home(path)}</p>
            <button type="button" aria-label={`Stop scanning ${path}`} onClick={() => void save(custom.filter((p) => p !== path))}
              className="cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      <div className="mt-4">
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">
          {loading ? 'Scanning…' : found.length ? `Found ${found.length} GGUF model${found.length === 1 ? '' : 's'}` : 'No GGUF models found in these folders.'}
        </p>
        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.06]">
          {found.map((model) => {
            const busy = importing?.path === model.path
            return (
              <div key={model.path} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium" title={model.path}>{model.name}</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {model.size_gb} GB{model.quant ? ` · ${model.quant}` : ''} · {home(model.folder)}
                  </p>
                  {busy && <p className="truncate text-[11px] text-sky-700 dark:text-sky-300">{importing?.message}</p>}
                </div>
                {model.imported ? (
                  <span className="shrink-0 text-[11px] text-emerald-700 dark:text-emerald-400">In Ollama</span>
                ) : (
                  <button type="button" disabled={!!importing} onClick={() => void importModel(model)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[#18181B] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-40 dark:bg-foreground dark:text-card">
                    {busy && <Loader2 className="h-3 w-3 animate-spin" />}Use with Ollama
                  </button>
                )}
              </div>
            )
          })}
        </div>
        {error && <p className="mt-1.5 text-xs text-red-600 dark:text-red-400">{error}</p>}
      </div>
    </SettingsSection>
  )
}
