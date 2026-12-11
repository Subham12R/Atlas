import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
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

// Custom APIs for renderer
const api = {
  exportPdf: (html: string): Promise<{ ok: boolean; path?: string; canceled?: boolean }> =>
    ipcRenderer.invoke('export-pdf', html),
  renderPdf: (html: string): Promise<Uint8Array> => ipcRenderer.invoke('docs:render-pdf', html),
  savePdf: (bytes: Uint8Array, name: string): Promise<{ ok: boolean; path?: string; canceled?: boolean }> =>
    ipcRenderer.invoke('docs:save-pdf', bytes, name),
  chooseFolder: (title?: string): Promise<string | null> => ipcRenderer.invoke('choose-folder', title),
  appleSpeechAvailable: (): Promise<boolean> => ipcRenderer.invoke('voice:apple-available'),
  dictate: (wav: Uint8Array, locale?: string): Promise<{ text: string } | { error: string; code: string }> =>
    ipcRenderer.invoke('voice:dictate', wav, locale),
  chooseDocumentDestination: (draftId: string, filename: string): Promise<
    { canceled: true } | { canceled: false; token: string; path: string; exists: boolean }
  > => ipcRenderer.invoke('choose-document-destination', draftId, filename),
  saveDocument: (request: {
    draftId: string; filename: string; content: string; destinationToken: string; overwrite?: boolean
  }): Promise<{ status: 'saved' | 'exists'; path: string; duplicate?: boolean }> =>
    ipcRenderer.invoke('save-document', request),
  getBackendConnection: (): Promise<{ url: string; token: string } | null> =>
    ipcRenderer.invoke('get-backend-connection'),
  getProfile: (): Promise<Profile> => ipcRenderer.invoke('get-profile'),
  setProfile: (profile: Profile): Promise<void> => ipcRenderer.invoke('set-profile', profile),
  hasAppPassword: (): Promise<boolean> => ipcRenderer.invoke('has-app-password'),
  setAppPassword: (password: string | null): Promise<void> =>
    ipcRenderer.invoke('set-app-password', password),
  verifyAppPassword: (password: string): Promise<boolean> =>
    ipcRenderer.invoke('verify-app-password', password),
  getLocalRuntimeStatus: (runtimeId: LocalRuntimeId): Promise<LocalRuntimeStatus> =>
    ipcRenderer.invoke('local-runtime:status', runtimeId),
  startLocalRuntime: (runtimeId: LocalRuntimeId): Promise<LocalRuntimeStatus> =>
    ipcRenderer.invoke('local-runtime:start', runtimeId),
  stopLocalRuntime: (runtimeId: LocalRuntimeId): Promise<LocalRuntimeStatus> =>
    ipcRenderer.invoke('local-runtime:stop', runtimeId),
  checkForUpdate: (): Promise<UpdateResult> => ipcRenderer.invoke('update:check'),
  openUpdate: (kind: 'release' | 'download'): Promise<boolean> => ipcRenderer.invoke('update:open', kind),
  getChats: (): Promise<unknown[]> => ipcRenderer.invoke('get-chats'),
  setChats: (chats: unknown[]): Promise<void> => ipcRenderer.invoke('set-chats', chats),
  minimizeWindow: (): void => ipcRenderer.send('window-minimize'),
  maximizeWindow: (): void => ipcRenderer.send('window-maximize'),
  closeWindow: (): void => ipcRenderer.send('window-close'),
  setFullscreen: (flag: boolean): Promise<void> => ipcRenderer.invoke('set-fullscreen', flag),
  loginUser: (email: string, password: string): Promise<boolean> =>
    ipcRenderer.invoke('login-user', email, password),
  logoutUser: (): Promise<void> => ipcRenderer.invoke('logout-user'),
  registerUser: (profile: RegisterProfile): Promise<boolean> =>
    ipcRenderer.invoke('register-user', profile),
  deleteAccount: (): Promise<void> => ipcRenderer.invoke('delete-account'),
  saveImage: (base64: string, mime: string): Promise<string> =>
    ipcRenderer.invoke('save-image', base64, mime)
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
