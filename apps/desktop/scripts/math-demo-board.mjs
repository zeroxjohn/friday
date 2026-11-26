// Writes the "Maths for ML, live" demo board (scripts/math-demo-plan.ts) into a friday library: the plan is checked,
// drawn on a new board through the board_layout tool, as a draw would. The library is backed up first. --open makes
// it the board friday opens next; leave it out for a library a friday without graphs (main before this) may open.
//   node scripts/math-demo-board.mjs [--db <path to friday.db>] [--backup <dir>] [--open]
// Quit friday first.
import { build } from 'esbuild'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback }
const db = arg('--db', join(homedir(), 'Library', 'Application Support', 'friday', 'friday.db'))
const backups = arg('--backup', dirname(db))

const entry = `
import { BoardStore } from './src/main/boards/store'
import { BoardTools } from './src/main/coordinator/boardTools'
import { CoordinatorStore } from './src/main/coordinator/store'
import { MATH_DEMO } from './scripts/math-demo-plan'
export async function run(db, open) {
  const store = new BoardStore(db)
  try {
    const board = store.create({ title: MATH_DEMO.title, elements: [] })
    const tools = new BoardTools({ boards: () => store, coord: () => new CoordinatorStore(() => store.db), scene: () => {} })
    const out = await tools.run('board_layout', { plan: MATH_DEMO }, { boardId: board.id, runId: null, toolCallId: null, messageId: null })
    if (out.isError) { store.trash(board.id); throw new Error(out.text) }
    if (open) store.setSetting('active_board', board.id)
    const back = JSON.parse(store.open(board.id).elements)
    return { id: board.id, title: board.title, elements: back.length, embeds: back.filter((e) => e.type === 'graph' || e.type === 'matrix').length, layout: JSON.parse(out.text).layout }
  } finally {
    store.close()
  }
}
`

const dir = mkdtempSync(join(tmpdir(), 'friday-demo-'))
try {
  const out = join(dir, 'run.mjs')
  await build({
    stdin: { contents: entry, resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', outfile: out,
    external: ['electron'], logLevel: 'error',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  })
  mkdirSync(backups, { recursive: true })
  const backup = join(backups, 'friday.db.backup-' + new Date().toISOString().replace(/[:.]/g, '-'))
  const src = new DatabaseSync(db, { readOnly: true })
  try { src.exec("VACUUM INTO '" + backup.replaceAll("'", "''") + "'") } finally { src.close() }
  const { run } = await import(pathToFileURL(out).href)
  console.log(JSON.stringify({ backup, ...(await run(db, process.argv.includes('--open'))) }, null, 2))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
