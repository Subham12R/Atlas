import { useEffect, useState } from 'react'
import { getModelSettings } from './api'

/** The server's default local context (ATLAS_LOCAL_NUM_CTX) when a model has no setting. */
export const LOCAL_DEFAULT_CTX = 8192

/** Rough token count: ~4 characters per token for English text. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4)

/** Context windows by provider/model, used when the API does not report one. */
export function contextWindow(provider: string, model: string | null | undefined): number {
  const m = (model || '').toLowerCase()
  if (provider === 'local') return LOCAL_DEFAULT_CTX
  if (provider === 'anthropic') return m.includes('5-5') || m.includes('fable') ? 1_000_000 : 200_000
  if (provider === 'gemini') return 1_000_000
  if (provider === 'openai') {
    if (m.startsWith('gpt-6') || m.startsWith('gpt-4.1')) return 1_000_000
    if (m.startsWith('gpt-5')) return 400_000
    if (m.startsWith('o')) return 200_000
    return 128_000
  }
  return 128_000
}

/** Fired after the model customiser saves, so open meters pick up a new context length. */
export const MODEL_SETTINGS_EVENT = 'model-settings:updated'

/** The context window for a model; for local models, the "Context length" set in the customiser. */
export function useContextWindow(provider: string, model: string | null | undefined): number {
  const [local, setLocal] = useState<{ key: string; ctx: number } | null>(null)
  const key = `${provider}:${model ?? ''}`
  useEffect(() => {
    if (provider !== 'local') return
    let live = true
    const load = (): void => {
      getModelSettings().then(({ settings }) => {
        const ctx = (model && settings[model]?.num_ctx) || LOCAL_DEFAULT_CTX
        if (live) setLocal({ key, ctx })
      }).catch(() => undefined)
    }
    load()
    window.addEventListener(MODEL_SETTINGS_EVENT, load)
    return () => { live = false; window.removeEventListener(MODEL_SETTINGS_EVENT, load) }
  }, [provider, model, key])
  if (provider === 'local') return local?.key === key ? local.ctx : LOCAL_DEFAULT_CTX
  return contextWindow(provider, model)
}
