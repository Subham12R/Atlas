/** Rough token count: ~4 characters per token for English text. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4)

/** Context windows by provider/model, used when the API does not report one. */
export function contextWindow(provider: string, model: string | null | undefined): number {
  const m = (model || '').toLowerCase()
  if (provider === 'local') return 8192 // Atlas starts Ollama with OLLAMA_CONTEXT_LENGTH=8192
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
