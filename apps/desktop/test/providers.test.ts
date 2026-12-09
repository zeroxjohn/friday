// The provider layer without Electron: detection, the two adapters against fake CLIs, and what lands in
// provider_bindings. The fakes refuse any command that would run a model (test/fake-cli.mjs).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { calls, installFakes, setFake } from './fake-cli.mjs'
import { antigravity, claude, codex } from '../src/main/providers/adapters'
import { readBindings } from '../src/main/providers/bindings'
import { byVersionDesc, findAntigravityExecutable, findExecutable, installDirs, parseVersion, searchPath } from '../src/main/providers/locate'
import { CODEX_ENABLED, PROVIDERS, ProviderRegistry } from '../src/main/providers/registry'
import { antigravityUsage, claudeUsage } from '../src/main/providers/usage'
import type { ProviderStatus } from '../src/bridge/types'
import { BoardStore } from '../src/main/boards/store'

const root = mkdtempSync(join(tmpdir(), 'friday-providers-test-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const bin = join(root, 'bin')
const state = join(root, 'state')
const home = join(root, 'home')
mkdirSync(home)
installFakes(bin, state, {
  claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' },
  codex: { version: '0.172.0', loggedIn: false, email: 'jo@acme.com' },
  agy: { version: '1.5.8', loggedIn: true, email: 'jo@gmail.com' },
})
const env = { HOME: home, PATH: bin, FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin }
const hooks = { changed() {}, terminalData() {}, terminalExit() {}, async openExternal() {} }
/** No plan-usage reads: the registry tests below count status changes, and a usage read adds one of its own. */
const noUsage = {}

describe('finding the CLIs', () => {
  it('searches the install folders a GUI app does not have on its PATH, newest nvm Node first', () => {
    const h = join(root, 'nvmhome')
    for (const v of ['v9.11.2', 'v22.12.0', 'v24.1.0']) mkdirSync(join(h, '.nvm/versions/node', v, 'bin'), { recursive: true })
    const dirs = installDirs(h, {})
    expect(dirs.slice(0, 4)).toEqual([join(h, '.local/bin'), join(h, '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin'])
    expect(dirs.filter((d) => d.includes('.nvm'))).toEqual(['v24.1.0', 'v22.12.0', 'v9.11.2'].map((v) => join(h, '.nvm/versions/node', v, 'bin')))
    expect(['v9.0.0', 'v24.1.0', 'v22.12.3'].sort(byVersionDesc)).toEqual(['v24.1.0', 'v22.12.3', 'v9.0.0'])
  })

  it('takes the first executable file, and skips one without the execute bit', () => {
    const a = join(root, 'a'), b = join(root, 'b')
    mkdirSync(a); mkdirSync(b)
    writeFileSync(join(a, 'claude'), '')
    writeFileSync(join(b, 'claude'), '#!/bin/sh\n'); chmodSync(join(b, 'claude'), 0o755)
    expect(findExecutable('claude', [a, b])).toBe(join(b, 'claude'))
    expect(findExecutable('codex', [a, b])).toBe(null)
  })

  it('uses only FRIDAY_PROVIDER_PATH when it is set, so tests never reach a real CLI', async () => {
    expect(await searchPath({ FRIDAY_PROVIDER_PATH: bin, PATH: '/usr/bin', HOME: home })).toEqual([bin])
  })

  it('reads versions from all CLIs', () => {
    expect(parseVersion('2.1.331 (Claude Code)')).toBe('2.1.331')
    expect(parseVersion('codex-cli 0.172.0')).toBe('0.172.0')
    expect(parseVersion('codex-cli 0.173.0-alpha.2')).toBe('0.173.0-alpha.2')
    expect(parseVersion('antigravity 1.5.8')).toBe('1.5.8')
    expect(parseVersion('no version here')).toBe(null)
  })

  it('auto-locates Antigravity from T3 managed tools and userdata fallback folders', () => {
    const h = join(root, 'agyhome')
    const rel = 'a'.repeat(64)
    const t3Dir = join(h, '.t3', 'tools', 'antigravity-acp', `${process.platform}-${process.arch}`)
    mkdirSync(join(t3Dir, 'versions', rel), { recursive: true })
    const binName = process.platform === 'win32' ? 'agy.exe' : 'antigravity'
    const managedBin = join(t3Dir, 'versions', rel, binName)
    writeFileSync(managedBin, '#!/bin/sh\n'); chmodSync(managedBin, 0o755)
    writeFileSync(join(t3Dir, 'active.json'), JSON.stringify({ releaseId: rel }))
    expect(findAntigravityExecutable(h, {}, [])).toBe(managedBin)
    // FRIDAY_PROVIDER_PATH keeps tests isolated from host folders
    expect(findAntigravityExecutable(h, { FRIDAY_PROVIDER_PATH: join(root, 'empty') }, [])).toBe(null)

    const h2 = join(root, 'agyhome2')
    const userBinDir = join(h2, '.t3', 'userdata', 'providers', 'antigravity', 'bin')
    mkdirSync(userBinDir, { recursive: true })
    const userBin = join(userBinDir, 'agy')
    writeFileSync(userBin, '#!/bin/sh\n'); chmodSync(userBin, 0o755)
    expect(findAntigravityExecutable(h2, {}, [])).toBe(userBin)
  })
})

describe('adapters', () => {
  it('Claude Code: signed in, with the account and plan', async () => {
    const s = await claude.status(join(bin, 'claude'), env)
    expect(s).toEqual({ auth: 'signed-in', configDir: join(home, '.claude'), problem: null, account: { email: 'jo@acme.com', plan: 'Max 5x', method: 'Claude subscription', org: "jo@acme.com's Organization" } })
  })

  it('Claude Code: signed out, and an old CLI without auth status', async () => {
    setFake(state, 'claude', { version: '2.1.331', loggedIn: false })
    expect((await claude.status(join(bin, 'claude'), env)).auth).toBe('signed-out')
    setFake(state, 'claude', { version: '1.0.0', noAuthStatus: true })
    const old = await claude.status(join(bin, 'claude'), env)
    expect(old.auth).toBe('unknown')
    expect(old.problem).toMatch(/Update it/)
  })

  it('Codex: app-server account/read, signed out then signed in', async () => {
    setFake(state, 'codex', { version: '0.172.0', loggedIn: false })
    expect(await codex.status(join(bin, 'codex'), env)).toEqual({ auth: 'signed-out', account: null, configDir: join(home, '.codex'), problem: null })
    setFake(state, 'codex', { version: '0.172.0', loggedIn: true, email: 'jo@acme.com' })
    const s = await codex.status(join(bin, 'codex'), env)
    expect(s.auth).toBe('signed-in')
    expect(s.account).toEqual({ email: 'jo@acme.com', plan: 'Pro', method: 'ChatGPT plan', org: null })
  })

  it('Codex: falls back to login status when app-server is missing', async () => {
    setFake(state, 'codex', { version: '0.9.0', loggedIn: true, noAppServer: true })
    const s = await codex.status(join(bin, 'codex'), env)
    expect(s.auth).toBe('signed-in')
    expect(s.account?.method).toBe('ChatGPT plan')
  })

  it('Antigravity: ACP initialize + authenticate reports signed in, signed out, and auth-URL suppression', async () => {
    setFake(state, 'agy', { version: '1.5.8', loggedIn: true, email: 'jo@gmail.com' })
    const ok = await antigravity.status(join(bin, 'agy'), env)
    expect(ok).toEqual({
      auth: 'signed-in',
      configDir: join(home, '.gemini'),
      problem: null,
      version: '1.5.8',
      account: { email: 'jo@gmail.com', plan: null, method: 'Google account', org: null },
    })
    setFake(state, 'agy', { version: '1.5.8', loggedIn: false })
    expect((await antigravity.status(join(bin, 'agy'), env)).auth).toBe('signed-out')
    setFake(state, 'agy', { version: '1.5.8', authUrl: true })
    expect((await antigravity.status(join(bin, 'agy'), env)).auth).toBe('signed-out')
  })
})

describe('registry', () => {
  it('stores path, version, config folder and label, and never a token', async () => {
    setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' })
    setFake(state, 'codex', { version: '0.172.0', loggedIn: false })
    setFake(state, 'agy', { version: '1.5.8', loggedIn: true, email: 'jo@gmail.com' })
    const store = new BoardStore(join(root, 'friday.db'))
    const reg = new ProviderRegistry(() => store.db, hooks, env, noUsage)
    // Codex is off by default; Claude and Antigravity are listed
    expect(PROVIDERS).toEqual(CODEX_ENABLED ? ['claude', 'codex', 'antigravity'] : ['claude', 'antigravity'])
    expect(reg.list().map((s) => [s.id, s.installed, s.checkedAt])).toEqual(PROVIDERS.map((id) => [id, false, null]))
    const [c, x, g] = await Promise.all([reg.check('claude'), reg.check('codex'), reg.check('antigravity')])
    expect([c.installed, c.version, c.auth, c.account?.email]).toEqual([true, '2.1.331', 'signed-in', 'jo@acme.com'])
    expect([x.installed, x.version, x.auth]).toEqual([true, '0.172.0', 'signed-out'])
    expect([g.installed, g.version, g.auth, g.account?.email]).toEqual([true, '1.5.8', 'signed-in', 'jo@gmail.com'])
    const rows = store.db.prepare('SELECT * FROM provider_bindings ORDER BY id').all() as Record<string, unknown>[]
    expect(rows.map((r) => [r.id, r.provider, r.label, r.executable, r.config_dir])).toEqual([
      ['antigravity', 'antigravity', 'Antigravity', join(bin, 'agy'), join(home, '.gemini')],
      ['claude', 'claude', 'Claude Code', join(bin, 'claude'), join(home, '.claude')],
      ['codex', 'codex', 'Codex', join(bin, 'codex'), join(home, '.codex')],
    ])
    expect(readBindings(store.db).find((b) => b.id === 'claude')?.version).toBe('2.1.331')
    expect(JSON.stringify(rows)).not.toMatch(/token|secret|password|sk-|refresh/i)
    store.close()
  })

  it('passes a config folder only when it is not the default (Claude Code names its keychain item after it)', async () => {
    const store = new BoardStore(join(root, 'friday-2.db'))
    const reg = new ProviderRegistry(() => store.db, hooks, env, noUsage)
    await reg.check('claude')
    store.db.prepare("UPDATE provider_bindings SET config_dir = ? WHERE id = 'claude'").run(join(home, '.claude'))
    await reg.check('claude')
    store.db.prepare("UPDATE provider_bindings SET config_dir = ? WHERE id = 'claude'").run(join(home, '.claude-work'))
    await reg.check('claude')
    const seen = calls(state).filter((c: { name: string; args: string[] }) => c.name === 'claude' && c.args[0] === 'auth').slice(-3).map((c: { env: { CLAUDE_CONFIG_DIR: string | null } }) => c.env.CLAUDE_CONFIG_DIR)
    expect(seen).toEqual([null, null, join(home, '.claude-work')])
    store.close()
  })

  it('sign-out runs the CLI\'s own logout, then checks again', async () => {
    setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' })
    setFake(state, 'codex', { version: '0.172.0', loggedIn: true, email: 'jo@acme.com' })
    const store = new BoardStore(join(root, 'friday-logout.db'))
    const seen: ProviderStatus[][] = []
    const reg = new ProviderRegistry(() => store.db, { ...hooks, changed: (s) => seen.push(s) }, env, noUsage)
    await Promise.all([reg.check('claude'), reg.check('codex')])
    const before = calls(state).length
    const [c, x] = [await reg.logout('claude'), await reg.logout('codex')]
    expect([c.auth, c.account, x.auth, x.account]).toEqual(['signed-out', null, 'signed-out', null])
    const ran = calls(state).slice(before).map((l: { name: string; args: string[] }) => l.name + ' ' + l.args.join(' '))
    expect(ran.filter((l: string) => /logout/.test(l))).toEqual(['claude auth logout', 'codex logout'])
    expect(ran.indexOf('claude auth logout')).toBeLessThan(ran.lastIndexOf('claude auth status --json'))
    expect(seen.map((l) => l.map((s) => [s.id, s.auth]))).toEqual([[['claude', 'signed-out']], [['codex', 'signed-out']]])
    expect(readBindings(store.db).map((b) => b.auth)).toEqual(['signed-out', 'signed-out'])
    store.close()
  })

  it('a sign-out that fails says why, and the row stays signed in', async () => {
    setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com', logoutFails: true })
    const store = new BoardStore(join(root, 'friday-logout-fail.db'))
    const reg = new ProviderRegistry(() => store.db, hooks, env, noUsage)
    await expect(reg.logout('claude')).rejects.toThrow('Claude Code is still signed in. claude auth logout ended with exit code 1: error: could not remove the stored login: permission denied')
    expect(reg.list().find((s) => s.id === 'claude')?.auth).toBe('signed-in')
    await expect(new ProviderRegistry(() => store.db, hooks, { ...env, FRIDAY_PROVIDER_PATH: join(root, 'empty') }, noUsage).logout('codex')).rejects.toThrow('Codex is not installed')
    store.close()
  })

  it('a missing CLI is "not installed", and nothing ever ran a model', async () => {
    const store = new BoardStore(join(root, 'friday-3.db'))
    const reg = new ProviderRegistry(() => store.db, hooks, { ...env, FRIDAY_PROVIDER_PATH: join(root, 'empty') }, noUsage)
    const s = await reg.check('codex')
    expect([s.installed, s.executable, s.version]).toEqual([false, null, null])
    store.close()
    expect(calls(state).filter((c: { forbidden?: boolean }) => c.forbidden)).toEqual([])
  })

  it('Antigravity supports custom binary paths via setPath and ACP logout', async () => {
    setFake(state, 'agy', { version: '1.5.8', loggedIn: true, email: 'jo@gmail.com' })
    const store = new BoardStore(join(root, 'friday-agy.db'))
    const reg = new ProviderRegistry(() => store.db, hooks, { ...env, FRIDAY_PROVIDER_PATH: join(root, 'empty') }, noUsage)
    expect((await reg.check('antigravity')).installed).toBe(false)

    // Point at a missing custom path -> clear error
    const bad = await reg.setPath('antigravity', join(root, 'does-not-exist'))
    expect(bad.installed).toBe(false)
    expect(bad.problem).toMatch(/not found|not executable/i)

    // Point at the fake agy binary -> detected and signed in
    const good = await reg.setPath('antigravity', join(bin, 'agy'))
    expect([good.installed, good.auth, good.customExecutable, good.executable]).toEqual([true, 'signed-in', join(bin, 'agy'), join(bin, 'agy')])

    // Sign out via ACP logout RPC
    const out = await reg.logout('antigravity')
    expect(out.auth).toBe('signed-out')

    // Clearing custom path returns to auto-detect (not found in empty FRIDAY_PROVIDER_PATH)
    const cleared = await reg.setPath('antigravity', null)
    expect([cleared.installed, cleared.customExecutable]).toEqual([false, null])
    store.close()
  })

  it('reads plan usage after a signed-in Claude check, sends the row again, and forgets it on sign-out', async () => {
    setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' })
    const store = new BoardStore(join(root, 'friday-usage.db'))
    const seen: ProviderStatus[][] = []
    const read = async () => ({ fiveHour: { usedPercent: 24, resetsAt: 1 }, sevenDay: { usedPercent: 28, resetsAt: 2 }, checkedAt: 3, error: null })
    const reg = new ProviderRegistry(() => store.db, { ...hooks, changed: (s) => seen.push(s) }, env, { claude: read })
    const first = await reg.check('claude')
    expect([first.usage, first.usageChecking]).toEqual([null, true])
    await expect.poll(() => seen.length).toBe(1)
    expect([seen[0][0].usage?.fiveHour?.usedPercent, seen[0][0].usage?.sevenDay?.usedPercent, seen[0][0].usageChecking]).toEqual([24, 28, false])
    expect(reg.list()[0].usage?.checkedAt).toBe(3)
    setFake(state, 'claude', { version: '2.1.331', loggedIn: false })
    const out = await reg.check('claude')
    expect([out.auth, out.usage, out.usageChecking]).toEqual(['signed-out', null, false])
    store.close()
  })

  it('claudeUsage reads the 5-hour and 7-day windows through the Agent SDK without sending a prompt', async () => {
    setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com', usage: { five: 24, seven: 99.6 } })
    const before = calls(state).length
    const u = await claudeUsage(join(bin, 'claude'), { ...env, PATH: bin + ':' + process.env.PATH } as Record<string, string>, 20000)
    expect([u.error, u.fiveHour?.usedPercent, u.sevenDay?.usedPercent]).toEqual([null, 24, 99.6])
    expect(u.fiveHour!.resetsAt! - Date.now()).toBeGreaterThan(60 * 60_000)
    const ran = calls(state).slice(before)
    expect(ran.filter((c: { args: string[] }) => c.args[0] === '<sdk>').map((c: { args: string[] }) => c.args[1])).toEqual(['initialize', 'get_usage'])
    expect(ran.filter((c: { forbidden?: boolean }) => c.forbidden)).toEqual([])
  }, 30000)

  it('claudeUsage fails soft: a signed-out CLI says plan limits do not apply, and a CLI that hangs times out', async () => {
    setFake(state, 'claude', { version: '2.1.331', loggedIn: false })
    const runEnv = { ...env, PATH: bin + ':' + process.env.PATH } as Record<string, string>
    expect((await claudeUsage(join(bin, 'claude'), runEnv, 20000)).error).toBe('Plan limits do not apply to this sign-in.')
    setFake(state, 'claude', { version: '2.1.331', loggedIn: true, usageDelayMs: 5000 })
    const slow = await claudeUsage(join(bin, 'claude'), runEnv, 1000)
    expect([slow.fiveHour, slow.error]).toEqual([null, 'Claude Code did not report its usage within 1 seconds.'])
    setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' })
  }, 30000)
})

describe('Antigravity plan usage', () => {
  const agy = join(bin, 'agy')
  const runEnv = { ...env, PATH: bin + ':' + process.env.PATH } as Record<string, string>
  const none = { fiveHour: null, sevenDay: null }

  it('reads both pools from `agy usage --json`, with no token file, and runs nothing else', async () => {
    setFake(state, 'agy', { version: '1.5.26', loggedIn: true })
    const before = calls(state).length
    const u = await antigravityUsage(agy, runEnv, 20000)
    expect(u.error).toBe(null)
    expect(u.groups?.map((g) => [g.name, Math.round(g.fiveHour!.usedPercent), Math.round(g.sevenDay!.usedPercent)])).toEqual([['Gemini Models', 60, 25], ['Claude and GPT models', 0, 90]])
    // an untouched window has no reset time; the summary is the pool with the least left in each window
    expect(u.groups![1].fiveHour!.resetsAt).toBe(null)
    expect(u.fiveHour).toEqual(u.groups![0].fiveHour)
    expect(u.sevenDay).toEqual(u.groups![1].sevenDay)
    expect(calls(state).slice(before).map((c: { args: string[] }) => c.args)).toEqual([['usage', '--json']])
  }, 30000)

  it('says why, without throwing: signed out, an older CLI, and output it cannot read', async () => {
    const read = async (fake: Record<string, unknown>) => {
      setFake(state, 'agy', { version: '1.5.26', loggedIn: true, ...fake })
      const u = await antigravityUsage(agy, runEnv, 20000)
      expect(u).toMatchObject(none)
      return u.error
    }
    expect(await read({ loggedIn: false })).toBe('Sign in to Antigravity to see its limits.')
    expect(await read({ noUsageCommand: true })).toBe('Update Antigravity to 1.5.22 or newer to see its limits.')
    const unreadable = 'friday could not read the usage Antigravity reported.'
    expect(await read({ usageOutput: '{"status": "SUCC' })).toBe(unreadable)
    expect(await read({ usageOutput: 'null' })).toBe(unreadable)
    expect(await read({ usageOutput: JSON.stringify({ status: 'ERROR', command: { name: 'usage', data: { groups: [] } } }) })).toBe(unreadable)
    expect(await read({ usageOutput: JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [null, { name: 'Gemini Models', buckets: 'none' }] } } }) })).toBe('Antigravity reported no usage limits.')
    expect((await antigravityUsage(join(bin, 'no-such-agy'), runEnv, 20000)).error).toBe('Antigravity could not report its usage.')
  }, 60000)

  it('times out, even when a child of the CLI keeps the output open', async () => {
    const hangs = join(root, 'agy-hangs')
    writeFileSync(hangs, '#!/bin/sh\nsleep 8\necho done\n')
    chmodSync(hangs, 0o755)
    const t0 = Date.now()
    const u = await antigravityUsage(hangs, { ...runEnv, PATH: '/usr/bin:/bin' }, 1000)
    expect(u).toMatchObject({ ...none, error: 'Antigravity did not report its usage within 1 seconds.' })
    expect(Date.now() - t0).toBeLessThan(5000)
  }, 30000)

  it('the registry reads it after a signed-in check, skips an older CLI, and forgets it on sign-out', async () => {
    setFake(state, 'agy', { version: '1.5.26', loggedIn: true, email: 'jo@gmail.com' })
    const store = new BoardStore(join(root, 'friday-agy-usage.db'))
    const seen: ProviderStatus[][] = []
    const reg = new ProviderRegistry(() => store.db, { ...hooks, changed: (s) => seen.push(s) }, env)
    const row = () => reg.list().find((s) => s.id === 'antigravity')!
    expect((await reg.check('antigravity')).usageChecking).toBe(true)
    await expect.poll(() => seen.length, { timeout: 20000 }).toBe(1)
    expect([row().usage?.error, row().usage?.groups?.length, row().usageChecking]).toEqual([null, 2, false])

    setFake(state, 'agy', { version: '1.5.14', loggedIn: true })
    const before = calls(state).length
    const old = await reg.check('antigravity')
    expect([old.usage?.error, old.usageChecking]).toEqual(['Update Antigravity to 1.5.22 or newer to see its limits.', false])
    expect(calls(state).slice(before).filter((c: { args: string[] }) => c.args[0] === 'usage')).toEqual([])

    setFake(state, 'agy', { version: '1.5.26', loggedIn: false })
    const out = await reg.check('antigravity')
    expect([out.auth, out.usage, out.usageChecking]).toEqual(['signed-out', null, false])
    store.close()
  }, 60000)
})
