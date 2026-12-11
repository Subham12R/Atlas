import type React from 'react'
import { cn } from '@/lib/utils'

/* Settings building blocks: a titled section of rows, each row a label and description on the
   left with its control on the right, separated by hairlines. */

export function SettingsSection({ title, description, action, children, className }: {
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <section className={cn('space-y-3', className)}>
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-tight text-[#18181B] dark:text-foreground">{title}</h2>
          {description && <p className="mt-0.5 text-xs leading-relaxed text-[#71717A] dark:text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div>{children}</div>
    </section>
  )
}

export function SettingsRow({ title, description, badge, children, stacked }: {
  title: React.ReactNode
  description?: React.ReactNode
  badge?: React.ReactNode
  children?: React.ReactNode
  /** Put the control under the text (for wide controls such as text areas). */
  stacked?: boolean
}): React.JSX.Element {
  return (
    <div className={cn('py-3.5 first:pt-1', stacked ? 'space-y-2.5' : 'flex items-center gap-4')}>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-[13px] font-medium text-[#27272A] dark:text-foreground">
          <span className="min-w-0 truncate">{title}</span>
          {badge && (
            <span className="shrink-0 rounded-md bg-[#E4E4E7] px-1.5 py-px text-[10.5px] font-medium text-[#71717A] dark:bg-muted dark:text-muted-foreground">{badge}</span>
          )}
        </p>
        {description && <div className="mt-0.5 text-xs leading-relaxed text-[#71717A] dark:text-muted-foreground">{description}</div>}
      </div>
      {children && <div className={cn(stacked ? 'w-full' : 'flex shrink-0 items-center gap-1.5')}>{children}</div>}
    </div>
  )
}
