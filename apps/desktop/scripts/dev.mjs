// Dev loop: Vite serves the page with hot reload, esbuild builds main once, Electron loads the dev URL.
import { execFileSync, spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { electronBinary } from './electron-app.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
execFileSync(process.execPath, [join(root, 'scripts/build.mjs'), '--main'], { stdio: 'inherit' })
const server = await createServer({ configFile: join(root, 'vite.config.ts') })
await server.listen()
const url = server.resolvedUrls.local[0]
const child = spawn(await electronBinary(), ['.'], { cwd: root, stdio: 'inherit', env: { ...process.env, FRIDAY_DEV_URL: url } })
child.on('exit', (code) => { server.close(); process.exit(code ?? 0) })
