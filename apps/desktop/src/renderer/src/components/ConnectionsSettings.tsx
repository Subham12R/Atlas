import { useCallback, useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { Eye, EyeOff } from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import {
  clearComposioKey, disconnectToolkit, friendlyErrorMessage, getConnections, setComposioKey,
  type ConnectionsStatus, type Toolkit
} from '@/lib/api'
import { connectToolkit, toolkitMeta } from '@/lib/connections'
import { ToolkitTile } from './ConnectTools'
import { EmptyState } from '@/components/ui/rune-icon'
import { SettingsRow, SettingsSection } from './settings/SettingsLayout'

/** Settings card: the Composio key, and connect / disconnect per app. */
export default function ConnectionsSettings(): React.JSX.Element {
  const [status, setStatus] = useState<ConnectionsStatus | null>(null)
  const [key, setKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [appError, setAppError] = useState<{ slug: string; message: string } | null>(null)

  const refresh = useCallback((): void => {
    getConnections()
      .then((s) => {
        setStatus(s)
        setError('')
      })
      .catch((err) => setError(friendlyErrorMessage(err, 'Could not load connections.')))
  }, [])
  useEffect(() => {
    refresh()
    window.addEventListener('connections:updated', refresh)
    return () => window.removeEventListener('connections:updated', refresh)
  }, [refresh])

  const changed = (): void => {
    refresh()
    window.dispatchEvent(new Event('connections:updated'))
  }

  const saveKey = async (): Promise<void> => {
    setBusy('key')
    try {
      setStatus(await setComposioKey(key.trim()))
      setKey('')
      setError('')
      window.dispatchEvent(new Event('connections:updated'))
    } catch (err) {
      setError(friendlyErrorMessage(err, 'Could not save the key.'))
    } finally {
      setBusy(null)
    }
  }

  const toggle = async (toolkit: Toolkit): Promise<void> => {
    setAppError(null)
    setBusy(toolkit.slug)
    try {
      if (toolkit.connected) {
        if (!window.confirm(`Disconnect ${toolkit.name}? Atlas will stop reading from it until you connect it again.`)) return
        await disconnectToolkit(toolkit.slug)
      } else {
        const connected = await connectToolkit(toolkit, message => setAppError({ slug: toolkit.slug, message }))
        if (!connected) return
      }
      changed()
    } catch (err) {
      setError(friendlyErrorMessage(err, 'That did not work.'))
    } finally {
      setBusy(null)
    }
  }

  const input = 'h-9 min-w-0 flex-1 rounded-lg bg-[#F4F4F5] px-3 text-sm text-[#27272A] outline-none placeholder:text-[#A1A1AA] dark:bg-muted dark:text-foreground'
  const connectedCount = status?.toolkits.filter((t) => t.connected).length ?? 0
  return (
    <div className="space-y-10">
      <SettingsSection title="Composio"
        description={<>Atlas links your apps through Composio. Get a key at <button type="button" className="underline underline-offset-2" onClick={() => window.open('https://platform.composio.dev', '_blank', 'noopener')}>platform.composio.dev</button>. In Tools mode Atlas can read from connected apps; it can&apos;t send, post or delete anything.</>}>
        <SettingsRow title="API key" badge="Stored on this Mac"
          description={status?.configured ? 'Connected. Remove it to stop all app access.' : "Paste a Platform Project API key (starts with ak_) from platform.composio.dev → Project Settings → API Keys. Connect/Consumer keys (ck_), User (uak_), and Org (oak_) keys won't work."}
          stacked={!status?.configured}>
          {status?.configured ? (
            <button type="button" onClick={() => void clearComposioKey().then(changed)}
              className="h-8 rounded-lg border border-[#E4E4E7] px-3 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-[#27272A] dark:text-red-400 dark:hover:bg-red-950/30">
              Remove key
            </button>
          ) : (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void saveKey() }}>
              <div className="relative flex min-w-0 flex-1 items-center">
                <input type={showKey ? 'text' : 'password'} value={key} onChange={(e) => setKey(e.target.value)} placeholder="ak_… (Project API key)"
                  aria-label="Composio API key" autoComplete="off" className={cn(input, 'pr-9')} />
                <button type="button" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? 'Hide API key' : 'Show API key'}
                  className="absolute right-2.5 text-[#71717A] hover:text-[#27272A] dark:text-muted-foreground dark:hover:text-foreground">
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <button type="submit" disabled={key.trim().length < 8 || busy === 'key'}
                className="h-9 rounded-lg bg-[#27272A] px-4 text-xs font-medium text-white disabled:opacity-40 dark:bg-foreground dark:text-card">
                {busy === 'key' ? 'Checking…' : 'Save'}
              </button>
            </form>
          )}
        </SettingsRow>
      </SettingsSection>
      {error && <p role="alert" className="text-xs leading-relaxed break-words text-red-600 dark:text-red-400">{error}</p>}

      <SettingsSection title="Apps" description={status?.configured ? `${connectedCount} of ${status.toolkits.length} connected. Sign-in happens on each app's own page in your browser.` : undefined}>
        {!status ? (
          error ? null : <p className="text-xs text-[#A1A1AA]">Loading…</p>
        ) : !status.configured ? (
          <EmptyState icon="glassLink" title="No apps connected yet" description="Add your Composio key above, then connect Gmail, Calendar, Drive, Slack, Notion and more." />
        ) : status.toolkits.map((toolkit, index) => (
          <motion.div key={toolkit.slug} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring.smooth, delay: index * 0.02 }}>
            <SettingsRow title={<span className="flex items-center gap-2.5"><ToolkitTile toolkit={toolkit} size={28} />{toolkit.name}</span>}
              description={toolkit.connected
                ? <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />Connected · read-only</span>
                : toolkitMeta(toolkit.slug).description}>
              <button type="button" disabled={busy !== null} onClick={() => void toggle(toolkit)}
                className={cn('h-8 rounded-lg px-3 text-xs font-medium disabled:opacity-50',
                  toolkit.connected
                    ? 'border border-black/[0.08] text-[#52525B] hover:text-red-600 dark:border-white/[0.1] dark:text-muted-foreground'
                    : 'bg-[#27272A] text-white dark:bg-foreground dark:text-card')}>
                {busy === toolkit.slug ? '…' : toolkit.connected ? 'Disconnect' : 'Connect'}
              </button>
            </SettingsRow>
            {appError?.slug === toolkit.slug && <p role="alert" className="pb-3 text-xs leading-relaxed text-red-600 dark:text-red-400">{appError.message}</p>}
          </motion.div>
        ))}
      </SettingsSection>
    </div>
  )
}
