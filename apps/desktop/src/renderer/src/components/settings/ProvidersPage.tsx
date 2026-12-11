import React, { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ExternalLink, Eye, EyeOff, KeyRound, Loader2, RefreshCw, Sparkles, Wifi } from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { RichButton } from '@/components/rich-button'
import { BrandLogo, RuneIcon, type BrandSlug } from '@/components/ui/rune-icon'
import { SettingsSection } from './SettingsLayout'
import VoiceEngine from './VoiceEngine'
import type { LocalRuntimeStatus } from '../../../../shared/localRuntime'
import {
  ApiError,
  deleteProviderSettings,
  deleteSearchSettings,
  deleteVoiceSettings,
  friendlyErrorMessage,
  getLocalModels,
  getProviderSettings,
  getSearchSettings,
  getVoiceSettings,
  installFreeSearch,
  setProviderSettings,
  setSearchProvider,
  setSearchSettings,
  setVoiceSettings,
  testProviderConnection,
  type ProviderSettings,
  type ProviderSettingsMap,
  type SearchSettings
} from '@/lib/api'

type LocalRuntime = 'ollama' | 'lmstudio' | 'vllm' | 'local'

const CLOUD_PROVIDERS: {
  id: 'openai' | 'anthropic' | 'gemini' | 'openrouter'
  name: string
  brand: BrandSlug
  models: string
  hint: string
  url: string
}[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    brand: 'openai',
    models: 'GPT-6.2 Astra & Sol · GPT-5 · o4-mini',
    hint: 'platform.openai.com',
    url: 'https://platform.openai.com/api-keys'
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    brand: 'claude',
    models: 'Claude Opus 5.5 · Sonnet 5.5 · Haiku 5.5',
    hint: 'console.anthropic.com',
    url: 'https://console.anthropic.com/settings/keys'
  },
  {
    id: 'gemini',
    name: 'Gemini',
    brand: 'gemini',
    models: 'Gemini 3.1 Pro · 3.8 / 3.5 Flash · Imagen 4',
    hint: 'aistudio.google.com',
    url: 'https://aistudio.google.com/apikey'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    brand: 'openrouter',
    models: 'Claude 5.5 · GPT-6.2 · DeepSeek · Qwen',
    hint: 'openrouter.ai',
    url: 'https://openrouter.ai/keys'
  }
]

const OPENROUTER_SLUGS = [
  'anthropic/claude-sonnet-5-5',
  'openai/gpt-6.2-sol',
  'google/gemini-3.8-flash',
  'deepseek/deepseek-chat'
]

const LOCAL_RUNTIME_PRESETS: Record<LocalRuntime, { label: string; baseUrl: string; brand?: BrandSlug }> = {
  ollama: { label: 'Ollama', baseUrl: 'http://localhost:11434/v1', brand: 'ollama' },
  lmstudio: { label: 'LM Studio', baseUrl: 'http://localhost:1234/v1', brand: 'lm-studio' },
  vllm: { label: 'vLLM', baseUrl: 'http://localhost:8000/v1' },
  local: { label: 'Custom server', baseUrl: '' }
}

const CUSTOM_EXAMPLES = [
  { label: 'Together', url: 'https://api.together.xyz/v1' },
  { label: 'Groq', url: 'https://api.groq.com/openai/v1' },
  { label: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
  { label: 'Mistral', url: 'https://api.mistral.ai/v1' }
]

const inputClass =
  'h-9 min-w-0 flex-1 rounded-lg border border-[#E4E4E7] bg-[#F4F4F5]/70 px-3 text-xs text-[#18181B] outline-none transition-colors placeholder:text-[#A1A1AA] focus:border-[#A1A1AA] focus:bg-white dark:border-[#27272A] dark:bg-muted/70 dark:text-foreground dark:focus:border-[#52525B] dark:focus:bg-muted'

function StatusPill({ active, activeLabel = 'Connected', idleLabel = 'Not set' }: {
  active: boolean
  activeLabel?: string
  idleLabel?: string
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] font-medium',
        active
          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'bg-[#F4F4F5] text-[#71717A] dark:bg-muted dark:text-muted-foreground'
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', active ? 'bg-emerald-500' : 'bg-[#A1A1AA]')} />
      {active ? activeLabel : idleLabel}
    </span>
  )
}

function SecretInput({
  value,
  onChange,
  placeholder,
  ariaLabel
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  ariaLabel?: string
}): React.JSX.Element {
  const [visible, setVisible] = useState(false)
  return (
    <div className="relative flex min-w-0 flex-1 items-center">
      <input
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className={cn(inputClass, 'pr-8')}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? 'Hide API key' : 'Show API key'}
        className="absolute right-2 rounded p-1 text-[#A1A1AA] hover:text-[#27272A] dark:hover:text-foreground"
      >
        {visible ? <EyeOff size={13} /> : <Eye size={13} />}
      </button>
    </div>
  )
}

export function LocalRuntimeControl(): React.JSX.Element {
  const [runtimeStatus, setRuntimeStatus] = useState<LocalRuntimeStatus | null>(null)
  const [operation, setOperation] = useState<'start' | 'stop' | null>(null)

  useEffect(() => {
    let active = true
    window.api.getLocalRuntimeStatus('ollama').then(
      (status) => {
        if (active) setRuntimeStatus(status)
      },
      (error: unknown) => {
        if (active) {
          setRuntimeStatus({
            runtimeId: 'ollama',
            state: 'failed',
            managed: false,
            supported: false,
            message: error instanceof Error ? error.message : 'Could not check Ollama status.'
          })
        }
      }
    )
    return () => {
      active = false
    }
  }, [])

  const run = async (nextOperation: 'start' | 'stop'): Promise<void> => {
    setOperation(nextOperation)
    setRuntimeStatus((current) =>
      current
        ? {
            ...current,
            state: nextOperation === 'start' ? 'starting' : current.state,
            message: nextOperation === 'start' ? 'Starting Ollama…' : 'Stopping Ollama…'
          }
        : current
    )
    try {
      const status =
        nextOperation === 'start'
          ? await window.api.startLocalRuntime('ollama')
          : await window.api.stopLocalRuntime('ollama')
      setRuntimeStatus(status)
    } catch (error) {
      setRuntimeStatus((current) =>
        current
          ? {
              ...current,
              state: 'failed',
              managed: nextOperation === 'stop' ? current.managed : false,
              message: error instanceof Error ? error.message : 'Ollama operation failed.'
            }
          : current
      )
    } finally {
      setOperation(null)
    }
  }

  const managed = runtimeStatus?.managed === true
  const disabled =
    !runtimeStatus ||
    !runtimeStatus.supported ||
    operation !== null ||
    (runtimeStatus.state === 'ready' && !runtimeStatus.managed)
  const label = !runtimeStatus
    ? 'Checking Ollama…'
    : !runtimeStatus.supported
      ? 'Runtime management unavailable'
      : operation === 'start'
        ? 'Starting Ollama…'
        : operation === 'stop'
          ? 'Stopping Ollama…'
          : managed
            ? 'Stop Ollama'
            : runtimeStatus.state === 'ready'
              ? 'Ollama is already running'
              : 'Start Ollama'

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E4E4E7] bg-[#F4F4F5]/60 px-3 py-2.5 dark:border-[#27272A] dark:bg-muted/40">
      <div className="flex min-w-0 items-center gap-2">
        <span
          className={cn(
            'h-2 w-2 shrink-0 rounded-full',
            runtimeStatus?.state === 'ready'
              ? 'bg-emerald-500'
              : runtimeStatus?.state === 'starting'
                ? 'animate-pulse bg-amber-500'
                : 'bg-[#A1A1AA]'
          )}
        />
        <p aria-live="polite" aria-atomic="true" className="truncate text-xs text-[#52525B] dark:text-muted-foreground">
          {runtimeStatus?.message ?? 'Checking whether Ollama is available.'}
        </p>
      </div>
      <RichButton
        type="button"
        disabled={disabled}
        onClick={() => void run(managed ? 'stop' : 'start')}
        color={managed ? 'soft' : 'default'}
        size="sm"
        className="h-8 shrink-0 text-xs font-semibold"
      >
        {label}
      </RichButton>
    </div>
  )
}

/** Any hosted OpenAI-compatible API (Together, Groq, DeepSeek, Fireworks, a gateway,
 * or a model server on another machine). Shown in the model picker as a cloud model. */
export function CustomEndpointSettings({
  settings,
  onChanged
}: {
  settings: ProviderSettings | undefined
  onChanged: () => void
}): React.JSX.Element {
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | 'remove' | null>(null)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const configured = !!settings?.configured

  useEffect(() => {
    setBaseUrl(settings?.base_url || '')
    setModel(settings?.model || '')
  }, [settings?.base_url, settings?.model])

  const run = async (kind: 'save' | 'test' | 'remove', action: () => Promise<string>): Promise<void> => {
    setBusy(kind)
    setResult(null)
    try {
      setResult({ ok: true, message: await action() })
    } catch (err) {
      setResult({ ok: false, message: friendlyErrorMessage(err, 'Could not reach that endpoint.') })
    } finally {
      setBusy(null)
      onChanged()
    }
  }

  const save = (): Promise<void> =>
    run('save', async () => {
      await setProviderSettings('custom', {
        base_url: baseUrl.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {})
      })
      setApiKey('')
      return 'Saved. It now appears in the model picker.'
    })

  return (
    <div className="rounded-2xl border border-[#E4E4E7] bg-white p-4 dark:border-[#27272A] dark:bg-card">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F4F4F5] text-[#27272A] dark:bg-muted dark:text-foreground">
            <RuneIcon name="glassCloud" size={18} />
          </span>
          <div>
            <h3 className="text-[13px] font-semibold text-[#18181B] dark:text-foreground">
              Custom OpenAI-compatible endpoint
            </h3>
            <p className="text-[11px] text-[#71717A] dark:text-muted-foreground">
              Together, Groq, DeepSeek, Fireworks, Mistral, or any <code className="rounded bg-[#F4F4F5] px-1 py-px text-[10px] dark:bg-muted">/v1</code> host.
            </p>
          </div>
        </div>
        <StatusPill active={configured} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <span className="text-[10.5px] text-[#A1A1AA]">Presets:</span>
        {CUSTOM_EXAMPLES.map((ex) => (
          <button
            key={ex.label}
            type="button"
            onClick={() => setBaseUrl(ex.url)}
            className="rounded-md border border-[#E4E4E7] px-2 py-0.5 text-[10.5px] font-medium text-[#52525B] transition-colors hover:bg-[#F4F4F5] dark:border-[#27272A] dark:text-muted-foreground dark:hover:bg-muted"
          >
            {ex.label}
          </button>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <input
          aria-label="Custom endpoint base URL"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://api.together.xyz/v1"
          className={inputClass}
        />
        <input
          aria-label="Custom endpoint model"
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder="Model ID, e.g. meta-llama/Llama-3.3-70B-Instruct-Turbo"
          className={inputClass}
        />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <SecretInput
          ariaLabel="Custom endpoint API key"
          value={apiKey}
          onChange={setApiKey}
          placeholder={settings?.api_key_configured ? 'API key saved — enter a new one to replace' : 'API key'}
        />
        <RichButton
          onClick={() => void save()}
          disabled={busy !== null || !baseUrl.trim() || !model.trim()}
          className="h-9 shrink-0 px-3.5 text-xs font-semibold"
        >
          {busy === 'save' ? 'Saving...' : 'Save'}
        </RichButton>
      </div>
      {configured && (
        <div className="mt-3 flex items-center gap-2 pt-3">
          <RichButton
            color="soft"
            onClick={() =>
              void run('test', async () => {
                await testProviderConnection('custom')
                return 'Connected.'
              })
            }
            disabled={busy !== null}
            className="h-8 px-3 text-xs font-semibold"
          >
            {busy === 'test' ? 'Testing...' : 'Test connection'}
          </RichButton>
          <RichButton
            color="red"
            onClick={() =>
              void run('remove', async () => {
                await deleteProviderSettings('custom')
                setBaseUrl('')
                setModel('')
                return 'Removed.'
              })
            }
            disabled={busy !== null}
            className="h-8 px-3 text-xs font-semibold"
          >
            {busy === 'remove' ? 'Removing...' : 'Disconnect'}
          </RichButton>
        </div>
      )}
      {result && (
        <p
          role={result.ok ? 'status' : 'alert'}
          className={cn(
            'mt-2 text-[11px] font-medium',
            result.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#E0533C] dark:text-[#F87171]'
          )}
        >
          {result.message}
        </p>
      )}
    </div>
  )
}

/** Keyless web search: one click installs free-search-mcp headless on the backend,
 * test-searches, and selects it; or switches between it and a saved Tavily key. */
export function FreeSearchControl({
  tavilyConfigured
}: {
  tavilyConfigured: boolean
}): React.JSX.Element {
  const [settings, setSettings] = useState<SearchSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const refresh = (): void => {
    getSearchSettings().then(setSettings).catch(() => {})
  }
  useEffect(refresh, [])

  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(friendlyErrorMessage(err, 'Free web search setup failed.'))
    } finally {
      setBusy(false)
      refresh()
    }
  }

  const connected = settings?.provider === 'free-search-mcp'
  return (
    <>
      <div className="flex w-full items-center gap-3 rounded-xl border border-[#E4E4E7] bg-[#F4F4F5]/60 px-3 py-2.5 dark:border-[#27272A] dark:bg-muted/40">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-[#27272A] shadow-xs dark:bg-card dark:text-foreground">
          <RuneIcon name="glassEarth" size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-[#27272A] dark:text-foreground">
            Free web search
            {connected && (
              <span className="ml-2 text-[11px] font-normal text-emerald-600 dark:text-emerald-400">
                Connected
              </span>
            )}
          </p>
          <p aria-live="polite" className="text-[11px] text-[#71717A] dark:text-muted-foreground">
            {busy
              ? 'Setting up in the background. This can take up to a minute…'
              : 'No API key needed. Queries still go to public search engines.'}
          </p>
        </div>
        {connected ? (
          tavilyConfigured && (
            <RichButton
              onClick={() => void run(() => setSearchProvider('tavily'))}
              disabled={busy}
              className="h-8 shrink-0 px-3 text-xs font-semibold"
            >
              Use Tavily
            </RichButton>
          )
        ) : (
          <RichButton
            onClick={() =>
              void run(() =>
                settings?.free_search?.installed
                  ? setSearchProvider('free-search-mcp')
                  : installFreeSearch()
              )
            }
            disabled={busy || !settings}
            aria-busy={busy}
            className="h-8 shrink-0 px-3 text-xs font-semibold"
          >
            {busy ? 'Setting up…' : settings?.free_search?.installed ? 'Use free search' : 'Set up free search'}
          </RichButton>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-[#E0533C] dark:text-[#F87171]">{error}</p>}
    </>
  )
}

export default function ProvidersPage(): React.JSX.Element {
  const [providerSettings, setProviderSettingsState] = useState<ProviderSettingsMap>({})
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({})
  const [editingKey, setEditingKey] = useState<Record<string, boolean>>({})
  const [savingProvider, setSavingProvider] = useState<string | null>(null)
  const [savedProvider, setSavedProvider] = useState<string | null>(null)
  const [providerTests, setProviderTests] = useState<Record<string, { ok: boolean; message: string } | null>>({})
  const [testingProvider, setTestingProvider] = useState<string | null>(null)

  const [localRuntime, setLocalRuntime] = useState<LocalRuntime>('ollama')
  const [localBaseUrl, setLocalBaseUrl] = useState('')
  const [localModel, setLocalModel] = useState('')
  const [localApiKey, setLocalApiKey] = useState('')
  const [localModels, setLocalModels] = useState<string[]>([])
  const [testingLocal, setTestingLocal] = useState(false)
  const [localTestResult, setLocalTestResult] = useState<{ ok: boolean; message: string } | null>(null)

  const [openrouterModel, setOpenrouterModel] = useState('')
  const [savedOpenrouterModel, setSavedOpenrouterModel] = useState(false)

  const [searchConfigured, setSearchConfigured] = useState(false)
  const [searchInfo, setSearchInfo] = useState<SearchSettings | null>(null)
  const [searchKeyInput, setSearchKeyInput] = useState('')
  const [savingSearch, setSavingSearch] = useState(false)
  const [savedSearch, setSavedSearch] = useState(false)

  const [voiceConfigured, setVoiceConfigured] = useState(false)
  const [voiceEngineLabel, setVoiceEngineLabel] = useState('—')
  const [voiceKeyInput, setVoiceKeyInput] = useState('')
  const [savingVoice, setSavingVoice] = useState(false)
  const [savedVoice, setSavedVoice] = useState(false)

  const refreshLocalModels = (): void => {
    getLocalModels()
      .then((result) => setLocalModels(result.models))
      .catch(() => setLocalModels([]))
  }

  const refreshProviderSettings = (): void => {
    getProviderSettings()
      .then((s) => {
        setProviderSettingsState(s)
        if (s.local) {
          setLocalRuntime(s.local.runtime || 'ollama')
          setLocalBaseUrl(s.local.base_url || '')
          setLocalModel(s.local.model || '')
        }
        if (s.openrouter) {
          setOpenrouterModel(s.openrouter.model || '')
        }
        refreshLocalModels()
        window.dispatchEvent(new Event('providers:updated'))
      })
      .catch(() => {})
  }

  const refreshSearchSettings = (): void => {
    getSearchSettings()
      .then((s) => {
        setSearchConfigured(s.configured)
        setSearchInfo(s)
      })
      .catch(() => {})
  }

  const refreshVoiceSettings = (): void => {
    getVoiceSettings()
      .then((s) => {
        setVoiceConfigured(s.configured)
        setVoiceEngineLabel(s.engine === 'apple' ? 'macOS speech' : s.engine === 'whisper' ? 'Whisper (local)' : 'Groq Whisper')
      })
      .catch(() => {})
  }

  useEffect(() => {
    refreshProviderSettings()
    refreshSearchSettings()
    refreshVoiceSettings()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleSaveKey = async (providerId: string): Promise<void> => {
    const apiKey = keyInputs[providerId]?.trim()
    if (!apiKey) return
    setSavingProvider(providerId)
    setProviderTests((prev) => ({ ...prev, [providerId]: null }))
    try {
      await setProviderSettings(providerId, { api_key: apiKey })
      refreshProviderSettings()
      setKeyInputs((prev) => ({ ...prev, [providerId]: '' }))
      setEditingKey((prev) => ({ ...prev, [providerId]: false }))
      setSavedProvider(providerId)
      setTimeout(() => setSavedProvider(null), 1500)
    } catch (err) {
      setProviderTests((prev) => ({
        ...prev,
        [providerId]: { ok: false, message: friendlyErrorMessage(err, 'Could not save API key.') }
      }))
    } finally {
      setSavingProvider(null)
    }
  }

  const handleDisconnect = async (providerId: string): Promise<void> => {
    setSavingProvider(providerId)
    setProviderTests((prev) => ({ ...prev, [providerId]: null }))
    try {
      await deleteProviderSettings(providerId)
      setEditingKey((prev) => ({ ...prev, [providerId]: false }))
      refreshProviderSettings()
    } finally {
      setSavingProvider(null)
    }
  }

  const handleTestProvider = async (providerId: string): Promise<void> => {
    setTestingProvider(providerId)
    setProviderTests((prev) => ({ ...prev, [providerId]: null }))
    try {
      const res = await testProviderConnection(providerId)
      setProviderTests((prev) => ({ ...prev, [providerId]: { ok: true, message: res.reply || 'Connected.' } }))
    } catch (err) {
      setProviderTests((prev) => ({
        ...prev,
        [providerId]: { ok: false, message: friendlyErrorMessage(err, 'Connection test failed.') }
      }))
    } finally {
      setTestingProvider(null)
    }
  }

  const handleSaveOpenrouterModel = async (overrideSlug?: string): Promise<void> => {
    const slug = (overrideSlug ?? openrouterModel).trim()
    setSavedOpenrouterModel(false)
    try {
      await setProviderSettings('openrouter', { model: slug })
      if (overrideSlug !== undefined) setOpenrouterModel(slug)
      refreshProviderSettings()
      setSavedOpenrouterModel(true)
      setTimeout(() => setSavedOpenrouterModel(false), 1500)
    } catch {
      // ignore
    }
  }

  const handleTestLocal = async (): Promise<void> => {
    setTestingLocal(true)
    setLocalTestResult(null)
    try {
      await setProviderSettings('local', {
        base_url: localBaseUrl,
        model: localModel,
        runtime: localRuntime,
        ...(localApiKey.trim() ? { api_key: localApiKey.trim() } : {})
      })
      setLocalApiKey('')
      refreshProviderSettings()
      const res = await testProviderConnection('local')
      setLocalTestResult({ ok: true, message: res.reply || 'Connected.' })
    } catch (err) {
      setLocalTestResult({
        ok: false,
        message: err instanceof ApiError ? err.message : 'Could not reach the local model.'
      })
    } finally {
      setTestingLocal(false)
    }
  }

  const handleSaveSearchKey = async (): Promise<void> => {
    const apiKey = searchKeyInput.trim()
    if (!apiKey) return
    setSavingSearch(true)
    try {
      await setSearchSettings(apiKey)
      refreshSearchSettings()
      setSearchKeyInput('')
      setSavedSearch(true)
      setTimeout(() => setSavedSearch(false), 1500)
    } finally {
      setSavingSearch(false)
    }
  }

  const handleDisconnectSearch = async (): Promise<void> => {
    setSavingSearch(true)
    try {
      await deleteSearchSettings()
      refreshSearchSettings()
    } finally {
      setSavingSearch(false)
    }
  }

  const handleSaveVoiceKey = async (): Promise<void> => {
    const apiKey = voiceKeyInput.trim()
    if (!apiKey) return
    setSavingVoice(true)
    try {
      await setVoiceSettings(apiKey)
      refreshVoiceSettings()
      setVoiceKeyInput('')
      setSavedVoice(true)
      setTimeout(() => setSavedVoice(false), 1500)
    } finally {
      setSavingVoice(false)
    }
  }

  const handleDisconnectVoice = async (): Promise<void> => {
    setSavingVoice(true)
    try {
      await deleteVoiceSettings()
      refreshVoiceSettings()
    } finally {
      setSavingVoice(false)
    }
  }

  const connectedCloudCount =
    CLOUD_PROVIDERS.filter((p) => providerSettings[p.id]?.configured).length +
    (providerSettings.custom?.configured ? 1 : 0)
  const localConfigured = !!providerSettings.local?.configured

  return (
    <div className="space-y-9">
      {/* Compact status overview */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {[
          {
            icon: <KeyRound size={14} />,
            label: 'Cloud APIs',
            value: connectedCloudCount ? `${connectedCloudCount} connected` : 'None yet',
            ok: connectedCloudCount > 0
          },
          {
            icon: <Sparkles size={14} />,
            label: 'Local LLM',
            value: localConfigured ? localModel || 'Ready' : 'Not connected',
            ok: localConfigured
          },
          {
            icon: <RuneIcon name="glassEarth" size={14} />,
            label: 'Web search',
            value:
              searchInfo?.provider === 'free-search-mcp'
                ? 'Free search'
                : searchConfigured
                  ? 'Tavily'
                  : 'Not set',
            ok: searchConfigured || searchInfo?.provider === 'free-search-mcp'
          },
          {
            icon: <RuneIcon name="glassMic" size={14} />,
            label: 'Voice typing',
            value: voiceEngineLabel,
            ok: true
          }
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-2.5 dark:border-[#27272A] dark:bg-card"
          >
            <div className="flex items-center justify-between text-[11px] text-[#71717A] dark:text-muted-foreground">
              <span className="flex items-center gap-1.5">{stat.icon} {stat.label}</span>
              <span className={cn('h-1.5 w-1.5 rounded-full', stat.ok ? 'bg-emerald-500' : 'bg-[#D4D4D8] dark:bg-accent')} />
            </div>
            <p className="mt-1 truncate text-xs font-semibold text-[#18181B] dark:text-foreground">{stat.value}</p>
          </div>
        ))}
      </div>

      {/* Cloud providers */}
      <SettingsSection
        title="Cloud providers"
        description="Keys are stored locally on this Mac and only sent to the provider you choose."
      >
        <div className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-2">
          {CLOUD_PROVIDERS.map((p, index) => {
            const configured = !!providerSettings[p.id]?.configured
            const showInput = !configured || !!editingKey[p.id]
            const testResult = providerTests[p.id]
            return (
              <motion.div
                key={p.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring.smooth, delay: index * 0.03 }}
                className={cn(
                  'flex flex-col justify-between rounded-2xl border p-4 transition-colors',
                  configured
                    ? 'border-[#D4D4D8] bg-white dark:border-[#3F3F46] dark:bg-card'
                    : 'border-[#E4E4E7] bg-white/70 dark:border-[#27272A] dark:bg-card/70'
                )}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] dark:border-[#27272A] dark:bg-muted">
                        <BrandLogo slug={p.brand} size={18} />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-[13.5px] font-semibold text-[#18181B] dark:text-foreground">{p.name}</p>
                        <p className="truncate text-[11px] text-[#71717A] dark:text-muted-foreground">{p.models}</p>
                      </div>
                    </div>
                    <StatusPill active={configured} />
                  </div>

                  {showInput ? (
                    <div className="mt-3 flex items-center gap-2">
                      <SecretInput
                        value={keyInputs[p.id] || ''}
                        onChange={(val) => setKeyInputs((prev) => ({ ...prev, [p.id]: val }))}
                        placeholder={configured ? 'Paste replacement API key' : 'Paste API key'}
                        ariaLabel={`${p.name} API key`}
                      />
                      <RichButton
                        onClick={() => void handleSaveKey(p.id)}
                        disabled={savingProvider === p.id || !keyInputs[p.id]?.trim()}
                        className="h-9 shrink-0 px-3 text-xs font-semibold"
                      >
                        {savedProvider === p.id ? 'Saved' : savingProvider === p.id ? 'Saving…' : 'Save'}
                      </RichButton>
                      {configured && (
                        <button
                          type="button"
                          onClick={() => setEditingKey((prev) => ({ ...prev, [p.id]: false }))}
                          className="h-9 rounded-lg px-2 text-xs text-[#71717A] hover:bg-[#F4F4F5] dark:text-muted-foreground dark:hover:bg-muted"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-[#F4F4F5]/80 px-3 py-2 dark:bg-muted/60">
                      <span className="font-mono text-[11px] tracking-wider text-[#71717A] dark:text-muted-foreground">
                        ••••••••••••••
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={testingProvider === p.id || savingProvider === p.id}
                          onClick={() => void handleTestProvider(p.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[#27272A] hover:bg-white dark:text-foreground dark:hover:bg-muted"
                        >
                          {testingProvider === p.id ? <Loader2 size={11} className="animate-spin" /> : <Wifi size={11} />}
                          Test
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingKey((prev) => ({ ...prev, [p.id]: true }))}
                          className="h-7 rounded-md px-2 text-[11px] font-medium text-[#52525B] hover:bg-white dark:text-muted-foreground dark:hover:bg-muted"
                        >
                          Replace
                        </button>
                        <button
                          type="button"
                          disabled={savingProvider === p.id}
                          onClick={() => void handleDisconnect(p.id)}
                          className="h-7 rounded-md px-2 text-[11px] font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                        >
                          {savingProvider === p.id ? '…' : 'Disconnect'}
                        </button>
                      </div>
                    </div>
                  )}

                  {p.id === 'openrouter' && configured && (
                    <div className="mt-3 space-y-1.5 pt-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-[#71717A] dark:text-muted-foreground">Default model slug</span>
                        {savedOpenrouterModel && (
                          <span className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400">
                            <Check size={10} /> Saved
                          </span>
                        )}
                      </div>
                      <input
                        type="text"
                        value={openrouterModel}
                        onChange={(e) => setOpenrouterModel(e.target.value)}
                        onBlur={() => void handleSaveOpenrouterModel()}
                        placeholder="e.g. deepseek/deepseek-chat"
                        className={cn(inputClass, 'h-8 w-full')}
                      />
                      <div className="flex flex-wrap gap-1">
                        {OPENROUTER_SLUGS.map((slug) => (
                          <button
                            key={slug}
                            type="button"
                            onClick={() => void handleSaveOpenrouterModel(slug)}
                            className={cn(
                              'rounded-md px-1.5 py-0.5 font-mono text-[10px] transition-colors',
                              openrouterModel === slug
                                ? 'bg-[#27272A] text-white dark:bg-foreground dark:text-card'
                                : 'bg-[#F4F4F5] text-[#52525B] hover:bg-[#E4E4E7] dark:bg-muted dark:text-muted-foreground'
                            )}
                          >
                            {slug.split('/')[1]}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-3 flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => window.open(p.url, '_blank', 'noopener')}
                    className="inline-flex items-center gap-1 text-[11px] text-[#A1A1AA] hover:text-[#27272A] dark:hover:text-foreground"
                  >
                    {p.hint} <ExternalLink size={10} />
                  </button>
                  <AnimatePresence>
                    {testResult && (
                      <motion.span
                        initial={{ opacity: 0, y: 2 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                        className={cn(
                          'truncate text-[11px] font-medium',
                          testResult.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#E0533C] dark:text-[#F87171]'
                        )}
                      >
                        {testResult.message}
                      </motion.span>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            )
          })}
        </div>

        <div className="pt-3">
          <CustomEndpointSettings settings={providerSettings.custom} onChanged={refreshProviderSettings} />
        </div>
      </SettingsSection>

      {/* Local LLM */}
      <SettingsSection
        title="Local LLM"
        description="Connect any OpenAI-compatible local server. Models are discovered from /v1/models."
      >
        <div className="space-y-3 rounded-2xl border border-[#E4E4E7] bg-white p-4 dark:border-[#27272A] dark:bg-card">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Local server type">
            {(Object.keys(LOCAL_RUNTIME_PRESETS) as LocalRuntime[]).map((runtime) => {
              const preset = LOCAL_RUNTIME_PRESETS[runtime]
              const selected = localRuntime === runtime
              return (
                <button
                  key={runtime}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    setLocalRuntime(runtime)
                    if (preset.baseUrl) setLocalBaseUrl(preset.baseUrl)
                    setLocalModels([])
                  }}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors',
                    selected
                      ? 'border-[#27272A] bg-[#27272A] text-white dark:border-[#FAFAFA] dark:bg-foreground dark:text-card'
                      : 'border-[#E4E4E7] text-[#52525B] hover:bg-[#F4F4F5] dark:border-[#27272A] dark:text-muted-foreground dark:hover:bg-muted'
                  )}
                >
                  {preset.brand ? <BrandLogo slug={preset.brand} size={13} /> : <RuneIcon name="server" size={13} />}
                  {preset.label}
                </button>
              )
            })}
          </div>

          {localRuntime === 'ollama' && <LocalRuntimeControl />}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#71717A] dark:text-muted-foreground">
                Server URL
              </label>
              <input
                value={localBaseUrl}
                onChange={(e) => setLocalBaseUrl(e.target.value)}
                onBlur={refreshLocalModels}
                placeholder="http://localhost:11434/v1"
                className={cn(inputClass, 'w-full')}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#71717A] dark:text-muted-foreground">
                Active model
              </label>
              <input
                list="local-models"
                value={localModel}
                onChange={(e) => setLocalModel(e.target.value)}
                placeholder="Model name"
                className={cn(inputClass, 'w-full')}
              />
              <datalist id="local-models">
                {localModels.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            </div>
          </div>

          {localModels.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10.5px] text-[#A1A1AA]">Detected:</span>
              {localModels.slice(0, 8).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setLocalModel(m)}
                  className={cn(
                    'rounded-md px-2 py-0.5 font-mono text-[10.5px] transition-colors',
                    localModel === m
                      ? 'bg-[#27272A] text-white dark:bg-foreground dark:text-card'
                      : 'bg-[#F4F4F5] text-[#52525B] hover:bg-[#E4E4E7] dark:bg-muted dark:text-muted-foreground'
                  )}
                >
                  {m}
                </button>
              ))}
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#71717A] dark:text-muted-foreground">
              Local server API key <span className="font-normal text-[#A1A1AA]">(optional)</span>
            </label>
            <SecretInput
              value={localApiKey}
              onChange={setLocalApiKey}
              placeholder={
                providerSettings.local?.api_key_configured
                  ? 'API key saved — enter a new value to replace it'
                  : 'Required only when LM Studio or vLLM is protected'
              }
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <RichButton
              onClick={() => {
                void setProviderSettings('local', {
                  base_url: localBaseUrl,
                  model: localModel,
                  runtime: localRuntime,
                  ...(localApiKey.trim() ? { api_key: localApiKey.trim() } : {})
                }).then(() => {
                  setLocalApiKey('')
                  refreshLocalModels()
                  refreshProviderSettings()
                })
              }}
              color="soft"
              className="h-8 px-3 text-xs font-semibold"
            >
              <RefreshCw size={12} /> Refresh models
            </RichButton>
            <RichButton
              onClick={handleTestLocal}
              disabled={testingLocal}
              className="h-8 px-3.5 text-xs font-semibold"
            >
              {testingLocal ? 'Testing connection...' : 'Test connection'}
            </RichButton>
            {localTestResult && (
              <p
                className={cn(
                  'text-xs font-medium',
                  localTestResult.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#E0533C] dark:text-[#F87171]'
                )}
              >
                {localTestResult.message}
              </p>
            )}
          </div>
        </div>
      </SettingsSection>

      {/* Web Search & Voice */}
      <SettingsSection
        title="Search & voice"
        description="Web search backs Research and Auto lookups. Voice typing uses your Mac's speech recognition, Whisper on this computer, or Groq."
      >
        <div className="space-y-3 rounded-2xl border border-[#E4E4E7] bg-white p-4 dark:border-[#27272A] dark:bg-card">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-[13px] font-semibold text-[#18181B] dark:text-foreground">Web search</h3>
              <p className="text-[11px] text-[#71717A] dark:text-muted-foreground">
                Use keyless free web search or connect a Tavily API key.
              </p>
            </div>
            <StatusPill
              active={searchConfigured || searchInfo?.provider === 'free-search-mcp'}
              activeLabel={searchInfo?.provider === 'free-search-mcp' ? 'Free search' : 'Tavily'}
            />
          </div>
          <FreeSearchControl tavilyConfigured={searchConfigured} />
          <div className="flex items-center gap-2 pt-1">
            <SecretInput
              value={searchKeyInput}
              onChange={setSearchKeyInput}
              placeholder={searchConfigured ? 'Tavily key saved' : 'Paste Tavily API key'}
              ariaLabel="Tavily API key"
            />
            {searchConfigured ? (
              <RichButton
                onClick={handleDisconnectSearch}
                disabled={savingSearch}
                color="red"
                className="h-9 shrink-0 px-3 text-xs font-semibold"
              >
                {savingSearch ? 'Disconnecting...' : 'Disconnect'}
              </RichButton>
            ) : (
              <RichButton
                onClick={handleSaveSearchKey}
                disabled={savingSearch || !searchKeyInput.trim()}
                className="h-9 shrink-0 px-3.5 text-xs font-semibold"
              >
                {savedSearch ? 'Saved' : 'Save'}
              </RichButton>
            )}
          </div>
        </div>

        <div className="mt-3"><VoiceEngine groqConfigured={voiceConfigured} /></div>

        <div className="mt-3 space-y-3 rounded-2xl border border-[#E4E4E7] bg-white p-4 dark:border-[#27272A] dark:bg-card">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] dark:border-[#27272A] dark:bg-muted">
                <BrandLogo slug="groq" size={18} />
              </span>
              <div>
                <h3 className="text-[13px] font-semibold text-[#18181B] dark:text-foreground">
                  Groq Whisper key (optional)
                </h3>
                <p className="text-[11px] text-[#71717A] dark:text-muted-foreground">
                  Backs the microphone dictation button via{' '}
                  <button
                    type="button"
                    onClick={() => window.open('https://console.groq.com/keys', '_blank', 'noopener')}
                    className="underline underline-offset-2 hover:text-[#18181B] dark:hover:text-foreground"
                  >
                    console.groq.com
                  </button>.
                </p>
              </div>
            </div>
            <StatusPill active={voiceConfigured} />
          </div>
          <div className="flex items-center gap-2">
            <SecretInput
              value={voiceKeyInput}
              onChange={setVoiceKeyInput}
              placeholder={voiceConfigured ? 'Groq API key saved' : 'Paste Groq API key'}
              ariaLabel="Groq API key"
            />
            {voiceConfigured ? (
              <RichButton
                onClick={handleDisconnectVoice}
                disabled={savingVoice}
                color="red"
                className="h-9 shrink-0 px-3 text-xs font-semibold"
              >
                {savingVoice ? 'Disconnecting...' : 'Disconnect'}
              </RichButton>
            ) : (
              <RichButton
                onClick={handleSaveVoiceKey}
                disabled={savingVoice || !voiceKeyInput.trim()}
                className="h-9 shrink-0 px-3.5 text-xs font-semibold"
              >
                {savedVoice ? 'Saved' : 'Save'}
              </RichButton>
            )}
          </div>
        </div>
      </SettingsSection>
    </div>
  )
}
