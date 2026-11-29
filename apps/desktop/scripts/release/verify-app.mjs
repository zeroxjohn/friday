// Open a built friday from its dmg (or a friday.app) with a temp profile and prove what the packaged app loads at run
// time: the page, the board MCP server (MCP SDK), board_layout (elkjs) and board_graph (mathjs), both bundled into main,
// and the Agent SDK from app.asar, as the agent host loads it. docs/releasing.md
//   node scripts/release/verify-app.mjs release/friday-0.15.0-arm64.dmg
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const target = resolve(process.argv[2] ?? '')
let mount = null
if (target.endsWith('.dmg')) {
  const out = execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', target], { encoding: 'utf8' })
  mount = out.trim().split('\n').at(-1).split('\t').at(-1)
}
const appPath = mount ? join(mount, 'friday.app') : target
const results = []
const check = (name, ok, detail = '') => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + String(detail).slice(0, 300) : '')) }
const bin = join(appPath, 'Contents/MacOS/friday')
const profile = await mkdtemp(join(tmpdir(), 'friday-verify-'))
const logs = []
const errors = []
const app = await electron.launch({ executablePath: bin, args: [], env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => logs.push(String(d)))
app.process().stdout.on('data', (d) => logs.push(String(d)))
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready(), null, { timeout: 30_000 })
check('the packaged app is packaged and shows the board', await app.evaluate(({ app }) => app.isPackaged) && (await page.$('.sidebar')))
const info = await page.evaluate(() => window.fridayDesktop.app.info())
check('it reports a release version', /^\d+\.\d+\.\d+/.test(info.version), JSON.stringify(info))

let disc = null
for (let i = 0; i < 40 && !disc; i++) { try { disc = JSON.parse(await readFile(join(profile, 'board-mcp.json'), 'utf8')) } catch { await page.waitForTimeout(250) } }
check('the board MCP server started (board-mcp.json)', disc?.url, JSON.stringify(disc && { url: disc.url }))
const client = new Client({ name: 'verify', version: '1' })
await client.connect(new StreamableHTTPClientTransport(new URL(disc.url), { requestInit: { headers: { Authorization: 'Bearer ' + disc.token } } }))
const { tools } = await client.listTools()
check('the MCP server lists its tools', tools.length > 5, tools.map((t) => t.name).join(' '))
const boardId = await page.evaluate(() => window.__fridayBoards.activeId())
const call = (name, args) => client.callTool({ name, arguments: { boardId, ...args } }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }))
const body = (r) => r.content?.map((c) => c.text).join(' ') ?? ''
const laid = await call('board_layout', { plan: { sections: [{ id: 's', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }], edges: [{ from: 'a', to: 'b' }] } })
check('board_layout lays out a plan (elkjs, bundled in main)', !laid.isError && /boxes/.test(body(laid)), body(laid))
const graph = await call('board_graph', { spec: { title: 'Sigmoid', x: [-6, 6], y: [-0.2, 1.2], params: [{ name: 'k', min: 0.5, max: 3, value: 1 }], plots: [{ kind: 'function', id: 'f', y: '1 / (1 + e^(-k*x))', derivative: true }] } })
check('board_graph parses an expression (mathjs, bundled in main)', !graph.isError, body(graph))
await page.waitForTimeout(800)
await client.close()

const asar = join(appPath, 'Contents/Resources/app.asar')
let sdk = ''
try { sdk = execFileSync(bin, ['-e', 'import(process.argv[1]).then((m) => console.log(typeof m.query))', join(asar, 'node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' }).trim() } catch (e) { sdk = String(e.stderr || e) }
check('the Agent SDK loads from app.asar (as the agent host loads it)', sdk === 'function', sdk)
check('no page errors', errors.length === 0, errors.join(' | '))
check('no missing module in the main process log', !/Cannot find (module|package)|ERR_MODULE_NOT_FOUND/.test(logs.join('')), logs.join('').match(/.*(Cannot find|ERR_MODULE).*/)?.[0])
await app.close()
await rm(profile, { recursive: true, force: true })
if (mount) execFileSync('hdiutil', ['detach', mount, '-quiet'])
console.log(results.filter(Boolean).length + '/' + results.length + ' passed')
process.exit(results.every(Boolean) ? 0 : 1)

