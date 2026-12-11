import { composeDocument, getProviderSettings, type ComposeEvent } from './api'
/** Studio documents: an LLM-written <article>, its edit history, and the print page around it. */

export interface StudioVersion {
  html: string
  /** What produced this version: the instruction, "Manual edit", or "Restored". */
  note: string
  at: number
}

export interface StudioDocument {
  id: string
  title: string
  html: string
  updatedAt: number
  /** Oldest first; the last one equals `html`. Capped at MAX_VERSIONS. */
  versions: StudioVersion[]
  /** Open review comments on passages of the PDF. */
  comments?: StudioComment[]
}

export interface StudioComment {
  id: string
  /** The selected text the comment is about. */
  quote: string
  /** What should change. */
  note: string
  page: number
  at: number
}

const KEY = 'atlas.studio.documents'
const MAX_VERSIONS = 30
const MAX_DOCUMENTS = 60

export function loadDocuments(): StudioDocument[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter((d) => d && typeof d.id === 'string' && typeof d.html === 'string') : []
  } catch {
    return []
  }
}

export function saveDocuments(docs: StudioDocument[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(docs.slice(0, MAX_DOCUMENTS)))
  } catch {
    // Storage full: keep the in-memory copy; the next smaller save will succeed.
  }
}

export function withVersion(doc: StudioDocument, html: string, note: string, title?: string): StudioDocument {
  const at = Date.now()
  return {
    ...doc,
    html,
    title: title || doc.title,
    updatedAt: at,
    versions: [...doc.versions, { html, note, at }].slice(-MAX_VERSIONS)
  }
}

const PRINT_CSS = `
@page { size: Letter; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font: 10.5pt/1.55 -apple-system, "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif; color: #1d1d1f; }
article { max-width: 100%; }
h1 { font-size: 22pt; line-height: 1.15; letter-spacing: -0.02em; margin: 0 0 6pt; font-weight: 700; }
h1 + p { color: #55555a; font-size: 11.5pt; margin-top: 0; }
h2 { font-size: 13.5pt; margin: 20pt 0 6pt; padding-bottom: 3pt; border-bottom: 0.75pt solid #e3e3e6; letter-spacing: -0.01em; break-after: avoid; }
h3 { font-size: 11.5pt; margin: 14pt 0 4pt; break-after: avoid; }
p { margin: 0 0 8pt; orphans: 3; widows: 3; }
ul, ol { margin: 0 0 8pt; padding-left: 16pt; }
li { margin: 2pt 0; }
table { width: 100%; border-collapse: collapse; margin: 8pt 0 12pt; font-size: 9.5pt; break-inside: avoid; }
th { text-align: left; background: #f4f4f6; font-weight: 600; }
th, td { border: 0.75pt solid #e3e3e6; padding: 4pt 6pt; vertical-align: top; }
blockquote { margin: 10pt 0; padding: 6pt 12pt; border-left: 2.5pt solid #2f6fed; background: #f5f8ff; color: #303035; }
code { font: 9pt ui-monospace, "SF Mono", Menlo, monospace; background: #f4f4f6; padding: 0.5pt 3pt; border-radius: 3pt; }
pre { font: 8.5pt/1.5 ui-monospace, "SF Mono", Menlo, monospace; background: #f6f6f8; padding: 8pt 10pt; border-radius: 4pt; white-space: pre-wrap; break-inside: avoid; }
hr { border: 0; border-top: 0.75pt solid #e3e3e6; margin: 14pt 0; }
a { color: #2f6fed; text-decoration: none; }
figure { margin: 10pt 0; break-inside: avoid; }
figcaption { font-size: 9pt; color: #6e6e73; margin-top: 4pt; text-align: center; }
figure img { display: block; max-width: 92%; max-height: 4.2in; margin: 0 auto; }
.callout { padding: 8pt 10pt; border-radius: 5pt; background: #f4f4f6; margin: 10pt 0; }
`

/** A full HTML page for one article: print styles for the PDF, the article as written. */
export function documentPage(article: string, title: string, options: { editable?: boolean } = {}): string {
  const esc = title.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] as string)
  const screen = options.editable
    ? `body { padding: 48px 56px; background: #fff; } article:focus { outline: none; } ::selection { background: #cfe0ff; }`
    : `body { padding: 0; }`
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>${PRINT_CSS}${screen}</style></head><body>${article}</body></html>`
}

/** The article element's HTML, from an edited page. */
export function articleOf(doc: Document): string | null {
  const article = doc.querySelector('article')
  if (!article) return null
  const clone = article.cloneNode(true) as HTMLElement
  clone.removeAttribute('contenteditable')
  clone.removeAttribute('spellcheck')
  return clone.outerHTML
}

/* Images and diagrams live in the article as data URLs. Before the article goes to a model they
   become short placeholders (atlas-asset:N), so the model can keep them without reading megabytes
   of base64, and come back afterwards. */
const DATA_SRC = /\ssrc="(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)"/g

export function stashAssets(html: string): { html: string; assets: string[] } {
  const assets: string[] = []
  const out = html.replace(DATA_SRC, (_m, url: string) => {
    assets.push(url)
    return ` src="atlas-asset:${assets.length - 1}"`
  })
  return { html: out, assets }
}

export function restoreAssets(html: string, assets: string[]): string {
  return html
    .replace(/\ssrc="atlas-asset:(\d+)"/g, (m, n: string) => (assets[Number(n)] ? ` src="${assets[Number(n)]}"` : m))
    // A placeholder the model made up has nothing to point at: drop that image.
    .replace(/<img\b[^>]*src="atlas-asset:\d+"[^>]*>/g, '')
}

const escapeHtml = (text: string): string =>
  text.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] as string)

export function figureHtml(src: string, caption: string, alt = caption): string {
  const cap = caption.trim() ? `<figcaption>${escapeHtml(caption.trim())}</figcaption>` : ''
  return `<figure><img src="${src}" alt="${escapeHtml(alt.trim() || 'Figure')}">${cap}</figure>`
}

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** Insert `fragment` after the block containing `near` (text from the PDF), or at the end. */
export function insertNear(article: string, fragment: string, near?: string | null): string {
  const doc = new DOMParser().parseFromString(`<body>${article}</body>`, 'text/html')
  const root = doc.querySelector('article')
  if (!root) return article
  const wrapper = doc.createElement('div')
  wrapper.innerHTML = fragment
  const nodes = [...wrapper.childNodes]
  const probe = near ? squash(near).slice(0, 60) : ''
  const block = probe
    ? [...root.querySelectorAll('p, li, h1, h2, h3, h4, blockquote, table, figure, pre')]
      .find((el) => squash(el.textContent ?? '').includes(probe))
    : null
  const anchor = block?.closest('ul, ol, table') ?? block
  if (anchor) anchor.after(...nodes)
  else root.append(...nodes)
  return root.outerHTML
}

/** The current time, for ids and version stamps made in event handlers. (Calling Date.now inline in
    the studio's handlers trips the React Compiler's render-purity check, a false positive there.) */
export const now = (): number => Date.now()

/** Finish and validate the file before publishing its attachment in chat. */
export async function createChatFile(request: {
  id: string; format: 'pdf' | 'md'; provider: string; model: string | null; context: string; instruction: string
}, signal: AbortSignal) {
  const { id, format, model, context, instruction } = request
  const settings = await getProviderSettings()
  const configured = Object.keys(settings).filter(key => settings[key].configured)
  const provider = request.provider === 'auto'
    ? (configured.includes('local') ? 'local' : configured[0]) : request.provider
  if (!provider) throw new Error('Connect a model in Settings first.')
  const result: { file?: Extract<ComposeEvent, { done: true }>; error?: string } = {}
  await composeDocument({ provider, model: model || settings[provider]?.model, format, context, instruction }, event => {
    if ('error' in event) result.error = event.error
    if ('done' in event) result.file = event
  }, signal)
  signal.throwIfAborted()
  if (result.error) throw new Error(result.error)
  const file = result.file
  if (!file) throw new Error('The model stopped before finishing the file.')
  const docId = `doc-${id}`
  if (format === 'pdf') {
    if (!file.html) throw new Error('The model returned an empty document.')
    const doc = withVersion({ id: docId, title: file.title, html: '', updatedAt: now(), versions: [] }, file.html, instruction)
    await window.api.renderPdf(documentPage(doc.html, doc.title))
    signal.throwIfAborted()
    saveDocuments([doc, ...loadDocuments()])
    if (!loadDocuments().some(d => d.id === docId)) throw new Error('Could not store the document.')
  } else if (!file.markdown?.trim()) throw new Error('The model returned an empty Markdown file.')
  return { requestId: id, docId, format, title: file.title, markdown: file.markdown, status: 'ready' as const }
}

export function downloadMarkdown(title: string, source: string): void {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = title.replace(/\.md$/i, '') + '.md'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
