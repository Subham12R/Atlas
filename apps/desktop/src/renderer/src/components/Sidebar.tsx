import React, { useEffect, useMemo, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion } from 'motion/react'
import { PinOff, X } from 'lucide-react'
import AppIcon from '@/assets/icon/icon.png'
import { GradientAvatar } from '@/components/ui/gradient-avatar'
import { Kbd } from '@/components/ui/kbd'
import { RuneIcon, type RuneIconName } from '@/components/ui/rune-icon'
import type { SettingsPage } from './Profile'
import { cn } from '@/lib/utils'
import { spring } from '@/lib/motion'
import { getConnections } from '@/lib/api'
import type { Chat } from './ChatArea'

type SidebarView = 'chat' | 'library' | 'profile' | 'help'

interface SidebarProps {
  isCollapsed: boolean
  setIsCollapsed: (collapsed: boolean) => void
  activeChatId: string | null
  setActiveChatId: (id: string) => void
  chats: Chat[]
  onNewChat: () => void
  searchQuery: string
  onSearchChange: (query: string) => void
  onTogglePin: (id: string) => void
  onDeleteChat: (id: string) => void
  onRenameChat: (id: string, newTitle: string) => void
  onOpenLibrary: () => void
  onOpenProfile: (page?: SettingsPage) => void
  onOpenHelp: () => void
  activeView?: SidebarView
}

/** When a chat was last active: message ids and chat ids carry their creation time. */
function lastActive(chat: Chat): number {
  const last = chat.messages[chat.messages.length - 1]
  const stamp = Number((last?.id ?? chat.id).match(/(\d{12,})/)?.[1])
  return Number.isFinite(stamp) ? stamp : 0
}

const GROUPS = [
  { id: 'today', label: 'Today', color: '#e5484d' },
  { id: 'yesterday', label: 'Yesterday', color: '#f5a524' },
  { id: 'week', label: 'Previous 7 days', color: '#30a46c' },
  { id: 'month', label: 'Previous 30 days', color: '#3e63dd' },
  { id: 'older', label: 'Older', color: '#8e4ec6' }
] as const

function groupOf(time: number, now: Date): (typeof GROUPS)[number]['id'] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const day = 86_400_000
  if (time >= startOfToday) return 'today'
  if (time >= startOfToday - day) return 'yesterday'
  if (time >= startOfToday - 7 * day) return 'week'
  if (time >= startOfToday - 30 * day) return 'month'
  return 'older'
}

const navItem =
  'relative isolate flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors'

function NavButton({ icon, label, count, active, onClick, kbd }: {
  icon: RuneIconName
  label: string
  count?: number
  active?: boolean
  onClick: () => void
  kbd?: string[]
}): React.JSX.Element {
  return (
    <button type="button" onClick={onClick} aria-current={active ? 'page' : undefined}
      className={cn(navItem, active
        ? 'font-medium text-[#18181B] dark:text-foreground'
        : 'text-[#52525B] hover:bg-black/[0.04] hover:text-[#18181B] dark:text-navigation dark:hover:bg-white/[0.06] dark:hover:text-foreground')}>
      {active && (
        <motion.span layoutId="sidebar-active" transition={spring.snappy}
          className="absolute inset-0 -z-10 rounded-lg bg-black/[0.055] dark:bg-white/[0.08]" />
      )}
      <RuneIcon name={icon} size={16} />
      <span className="flex-1 truncate text-left">{label}</span>
      {kbd && <Kbd keys={kbd} />}
      {count !== undefined && count > 0 && (
        <span className="min-w-5 rounded-full bg-black/[0.06] px-1.5 py-[1px] text-center text-[10.5px] font-medium tabular-nums text-[#52525B] dark:bg-white/[0.08] dark:text-muted-foreground">
          {count}
        </span>
      )}
    </button>
  )
}

function ChatRow({ chat, active, onOpen, onTogglePin, onDelete, onRename }: {
  chat: Chat
  active: boolean
  onOpen: () => void
  onTogglePin: () => void
  onDelete: () => void
  onRename: (title: string) => void
}): React.JSX.Element {
  const [menu, setMenu] = useState(false)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(chat.title)
  const save = (): void => {
    if (title.trim() && title.trim() !== chat.title) onRename(title.trim())
    setEditing(false)
  }
  return (
    <motion.div layout="position" transition={spring.smooth}
      className={cn('group relative flex h-8 items-center gap-2 rounded-lg pl-2.5 pr-1 text-[13px] transition-colors',
        active ? 'bg-black/[0.055] font-medium text-[#18181B] dark:bg-white/[0.08] dark:text-foreground'
          : 'text-[#52525B] hover:bg-black/[0.04] hover:text-[#18181B] dark:text-navigation dark:hover:bg-white/[0.06] dark:hover:text-foreground')}>
      {chat.isSending && (
        <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" title="Response in progress" />
      )}
      {editing ? (
        <input autoFocus value={title} aria-label="Chat title" onChange={(e) => setTitle(e.target.value)} onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save()
            if (e.key === 'Escape') setEditing(false)
          }}
          className="h-6 min-w-0 flex-1 rounded border border-[#E4E4E7] bg-[#FFFFFF] px-1.5 text-xs outline-none dark:border-[#27272A] dark:bg-card" />
      ) : (
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 cursor-pointer truncate text-left">{chat.title}</button>
      )}
      <Popover.Root open={menu} onOpenChange={setMenu}>
        <Popover.Trigger asChild>
          <button type="button" aria-label={`Actions for ${chat.title}`}
            className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#A1A1AA] hover:bg-[#E2E0DA] hover:text-[#18181B] dark:hover:bg-[#383836] dark:hover:text-foreground',
              menu ? 'flex' : 'hidden group-hover:flex group-focus-within:flex')}>
            <RuneIcon name="more" size={14} />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content side="right" align="start" sideOffset={6} className="z-50 outline-none">
            <motion.div initial={{ opacity: 0, scale: 0.95, x: -4 }} animate={{ opacity: 1, scale: 1, x: 0 }} transition={spring.snappy}
              className="flex w-36 flex-col rounded-xl border border-[#E4E4E7] bg-[#FFFFFF] p-1 text-xs shadow-lg dark:border-[#27272A] dark:bg-card">
              {[
                { icon: chat.isPinned ? null : 'pin' as const, label: chat.isPinned ? 'Unpin' : 'Pin', run: onTogglePin },
                { icon: 'pencil' as const, label: 'Rename', run: () => { setTitle(chat.title); setEditing(true) } },
                { icon: 'trash' as const, label: 'Delete', run: onDelete, danger: true }
              ].map((item) => (
                <button key={item.label} type="button" onClick={() => { setMenu(false); item.run() }}
                  className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-left font-medium',
                    item.danger ? 'text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40'
                      : 'text-[#27272A] hover:bg-[#F4F4F5] dark:text-foreground dark:hover:bg-muted')}>
                  {item.icon ? <RuneIcon name={item.icon} size={14} /> : <PinOff size={13} />} {item.label}
                </button>
              ))}
            </motion.div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </motion.div>
  )
}

function Section({ label, count, open, onToggle, children }: {
  label: string
  count: number
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="pt-2">
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="group flex h-6 w-full cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px] font-medium text-[#A1A1AA] hover:text-[#52525B] dark:hover:text-muted-foreground">
        <span className="flex-1 truncate text-left">{label}</span>
        <span className="tabular-nums opacity-0 transition-opacity group-hover:opacity-100">{count}</span>
        <motion.span animate={{ rotate: open ? 0 : -90 }} transition={spring.snappy} className="flex opacity-0 transition-opacity group-hover:opacity-100">
          <RuneIcon name="chevronDown" size={12} />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            transition={spring.smooth} className="overflow-hidden">
            <div className="space-y-px py-0.5">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function MenuItem({ icon, label, onClick }: { icon: RuneIconName; label: string; onClick: () => void }): React.JSX.Element {
  return (
    <button type="button" onClick={onClick}
      className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[#27272A] hover:bg-[#F4F4F5] dark:text-foreground dark:hover:bg-muted">
      <RuneIcon name={icon} size={15} className="text-[#71717A] dark:text-muted-foreground" /> {label}
    </button>
  )
}

export default function Sidebar({
  isCollapsed,
  setIsCollapsed,
  activeChatId,
  setActiveChatId,
  chats,
  onNewChat,
  searchQuery,
  onSearchChange,
  onTogglePin,
  onDeleteChat,
  onRenameChat,
  onOpenLibrary,
  onOpenProfile,
  onOpenHelp,
  activeView = 'chat'
}: SidebarProps): React.JSX.Element {
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  const [showAccount, setShowAccount] = useState(false)
  const [canLock, setCanLock] = useState(false)
  const [profile, setProfile] = useState<{ name: string; avatarDataUrl: string | null }>({ name: '', avatarDataUrl: null })
  const [connected, setConnected] = useState(0)

  useEffect(() => {
    const loadProfile = (): void => {
      window.api.getProfile().then(setProfile)
    }
    const loadConnections = (): void => {
      getConnections().then((s) => setConnected(s.toolkits.filter((t) => t.connected).length)).catch(() => setConnected(0))
    }
    loadProfile()
    loadConnections()
    window.addEventListener('profile:updated', loadProfile)
    window.addEventListener('connections:updated', loadConnections)
    return () => {
      window.removeEventListener('profile:updated', loadProfile)
      window.removeEventListener('connections:updated', loadConnections)
    }
  }, [])

  useEffect(() => {
    if (showAccount) window.api.hasAppPassword().then(setCanLock, () => setCanLock(false))
  }, [showAccount])

  // ⌘N / Ctrl+N starts a new chat, ⌘K / Ctrl+K searches chats.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault()
        onNewChat()
      } else if (e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setIsCollapsed(false)
        setIsSearchOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onNewChat, setIsCollapsed])

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return chats.filter((chat) => !q || chat.title.toLowerCase().includes(q))
  }, [chats, searchQuery])
  const pinned = filtered.filter((chat) => chat.isPinned)
  const groups = useMemo(() => {
    const now = new Date()
    const byGroup = new Map<string, Chat[]>()
    for (const chat of filtered.filter((c) => !c.isPinned).sort((a, b) => lastActive(b) - lastActive(a))) {
      const id = groupOf(lastActive(chat), now)
      byGroup.set(id, [...(byGroup.get(id) ?? []), chat])
    }
    return GROUPS.map((g) => ({ ...g, chats: byGroup.get(g.id) ?? [] })).filter((g) => g.chats.length)
  }, [filtered])

  const closeSearch = (): void => {
    setIsSearchOpen(false)
    onSearchChange('')
  }
  const toggle = (id: string): void => setOpenGroups((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }))
  const searching = searchQuery.trim().length > 0
  const isMac = navigator.platform.toLowerCase().includes('mac')
  const mod = isMac ? '⌘' : 'Ctrl'

  const row = (chat: Chat): React.JSX.Element => (
    <ChatRow key={chat.id} chat={chat} active={activeView === 'chat' && activeChatId === chat.id}
      onOpen={() => setActiveChatId(chat.id)} onTogglePin={() => onTogglePin(chat.id)}
      onDelete={() => onDeleteChat(chat.id)} onRename={(title) => onRenameChat(chat.id, title)} />
  )

  return (
    <aside
      aria-label="Sidebar"
      className={cn(
        'relative z-10 flex h-full shrink-0 select-none flex-col bg-chrome text-[#27272A] transition-[width,opacity] duration-300 ease-out dark:text-foreground',
        isCollapsed ? 'pointer-events-none w-0 overflow-hidden opacity-0' : 'w-64'
      )}
    >
      {/* Brand */}
      <div className="flex h-14 shrink-0 items-center justify-between px-3.5">
        <div className="flex items-center gap-2">
          <img src={AppIcon} alt="" className="h-7 w-7 rounded-[8px]" draggable={false} />
          <span className="text-[15px] font-semibold tracking-tight">Atlas</span>
        </div>

      </div>

      {/* Navigation */}
      <nav aria-label="Main" className="shrink-0 space-y-0.5 px-2 pt-1">
        <NavButton icon="glassEdit" label="New chat" kbd={[mod, 'N']} onClick={onNewChat} />
        {isSearchOpen ? (
          <div className="flex h-8 items-center gap-2 rounded-lg bg-[#F4F4F5] px-2.5 dark:bg-muted">
            <RuneIcon name="glassSearch" size={14} />
            <input autoFocus value={searchQuery} onChange={(e) => onSearchChange(e.target.value)} aria-label="Search chats"
              onKeyDown={(e) => { if (e.key === 'Escape') closeSearch() }} placeholder="Search chats…"
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[#A1A1AA]" />
            <button type="button" onClick={closeSearch} aria-label="Close search" className="text-[#A1A1AA] hover:text-[#27272A] dark:hover:text-foreground">
              <X size={13} />
            </button>
          </div>
        ) : (
          <NavButton icon="glassSearch" label="Search chats" kbd={[mod, 'K']} onClick={() => setIsSearchOpen(true)} />
        )}
        <NavButton icon="glassBubble" label="Chats" active={activeView === 'chat'} count={chats.length}
          onClick={() => (activeChatId ? setActiveChatId(activeChatId) : onNewChat())} />
        <NavButton icon="glassArchive" label="My Library" active={activeView === 'library'} onClick={onOpenLibrary} />
        <NavButton icon="glassLink" label="Connections" count={connected} active={false} onClick={() => onOpenProfile('connections')} />
      </nav>

      {/* Chats */}
      <div className="no-scrollbar mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-24">
        <p className="px-2.5 pb-1 text-[12.5px] text-[#A1A1AA]">
          {searching ? `Results · ${filtered.length}` : 'All chats'}
        </p>
        {pinned.length > 0 && (
          <Section label="Pinned" count={pinned.length}
            open={searching || (openGroups.pinned ?? true)} onToggle={() => toggle('pinned')}>
            {pinned.map(row)}
          </Section>
        )}
        {groups.map((group) => (
          <Section key={group.id} label={group.label} count={group.chats.length}
            open={searching || (openGroups[group.id] ?? true)} onToggle={() => toggle(group.id)}>
            {group.chats.map(row)}
          </Section>
        ))}
        {filtered.length === 0 && (
          <p className="px-2.5 py-2 text-xs text-[#A1A1AA]">{searching ? 'No chats match.' : 'No chats yet.'}</p>
        )}
      </div>

      {/* Account */}
      <div className="absolute inset-x-0 bottom-0 z-20 p-2.5">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-t from-chrome via-chrome/90 to-transparent" />
        <Popover.Root open={showAccount} onOpenChange={setShowAccount}>
          <Popover.Trigger asChild>
            <button type="button" aria-label="Account and settings"
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]">
              <GradientAvatar name={profile.name || 'Atlas'} src={profile.avatarDataUrl} size={30} />
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{profile.name || 'Your profile'}</span>
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content side="top" align="start" sideOffset={8} className="z-50 outline-none">
              <motion.div initial={{ opacity: 0, y: 6, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={spring.snappy}
                className="flex w-56 flex-col rounded-2xl border border-[#E4E4E7] bg-white p-1.5 text-[13px] shadow-[0_8px_30px_rgba(0,0,0,0.08)] dark:border-[#27272A] dark:bg-card">
                <div className="flex items-center gap-2 px-2.5 py-1.5 text-[12.5px] text-[#A1A1AA]">
                  <RuneIcon name="glassPerson" size={14} />
                  <span className="truncate">{profile.name || 'Local profile'}</span>
                </div>
                {[
                  { icon: 'glassSettings' as const, label: 'Settings', run: () => onOpenProfile('account') },
                  { icon: 'glassServer' as const, label: 'Models', run: () => onOpenProfile('models') },
                  { icon: 'glassLink' as const, label: 'Connected apps', run: () => onOpenProfile('connections') },
                  { icon: 'glassQuestion' as const, label: 'Help', run: onOpenHelp }
                ].map((item) => (
                  <MenuItem key={item.label} icon={item.icon} label={item.label} onClick={() => { setShowAccount(false); item.run() }} />
                ))}
                {canLock && (
                  <>

                    <MenuItem icon="glassLock" label="Lock Atlas" onClick={() => { setShowAccount(false); window.dispatchEvent(new Event('app:lock')) }} />
                  </>
                )}
              </motion.div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    </aside>
  )
}
