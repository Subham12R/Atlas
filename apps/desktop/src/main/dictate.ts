import { app } from 'electron'
import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'

/* macOS built-in speech recognition through the bundled native helper (native/dictate.swift).
   The helper runs as a child of Atlas, so macOS asks for Speech Recognition permission once, under
   Atlas's name (NSSpeechRecognitionUsageDescription in electron-builder.yml). */

export type DictateResult = { text: string } | { error: string; code: string }

export function dictateHelper(): string | null {
  if (process.platform !== 'darwin') return null
  const path = app.isPackaged
    ? join(process.resourcesPath, 'bin', 'atlas-dictate')
    : join(app.getAppPath(), '.native-build', 'atlas-dictate')
  return existsSync(path) ? path : null
}

export async function dictate(wav: Uint8Array, locale?: string): Promise<DictateResult> {
  const helper = dictateHelper()
  if (!helper) {
    return { error: app.isPackaged ? 'macOS speech recognition is missing from this build.'
      : 'Run `node scripts/build-dictate.mjs` to build the speech helper.', code: 'missing' }
  }
  const file = join(tmpdir(), `atlas-dictate-${randomUUID()}.wav`)
  await writeFile(file, wav)
  try {
    const args = [file, ...(locale && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(locale) ? [locale] : [])]
    const { stdout, signal } = await new Promise<{ stdout: string; signal: NodeJS.Signals | null }>((resolve) => {
      execFile(helper, args, { timeout: 120_000, maxBuffer: 1 << 20 }, (error, out) => {
        resolve({ stdout: String(out ?? ''), signal: (error as { signal?: NodeJS.Signals } | null)?.signal ?? null })
      })
    })
    const line = stdout.trim().split('\n').pop() ?? ''
    try {
      const parsed = JSON.parse(line) as Partial<{ text: string; error: string; code: string }>
      if (typeof parsed.text === 'string') return { text: parsed.text }
      if (parsed.error) return { error: parsed.error, code: parsed.code ?? 'failed' }
    } catch {
      // Fall through: the helper was killed before printing.
    }
    // macOS ends a process that asks for speech access from an app without a usage description:
    // the development Electron binary. The installed Atlas app has it.
    return signal === 'SIGABRT' || signal === 'SIGKILL'
      ? { error: 'macOS speech recognition works in the installed Atlas app. In development, use Whisper.', code: 'needs_app' }
      : { error: 'macOS speech recognition stopped unexpectedly.', code: 'failed' }
  } finally {
    await rm(file, { force: true })
  }
}
