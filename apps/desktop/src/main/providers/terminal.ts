// The sign-in terminal. A provider's own login command runs in a pseudo-terminal (node-pty), and friday shows it
// with xterm.js, so the CLI behaves as it does in Terminal: it prints its sign-in link, opens the browser, and reads
// a pasted code when it asks for one. The pty runs the CLI itself, never a shell, so keys typed into it cannot start
// another program. Output only passes through: friday does not store it.
// When node-pty cannot load, the same command opens in Terminal.app instead.
import { chmodSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { IPty } from 'node-pty'

type PtyModule = typeof import('node-pty')
let pty: PtyModule | null | undefined

export function loadPty(): PtyModule | null {
  if (pty !== undefined) return pty
  if (process.env.FRIDAY_PTY_DISABLED) return (pty = null)
  try {
    const req = createRequire(import.meta.url)
    const mod = req('node-pty') as PtyModule
    // node-pty 1.1.0's npm package ships spawn-helper without its execute bit, and every spawn then fails with
    // "posix_spawnp failed". Packaged builds unpack it from the asar archive.
    const helper = join(dirname(req.resolve('node-pty/package.json')), 'prebuilds', process.platform + '-' + process.arch, 'spawn-helper')
      .replace('app.asar' + '/', 'app.asar.unpacked/')
    try { if (!(statSync(helper).mode & 0o111)) chmodSync(helper, 0o755) } catch { /* not on this platform */ }
    pty = mod
  } catch (err) {
    console.error('[friday] node-pty did not load; sign-in opens Terminal instead', err)
    pty = null
  }
  return pty
}

export interface TerminalEvents { data(id: string, data: string): void; exit(id: string, code: number | null): void }

export class LoginTerminals {
  private sessions = new Map<string, { pty: IPty; owner: string }>()
  private seq = 0
  constructor(private events: TerminalEvents) {}

  get available() { return loadPty() !== null }

  /** Starts file with args in a pty. owner (the provider) has at most one terminal: a new one replaces it. */
  start(owner: string, file: string, args: string[], env: NodeJS.ProcessEnv, cols: number, rows: number): string | null {
    const mod = loadPty()
    if (!mod) return null
    for (const [id, s] of this.sessions) if (s.owner === owner) this.kill(id)
    const id = owner + '-' + ++this.seq
    const p = mod.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: env.HOME, env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string> })
    this.sessions.set(id, { pty: p, owner })
    p.onData((d) => this.events.data(id, d))
    p.onExit(({ exitCode }) => {
      if (!this.sessions.has(id)) return
      this.sessions.delete(id)
      this.events.exit(id, exitCode)
    })
    return id
  }

  write(id: string, data: string) { this.sessions.get(id)?.pty.write(data) }
  resize(id: string, cols: number, rows: number) { try { this.sessions.get(id)?.pty.resize(cols, rows) } catch { /* exited */ } }
  owner(id: string) { return this.sessions.get(id)?.owner ?? null }

  kill(id: string) {
    const s = this.sessions.get(id)
    if (!s) return false
    this.sessions.delete(id)
    try { s.pty.kill() } catch { /* already gone */ }
    this.events.exit(id, null)
    return true
  }

  killAll() { for (const id of [...this.sessions.keys()]) this.kill(id) }
}

const q = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'"

/**
 * The fallback: a .command file that Terminal.app runs on open. It sets the same PATH and config folder friday uses,
 * then runs the login command. Returns the file and the command line to show.
 */
export function writeLoginScript(name: string, file: string, args: string[], env: Record<string, string>) {
  const path = join(tmpdir(), `friday-${name}-sign-in.command`)
  const exports = Object.entries(env).map(([k, v]) => `export ${k}=${q(v)}`).join('\n')
  writeFileSync(path, `#!/bin/sh\n${exports}\nclear\necho 'friday: signing in to ${name}. When it is done, go back to friday and press Re-check.'\nexec ${[file, ...args].map(q).join(' ')}\n`, { mode: 0o700 })
  return { path, command: [file, ...args].join(' ') }
}
