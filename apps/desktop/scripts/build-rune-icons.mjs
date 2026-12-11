// Copies only the RuneIcons glyphs and brand logos Atlas uses into a small generated module,
// so the renderer doesn't bundle the full 1.8 MB icon set. Run: npm run icons
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const { getIconById } = require('runeicons')
const brandsDir = join(dirname(require.resolve('runeicons-brands/package.json')), 'svg')

// key: [runeicons id, style]
const ICONS = {
  search: ['tools-search', 'normal'], chat: ['messaging-message-square-text', 'normal'],
  newChat: ['messaging-message-circle', 'normal'], file: ['documents-file-text', 'normal'],
  filePlus: ['documents-file-plus', 'normal'], fileImage: ['documents-file-image', 'normal'],
  library: ['documents-library', 'normal'], link: ['code-link', 'normal'], link2: ['code-link-2', 'normal'],
  plus: ['indicators-plus', 'normal'], settings: ['tools-settings', 'normal'], layers: ['layouts-layers-2', 'normal'],
  cloud: ['nature-cloud', 'normal'], sun: ['nature-sun', 'normal'], moon: ['nature-moon', 'normal'],
  grid: ['layouts-grid-2x2', 'normal'], shield: ['identity-shield', 'normal'], user: ['indicators-circle-user', 'normal'],
  info: ['indicators-info', 'normal'], help: ['indicators-circle-question-mark', 'normal'], lock: ['identity-lock', 'normal'],
  pin: ['tools-map-pin', 'normal'], pencil: ['tools-pencil', 'normal'], trash: ['tools-trash-2', 'normal'],
  folder: ['documents-folder', 'normal'], folderOpen: ['documents-folder-open', 'normal'],
  panel: ['layouts-panel-left-close', 'normal'], panelLeft: ['layouts-panel-left', 'normal'],
  back: ['arrows-arrow-left', 'normal'], download: ['arrows-arrow-down-to-line', 'normal'],
  chevronRight: ['arrows-chevron-right', 'normal'], chevronDown: ['arrows-chevron-down', 'normal'],
  upDown: ['arrows-arrow-up-down', 'normal'], close: ['indicators-x', 'normal'], more: ['layouts-grip-horizontal', 'normal'],
  archive: ['documents-archive', 'normal'], image: ['playback-image', 'normal'], imagePlus: ['playback-image-plus', 'normal'],
  sliders: ['metrics-sliders-horizontal', 'normal'], stop: ['indicators-square-stop', 'normal'], play: ['playback-play', 'normal'],
  refresh: ['schedule-refresh-cw', 'normal'], check: ['indicators-check', 'normal'], zap: ['other-zap', 'normal'],
  sparkles: ['tools-sparkles', 'normal'], box: ['documents-box', 'normal'], comment: ['messaging-message-square', 'normal'],
  share: ['tools-share-2', 'normal'], copy: ['code-copy', 'normal'], laptop: ['gadgets-laptop', 'normal'],
  server: ['code-server', 'normal'], globe: ['other-globe', 'normal'], external: ['indicators-square-arrow-out-up-right', 'normal'],
  undo: ['arrows-rotate-ccw', 'normal'], history: ['schedule-history', 'normal'], printer: ['gadgets-printer', 'normal'],
  // Glass: empty states and section heroes
  glassFolder: ['glass-folder', 'glass'], glassFile: ['glass-file-text', 'glass'], glassFileSparkle: ['glass-file-sparkle', 'glass'],
  glassServer: ['glass-server', 'glass'], glassBubble: ['glass-bubble', 'glass'], glassDownload: ['glass-cloud-download', 'glass'],
  glassLink: ['glass-chain-link-3-1', 'glass'], glassSearch: ['glass-magnifying-glass-2', 'glass'],
  glassSliders: ['glass-settings-slider-hor-4', 'glass'], glassLock: ['glass-lock-1', 'glass'],
  glassImages: ['glass-images-sparkle-2', 'glass'], glassArchive: ['glass-archive', 'glass'],
  glassSparkle: ['glass-sparkle-3-2', 'glass'], glassPerson: ['glass-circle-person', 'glass'],
  glassConsole: ['glass-console', 'glass'], glassZap: ['glass-zap-2', 'glass'], glassChart: ['glass-chart-4-2', 'glass'],
  glassEdit: ['glass-edit-small', 'glass'], glassBubble2: ['glass-bubble-2', 'glass'],
  glassSettings: ['glass-settings-gear-1-2', 'glass'], glassCloud: ['glass-cloud-2', 'glass'],
  glassSunrise: ['glass-sunrise-2', 'glass'], glassShield: ['glass-shield-check-1', 'glass'],
  glassInfo: ['glass-circle-info-1', 'glass'], glassQuestion: ['glass-circle-questionmark-1', 'glass'],
  glassEmail: ['glass-email', 'glass'], glassCalendar: ['glass-calender-5-2', 'glass'],
  glassClipboard: ['glass-clipboard', 'glass'], glassEarth: ['glass-earth-2', 'glass'],
  glassCode: ['glass-code', 'glass'], glassMic: ['glass-microphone-2', 'glass'],
  glassCheck: ['glass-circle-check-1', 'glass']
}

const BRANDS = ['ollama', 'hugging-face', 'lm-studio', 'google', 'google-drive', 'slack', 'notion', 'github', 'linear',
  'microsoft-outlook', 'openai', 'anthropic', 'gemini', 'openrouter', 'groq', 'apple', 'qwen', 'meta', 'mistral-ai',
  'deepseek', 'perplexity', 'xai']

const icons = {}
for (const [key, [id, style]] of Object.entries(ICONS)) {
  const variant = getIconById(id)?.variants?.[style]
  if (!variant) throw new Error(`runeicons has no ${style} variant of ${id}`)
  icons[key] = { viewBox: variant.viewBox, markup: variant.markup.replace(/\r?\n/g, '') }
}

const brands = {}
for (const slug of BRANDS) {
  let svg = readFileSync(join(brandsDir, `${slug}.svg`), 'utf8').replace(/\r?\n/g, '')
  const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1] ?? '0 0 24 24'
  let inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
  // Namespace ids so two logos on one page can't share a gradient.
  const ids = [...inner.matchAll(/id="([^"]+)"/g)].map((m) => m[1])
  for (const id of ids) {
    const safe = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    inner = inner.replace(new RegExp(`id="${safe}"`, 'g'), `id="${slug}-${id}"`)
      .replace(new RegExp(`url\\(#${safe}\\)`, 'g'), `url(#${slug}-${id})`)
      .replace(new RegExp(`href="#${safe}"`, 'g'), `href="#${slug}-${id}"`)
  }
  brands[slug] = { viewBox, markup: inner }
}

// Claude starburst icon (rendered in Claude's signature terracotta) instead of the wide wordmark.
brands.claude = {
  viewBox: '0 0 24 24',
  markup: '<path d="M13 12L18.5 5M7.63965 3L12.5 12L13.6865 3M4.48381 6.71679L11.9872 12M3 12L11.9872 12.473M12.2244 13.177L7 20M4.84194 16.8682L11.2824 12.9758M11.5 21L12.665 13.177M21 14L13.1846 12.668M21 10.5788L13 12.3223M16.779 19.646L12.8876 13.3772M19.3566 18.207L13.313 12.9893" fill="none" stroke="#D97757" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>'
}

const out = `// Generated by scripts/build-rune-icons.mjs from runeicons and runeicons-brands. Do not edit.
/* eslint-disable */
export const RUNE_ICONS = ${JSON.stringify(icons)} as const

export const RUNE_BRANDS = ${JSON.stringify(brands)} as const
`
writeFileSync(new URL('../src/renderer/src/lib/rune-icons.generated.ts', import.meta.url), out)
console.log(`wrote ${Object.keys(icons).length} icons and ${Object.keys(brands).length} brand logos`)
