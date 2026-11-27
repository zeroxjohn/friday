// Cancel in the Environment panel (EnvManager.cancel) against a stand-in uv that lists the default packages and hangs on
// install, so the test needs no network. The install streams uv's first output, then Cancel ends it within a moment.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import type { NotebookEvent } from '../src/shared/notebook'
import { EnvManager, pythonIn } from '../src/main/notebook/env'

const root = mkdtempSync(join(tmpdir(), 'friday-env-cancel-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

it('cancels a running install and says so', async () => {
  const uv = join(root, 'uv')
  writeFileSync(uv, `#!/bin/sh
if [ "$1 $2" = "pip list" ]; then echo '[{"name":"ipykernel","version":"6"},{"name":"numpy","version":"2"},{"name":"matplotlib","version":"3"},{"name":"pandas","version":"2"}]'; exit 0; fi
echo "Downloading torch (800MB)"
exec sleep 30
`)
  chmodSync(uv, 0o755)
  const userData = join(root, 'userData')
  const python = pythonIn(join(userData, 'notebook-envs', 'default'))
  mkdirSync(join(python, '..'), { recursive: true })
  writeFileSync(python, '')
  const events: NotebookEvent[] = []
  const envs = new EnvManager({ userData, projectDir: () => null, ownEnv: () => false, emit: (e) => events.push(e), uv })
  const t0 = Date.now()
  const result = envs.install('board1', ['torch'])
  const text = () => events.map((e) => (e.type === 'install' ? (e.text ?? '') + e.line : '')).join('')
  while (!/Downloading torch/.test(text()) && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 20))
  expect(text()).toContain('$ uv pip install torch')
  expect(envs.cancel('board1')).toBe(true)
  expect(await result).toEqual({ ok: false, error: 'Cancelled.' })
  expect(Date.now() - t0).toBeLessThan(8_000)
  expect(events.at(-1)).toMatchObject({ type: 'install', done: true, ok: false, line: 'Cancelled.' })
  expect(envs.cancel('board1')).toBe(false)
}, 15_000)
