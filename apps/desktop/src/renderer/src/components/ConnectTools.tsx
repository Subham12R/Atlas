import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Plug } from 'lucide-react'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { type ConnectionsStatus, type Toolkit } from '@/lib/api'
import { connectToolkit, toolkitMeta } from '@/lib/connections'
import { BrandLogo, RuneIcon } from '@/components/ui/rune-icon'

const DISMISS_KEY = 'atlas.connectStrip.dismissed'

export function ToolkitTile({ toolkit, size = 28 }: { toolkit: Toolkit; size?: number }): React.JSX.Element {
  const meta = toolkitMeta(toolkit.slug)
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center rounded-[9px] bg-white ring-1 ring-black/[0.07] dark:bg-muted dark:ring-white/[0.08]"
      style={{ width: size, height: size }}
    >
      {meta.brand ? <BrandLogo slug={meta.brand} size={Math.round(size * 0.56)} />
        : meta.glassIcon ? <RuneIcon name={meta.glassIcon} size={Math.round(size * 0.62)} />
        : <span className="text-[11px] font-semibold text-[#52525B]">{toolkit.name.slice(0, 1)}</span>}
      {toolkit.connected && (
        <span className="absolute -bottom-0.5 -right-0.5 flex h-3 w-3 items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-[#FFFFFF] dark:ring-background">
          <Check size={8} strokeWidth={3.5} />
        </span>
      )}
    </span>
  )
}

/** "Connect your tools to Atlas": a strip of app tiles under the composer. */
export default function ConnectTools({ status, onOpenSettings }: {
  status: ConnectionsStatus | null
  onOpenSettings: () => void
}): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1')
  const [pending, setPending] = useState<string | null>(null)
  if (dismissed || !status || !Array.isArray(status.toolkits)) return null
  const toolkits = status.toolkits.slice(0, 8)
  const connected = toolkits.filter((t) => t.connected).length

  const pick = async (toolkit: Toolkit): Promise<void> => {
    if (!status.configured || toolkit.connected) {
      onOpenSettings()
      return
    }
    if (pending) return
    setPending(toolkit.slug)
    const ok = await connectToolkit(toolkit)
    setPending(null)
    if (ok) {
      window.dispatchEvent(new Event('connections:updated'))
    }
  }

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4, height: 0 }}
        transition={spring.smooth}
        className="flex min-w-0 items-center gap-2 rounded-b-[20px] bg-muted/65 px-3.5 py-2 text-left text-muted-foreground"
      >
        <button type="button" onClick={onOpenSettings} className="flex min-w-0 flex-1 items-center gap-2 text-xs hover:text-foreground">
          <Plug size={14} className="shrink-0" />
          <span className="truncate">{connected ? `${connected} app${connected === 1 ? '' : 's'} connected` : 'Connect your tools'}</span>
        </button>
        <div className="flex min-w-0 max-w-[55%] items-center overflow-x-auto px-1 py-1 -space-x-1">
          {toolkits.map((toolkit, index) => (
            <motion.button
              key={toolkit.slug}
              type="button"
              title={toolkit.connected ? `${toolkit.name} connected` : `Connect ${toolkit.name}`}
              aria-label={toolkit.connected ? `${toolkit.name} connected` : `Connect ${toolkit.name}`}
              onClick={() => void pick(toolkit)}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ ...spring.snappy, delay: 0.03 * index }}
              whileHover={{ y: -2, scale: 1.06 }}
              whileTap={{ scale: 0.92 }}
              className={cn('cursor-pointer rounded-[9px]', pending === toolkit.slug && 'animate-pulse')}
            >
              <ToolkitTile toolkit={toolkit} size={22} />
            </motion.button>
          ))}
        </div>
        <button
          type="button"
          aria-label="Hide connect tools"
          onClick={() => {
            localStorage.setItem(DISMISS_KEY, '1')
            setDismissed(true)
          }}
          className="rounded-md p-1 text-[#A1A1AA] hover:bg-[#E4E4E7] hover:text-[#27272A] dark:hover:bg-muted dark:hover:text-foreground"
        >
          <RuneIcon name="close" size={14} />
        </button>
      </motion.div>
    </AnimatePresence>
  )
}
