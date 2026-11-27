// Python environments for notebook kernels (spec §2 "Environments (uv)"). A board resolves to one env: its project's
// .venv, the shared scratch env, or a scratch board's own env. uv makes and fills them, and its output streams to the
// page line by line, because the first run downloads numpy, matplotlib and pandas (30–60 s).
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EnvInfo, NotebookEvent } from '../../shared/notebook'
import { findExecutable, searchPath } from '../providers/locate'

/** What every env gets on first use: the kernel, and the libraries a first notebook reaches for. */
export const DEFAULT_PACKAGES = ['ipykernel', 'numpy', 'matplotlib', 'pandas']

const SAFE_ID = /^[A-Za-z0-9_-]+$/

export interface EnvPlace {
  boardId: string
  kind: EnvInfo['kind']
  dir: string
  manifest: string
  /** The project folder (uv's cwd for sync and add), or null on a scratch board. */
  project: string | null
}

export interface EnvDeps {
  userData: string
  projectDir(boardId: string): string | null
  ownEnv(boardId: string): boolean
  emit(e: NotebookEvent): void
  /** uv's path; found on the search path (PATH, the login shell's PATH, ~/.local/bin, Homebrew) when unset. */
  uv?: string
}

export const pythonIn = (dir: string) => join(dir, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')

/** PEP 503: the name pip and uv compare by. */
export const normName = (n: string) => n.trim().toLowerCase().replace(/[-_.]+/g, '-')
/** The distribution name in a requirement: "pandas[excel]>=2" → pandas. */
export const reqName = (r: string) => normName(r.split(/[<>=!~;[\s@]/)[0])

export class EnvManager {
  private ready = new Set<string>()
  private queues = new Map<string, Promise<unknown>>()
  private uvPath: Promise<string | null> | null = null

  constructor(private deps: EnvDeps) {}

  place(boardId: string): EnvPlace {
    const project = this.deps.projectDir(boardId)
    if (project) {
      const pyproject = join(project, 'pyproject.toml')
      return { boardId, kind: 'project', dir: join(project, '.venv'), manifest: existsSync(pyproject) ? pyproject : join(project, 'requirements.txt'), project }
    }
    if (!SAFE_ID.test(boardId)) throw new Error('friday: a board id cannot name a folder: ' + JSON.stringify(boardId))
    const own = this.deps.ownEnv(boardId)
    const dir = join(this.deps.userData, 'notebook-envs', own ? boardId : 'default')
    return { boardId, kind: own ? 'own' : 'default', dir, manifest: join(dir, 'requirements.txt'), project: null }
  }

  /** The env exists and has the defaults: made with uv venv (or uv sync for a pyproject), then filled. */
  async ensure(boardId: string): Promise<EnvPlace & { python: string }> {
    const p = this.place(boardId)
    const python = pythonIn(p.dir)
    if (this.ready.has(p.dir) && existsSync(python)) return { ...p, python }
    return this.serial(p.dir, async () => {
      if (this.ready.has(p.dir) && existsSync(python)) return { ...p, python }
      const say = (line: string) => this.deps.emit({ type: 'install', boardId, line })
      let worked = false
      try {
        if (!existsSync(python)) {
          worked = true
          const synced = p.project && p.manifest.endsWith('pyproject.toml') && (await this.uv(['sync'], p.project, say)).ok
          if (!synced) {
            mkdirSync(join(p.dir, '..'), { recursive: true })
            await this.must(['venv', '--clear', p.dir], p.project ?? join(p.dir, '..'), say)
          }
        }
        const have = new Set((await this.packages(python)).map((x) => normName(x.name)))
        const missing = DEFAULT_PACKAGES.filter((n) => !have.has(n))
        if (missing.length) {
          worked = true
          await this.must(['pip', 'install', '--python', python, ...missing], p.project ?? p.dir, say)
        }
      } catch (err) {
        this.deps.emit({ type: 'install', boardId, line: (err as Error).message, done: true, ok: false })
        throw err
      }
      if (worked) this.deps.emit({ type: 'install', boardId, line: 'Python is ready.', done: true, ok: true })
      this.ready.add(p.dir)
      return { ...p, python }
    })
  }

  /**
   * Installs packages and records them in the manifest: uv add for a pyproject.toml, else uv pip install and a line in
   * requirements.txt. Every line uv prints goes to onLine and to the page as an 'install' event.
   */
  async install(boardId: string, packages: string[], onLine?: (line: string) => void): Promise<{ ok: boolean; error: string | null }> {
    let env: EnvPlace & { python: string }
    try { env = await this.ensure(boardId) } catch (err) { return { ok: false, error: (err as Error).message } }
    return this.serial(env.dir, async () => {
      const say = (line: string) => { onLine?.(line); this.deps.emit({ type: 'install', boardId, line }) }
      const pyproject = env.manifest.endsWith('pyproject.toml')
      const r = pyproject
        ? await this.uv(['add', ...packages], env.project!, say)
        : await this.uv(['pip', 'install', '--python', env.python, ...packages], env.project ?? env.dir, say)
      if (pyproject) this.ready.delete(env.dir)
      else if (r.ok) addRequirements(env.manifest, packages)
      const error = r.ok ? null : r.tail || 'uv exited with code ' + r.code
      this.deps.emit({ type: 'install', boardId, line: r.ok ? 'Installed ' + packages.join(', ') + '.' : error!, done: true, ok: r.ok })
      return { ok: r.ok, error }
    })
  }

  async info(boardId: string): Promise<EnvInfo> {
    const p = this.place(boardId)
    const python = pythonIn(p.dir)
    const there = existsSync(python)
    const packages = there ? await this.packages(python).catch(() => []) : []
    const names = new Set(packages.map((x) => normName(x.name)))
    return { boardId, kind: p.kind, dir: p.dir, python: there ? python : null, packages, manifest: p.manifest, ready: there && DEFAULT_PACKAGES.every((n) => names.has(n)) }
  }

  async packages(python: string): Promise<{ name: string; version: string }[]> {
    const out: string[] = []
    const r = await this.uv(['pip', 'list', '--python', python, '--format', 'json'], undefined, (l) => out.push(l), true)
    if (!r.ok) throw new Error(r.tail || 'uv pip list failed')
    const list = JSON.parse(out.find((l) => l.trimStart().startsWith('[')) ?? '[]') as { name: string; version: string }[]
    return list.map((x) => ({ name: x.name, version: x.version })).sort((a, b) => a.name.localeCompare(b.name))
  }

  /** The PATH a kernel and uv get: the person's login-shell PATH and the installer folders, not launchd's. */
  async path(): Promise<string[]> {
    return searchPath()
  }

  private async uvBin(): Promise<string> {
    this.uvPath ??= (async () => this.deps.uv ?? process.env.FRIDAY_UV ?? findExecutable('uv', await searchPath()))()
    const uv = await this.uvPath
    if (!uv) { this.uvPath = null; throw new Error('friday needs uv to run Python. Install it: curl -LsSf https://astral.sh/uv/install.sh | sh') }
    return uv
  }

  private async must(args: string[], cwd: string, say: (line: string) => void) {
    const r = await this.uv(args, cwd, say)
    if (!r.ok) throw new Error(r.tail || 'uv ' + args[0] + ' exited with code ' + r.code)
  }

  /** Runs uv once; resolves with its exit and the last error-ish lines. stdout only goes to onLine when quiet. */
  private async uv(args: string[], cwd: string | undefined, onLine: (line: string) => void, stdoutOnly = false): Promise<{ ok: boolean; code: number | null; tail: string }> {
    const uv = await this.uvBin()
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', UV_NO_PROGRESS: '1', PATH: (await this.path()).join(process.platform === 'win32' ? ';' : ':') }
    delete env.VIRTUAL_ENV
    return new Promise((resolve) => {
      const child = spawn(uv, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      const tail: string[] = []
      const lines = (stream: NodeJS.ReadableStream, toLine: boolean) => {
        let buf = ''
        stream.setEncoding('utf8')
        stream.on('data', (d: string) => {
          buf += d
          const parts = buf.split(/\r?\n/)
          buf = parts.pop() ?? ''
          for (const l of parts) take(l, toLine)
        })
        stream.on('end', () => { if (buf) take(buf, toLine) })
      }
      const take = (l: string, toLine: boolean) => {
        if (!l.trim()) return
        if (toLine) onLine(l)
        tail.push(l)
        if (tail.length > 8) tail.shift()
      }
      lines(child.stdout!, true)
      lines(child.stderr!, !stdoutOnly)
      child.on('error', (err) => resolve({ ok: false, code: null, tail: err.message }))
      child.on('close', (code) => resolve({ ok: code === 0, code, tail: tail.filter((l) => !l.trimStart().startsWith('[')).join('\n') }))
    })
  }

  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(fn)
    const tail = next.catch(() => {})
    this.queues.set(key, tail)
    void tail.then(() => { if (this.queues.get(key) === tail) this.queues.delete(key) })
    return next
  }
}

/** Appends each requirement whose name requirements.txt does not list yet (made on first install). */
export function addRequirements(file: string, packages: string[]) {
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { /* made below */ }
  const have = new Set(text.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean).map(reqName))
  const add = packages.filter((p) => !have.has(reqName(p)))
  if (!add.length && existsSync(file)) return
  appendFileSync(file, (text && !text.endsWith('\n') ? '\n' : '') + add.map((p) => p + '\n').join(''))
}
