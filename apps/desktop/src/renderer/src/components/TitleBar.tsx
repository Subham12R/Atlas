import React from 'react'
import { PanelLeft } from 'lucide-react'

export default function TitleBar({
  transparent = false, sidebarCollapsed, onToggleSidebar
}: {
  transparent?: boolean
  sidebarCollapsed?: boolean
  onToggleSidebar?: () => void
}): React.JSX.Element {
  const [focused, setFocused] = React.useState(() => document.hasFocus())
  React.useEffect(() => {
    const focus = (): void => setFocused(true)
    const blur = (): void => setFocused(false)
    window.addEventListener('focus', focus)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('focus', focus)
      window.removeEventListener('blur', blur)
    }
  }, [])
  const controls = [
    {
      label: 'Close',
      color: 'bg-[#ff5f57] border-[#e0443e]',
      symbol: '×',
      action: () => window.api.closeWindow()
    },
    {
      label: 'Minimize',
      color: 'bg-[#febc2e] border-[#dea123]',
      symbol: '−',
      action: () => window.api.minimizeWindow()
    },
    {
      label: 'Maximize',
      color: 'bg-[#28c840] border-[#1aab29]',
      symbol: '+',
      action: () => window.api.maximizeWindow()
    }
  ]

  return (
    <div
      className={`relative z-20 h-11 w-full flex items-center gap-2 pl-3 pr-2 text-[#27272A] dark:text-foreground select-none shrink-0 ${transparent ? 'bg-transparent' : 'bg-chrome'}`}
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      <div
        className="flex items-center"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {controls.map(({ label, color, symbol, action }) => (
          <button
            key={label}
            type="button"
            onClick={action}
            aria-label={label}
            title={label}
            className="group grid h-7 w-[23px] place-items-center rounded-md hover:relative hover:z-10 focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-current"
          >
            <span
              aria-hidden="true"
              className={`grid size-3.5 place-items-center rounded-full border ${focused ? color : 'bg-[#555] border-[#666]'} text-[11px] leading-none text-black/0 group-hover:text-black/60 group-focus-visible:text-black/60`}
            >
              {symbol}
            </span>
          </button>
        ))}
      </div>
      {onToggleSidebar && (
        <button className="window-tool" onClick={onToggleSidebar} aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} title="Toggle sidebar">
          <PanelLeft size={16} />
        </button>
      )}
    </div>
  )
}
