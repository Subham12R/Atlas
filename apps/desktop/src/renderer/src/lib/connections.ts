import { connectionStatus, friendlyErrorMessage, getConnections, startConnection, type Toolkit } from '@/lib/api'
import { GLOBAL_SCOPE, toast } from '@/lib/toasts'

import type { BrandSlug, RuneIconName } from '@/components/ui/rune-icon'

export interface ToolkitMeta {
  description: string
  brand?: BrandSlug
  glassIcon?: RuneIconName
}

export const TOOLKIT_META: Record<string, ToolkitMeta> = {
  github: { description: 'Triage PRs, issues, CI, and repos', brand: 'github' },
  googledrive: { description: 'Drive, Docs, Sheets or Slides', brand: 'google-drive' },
  googlecalendar: { description: 'Manage Google Calendar events', glassIcon: 'glassCalendar' },
  gmail: { description: 'Read and search Gmail messages', glassIcon: 'glassEmail' },
  slack: { description: 'Read channels, threads and DMs', brand: 'slack' },
  notion: { description: 'Search pages, wikis and databases', brand: 'notion' },
  linear: { description: 'Track issues, cycles and projects', brand: 'linear' },
  outlook: { description: 'Read Outlook mail and calendar', brand: 'microsoft-outlook' }
}

/** Composio toolkit slug -> RuneIcons brand logo. Gmail and Calendar use Google's mark. */
export const TOOLKIT_BRAND: Record<string, BrandSlug> = {
  gmail: 'google', googlecalendar: 'google', googledrive: 'google-drive', slack: 'slack',
  notion: 'notion', github: 'github', linear: 'linear', outlook: 'microsoft-outlook'
}

export function brandOf(slug: string): BrandSlug | null {
  return TOOLKIT_BRAND[slug] ?? null
}

export function toolkitMeta(slug: string): ToolkitMeta {
  return TOOLKIT_META[slug] ?? { description: 'Connected app', brand: brandOf(slug) ?? undefined }
}

const POLL_MS = 2000
const POLL_LIMIT_MS = 4 * 60 * 1000

/**
 * Open Composio's connect page for a toolkit in the browser, then wait until the account is
 * ACTIVE. Progress shows as a toast; resolves true once connected.
 */
export async function connectToolkit(toolkit: Toolkit, onError?: (message: string) => void): Promise<boolean> {
  const id = `connect-${toolkit.slug}`
  toast.push({ id, scope: GLOBAL_SCOPE, title: `Connecting ${toolkit.name}`, description: 'Opening the sign-in page', glyph: { type: 'busy' } })
  try {
    const link = await startConnection(toolkit.slug)
    // The main process sends https links to the system browser.
    window.open(link.redirect_url, '_blank', 'noopener')
    toast.update(id, { description: 'Finish signing in in your browser' })
    const started = Date.now()
    while (Date.now() - started < POLL_LIMIT_MS) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      const status = link.connected_account_id
        ? (await connectionStatus(link.connected_account_id)).status
        : (await getConnections()).toolkits.some(t => t.slug === toolkit.slug && t.connected) ? 'ACTIVE' : 'PENDING'
      if (status === 'ACTIVE') {
        toast.update(id, { title: `${toolkit.name} connected`, description: 'Atlas can now read from it in Tools mode',
          glyph: { type: 'cells', cols: 1, cells: ['green'] }, ttl: 5000 })
        return true
      }
      if (['FAILED', 'EXPIRED', 'INACTIVE', 'REVOKED'].includes(status)) {
        throw new Error(`Connection ${status.toLowerCase()}`)
      }
    }
    throw new Error('Timed out waiting for sign-in')
  } catch (err) {
    const message = err instanceof Error ? err.message : friendlyErrorMessage(err, 'Connection failed')
    onError?.(message)
    toast.update(id, { title: `Couldn't connect ${toolkit.name}`,
      description: message,
      glyph: { type: 'cells', cols: 1, cells: ['red'] }, ttl: 7000 })
    return false
  }
}
