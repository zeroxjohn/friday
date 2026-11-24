// The Electron binary for dev runs. On macOS, the menu bar and the Dock take the app's name from the bundle's
// Info.plist, which says "Electron" in the stock binary. Dev runs use a copy named friday: an APFS clone of
// Electron.app (cp -c, no extra disk space) with CFBundleName set and an ad hoc signature, rebuilt when Electron
// changes. Packaged builds get the name from electron-builder.yml.
//   node scripts/electron-app.mjs     run friday from dist/ with the renamed binary (pnpm start)
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

export async function electronBinary() {
  const stock = (await import('electron')).default
  if (process.platform !== 'darwin') return stock
  const app = stock.slice(0, stock.indexOf('.app/') + 4)
  const version = readFileSync(join(dirname(app), 'version'), 'utf8').trim()
  const dest = join(root, 'node_modules', '.friday-dev', 'friday.app')
  const stamp = join(dirname(dest), 'stamp')
  const binary = join(dest, 'Contents', 'MacOS', 'Electron')
  if (existsSync(binary) && existsSync(stamp) && readFileSync(stamp, 'utf8') === version) return binary
  rmSync(dirname(dest), { recursive: true, force: true })
  mkdirSync(dirname(dest), { recursive: true })
  try {
    execFileSync('cp', ['-cR', app, dest])
  } catch {
    execFileSync('cp', ['-R', app, dest])
  }
  const plist = join(dest, 'Contents', 'Info.plist')
  for (const key of ['CFBundleName', 'CFBundleDisplayName']) execFileSync('plutil', ['-replace', key, '-string', 'friday', plist])
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', dest], { stdio: 'ignore' })
  writeFileSync(stamp, version)
  return binary
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const child = spawn(await electronBinary(), ['.'], { cwd: root, stdio: 'inherit' })
  child.on('exit', (code) => process.exit(code ?? 0))
}
