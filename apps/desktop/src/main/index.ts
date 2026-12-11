import { app, shell, BrowserWindow, ipcMain, dialog, session, type IpcMainInvokeEvent } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { basename, join } from 'path'
import { pathToFileURL } from 'url'
import bcrypt from 'bcryptjs'
import { writeFile, rm, readFile, mkdir, rename, open, lstat } from 'fs/promises'
import { tmpdir } from 'os'
import { randomBytes, randomUUID } from 'crypto'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { getFreeLoopbackPort } from './loopback-port.mjs'
import { resolveDestinationSelection, saveDocumentAtomically, validateDraftFilename } from './document-save.mjs'
import { isExternalWebUrl } from './external-url.mjs'
import { isTrustedRendererUrl } from './renderer-origin.mjs'
import icon from '../../resources/icon.png?asset'
import { checkOllamaHealth, createLocalRuntimeManager } from './localRuntime'
import { checkForUpdate, type UpdateTargets } from './updateCheck'
import { dictate, dictateHelper } from './dictate'

interface DocumentSaveRequest {
  draftId: string
  filename: string
  content: string
  destinationToken: string
  overwrite?: boolean
}

interface ExportPdfResult {
  ok: boolean
  path?: string
  canceled?: boolean
}

interface Profile {
  name: string
  avatarDataUrl: string | null
  memoryPrompt?: string
  responseStyle?: string
  email?: string
}

interface RegisterProfile {
  name: string
  avatarDataUrl: string | null
  // Optional: onboarding only asks for a name; app lock is opt-in from Profile.
  email?: string
  password?: string
}

// Users are keyed by email; a profile created without one uses this key, which
// is never shown to the user or sent to a model.
const LOCAL_ACCOUNT_KEY = 'local'

interface User {
  email: string
  passwordHash: string
  name: string
  avatarDataUrl: string | null
  memoryPrompt?: string
  responseStyle?: string
}

const documentDestinations = new Map<string, {
  draftId: string; filename: string; filePath: string; expiresAt: number
}>()
const savedDocuments = new Map<string, { path: string; hash: string }>()
const DOCUMENT_DESTINATION_TTL_MS = 15 * 60 * 1000

function pruneDocumentDestinations(): void {
  const now = Date.now()
  for (const [token, destination] of documentDestinations) {
    if (destination.expiresAt <= now) documentDestinations.delete(token)
  }
  while (documentDestinations.size > 32) {
    documentDestinations.delete(documentDestinations.keys().next().value!)
  }
}

const DEFAULT_PROFILE: Profile = {
  name: '',
  avatarDataUrl: null,
  memoryPrompt: '',
  responseStyle: 'default'
}

let currentSessionEmail: string | null = null

function usersDbPath(): string {
  return join(app.getPath('userData'), 'users.db.json')
}

function sessionPath(): string {
  return join(app.getPath('userData'), 'session.json')
}

function chatsPath(): string {
  return join(app.getPath('userData'), 'chats.json')
}

function attachmentsDir(): string {
  return join(app.getPath('userData'), 'attachments')
}

// Images (uploaded or generated) are written to disk and only a file path is
// kept in chat history -- inlining base64 into chats.json would bloat that
// file fast (a handful of images = many MB in one JSON blob).
async function saveImageAttachment(base64: string, mime: string): Promise<string> {
  await mkdir(attachmentsDir(), { recursive: true })
  const ext = mime.split('/')[1] || 'png'
  const filePath = join(attachmentsDir(), `${randomUUID()}.${ext}`)
  await writeFile(filePath, Buffer.from(base64, 'base64'))
  return filePath
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const tempPath = `${filePath}.tmp`
  await writeFile(tempPath, JSON.stringify(data), 'utf-8')
  await rename(tempPath, filePath)
}

async function getUsers(): Promise<User[]> {
  try {
    const raw = await readFile(usersDbPath(), 'utf-8')
    return JSON.parse(raw)
  } catch {
    return []
  }
}

async function saveUsers(users: User[]): Promise<void> {
  await mkdir(app.getPath('userData'), { recursive: true })
  await writeJsonAtomic(usersDbPath(), users)
}

async function getSessionEmail(): Promise<string | null> {
  try {
    const raw = await readFile(sessionPath(), 'utf-8')
    const data = JSON.parse(raw)
    return data.email || null
  } catch {
    return null
  }
}

async function saveSession(email: string | null): Promise<void> {
  await mkdir(app.getPath('userData'), { recursive: true })
  await writeJsonAtomic(sessionPath(), { email })
}

const DEVELOPMENT_BACKEND_URL = 'http://127.0.0.1:8000'
let backendUrl: string | null = null
let backendToken: string | null = null
let backendProcess: ChildProcess | null = null
let rendererEntryUrl: string | null = null

const localRuntime = createLocalRuntimeManager({
  platform: process.platform,
  arch: process.arch,
  launch: (command, args, options) => spawn(command, args, options),
  healthCheck: checkOllamaHealth,
  delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: Date.now
})

function assertTrustedMainFrame(event: IpcMainInvokeEvent): void {
  const window = BrowserWindow.fromWebContents(event.sender)
  const frame = event.senderFrame
  if (
    !window ||
    frame !== window.webContents.mainFrame ||
    !isTrustedRendererUrl(frame?.url, rendererEntryUrl)
  ) {
    throw new Error('Unauthorized frame')
  }
}

async function waitForBackend(timeoutMs = 60_000): Promise<boolean> {
  const url = backendUrl
  if (!url || !backendToken) return false

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/providers`, {
        headers: { Authorization: `Bearer ${backendToken}` }
      })
      if (response.ok) return true
    } catch {
      // The bundled server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return false
}

async function startEmbeddedBackend(): Promise<void> {
  if (is.dev) {
    backendUrl = DEVELOPMENT_BACKEND_URL
    backendToken = process.env.ATLAS_API_TOKEN || null
    if (!backendToken) console.error('Set ATLAS_API_TOKEN in both dev server and desktop environments')
    return
  }
  if (backendProcess) return

  const executable = process.platform === 'win32' ? 'atlas-server.exe' : 'atlas-server'
  const serverPath = join(process.resourcesPath, 'server', executable)
  if (!existsSync(serverPath)) {
    console.error(`Embedded Atlas server is missing: ${serverPath}`)
    return
  }

  const port = await getFreeLoopbackPort()
  backendUrl = `http://127.0.0.1:${port}`
  backendToken = randomBytes(32).toString('hex')
  const dataPath = app.getPath('userData')
  await mkdir(dataPath, { recursive: true })
  const log = await open(join(dataPath, 'atlas-server.log'), 'a')
  backendProcess = spawn(serverPath, [], {
    cwd: dataPath,
    env: {
      ...process.env,
      ATLAS_PORT: String(port),
      ATLAS_API_TOKEN: backendToken,
      BRAIN_DB_PATH: join(dataPath, 'brain.db'),
      // Downloaded once (EmbeddingGemma 2, ~350 MB) and kept with the user's data.
      ATLAS_MODELS_DIR: join(dataPath, 'models'),
      CHATS_DB_PATH: join(dataPath, 'chats.db'),
      CREDENTIALS_DB_PATH: join(dataPath, 'credentials.db')
    },
    stdio: ['ignore', log.fd, log.fd]
  })
  backendProcess.once('exit', (code) => {
    log.close().catch(() => {})
    console.error(`Embedded Atlas server exited with code ${code}`)
    backendProcess = null
    backendUrl = null
    backendToken = null
  })

  if (!(await waitForBackend())) {
    console.error(
      `Embedded Atlas server did not become ready; see ${join(dataPath, 'atlas-server.log')}`
    )
  }
}

function stopEmbeddedBackend(): void {
  backendProcess?.kill()
  backendProcess = null
}

async function getChats(): Promise<unknown[]> {
  let backendChats: unknown[] = []
  let fetchFailed = true

  // The renderer asks for chats immediately on startup. Retry while the
  // embedded server is coming online instead of returning an empty fallback
  // that could overwrite the persisted SQLite library.
  if (backendUrl && backendToken) {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        const res = await fetch(`${backendUrl}/chats`, {
          headers: { Authorization: `Bearer ${backendToken}` }
        })
        if (res.ok) {
          backendChats = (await res.json()) as unknown[]
          fetchFailed = false
          break
        }
      } catch (err) {
        if (attempt === 9) console.error('Failed to connect to backend for chats', err)
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }

  if (!fetchFailed) {
    if (backendChats.length === 0) {
      try {
        const raw = await readFile(chatsPath(), 'utf-8')
        const localChats = JSON.parse(raw) as unknown[]
        if (localChats.length > 0) {
          console.log('Migrating legacy chats.json to backend SQLite database...')
          await setChats(localChats)
          await rm(chatsPath(), { force: true })
          return localChats
        }
      } catch {
        // legacy file not found or already migrated
      }
    }
    return backendChats
  }

  // Fallback if local backend is offline
  try {
    const raw = await readFile(chatsPath(), 'utf-8')
    return JSON.parse(raw) as unknown[]
  } catch {
    return []
  }
}

async function setChats(chats: unknown[]): Promise<void> {
  // Sync to backend SQLite
  if (backendUrl && backendToken) {
    try {
      const res = await fetch(`${backendUrl}/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${backendToken}` },
        body: JSON.stringify(chats)
      })
      if (res.ok) {
        // Keep a durable fallback snapshot as well. This protects chat history
        // if the app is closed while the embedded backend is restarting.
        await mkdir(app.getPath('userData'), { recursive: true })
        await writeJsonAtomic(chatsPath(), chats)
        return
      }
    } catch (err) {
      console.error('Failed to sync chats to backend', err)
    }
  }

  // Double write to local chats.json as local fallback backup
  try {
    await mkdir(app.getPath('userData'), { recursive: true })
    await writeJsonAtomic(chatsPath(), chats)
  } catch (err) {
    console.error('Failed to write chats fallback backup', err)
  }
}

async function getProfile(): Promise<Profile> {
  if (!currentSessionEmail) {
    return DEFAULT_PROFILE
  }
  const users = await getUsers()
  const user = users.find((u) => u.email.toLowerCase() === currentSessionEmail?.toLowerCase())
  if (!user) return DEFAULT_PROFILE
  return {
    name: user.name,
    avatarDataUrl: user.avatarDataUrl,
    memoryPrompt: user.memoryPrompt || '',
    responseStyle: user.responseStyle || 'default',
    ...(user.email !== LOCAL_ACCOUNT_KEY ? { email: user.email } : {})
  }
}

async function setProfile(profile: Profile): Promise<void> {
  const users = await getUsers()
  let emailToUpdate = currentSessionEmail || profile.email
  if (!emailToUpdate && users.length > 0) {
    emailToUpdate = profile.email
  }

  if (!emailToUpdate) return

  const index = users.findIndex((u) => u.email.toLowerCase() === emailToUpdate?.toLowerCase())
  if (index !== -1) {
    users[index] = {
      ...users[index],
      name: profile.name,
      avatarDataUrl: profile.avatarDataUrl,
      memoryPrompt: profile.memoryPrompt || users[index].memoryPrompt || '',
      responseStyle: profile.responseStyle || users[index].responseStyle || 'default'
    }
    await saveUsers(users)
  } else if (profile.email) {
    const newUser: User = {
      email: profile.email,
      name: profile.name,
      avatarDataUrl: profile.avatarDataUrl,
      passwordHash: '',
      memoryPrompt: profile.memoryPrompt || '',
      responseStyle: profile.responseStyle || 'default'
    }
    users.push(newUser)
    await saveUsers(users)
    currentSessionEmail = profile.email
    await saveSession(currentSessionEmail)
  }
}

async function hasAppPassword(): Promise<boolean> {
  const users = await getUsers()
  // Signed in: only this profile's own lock matters. Signed out (after Logout):
  // any locked profile needs its credentials before the app opens.
  if (currentSessionEmail) {
    const user = users.find((u) => u.email.toLowerCase() === currentSessionEmail?.toLowerCase())
    if (user) return Boolean(user.passwordHash)
  }
  return users.some((user) => Boolean(user.passwordHash))
}

async function setAppPassword(password: string | null): Promise<void> {
  if (!currentSessionEmail) {
    throw new Error('No active user session')
  }
  const users = await getUsers()
  const index = users.findIndex((u) => u.email.toLowerCase() === currentSessionEmail?.toLowerCase())
  if (index !== -1) {
    if (password === null) {
      users[index].passwordHash = ''
    } else {
      users[index].passwordHash = bcrypt.hashSync(password, 10)
    }
    await saveUsers(users)
  }
}

async function verifyAppPassword(password: string): Promise<boolean> {
  if (!currentSessionEmail) return false
  const users = await getUsers()
  const user = users.find((u) => u.email.toLowerCase() === currentSessionEmail?.toLowerCase())
  if (!user || !user.passwordHash) return false
  return bcrypt.compareSync(password, user.passwordHash)
}

async function loginUser(email: string, password: string): Promise<boolean> {
  const users = await getUsers()
  const user = users.find((u) => u.email.toLowerCase() === email.toLowerCase())
  if (!user || !user.passwordHash) return false
  const match = bcrypt.compareSync(password, user.passwordHash)
  if (match) {
    currentSessionEmail = user.email
    await saveSession(currentSessionEmail)
    return true
  }
  return false
}

async function logoutUser(): Promise<void> {
  currentSessionEmail = null
  await saveSession(null)
}

async function deleteAccount(): Promise<void> {
  if (!currentSessionEmail) return
  const users = await getUsers()
  const remaining = users.filter(
    (u) => u.email.toLowerCase() !== currentSessionEmail?.toLowerCase()
  )
  await saveUsers(remaining)
  currentSessionEmail = null
  await saveSession(null)
}

async function registerUser(profile: RegisterProfile): Promise<boolean> {
  const users = await getUsers()
  const email = profile.email?.trim().toLowerCase() || LOCAL_ACCOUNT_KEY
  const index = users.findIndex((u) => u.email.toLowerCase() === email)
  if (index !== -1) {
    // Re-running onboarding (e.g. after account deletion) replaces an unlocked local profile.
    if (email !== LOCAL_ACCOUNT_KEY || users[index].passwordHash) return false
    users.splice(index, 1)
  }

  const passwordHash = profile.password ? bcrypt.hashSync(profile.password, 10) : ''
  const newUser: User = {
    email,
    name: profile.name,
    avatarDataUrl: profile.avatarDataUrl,
    passwordHash,
    memoryPrompt: '',
    responseStyle: 'default'
  }
  users.push(newUser)
  await saveUsers(users)
  currentSessionEmail = newUser.email
  await saveSession(currentSessionEmail)
  return true
}

async function chooseDocumentDestination(draftId: string, filename: string): Promise<
  { canceled: true } | { canceled: false; token: string; path: string; exists: boolean }
> {
  validateDraftFilename(filename)
  if (!/^[a-f0-9]{32}$/.test(draftId)) throw new TypeError('invalid draft ID')
  const selection = await dialog.showSaveDialog({
    title: 'Save document draft',
    defaultPath: filename,
    filters: [{ name: 'Markdown', extensions: ['md'] }],
    properties: []
  })
  const filePath = resolveDestinationSelection(selection)
  if (!filePath) return { canceled: true as const }
  validateDraftFilename(basename(filePath))
  pruneDocumentDestinations()
  const token = randomUUID()
  documentDestinations.set(token, {
    draftId, filename, filePath, expiresAt: Date.now() + DOCUMENT_DESTINATION_TTL_MS
  })
  pruneDocumentDestinations()
  let exists = false
  try {
    await lstat(filePath)
    exists = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return { canceled: false as const, token, path: filePath, exists }
}

async function saveDocument(request: DocumentSaveRequest): Promise<
  { status: 'saved' | 'exists'; path: string; duplicate?: boolean }
> {
  pruneDocumentDestinations()
  const selected = documentDestinations.get(request.destinationToken)
  if (!selected || selected.draftId !== request.draftId || selected.filename !== request.filename) {
    const previous = savedDocuments.get(request.draftId)
    if (!previous) throw new TypeError('document destination was not selected')
    return saveDocumentAtomically({
      draftId: request.draftId, filename: request.filename, content: request.content,
      destination: previous.path, overwrite: false, saved: savedDocuments
    })
  }
  const result = await saveDocumentAtomically({
    draftId: request.draftId, filename: request.filename, content: request.content,
    destination: selected.filePath, overwrite: request.overwrite === true, saved: savedDocuments
  })
  if (result.status === 'saved') documentDestinations.delete(request.destinationToken)
  return result
}

async function exportHtmlToPdf(html: string): Promise<ExportPdfResult> {
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Export chat as PDF',
    defaultPath: 'chat.pdf',
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  })
  if (canceled || !filePath) return { ok: false, canceled: true }

  // A data: URL has practical size limits that a long chat (e.g. with a CSV
  // dump inlined) can exceed -- write to a temp file instead, which doesn't.
  const tempHtmlPath = join(tmpdir(), `secondbrain-export-${randomUUID()}.html`)
  await writeFile(tempHtmlPath, html, 'utf-8')

  const pdfWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  try {
    await pdfWindow.loadFile(tempHtmlPath)
    const buffer = await pdfWindow.webContents.printToPDF({})
    await writeFile(filePath, buffer)
    return { ok: true, path: filePath }
  } finally {
    pdfWindow.destroy()
    await rm(tempHtmlPath, { force: true })
  }
}

// Document studio: render the LLM-written article to PDF bytes for the in-app viewer.
// The page is untrusted model output, so it renders with scripts off, in its own session
// that refuses every request except the temp file itself.
const PDF_PARTITION = 'atlas-doc-render'
let pdfSessionReady = false

async function renderHtmlToPdf(html: string): Promise<Uint8Array> {
  if (typeof html !== 'string' || html.length > 2_000_000) throw new Error('Document is too large to render.')
  const tempHtmlPath = join(tmpdir(), `atlas-doc-${randomUUID()}.html`)
  await writeFile(tempHtmlPath, html, 'utf-8')
  const pdfSession = session.fromPartition(PDF_PARTITION)
  if (!pdfSessionReady) {
    pdfSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !details.url.startsWith('file://') || !details.url.includes('atlas-doc-') })
    })
    pdfSessionReady = true
  }
  const pdfWindow = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, javascript: false, partition: PDF_PARTITION, webSecurity: true }
  })
  try {
    await pdfWindow.loadFile(tempHtmlPath)
    const buffer = await pdfWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'Letter',
      margins: { marginType: 'custom', top: 0.6, bottom: 0.6, left: 0.7, right: 0.7 }
    })
    return new Uint8Array(buffer)
  } finally {
    pdfWindow.destroy()
    await rm(tempHtmlPath, { force: true })
  }
}

async function savePdfBytes(bytes: Uint8Array, name: string): Promise<ExportPdfResult> {
  const safe = (typeof name === 'string' ? name : 'document').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'document'
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Save document as PDF',
    defaultPath: `${safe}.pdf`,
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  })
  if (canceled || !filePath) return { ok: false, canceled: true }
  await writeFile(filePath, Buffer.from(bytes))
  return { ok: true, path: filePath }
}

function createWindow(): void {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    show: false,
    autoHideMenuBar: true,
    frame: false,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      webSecurity: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isTrustedRendererUrl(targetUrl, rendererEntryUrl)) event.preventDefault()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isExternalWebUrl(details.url)) {
      void shell.openExternal(details.url).catch(() => console.warn('Could not open external web link'))
    }
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    rendererEntryUrl = process.env['ELECTRON_RENDERER_URL']
    mainWindow.loadURL(rendererEntryUrl)
  } else {
    const entryPath = join(__dirname, '../renderer/index.html')
    rendererEntryUrl = pathToFileURL(entryPath).href
    mainWindow.loadFile(entryPath)
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(async () => {
  currentSessionEmail = await getSessionEmail()
  await startEmbeddedBackend()
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.electron')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // IPC test
  ipcMain.on('ping', () => console.log('pong'))

  ipcMain.handle('export-pdf', (_event, html: string) => exportHtmlToPdf(html))
  ipcMain.handle('docs:render-pdf', (event, html: unknown) => {
    assertTrustedMainFrame(event)
    return renderHtmlToPdf(typeof html === 'string' ? html : '')
  })
  ipcMain.handle('docs:save-pdf', (event, bytes: unknown, name: unknown) => {
    assertTrustedMainFrame(event)
    if (!(bytes instanceof Uint8Array)) throw new Error('Expected PDF bytes')
    return savePdfBytes(bytes, typeof name === 'string' ? name : 'document')
  })
  ipcMain.handle('voice:apple-available', (event) => {
    assertTrustedMainFrame(event)
    return dictateHelper() !== null
  })
  ipcMain.handle('voice:dictate', (event, wav: unknown, locale: unknown) => {
    assertTrustedMainFrame(event)
    if (!(wav instanceof Uint8Array) || wav.byteLength > 50 * 1024 * 1024) throw new Error('Expected WAV audio')
    return dictate(wav, typeof locale === 'string' ? locale : undefined)
  })
  ipcMain.handle('choose-folder', async (event, title: unknown) => {
    assertTrustedMainFrame(event)
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: typeof title === 'string' ? title.slice(0, 120) : 'Choose a folder',
      properties: ['openDirectory', 'createDirectory']
    })
    return canceled ? null : (filePaths[0] ?? null)
  })
  ipcMain.handle('choose-document-destination', (event, draftId: string, filename: string) => {
    assertTrustedMainFrame(event)
    return chooseDocumentDestination(draftId, filename)
  })
  ipcMain.handle('save-document', (event, request: DocumentSaveRequest) => {
    assertTrustedMainFrame(event)
    return saveDocument(request)
  })
  ipcMain.handle('get-backend-connection', (event) => {
    assertTrustedMainFrame(event)
    return backendUrl && backendToken ? { url: backendUrl, token: backendToken } : null
  })
  ipcMain.handle('get-profile', () => getProfile())
  ipcMain.handle('set-profile', (_event, profile: Profile) => setProfile(profile))
  ipcMain.handle('has-app-password', () => hasAppPassword())
  ipcMain.handle('set-app-password', (_event, password: string | null) => setAppPassword(password))
  ipcMain.handle('verify-app-password', (_event, password: string) => verifyAppPassword(password))
  ipcMain.handle('local-runtime:status', (event, runtimeId: unknown) => {
    assertTrustedMainFrame(event)
    return localRuntime.status(typeof runtimeId === 'string' ? runtimeId : '')
  })
  ipcMain.handle('local-runtime:start', (event, runtimeId: unknown) => {
    assertTrustedMainFrame(event)
    return localRuntime.start(typeof runtimeId === 'string' ? runtimeId : '')
  })
  ipcMain.handle('local-runtime:stop', (event, runtimeId: unknown) => {
    assertTrustedMainFrame(event)
    return localRuntime.stop(typeof runtimeId === 'string' ? runtimeId : '')
  })
  let updateTargets: UpdateTargets | null = null
  ipcMain.handle('update:check', async (event) => {
    assertTrustedMainFrame(event)
    const { result, targets } = await checkForUpdate(app.getVersion(), process.platform)
    updateTargets = targets
    return result
  })
  // The renderer names which link it wants; the URL itself always comes from the last check.
  ipcMain.handle('update:open', async (event, kind: unknown) => {
    assertTrustedMainFrame(event)
    const url = kind === 'download' ? updateTargets?.downloadUrl : updateTargets?.releaseUrl
    if (!url || !isExternalWebUrl(url)) return false
    await shell.openExternal(url)
    return true
  })
  ipcMain.handle('get-chats', () => getChats())
  ipcMain.handle('set-chats', (_event, chats: unknown[]) => setChats(chats))
  ipcMain.handle('login-user', (_event, email, password) => loginUser(email, password))
  ipcMain.handle('logout-user', () => logoutUser())
  ipcMain.handle('register-user', (_event, profile) => registerUser(profile))
  ipcMain.handle('delete-account', () => deleteAccount())
  ipcMain.handle('save-image', (_event, base64: string, mime: string) =>
    saveImageAttachment(base64, mime)
  )

  ipcMain.on('window-minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.minimize()
  })
  ipcMain.on('window-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win) {
      if (win.isMaximized()) {
        win.unmaximize()
      } else {
        win.maximize()
      }
    }
  })
  ipcMain.on('window-close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.close()
  })
  ipcMain.handle('set-fullscreen', (event, flag: boolean) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.setFullScreen(flag)
  })

  createWindow()

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
let quittingAfterRuntimeCleanup = false
app.on('before-quit', (event) => {
  if (quittingAfterRuntimeCleanup) {
    stopEmbeddedBackend()
    return
  }
  event.preventDefault()
  quittingAfterRuntimeCleanup = true
  void localRuntime
    .shutdown()
    .then((stopped) => {
      if (!stopped) console.error('Managed Ollama did not exit during app shutdown.')
    })
    .catch((error: unknown) => {
      console.error('Failed to stop managed Ollama during app shutdown.', error)
    })
    .finally(() => {
      stopEmbeddedBackend()
      app.quit()
    })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
