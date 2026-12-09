// friday desktop build. One esbuild bundle for main (dist/main.app.mjs) behind a tiny entry that turns the V8 compile
// cache on first (dist/main.bundle.mjs, src/main/boot.ts), the preload copied as-is, Vite for the page.
//   node scripts/build.mjs          build everything into dist/
//   node scripts/build.mjs --check  build, then fail if the preload's CHANNELS drifted from src/bridge/channels.mjs
//   node scripts/build.mjs --main   main + preload only (used by scripts/dev.mjs)
//   node scripts/build.mjs --release  no source maps (bun run dist, the release workflow)
//   node scripts/build.mjs --dev-tools  also ship the dev-only pages: the break-ui data toggles (?breakui) and the startup perf run
//     (?perf=1, bun run perf). A plain build leaves them out (about 2.8 kB brotli of fixtures, share and perf chunks).
import { build } from 'esbuild'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = new Set(process.argv.slice(2))
const t0 = performance.now()
if (args.has('--dev-tools')) process.env.FRIDAY_DEV_TOOLS = '1'
else delete process.env.FRIDAY_DEV_TOOLS
const sourcemap = args.has('--release') ? false : 'linked'

await mkdir(join(root, 'dist'), { recursive: true })
await build({
  entryPoints: [join(root, 'src/main/index.ts')],
  outfile: join(root, 'dist/main.app.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // node-pty is a native module: it loads from node_modules at run time (electron-builder.yml unpacks it). The Agent
  // SDK (plan usage, providers/usage.ts) loads from node_modules too, on the first usage read, as in the agent host.
  external: ['electron', 'node-pty', '@anthropic-ai/claude-agent-sdk'],
  sourcemap,
  minify: false,
  legalComments: 'none',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
})
await build({
  entryPoints: [join(root, 'src/main/boot.ts')],
  outfile: join(root, 'dist/main.bundle.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  logLevel: 'warning',
})
await build({
  entryPoints: [join(root, 'src/main/agents/host.ts')],
  outfile: join(root, 'dist/agent-host.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // the harness SDKs and their dependencies load from node_modules when the host starts (they are dependencies,
  // so a packaged build ships them); zod and the MCP SDK are bundled here because the host serves board tools
  external: ['@anthropic-ai/claude-agent-sdk', '@modelcontextprotocol/sdk'],
  sourcemap,
  minify: false,
  legalComments: 'none',
  banner: { js: "import { createRequire as __cr2 } from 'node:module'; const require = __cr2(import.meta.url);" },
  logLevel: 'warning',
})
await build({
  entryPoints: [join(root, 'src/main/mcp/shim.ts')],
  outfile: join(root, 'dist/board-mcp.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // the friday-board stdio shim for outside agents: self-contained (no externals), so it runs from any folder under
  // plain node or ELECTRON_RUN_AS_NODE (electron-builder.yml unpacks it from the asar)
  sourcemap,
  minify: false,
  legalComments: 'none',
  banner: { js: "import { createRequire as __cr3 } from 'node:module'; const require = __cr3(import.meta.url);" },
  logLevel: 'warning',
})
await copyFile(join(root, 'src/preload.cjs'), join(root, 'dist/preload.cjs'))
// Settings → What's new reads it through the bridge (app.changelog)
await copyFile(join(root, '../../CHANGELOG.md'), join(root, 'dist/CHANGELOG.md'))

if (!args.has('--main')) {
  const { build: vite } = await import('vite')
  await vite({ configFile: join(root, 'vite.config.ts'), logLevel: 'warn' })
}

if (args.has('--check')) {
  const { CHANNELS } = await import(join(root, 'src/bridge/channels.mjs'))
  const src = await readFile(join(root, 'src/preload.cjs'), 'utf8')
  const literal = src.match(/const CHANNELS = (Object\.freeze\(\{[\s\S]*?\n\}\))/)?.[1]
  if (!literal) throw new Error('preload.cjs: CHANNELS not found')
  const copy = vm.runInNewContext(literal)
  if (JSON.stringify(copy) !== JSON.stringify(CHANNELS)) {
    console.error('Bridge drift: CHANNELS in src/preload.cjs differs from src/bridge/channels.mjs')
    process.exit(1)
  }
  console.log('bridge channels: in sync')
}
console.log(`built in ${Math.round(performance.now() - t0)} ms`)
