import { cn } from '@/lib/utils'
import { RUNE_BRANDS, RUNE_ICONS } from '@/lib/rune-icons.generated'

/* RuneIcons (runeicons.com). Normal icons draw in currentColor; glass icons carry their own
   gradients. Markup is static package data copied at build time by scripts/build-rune-icons.mjs,
   never user input. */

export type RuneIconName = keyof typeof RUNE_ICONS
export type BrandSlug = keyof typeof RUNE_BRANDS

export function RuneIcon({ name, size = 16, className, title }: {
  name: RuneIconName
  size?: number
  className?: string
  title?: string
}): React.JSX.Element {
  const icon = RUNE_ICONS[name]
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox={icon.viewBox}
      className={cn('shrink-0', className)} role={title ? 'img' : undefined} aria-label={title}
      aria-hidden={title ? undefined : true} dangerouslySetInnerHTML={{ __html: icon.markup }} />
  )
}

export function BrandLogo({ slug, size = 16, className, title }: {
  slug: BrandSlug
  size?: number
  className?: string
  title?: string
}): React.JSX.Element {
  const logo = RUNE_BRANDS[slug]
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox={logo.viewBox}
      preserveAspectRatio="xMidYMid meet" className={cn('shrink-0', className)}
      role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}
      dangerouslySetInnerHTML={{ __html: logo.markup }} />
  )
}

/** The quiet empty state: a glass icon, a title and one line of help, centered. */
export function EmptyState({ icon = 'glassFolder', title, description, action, className }: {
  icon?: RuneIconName
  title: string
  description?: React.ReactNode
  action?: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-10 text-center', className)}>
      <RuneIcon name={icon} size={56} className="opacity-90" />
      <p className="mt-4 text-sm font-semibold text-[#18181B] dark:text-foreground">{title}</p>
      {description && <p className="mt-1 max-w-sm text-xs leading-relaxed text-[#A1A1AA]">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
