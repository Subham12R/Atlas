import { ElectronAPI } from '@electron-toolkit/preload'
import type { LocalRuntimeId, LocalRuntimeStatus } from '../shared/localRuntime'
import type { UpdateResult } from '../shared/update'

export interface Profile {
  name: string
  avatarDataUrl: string | null
  memoryPrompt?: string
  responseStyle?: string
  email?: string
}

export interface RegisterProfile {
  name: string
  avatarDataUrl: string | null
  /** Optional: onboarding creates a name-only profile; app lock is set later in Profile. */
  email?: string
  password?: string
}

export interface Api {
  exportPdf: (html: string) => Promise<{ ok: boolean; path?: string; canceled?: boolean }>
  /** Render document HTML to PDF bytes (scripts off, network blocked). */
  renderPdf: (html: string) => Promise<Uint8Array>
  /** Ask where to save, then write the PDF bytes there. */
  savePdf: (bytes: Uint8Array, name: string) => Promise<{ ok: boolean; path?: string; canceled?: boolean }>
  chooseFolder: (title?: string) => Promise<string | null>
  appleSpeechAvailable: () => Promise<boolean>
  dictate: (wav: Uint8Array, locale?: string) => Promise<{ text: string } | { error: string; code: string }>
  chooseDocumentDestination: (draftId: string, filename: string) => Promise<
    { canceled: true } | { canceled: false; token: string; path: string; exists: boolean }
  >
  saveDocument: (request: {
    draftId: string; filename: string; content: string; destinationToken: string; overwrite?: boolean
  }) => Promise<{ status: 'saved' | 'exists'; path: string; duplicate?: boolean }>
  getBackendConnection: () => Promise<{ url: string; token: string } | null>
  getProfile: () => Promise<Profile>
  setProfile: (profile: Profile) => Promise<void>
  hasAppPassword: () => Promise<boolean>
  setAppPassword: (password: string | null) => Promise<void>
  verifyAppPassword: (password: string) => Promise<boolean>
  getLocalRuntimeStatus: (runtimeId: LocalRuntimeId) => Promise<LocalRuntimeStatus>
  startLocalRuntime: (runtimeId: LocalRuntimeId) => Promise<LocalRuntimeStatus>
  stopLocalRuntime: (runtimeId: LocalRuntimeId) => Promise<LocalRuntimeStatus>
  checkForUpdate: () => Promise<UpdateResult>
  openUpdate: (kind: 'release' | 'download') => Promise<boolean>
  getChats: () => Promise<unknown[]>
  setChats: (chats: unknown[]) => Promise<void>
  minimizeWindow: () => void
  maximizeWindow: () => void
  closeWindow: () => void
  setFullscreen: (flag: boolean) => Promise<void>

  // Auth APIs
  loginUser: (email: string, password: string) => Promise<boolean>
  logoutUser: () => Promise<void>
  registerUser: (profile: RegisterProfile) => Promise<boolean>
  deleteAccount: () => Promise<void>
  saveImage: (base64: string, mime: string) => Promise<string>
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: Api
  }
}
