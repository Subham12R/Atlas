import { useEffect, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown, ShieldCheck, Zap } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getPermissionMode, PERMISSION_MODE_EVENT, setPermissionMode, type PermissionMode } from '@/lib/api'

const PERMISSION_MODES: { value: PermissionMode; label: string; hint: string; icon: typeof ShieldCheck }[] = [
  { value: 'ask', label: 'Ask before changes', hint: 'Reads your apps freely; asks before it sends, creates or deletes anything', icon: ShieldCheck },
  { value: 'auto', label: "Don't ask", hint: 'Makes changes in your apps without asking first. Each one is still listed in the reply', icon: Zap }
]

/** Live value of the permission mode, kept in sync across every picker. */
function usePermissionMode(): PermissionMode {
  const [mode, setMode] = useState<PermissionMode>(getPermissionMode)
  useEffect(() => {
    const sync = (): void => setMode(getPermissionMode())
    window.addEventListener(PERMISSION_MODE_EVENT, sync)
    return () => window.removeEventListener(PERMISSION_MODE_EVENT, sync)
  }, [])
  return mode
}

/** A compact menu (like a permission-mode picker): what happens when Atlas wants to change something. */
export function PermissionModePicker({ compact = false }: { compact?: boolean }): React.JSX.Element {
  const mode = usePermissionMode()
  const [open, setOpen] = useState(false)
  const current = PERMISSION_MODES.find((m) => m.value === mode) ?? PERMISSION_MODES[0]
  const Icon = current.icon
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={`Permission mode: ${current.label}`} title={current.hint}
          className={cn('inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full font-medium transition-colors data-[state=open]:bg-black/[0.06] dark:data-[state=open]:bg-white/[0.08]',
            compact ? 'px-2 py-0.5 text-[11px] hover:bg-black/[0.05] dark:hover:bg-white/[0.06]'
              : 'h-8 border border-black/[0.08] px-3 text-xs hover:bg-black/[0.03] dark:border-white/[0.1] dark:hover:bg-white/[0.04]',
            mode === 'auto' ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground hover:text-foreground')}>
          <Icon size={compact ? 12 : 13} />
          {current.label}
          <ChevronDown size={compact ? 11 : 12} className="opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="end" sideOffset={8} collisionPadding={12} aria-label="Permission mode"
          className="z-50 w-80 rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.12)] outline-none dark:border-white/[0.08] dark:bg-[#232323] motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95">
          <p className="px-2.5 pb-1 pt-1.5 text-xs text-muted-foreground">When Atlas wants to change something in your apps</p>
          {PERMISSION_MODES.map((m) => (
            <button key={m.value} type="button" role="menuitemradio" aria-checked={mode === m.value}
              onClick={() => { setPermissionMode(m.value); setOpen(false) }}
              className="flex w-full cursor-pointer items-start gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-[#F4F4F5] dark:hover:bg-white/[0.07]">
              <m.icon size={15} className={cn('mt-0.5 shrink-0', m.value === 'auto' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')} />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium text-foreground">{m.label}</span>
                <span className="block text-xs leading-snug text-muted-foreground">{m.hint}</span>
              </span>
              {mode === m.value && <Check size={15} className="mt-0.5 shrink-0 text-sky-600 dark:text-sky-400" />}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
