/** Every keyboard shortcut Atlas handles, for the Shortcuts settings page. Keep in step with the
 * handlers: Sidebar (new chat, search), Home (settings, stop, focus), the composer (send). */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

export const MOD = isMac ? '⌘' : 'Ctrl'

export interface Shortcut {
  keys: string[]
  action: string
  group: 'General' | 'Chat' | 'Composer'
}

export const SHORTCUTS: Shortcut[] = [
  { keys: [MOD, 'N'], action: 'New chat', group: 'General' },
  { keys: [MOD, 'K'], action: 'Search chats', group: 'General' },
  { keys: [MOD, ','], action: 'Open settings', group: 'General' },
  { keys: [MOD, '/'], action: 'Focus the message box', group: 'Chat' },
  { keys: [MOD, '.'], action: 'Stop the answer being written', group: 'Chat' },
  { keys: ['Esc'], action: 'Clear a text selection in a reply', group: 'Chat' },
  { keys: ['Enter'], action: 'Send message', group: 'Composer' },
  { keys: ['Shift', 'Enter'], action: 'New line', group: 'Composer' }
]

/** The composer listens for this to take focus. */
export const FOCUS_COMPOSER_EVENT = 'composer:focus'
