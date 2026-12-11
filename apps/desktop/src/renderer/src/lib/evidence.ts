import type { Confidence, Grounding, MemoryRecall } from '@/lib/api'

export type EvidenceKind = 'web' | 'file' | 'document' | 'memory'

/** Everything a citation pill or source card needs about one cited ID ([S1], [M2]...). */
export interface Evidence {
  id: string
  kind: EvidenceKind
  /** Short publisher-style label: a host, a file name, "This chat". */
  label: string
  title: string
  excerpt: string
  url?: string
  /** A date or page. */
  meta?: string
  score?: number | null
  confidence?: Confidence | null
  /** Best grounding verdict among the claims that cite this ID. */
  verdict?: 'supported' | 'partial' | 'unsupported'
  threadId?: string
}

interface EvidenceMessage {
  content: string
  sources?: { title: string; url: string; source_id?: string; snippet?: string; host?: string; published_date?: string; score?: number }[]
  attachmentSources?: { source_id: string; filename: string; section: string }[]
  memory?: MemoryRecall
  grounding?: Grounding
}

const RANK = { supported: 3, partial: 2, unsupported: 1 } as const

export function hostOf(url: string): string {
  return url.replace(/^https?:\/\//i, '').split('/')[0].replace(/^www\./, '')
}

export function groundingOf(message: EvidenceMessage): Grounding | undefined {
  return message.grounding ?? message.memory?.grounding
}

export function buildEvidence(message: EvidenceMessage): Map<string, Evidence> {
  const out = new Map<string, Evidence>()
  for (const s of message.sources ?? []) {
    if (!s.source_id || !/^https?:\/\//i.test(s.url)) continue
    out.set(s.source_id, {
      id: s.source_id, kind: 'web', label: s.host || hostOf(s.url), title: s.title || hostOf(s.url),
      excerpt: s.snippet || '', url: s.url, meta: s.published_date?.slice(0, 10)
    })
  }
  for (const d of message.memory?.documents ?? []) {
    out.set(d.source_id, {
      id: d.source_id, kind: 'document', label: d.name, title: d.name, excerpt: d.excerpt,
      meta: d.page ? `page ${d.page}` : undefined, score: d.score, confidence: d.confidence
    })
  }
  for (const h of message.memory?.hits ?? []) {
    if (!h.source_id) continue
    out.set(h.source_id, {
      id: h.source_id, kind: 'memory', label: h.same_thread ? 'This chat' : 'Earlier chat',
      title: h.role === 'assistant' ? 'Atlas replied' : 'You said', excerpt: h.text,
      meta: h.created_at?.slice(0, 10), score: h.score, confidence: h.confidence,
      threadId: h.same_thread ? undefined : h.thread_id
    })
  }
  for (const a of message.attachmentSources ?? []) {
    if (out.has(a.source_id)) continue
    const kind: EvidenceKind = a.source_id.startsWith('M') ? 'memory' : a.source_id.startsWith('D') ? 'document' : 'file'
    out.set(a.source_id, { id: a.source_id, kind, label: a.filename, title: a.filename, excerpt: '', meta: a.section })
  }
  for (const claim of groundingOf(message)?.claims ?? []) {
    for (const id of claim.ids) {
      const item = out.get(id)
      if (item && (!item.verdict || RANK[claim.label] > RANK[item.verdict])) item.verdict = claim.label
    }
  }
  return out
}

/** IDs the text cites, in order of first use. */
export function citedIds(content: string): string[] {
  const ids: string[] = []
  for (const match of content.matchAll(/\[([SADM]\d+(?:,\s*[SADM]\d+)*)\]/g)) {
    for (const id of match[1].split(/,\s*/)) if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

const WORD = /[\p{L}\p{N}_]{3,}/gu

/** Split an excerpt around the sentence that best matches the claim, for highlighting. */
export function highlight(excerpt: string, claim: string): { before: string; mark: string; after: string } {
  const sentences = excerpt.match(/[^.!?\n]+[.!?]?\s*/g) ?? [excerpt]
  const terms = new Set((claim.toLowerCase().match(WORD) ?? []))
  let best = -1
  let bestScore = 0
  sentences.forEach((sentence, index) => {
    const words = sentence.toLowerCase().match(WORD) ?? []
    const score = words.filter((w) => terms.has(w)).length
    if (score > bestScore) {
      best = index
      bestScore = score
    }
  })
  if (best < 0) return { before: excerpt, mark: '', after: '' }
  return {
    before: sentences.slice(0, best).join(''),
    mark: sentences[best].trim(),
    after: ' ' + sentences.slice(best + 1).join('')
  }
}
