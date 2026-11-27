// The notebook's terminal: the person's own shell in a pseudo-terminal (node-pty), shown with xterm.js under the notebook
// card. It opens in the board's folder (the project, or the board's scratch folder) with the board's uv env activated, so
// python, pip, uv and the env's scripts are the kernel's. Unlike the sign-in terminal (providers/terminal.ts), this one
// runs a shell: it is a terminal the person asked for, the same as opening Terminal.app in that folder.
//
// Activation. A login shell's own startup files often rebuild PATH (path_helper, pyenv, conda), which would hide the env.
// So the env is activated after them, the way VS Code's terminal injects its shell integration:
//   zsh   ZDOTDIR points at friday's folder, whose .zshenv/.zprofile/.zshrc/.zlogin source the person's own files,
//         and .zshrc ends with the env's bin/activate and gives ZDOTDIR back.
//   bash  --rcfile with friday's file: the person's .bash_profile (or .bashrc), then bin/activate.
//   fish  -C 'source bin/activate.fish' after its config.
//   other the env's bin first on PATH, and VIRTUAL_ENV, with no activate.
//
// One terminal per notebook card. It outlives the card's live view (zooming out or scrolling the card away unmounts it),
// and keeps its last output so a card that mounts again shows the same screen. It ends when its shell exits, on Restart
// or Close, and on quit. Only the PIDs started here are ever signalled.
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { IPty } from 'node-pty'
import { loadPty } from '../providers/terminal'

export interface TermSpec {
  /** The env folder: VIRTUAL_ENV, with bin/activate in it. */
  envDir: string
  cwd: string
  path: string[]
}

export interface TermEvents { data(key: string, data: string): void; exit(key: string, code: number | null): void }

/** What a card that mounts again replays: the last bytes the shell wrote, enough for a full screen and some scrollback. */
const REPLAY_BYTES = 256_000

interface Session { pty: IPty; key: string; out: string[]; size: number; spec: TermSpec; shell: string }

const q = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'"

/** The startup files for zsh and bash that activate the env after the person's own (FRIDAY_VENV names the env). */
export function writeShellInit(dir: string) {
  const zsh = join(dir, 'zsh')
  mkdirSync(zsh, { recursive: true })
  // each file runs the person's own with ZDOTDIR set to their folder (their .zshenv may move it), then points back here
  const src = (f: string) => 'ZDOTDIR="$FRIDAY_USER_ZDOTDIR"\n[ -f "$ZDOTDIR/' + f + '" ] && . "$ZDOTDIR/' + f + '"\n'
  writeFileSync(join(zsh, '.zshenv'), 'FRIDAY_USER_ZDOTDIR="${FRIDAY_USER_ZDOTDIR:-$HOME}"\n' + src('.zshenv') + 'FRIDAY_USER_ZDOTDIR="$ZDOTDIR"\nZDOTDIR=' + q(zsh) + '\n')
  writeFileSync(join(zsh, '.zprofile'), src('.zprofile') + 'ZDOTDIR=' + q(zsh) + '\n')
  // the last file friday runs: activate, and leave ZDOTDIR as theirs (zsh reads their .zlogin from it)
  writeFileSync(join(zsh, '.zshrc'), src('.zshrc') + '[ -f "$FRIDAY_VENV/bin/activate" ] && . "$FRIDAY_VENV/bin/activate"\nunset FRIDAY_USER_ZDOTDIR\n')
  const bash = join(dir, 'bashrc')
  writeFileSync(bash,
    'if [ -f ~/.bash_profile ]; then . ~/.bash_profile; elif [ -f ~/.bashrc ]; then . ~/.bashrc; fi\n' +
    '[ -f "$FRIDAY_VENV/bin/activate" ] && . "$FRIDAY_VENV/bin/activate"\n')
  return { zdotdir: zsh, bashrc: bash }
}

/** The person's shell, and how to start it so the env is active at its first prompt. */
export function shellLaunch(shell: string, spec: TermSpec, init: { zdotdir: string; bashrc: string }, base: NodeJS.ProcessEnv) {
  const sep = process.platform === 'win32' ? ';' : ':'
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) if (v !== undefined) env[k] = v
  delete env.PYTHONHOME
  delete env.PYTHONPATH
  Object.assign(env, {
    TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'friday',
    VIRTUAL_ENV: spec.envDir, FRIDAY_VENV: spec.envDir,
    PATH: [join(spec.envDir, 'bin'), ...spec.path].join(sep),
  })
  const name = basename(shell)
  if (name === 'zsh') {
    if (base.ZDOTDIR) env.FRIDAY_USER_ZDOTDIR = base.ZDOTDIR
    env.ZDOTDIR = init.zdotdir
    return { file: shell, args: ['-l'], env }
  }
  if (name === 'bash') return { file: shell, args: ['--rcfile', init.bashrc, '-i'], env }
  if (name === 'fish') return { file: shell, args: ['-l', '-C', 'source ' + q(join(spec.envDir, 'bin/activate.fish'))], env }
  return { file: shell, args: ['-l'], env }
}

export class NotebookTerminals {
  private sessions = new Map<string, Session>()
  private init: { zdotdir: string; bashrc: string } | null = null

  constructor(private dir: string, private events: TermEvents, private shell = process.env.SHELL || '/bin/zsh', private base: NodeJS.ProcessEnv = process.env) {}

  get available() { return loadPty() !== null }

  /**
   * The key's running terminal, or a new one. replay: what it has written so far (empty for a new one). A running one
   * keeps its size until the page sends one.
   */
  open(key: string, spec: TermSpec, cols: number, rows: number): { replay: string; shell: string; cwd: string; fresh: boolean } {
    const live = this.sessions.get(key)
    if (live && live.spec.envDir === spec.envDir) {
      this.resize(key, cols, rows)
      return { replay: live.out.join(''), shell: live.shell, cwd: live.spec.cwd, fresh: false }
    }
    if (live) this.close(key)
    const pty = loadPty()
    if (!pty) throw new Error('The terminal needs node-pty, which did not load.')
    this.init ??= writeShellInit(this.dir)
    const run = shellLaunch(this.shell, spec, this.init, this.base)
    mkdirSync(spec.cwd, { recursive: true })
    const p = pty.spawn(run.file, run.args, { name: 'xterm-256color', cols: Math.max(2, cols), rows: Math.max(1, rows), cwd: spec.cwd || homedir(), env: run.env })
    const s: Session = { pty: p, key, out: [], size: 0, spec, shell: basename(this.shell) }
    this.sessions.set(key, s)
    p.onData((d) => {
      s.out.push(d)
      s.size += d.length
      while (s.size > REPLAY_BYTES && s.out.length > 1) s.size -= s.out.shift()!.length
      this.events.data(key, d)
    })
    p.onExit(({ exitCode }) => {
      if (this.sessions.get(key) !== s) return
      this.sessions.delete(key)
      this.events.exit(key, exitCode)
    })
    return { replay: '', shell: s.shell, cwd: spec.cwd, fresh: true }
  }

  write(key: string, data: string) { this.sessions.get(key)?.pty.write(data) }
  resize(key: string, cols: number, rows: number) {
    const s = this.sessions.get(key)
    if (!s || cols < 2 || rows < 1 || (s.pty.cols === cols && s.pty.rows === rows)) return
    try { s.pty.resize(cols, rows) } catch { /* exited */ }
  }
  has(key: string) { return this.sessions.has(key) }
  pid(key: string) { return this.sessions.get(key)?.pty.pid ?? null }

  /** Ends the key's shell (Close, Restart): SIGHUP, as closing a terminal window does. */
  close(key: string) {
    const s = this.sessions.get(key)
    if (!s) return false
    this.sessions.delete(key)
    try { s.pty.kill('SIGHUP') } catch { /* already gone */ }
    this.events.exit(key, null)
    return true
  }

  closeAll() { for (const k of [...this.sessions.keys()]) this.close(k) }
}

export const terminalDir = (userData: string) => join(userData, 'notebook', 'term')
