// git, run as a child process. friday never links a git library: the person's own git does the work, with its own
// config and hooks, so a worktree friday makes is the same as one made in Terminal. Every call gets an argument list
// (no shell), LC_ALL=C for parseable output and GIT_TERMINAL_PROMPT=0 so a push can fail but never hang on a prompt.
import { execFile } from 'node:child_process'

export interface ExecResult { code: number; stdout: string; stderr: string }

export class GitError extends Error {
  constructor(message: string, readonly result: ExecResult) {
    super(message)
    this.name = 'GitError'
  }
}

/** Runs file with args in cwd. Never throws for a non-zero exit: code says how it ended. */
export function exec(file: string, args: string[], cwd: string, o: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(file, args, {
      cwd, timeout: o.timeoutMs ?? 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, ...o.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
    }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 127) : 0, stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

export const git = (cwd: string, args: string[], o?: { env?: NodeJS.ProcessEnv; timeoutMs?: number }) => exec('git', args, cwd, o)

/** stdout, trimmed. Throws GitError with git's own message when git fails. */
export async function gitOut(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, args)
  if (r.code !== 0) throw new GitError((r.stderr || r.stdout).trim() || 'git ' + args[0] + ' failed', r)
  return r.stdout.trim()
}

/** stdout trimmed, or null when git fails. */
export async function gitMaybe(cwd: string, args: string[]): Promise<string | null> {
  const r = await git(cwd, args)
  return r.code === 0 ? r.stdout.trim() : null
}

/**
 * An origin URL as one key: git@github.com:zeroxjohn/friday.git, https://x@github.com/zeroxjohn/friday and
 * ssh://git@github.com:22/zeroxjohn/friday.git are all github.com/zeroxjohn/friday. A local path stays a path.
 */
export function normalizeRemote(url: string): string | null {
  const u = url.trim()
  if (!u) return null
  const scp = u.match(/^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/)
  let key: string
  if (/^[a-z+]+:\/\//i.test(u)) {
    try {
      const p = new URL(u)
      key = p.protocol === 'file:' ? decodeURIComponent(p.pathname) : p.hostname + p.pathname
    } catch {
      return null
    }
  } else if (scp && !u.startsWith('/')) key = scp[1] + '/' + scp[2]
  else key = u
  return key.replace(/\.git\/?$/, '').replace(/\/+$/, '').toLowerCase() || null
}

export interface FolderIdentity {
  /** The folder is inside a git work tree. */
  git: boolean
  /** The work tree's top folder (the folder itself when it is the repo root). */
  top: string | null
  repoKey: string | null
  /** The oldest root commit: a fingerprint that survives a missing or changed remote. */
  rootCommit: string | null
}

export async function identify(path: string): Promise<FolderIdentity> {
  const top = await gitMaybe(path, ['rev-parse', '--show-toplevel'])
  if (!top) return { git: false, top: null, repoKey: null, rootCommit: null }
  const remote = await gitMaybe(path, ['remote', 'get-url', 'origin'])
  const roots = await gitMaybe(path, ['rev-list', '--max-parents=0', 'HEAD'])
  return { git: true, top, repoKey: remote ? normalizeRemote(remote) : null, rootCommit: roots ? roots.split('\n').filter(Boolean).sort()[0] ?? null : null }
}

/** Paths from `git status --porcelain -z`, untracked included. */
export async function dirtyPaths(cwd: string): Promise<string[]> {
  const r = await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (r.code !== 0) return []
  const out: string[] = []
  const parts = r.stdout.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (p.length < 4) continue
    out.push(p.slice(3))
    if (p[0] === 'R' || p[0] === 'C') i++ // a rename carries its old path as the next field
  }
  return out
}
