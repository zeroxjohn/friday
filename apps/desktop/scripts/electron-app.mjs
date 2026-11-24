// The Electron binary for dev runs. On macOS, the menu bar and the Dock take the app's name from the bundle's
// Info.plist, which says "Electron" in the stock binary. Dev runs use a copy named friday: an APFS clone of
// Electron.app (cp -c, no extra disk space) with CFBundleName set and an ad hoc signature, rebuilt when Electron
// changes. Packaged builds get the name from electron-builder.yml.
//   node scripts/electron-app.mjs     run friday from dist/ with the renamed binary (pnpm start)
//
// Nothing here may stop a dev run. If the clone cannot be made or signed — a copy that is stale or half written, an
// extended attribute that codesign refuses ("resource fork, Finder information, or similar detritus not allowed"), a
// tool that is missing — friday prints what happened and runs the stock Electron instead, so the window still opens and
// the only loss is the name in the menu bar.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const say = (msg) => process.stderr.write('[friday] ' + msg + '\n')

/** Runs a command and returns { ok, output }: the tools here report their reason on stderr, so it is always kept. */
function attempt(file, args) {
  try {
    const out = execFileSync(file, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
    return { ok: true, output: String(out ?? '') }
  } catch (err) {
    const e = err
    const output = [e?.stderr, e?.stdout, e?.message].filter((v) => typeof v === 'string' && v.trim()).join('\n').trim()
    return { ok: false, output }
  }
}

/** The clone is only usable when its binary, its plist and its signature are all there and its stamp matches. */
function cloneIsGood(dest, binary, stamp, version) {
  if (!existsSync(binary) || !existsSync(stamp)) return false
  try {
    if (readFileSync(stamp, 'utf8').trim() !== version) return false
  } catch {
    return false
  }
  const plist = join(dest, 'Contents', 'Info.plist')
  if (!existsSync(plist)) return false
  const verified = attempt('codesign', ['--verify', '--deep', '--strict', dest])
  return verified.ok
}

/**
 * The renamed friday.app, or the stock Electron when the clone cannot be built. The second return is what went wrong,
 * for the caller to print once.
 */
export async function electronBinaryWithReport() {
  const stock = (await import('electron')).default
  if (process.platform !== 'darwin') return { binary: stock, problem: null }
  const app = stock.slice(0, stock.indexOf('.app/') + 4)
  const version = readFileSync(join(dirname(app), 'version'), 'utf8').trim()
  const dir = join(root, 'node_modules', '.friday-dev')
  const dest = join(dir, 'friday.app')
  const stamp = join(dir, 'stamp')
  const binary = join(dest, 'Contents', 'MacOS', 'Electron')
  if (cloneIsGood(dest, binary, stamp, version)) return { binary, problem: null }

  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  let copied = attempt('cp', ['-cR', app, dest])
  if (!copied.ok) {
    // a filesystem without APFS clones (an external drive, a network share): copy whole
    rmSync(dest, { recursive: true, force: true })
    copied = attempt('cp', ['-R', app, dest])
  }
  if (!copied.ok) return { binary: stock, problem: 'could not copy Electron.app: ' + copied.output }

  const plist = join(dest, 'Contents', 'Info.plist')
  for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
    const r = attempt('plutil', ['-replace', key, '-string', 'friday', plist])
    if (!r.ok) return { binary: stock, problem: 'could not rename the copy (' + key + '): ' + r.output }
  }

  // A copy made after a download or an unzip carries extended attributes, and codesign refuses a bundle with them.
  attempt('xattr', ['-cr', dest])
  const signed = attempt('codesign', ['--force', '--deep', '--sign', '-', dest])
  if (!signed.ok) return { binary: stock, problem: 'codesign could not sign the copy: ' + signed.output }
  writeFileSync(stamp, version)
  return { binary, problem: null }
}

/** The renamed binary, or the stock one, which is always usable. */
export async function electronBinary() {
  const { binary, problem } = await electronBinaryWithReport()
  if (problem) say(problem + '\nfriday will run the stock Electron, so the app is called Electron in the menu bar.')
  return binary
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { binary, problem } = await electronBinaryWithReport()
  if (problem) say(problem + '\nfriday will run the stock Electron, so the app is called Electron in the menu bar.')
  const child = spawn(binary, ['.'], { cwd: root, stdio: 'inherit' })
  child.on('exit', (code) => process.exit(code ?? 0))
}
