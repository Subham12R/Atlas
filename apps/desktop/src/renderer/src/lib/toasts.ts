import { create } from 'zustand'
import type { ActivityToastData } from '@/components/compose/activity-toasts'

/** Toasts shown in every chat (downloads, app-wide jobs) use this scope. */
export const GLOBAL_SCOPE = '*'

export interface ScopedToast extends ActivityToastData {
  scope: string
  /** Auto-dismiss after this many ms; omit to keep it until dismissed or replaced. */
  ttl?: number
}

interface ToastState {
  toasts: ScopedToast[]
  /** Add a toast, or update it in place when one with the same id exists. */
  push: (toast: ScopedToast) => void
  update: (id: string, patch: Partial<ScopedToast>) => void
  dismiss: (id: string) => void
}

const MAX_TOASTS = 8
const timers = new Map<string, ReturnType<typeof setTimeout>>()

function schedule(id: string, ttl: number | undefined, dismiss: (id: string) => void): void {
  const old = timers.get(id)
  if (old) clearTimeout(old)
  timers.delete(id)
  if (ttl) timers.set(id, setTimeout(() => dismiss(id), ttl))
}

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (toast) => {
    set((state) => {
      const exists = state.toasts.some((t) => t.id === toast.id)
      const toasts = exists
        ? state.toasts.map((t) => (t.id === toast.id ? { ...t, ...toast } : t))
        : [...state.toasts, toast].slice(-MAX_TOASTS)
      return { toasts }
    })
    schedule(toast.id, toast.ttl, get().dismiss)
  },
  update: (id, patch) => {
    set((state) => ({ toasts: state.toasts.map((t) => (t.id === id ? { ...t, ...patch } : t)) }))
    if ('ttl' in patch) schedule(id, patch.ttl, get().dismiss)
  },
  dismiss: (id) => {
    schedule(id, undefined, () => {})
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }))
  }
}))

/** Toasts for one chat: its own plus the global ones, oldest first. */
export function toastsFor(toasts: ScopedToast[], scope: string | null | undefined): ScopedToast[] {
  return toasts.filter((t) => t.scope === GLOBAL_SCOPE || t.scope === (scope ?? 'new'))
}

export const toast = {
  push: (t: ScopedToast): void => useToasts.getState().push(t),
  update: (id: string, patch: Partial<ScopedToast>): void => useToasts.getState().update(id, patch),
  dismiss: (id: string): void => useToasts.getState().dismiss(id)
}
