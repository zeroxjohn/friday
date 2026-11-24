// Finding a provider CLI. A GUI app on macOS starts with launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin), so a
// `claude` or `codex` that the person runs every day in Terminal is invisible to a plain PATH lookup. friday
// searches, in order: the PATH it was started with, the PATH of the person's login shell, and the folders where the
// installers put the binaries (the Claude native installer, Homebrew, npm/pnpm/bun/volta globals, nvm and mise).
import { execFile } from 'node:child_process'
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

/** Folders where installers put CLIs that a GUI app's PATH does not have. Newest nvm Node first. */
export function installDirs(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const nvm = env.NVM_DIR || join(home, '.nvm')
  const nodeBins = (root: string) => listDirs(root).sort(byVersionDesc).map((v) => join(root, v, 'bin'))
  return [
    join(home, '.local/bin'), // Claude Code's native installer, pipx, uv tools
    join(home, '.claude/local'), // Claude Code's older "local" install
    '/opt/homebrew/bin', '/usr/local/bin', // Homebrew (Apple silicon, Intel), and npm -g with Homebrew's Node
    join(home, '.npm-global/bin'), join(home, '.bun/bin'), join(home, '.volta/bin'),
    join(home, 'Library/pnpm'), join(home, '.local/share/pnpm'), join(home, '.yarn/bin'),
    join(home, '.local/share/mise/shims'), join(home, '.asdf/shims'),
    ...nodeBins(join(nvm, 'versions/node')),
    ...nodeBins(join(home, '.local/share/fnm/node-versions')).map((d) => d.replace(/bin$/, 'installation/bin')),
  ]
}

function listDirs(dir: string) {
  try { return readdirSync(dir).filter((n) => !n.startsWith('.')) } catch { return [] }
}

/** v24.1.0 before v22.12.3 before v9.0.0. */
export function byVersionDesc(a: string, b: string) {
  const pa = a.replace(/^v/, '').split('.').map(Number)
  const pb = b.replace(/^v/, '').split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0)
  return 0
}

const MARK = '__FRIDAY_PATH__'
let shellPath: Promise<string[]> | null = null

/**
 * The PATH the person's login shell sets up (zsh reads .zprofile and .zshrc with -il), read once per launch.
 * 3 s at most: a shell that prompts or hangs must not stop detection, the install folders still apply.
 */
export function loginShellPath(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  if (process.platform === 'win32') return Promise.resolve([])
  shellPath ??= new Promise((resolve) => {
    const shell = env.SHELL || '/bin/zsh'
    execFile(shell, ['-ilc', `printf '%s%s%s' '${MARK}' "$PATH" '${MARK}'`], { timeout: 3000, env: { ...env, TERM: 'dumb' } }, (_err, stdout) => {
      const m = String(stdout ?? '').split(MARK)
      resolve(m.length >= 3 ? m[1].split(':').filter(Boolean) : [])
    })
  })
  return shellPath
}

/**
 * Every folder to search, without duplicates. FRIDAY_PROVIDER_PATH replaces the whole list: the e2e tests point it
 * at fake CLIs, so a test can never find (and run) the person's real `claude`.
 */
export async function searchPath(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  if (env.FRIDAY_PROVIDER_PATH !== undefined) return env.FRIDAY_PROVIDER_PATH.split(delimiter).filter(Boolean)
  const own = (env.PATH ?? '').split(delimiter).filter(Boolean)
  return [...new Set([...own, ...(await loginShellPath(env)), ...installDirs(env.HOME || homedir(), env)])]
}

const isExecutable = (p: string) => {
  try { return statSync(p).isFile() && (accessSync(p, constants.X_OK), true) } catch { return false }
}

/** The first executable named `name` in dirs. Symlinks are kept as found, so ~/.local/bin/claude follows updates. */
export function findExecutable(name: string, dirs: string[]): string | null {
  const names = process.platform === 'win32' ? [name + '.exe', name + '.cmd', name] : [name]
  for (const d of dirs) for (const n of names) if (isExecutable(join(d, n))) return join(d, n)
  return null
}

export const usable = isExecutable

export interface RunResult { code: number | null; stdout: string; stderr: string; timedOut: boolean }

/**
 * Run a CLI once and collect its output. The child gets the search path as PATH: an npm-installed CLI starts with
 * `#!/usr/bin/env node`, and the Node it needs is in one of those folders, not on the GUI PATH.
 */
export function run(file: string, args: string[], env: NodeJS.ProcessEnv, timeout = 8000): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, stdout: String(stdout), stderr: String(stderr), timedOut: !!e?.killed })
    })
  })
}

/** "2.1.331 (Claude Code)" → 2.1.331; "codex-cli 0.172.0" → 0.172.0. */
export const parseVersion = (s: string) => s.match(/\d+\.\d+\.\d+(?:[-+][\w.]+)?/)?.[0] ?? null
