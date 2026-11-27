// The notebook's terminal (main/notebook/terminal.ts) against a real pty, a real uv venv and the real zsh and bash: the
// shell starts in the board's folder with the env active, even when the person's own startup files reset PATH.
// Skipped where node-pty does not load (CI installs without native builds).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NotebookTerminals } from '../src/main/notebook/terminal'
import { loadPty } from '../src/main/providers/terminal'
import { searchPath, findExecutable } from '../src/main/providers/locate'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'friday-term-')))
const env = join(root, 'env')
const cwd = join(root, 'project')
const home = join(root, 'home')
const shells = ['/bin/zsh', '/bin/bash'].filter(existsSync)
let path: string[] = []
const pty = !!loadPty()

beforeAll(async () => {
  if (!pty) return
  path = await searchPath()
  const uv = findExecutable('uv', path)
  if (!uv) throw new Error('uv is needed')
  execFileSync(uv, ['venv', '-q', env], { env: { ...process.env, VIRTUAL_ENV: '' } })
  mkdirSync(cwd, { recursive: true })
  mkdirSync(home, { recursive: true })
  // startup files that throw the env off PATH, as path_helper or a pyenv init would
  for (const f of ['.zshrc', '.bash_profile']) writeFileSync(join(home, f), 'export PATH=/usr/bin:/bin\nPS1="$ "\n')
}, 30_000)

afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Opens a terminal, types a line, and resolves with everything it printed once marker shows. */
function run(shell: string, line: string, marker: RegExp) {
  let out = ''
  let done!: (s: string) => void
  const result = new Promise<string>((res) => { done = res })
  const terms = new NotebookTerminals(join(root, 'init'), {
    data: (_k, d) => { out += d; if (marker.test(out)) done(out) },
    exit: () => done(out),
  }, shell, { ...process.env, HOME: home, ZDOTDIR: '' })
  const opened = terms.open('nb1', { envDir: env, cwd, path }, 120, 30)
  terms.write('nb1', line + '\r')
  return { opened, terms, result }
}

describe.skipIf(!pty)('notebook terminal', () => {
  for (const shell of shells) {
    it(shell + ': python in the board env, in the board folder, after startup files reset PATH', async () => {
      const { opened, terms, result } = run(shell, "python -c 'import sys,os;print(\"PREFIX=\"+sys.prefix);print(\"CWD=\"+os.getcwd())'", /CWD=\/\S+\r?\n/)
      expect(opened.fresh).toBe(true)
      const out = await result
      expect(out).toContain('PREFIX=' + env)
      expect(out).toContain('CWD=' + cwd)
      // the same key reopens the same shell, with its screen so far
      const again = terms.open('nb1', { envDir: env, cwd, path }, 100, 20)
      expect(again.fresh).toBe(false)
      expect(again.replay).toContain('PREFIX=' + env)
      expect(terms.close('nb1')).toBe(true)
      expect(terms.has('nb1')).toBe(false)
    }, 20_000)
  }
})
