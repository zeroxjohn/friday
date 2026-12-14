// Nothing unsigned or un-notarized gets published. For each friday.app under the release folder: a valid signature on
// every nested binary, a Developer ID authority, the hardened runtime, the same Team ID on the native modules as on the
// app (library validation refuses them otherwise), a stapled notarization ticket and Gatekeeper's own yes.
//   node scripts/release/check-signature.mjs [release dir]      (default: apps/desktop/release)
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readdirSync, readSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** What `codesign --display --verbose=2` says that a release signature must not. */
export function signatureProblems(display) {
  const out = []
  if (!/^Authority=Developer ID Application: /m.test(display)) out.push('not signed with a Developer ID Application certificate')
  if (!/^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*\bruntime\b/m.test(display)) out.push('no hardened runtime')
  return out
}

export const teamId = (display) => display.match(/^TeamIdentifier=(?!not set)(\S+)$/m)?.[1] ?? null

const run = (cmd, ...args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' })
  return { ok: r.status === 0, text: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.message ?? ''}`.trim() }
}

/** The Mach-O files (thin or universal, by their first four bytes) under a folder. */
function machOFiles(root) {
  if (!existsSync(root)) return []
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).filter((path) => {
    const head = Buffer.alloc(4)
    const fd = openSync(path, 'r')
    try { readSync(fd, head, 0, 4, 0) } finally { closeSync(fd) }
    return ['cffaedfe', 'cafebabe'].includes(head.toString('hex'))
  })
}

function checkApp(app) {
  const problems = []
  const need = (what, result) => { if (!result.ok) problems.push(`${what} failed: ${result.text}`) }
  need('codesign --verify', run('/usr/bin/codesign', '--verify', '--deep', '--strict', '--verbose=2', app))
  const display = run('/usr/bin/codesign', '--display', '--verbose=2', app).text
  problems.push(...signatureProblems(display))
  const team = teamId(display)
  if (!team) problems.push('the signature has no Team ID')
  const unpacked = join(app, 'Contents/Resources/app.asar.unpacked')
  const native = machOFiles(unpacked)
  if (!native.length) problems.push('no native module in app.asar.unpacked: node-pty is missing')
  for (const file of native) {
    const d = run('/usr/bin/codesign', '--display', '--verbose=2', file).text
    const why = signatureProblems(d)
    if (team && teamId(d) !== team) why.push("not the app's Team ID")
    if (why.length) problems.push(`${relative(app, file)}: ${why.join(', ')}`)
  }
  need('stapler validate', run('/usr/bin/xcrun', 'stapler', 'validate', app))
  const gatekeeper = run('/usr/sbin/spctl', '--assess', '--type', 'execute', '--verbose=4', app)
  need('spctl --assess', gatekeeper)
  if (gatekeeper.ok && !gatekeeper.text.includes('source=Notarized Developer ID')) problems.push(`spctl does not see a notarized Developer ID app: ${gatekeeper.text}`)
  return problems
}

function main(dir) {
  const apps = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('mac'))
    .map((e) => join(dir, e.name, 'friday.app'))
    .filter((p) => existsSync(p))
  if (!apps.length) throw new Error(`no friday.app under ${dir}/mac*`)
  let bad = false
  for (const app of apps) {
    const problems = checkApp(app)
    bad ||= problems.length > 0
    for (const p of problems) console.error(`  ✗ ${relative(dir, app)}: ${p}`)
    if (!problems.length) console.log(`ok: ${relative(dir, app)} is signed with a Developer ID, hardened and notarized`)
  }
  if (bad) {
    console.error('This build must not be published. docs/releasing.md, "Signing and notarization".')
    process.exit(1)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(resolve(process.argv[2] ?? new URL('../../release', import.meta.url).pathname))
