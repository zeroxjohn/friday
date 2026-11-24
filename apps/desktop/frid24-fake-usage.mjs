import { installFakes, calls } from './test/fake-cli.mjs'
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path'
import { build } from 'esbuild'
const root = mkdtempSync(join(tmpdir(), 'frid24-fu-'))
installFakes(join(root, 'bin'), join(root, 'state'), { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
await build({ entryPoints: ['src/main/providers/usage.ts'], outfile: 'dist/frid24-usage.mjs', bundle: true, platform: 'node', format: 'esm', external: ['@anthropic-ai/claude-agent-sdk'], logLevel: 'error' })
const { claudeUsage } = await import('./dist/frid24-usage.mjs')
const env = { ...process.env, FAKE_CLI_STATE: join(root, 'state') }
console.log(JSON.stringify(await claudeUsage(join(root, 'bin/claude'), env, 10000)))
console.log(JSON.stringify(calls(join(root, 'state'))))
