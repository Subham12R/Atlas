import { describe, expect, it } from 'vitest'
import { MAX_HISTORY_CHARS, MAX_HISTORY_TURNS, compactableMessages, conversationHistory, followsSearch, isContinuation, overflowMessages, resolveSearchPrompt } from './conversation'

it('keeps the newest turns in order and skips errors and empty placeholders', () => {
  expect(conversationHistory([
    { sender: 'user', content: 'Our label is silverpine.' },
    { sender: 'assistant', content: 'Noted.' },
    { sender: 'user', content: 'Check again' },
    { sender: 'assistant', content: '**Error:** timed out' },
    { sender: 'assistant', content: '' }
  ])).toEqual([
    { role: 'user', content: 'Our label is silverpine.' },
    { role: 'assistant', content: 'Noted.' },
    { role: 'user', content: 'Check again' }
  ])
})

it('stays within the server bounds, dropping the oldest turns first', () => {
  const long = Array.from({ length: 40 }, (_, i) => ({
    sender: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
    content: `${i} ${'x'.repeat(5000)}`
  }))
  const turns = conversationHistory(long)
  expect(turns.length).toBeLessThanOrEqual(MAX_HISTORY_TURNS)
  expect(turns.reduce((n, t) => n + t.content.length, 0)).toBeLessThanOrEqual(MAX_HISTORY_CHARS)
  expect(turns.at(-1)?.content.startsWith('39 ')).toBe(true)
  expect(turns[0].content.endsWith('[truncated]')).toBe(true)
})

it('recognizes bare continuations but not real requests', () => {
  for (const text of ['continue', 'Continue.', 'try again', 'go on!', 'do', 'search again', 'yes']) {
    expect(isContinuation(text)).toBe(true)
  }
  for (const text of ['continue the essay about cats', 'who is subham karmakar', 'do my taxes']) {
    expect(isContinuation(text)).toBe(false)
  }
})

it('reuses the previous search question for a search-mode continuation, never private chat text', () => {
  const searched = [
    { sender: 'user' as const, content: 'who is subham12r', request: { tool: 'searchWeb' } },
    { sender: 'assistant' as const, content: '**Error:** Web search needs a key', tool: 'searchWeb' }
  ]
  expect(resolveSearchPrompt('continue', searched)).toBe('who is subham12r')
  expect(resolveSearchPrompt('who else?', searched)).toBe('who else?')
  const privateChat = [
    { sender: 'user' as const, content: 'my salary is 90k', request: { tool: null } },
    { sender: 'assistant' as const, content: 'Noted.' }
  ]
  expect(resolveSearchPrompt('search it', privateChat)).toBe('search it')
})

it('keeps searching for a short follow-up to a searched turn, but not after plain chat', () => {
  const searched = [
    { sender: 'user' as const, content: 'who is dr sajal saha', request: { tool: 'searchWeb' } },
    { sender: 'assistant' as const, content: 'Several people share that name.', tool: 'searchWeb' }
  ]
  expect(followsSearch('from adamas university', searched)).toBe(true)
  expect(followsSearch('explain in detail how transformers compute attention over very long sequences', searched)).toBe(false)
  const plain = [
    { sender: 'user' as const, content: 'hi there' },
    { sender: 'assistant' as const, content: 'Hello!' }
  ]
  expect(followsSearch('from adamas university', plain)).toBe(false)
  expect(followsSearch('from adamas university', [])).toBe(false)
})

describe('context compaction', () => {
  const chat = Array.from({ length: 30 }, (_, i) => ({
    id: `m${i}`, sender: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `turn ${i} ` + 'x'.repeat(2000)
  }))
  const brief = { summary: 'Goal: ship the Q3 plan.', throughId: 'm19', messages: 20, at: '2026-12-12T00:00:00Z' }

  it('opens with the brief and sends only the turns after it', () => {
    const turns = conversationHistory(chat, brief)
    expect(turns[0]).toEqual({ role: 'user', content: expect.stringContaining('Goal: ship the Q3 plan.') })
    expect(turns[1].role).toBe('assistant')
    expect(turns.slice(2).every((t) => !/turn 1?\d /.test(t.content.slice(0, 8)))).toBe(true)
    expect(turns.at(-1)?.content.startsWith('turn 29')).toBe(true)
    expect(turns.reduce((n, t) => n + t.content.length, 0)).toBeLessThanOrEqual(MAX_HISTORY_CHARS)
  })

  it('reports the turns that no longer fit as overflow to fold in', () => {
    const overflow = overflowMessages(chat, null)
    expect(overflow.length).toBeGreaterThan(0)
    expect(overflow[0].id).toBe('m0')
    const kept = conversationHistory(chat).length
    expect(overflow.length + kept).toBe(chat.length)
    expect(overflowMessages(chat.slice(0, 4), null)).toEqual([])
  })

  it('manual compaction keeps the newest messages verbatim', () => {
    const fold = compactableMessages(chat, brief)
    expect(fold.map((m) => m.id)).toEqual(['m20', 'm21', 'm22', 'm23'])
  })
})
