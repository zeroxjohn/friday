// What a release build ships. For each friday.app under the release folder, list app.asar (and app.asar.unpacked)
// and fail on source maps, our own src/ or tests, .env files, or the Agent SDK's native Claude binary.
//   node scripts/release/check-app.mjs [release dir]      (default: apps/desktop/release)
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const dir = process.argv[2] ?? new URL('../../release', import.meta.url).pathname

/** Every file path in an asar archive: its header is a JSON tree after two little pickles of sizes. */
function asarFiles(path) {
  const fd = openSync(path, 'r')
  try {
    const sizes = Buffer.alloc(16)
    readSync(fd, sizes, 0, 16, 0)
    const json = Buffer.alloc(sizes.readUInt32LE(12))
    readSync(fd, json, 0, json.length, 16)
    const out = []
    const walk = (node, prefix) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        const p = prefix + name
        if (child.files) walk(child, p + '/')
        else out.push(p)
      }
    }
    walk(JSON.parse(json.toString('utf8')), '')
    return out
  } finally {
    closeSync(fd)
  }
}

function diskFiles(root) {
  if (!existsSync(root)) return []
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(root, join(e.parentPath, e.name)))
}

function problem(p) {
  const ours = !p.startsWith('node_modules/') && !p.includes('/node_modules/')
  const base = p.split('/').pop()
  if (base.endsWith('.map')) return 'source map'
  if (/^\.env(\.|$)/.test(base)) return '.env file'
  if (p.includes('@anthropic-ai/claude-agent-sdk-')) return "the Agent SDK's native Claude binary"
  if (ours && /^(src|test|tests|e2e)\//.test(p)) return 'source or tests'
  if (ours && /\.(test|spec)\.[cm]?[jt]sx?$/.test(base)) return 'a test file'
  return null
}

const apps = readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith('mac'))
  .map((e) => join(dir, e.name, 'friday.app'))
  .filter((p) => existsSync(p))
if (!apps.length) throw new Error(`no friday.app under ${dir}/mac*`)

let bad = 0
for (const app of apps) {
  const res = join(app, 'Contents/Resources')
  const files = [...asarFiles(join(res, 'app.asar')), ...diskFiles(join(res, 'app.asar.unpacked')).map((p) => 'app.asar.unpacked/' + p)]
  writeFileSync(join(dir, `${app.split('/').at(-2)}-asar.txt`), files.join('\n') + '\n')
  const top = [...new Set(files.filter((p) => !p.startsWith('app.asar.unpacked/')).map((p) => p.split('/')[0]))].sort()
  const mb = Math.round(Number(execFileSync('du', ['-sk', app], { encoding: 'utf8' }).split('\t')[0]) / 1024)
  console.log(`${relative(dir, app)}: ${files.length} files in app.asar (+ unpacked), ${mb} MB; top level: ${top.join(', ')}`)
  for (const p of files) {
    const why = problem(p)
    if (!why) continue
    if (bad++ < 50) console.error(`  ✗ ${p}: ${why}`)
  }
}
if (bad) {
  console.error(`${bad} file(s) must not ship. Fix electron-builder.yml's files or scripts/build.mjs --release.`)
  process.exit(1)
}
console.log('ok: no source maps, src/, tests, .env or SDK binary')
