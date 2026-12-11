import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Plug } from 'lucide-react'
import { spring } from '@/lib/motion'
import type { ConnectionsStatus, Toolkit } from '@/lib/api'
import { PermissionModePicker } from '@/components/settings/PermissionMode'
import { toolkitMeta } from '@/lib/connections'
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

/** Under the composer: how many apps are connected (opens Settings) and the permission mode for changes. */
export default function ConnectTools({ status, onOpenSettings }: {
  status: ConnectionsStatus | null
  onOpenSettings: () => void
}): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1')
  if (dismissed || !status || !Array.isArray(status.toolkits)) return null
  const connected = status.toolkits.filter((t) => t.connected).length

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
        {connected > 0 && <PermissionModePicker compact />}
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
