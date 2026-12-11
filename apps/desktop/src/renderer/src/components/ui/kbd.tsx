import type React from 'react'
import { cn } from '@/lib/utils'

/** Tactile keycap pill(s) for keyboard shortcuts in navigation and menus. */
export function Kbd({
  keys,
  children,
  className
}: {
  keys?: string[]
  children?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const keycap =
    'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border border-black/[0.09] bg-black/[0.03] px-1 font-sans text-[10px] font-medium leading-none text-[#71717A] shadow-[0_1px_0_rgba(0,0,0,0.04)] dark:border-white/[0.11] dark:bg-white/[0.06] dark:text-muted-foreground dark:shadow-[0_1px_0_rgba(0,0,0,0.3)]'

  if (keys && keys.length > 0) {
    return (
      <span className={cn('inline-flex shrink-0 items-center gap-0.5', className)}>
        {keys.map((key, idx) => (
          <kbd key={`${key}-${idx}`} className={keycap}>
            {key}
          </kbd>
        ))}
      </span>
    )
  }

  return <kbd className={cn(keycap, className)}>{children}</kbd>
}
