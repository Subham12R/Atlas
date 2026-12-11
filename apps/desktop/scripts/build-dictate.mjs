// Compiles the macOS speech helper (native/dictate.swift) into .native-build/atlas-dictate.
// The packaged Mac app ships it as resources/bin/atlas-dictate (electron-builder.yml).
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') {
  console.log('build-dictate: not macOS, skipping')
  process.exit(0)
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, '.native-build', 'atlas-dictate')
mkdirSync(dirname(out), { recursive: true })
execFileSync('swiftc', ['-O', '-swift-version', '5', '-target', 'arm64-apple-macos13',
  join(root, 'native', 'dictate.swift'), '-o', out], { stdio: 'inherit' })
console.log(`build-dictate: wrote ${out}`)
