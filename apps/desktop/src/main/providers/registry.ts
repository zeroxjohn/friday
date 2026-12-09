// The ProviderRegistry: the harnesses friday can drive and what it knows about each. It detects the CLI, asks it who
// is signed in, runs its sign-in flow, and keeps the result in provider_bindings. docs/provider-auth.md has the design and the terms.
import type { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { delimiter, resolve } from 'node:path'
import type { LoginStart, ProviderId, ProviderStatus, ProviderUsage } from '../../bridge/types'
import { ADAPTERS, type ProviderAdapter } from './adapters'
import { readBindings, writeBinding, type Binding } from './bindings'
import { findExecutable, parseVersion, run, searchPath, usable } from './locate'
import { LoginTerminals, writeLoginScript } from './terminal'
import { antigravityTooOld, antigravityUsage, claudeUsage } from './usage'

/**
 * Codex is off by default: friday supports Claude Code now, and a second harness means a second CLI to detect, sign in
 * and keep current. `FRIDAY_ENABLE_CODEX=1` brings it back - the adapter, its tests and its fake stay in the repository -
 * so turning it on again is a flag, not a rewrite.
 */
export const CODEX_ENABLED = process.env.FRIDAY_ENABLE_CODEX === '1'
export const PROVIDERS = (Object.keys(ADAPTERS) as ProviderId[]).filter((id) => id !== 'codex' || CODEX_ENABLED)

export interface RegistryHooks {
  /** A status changed (after a check, or after a sign-in terminal exits). */
  changed(s: ProviderStatus[]): void
  terminalData(terminalId: string, data: string): void
  terminalExit(terminalId: string, code: number | null): void
  /** Opens a file with the system (Terminal.app for a .command file). */
  openExternal(path: string): Promise<void>
}

/** The providers that report plan limits, and how friday reads them. */
export type UsageReaders = Partial<Record<ProviderId, typeof claudeUsage>>
const USAGE_READERS: UsageReaders = { claude: claudeUsage, antigravity: antigravityUsage }

export class ProviderRegistry {
  readonly terminals: LoginTerminals
  private checks = new Map<ProviderId, Promise<ProviderStatus>>()
  /** The last plan usage each provider reported, in memory only, and the reads still running. */
  private usage = new Map<ProviderId, ProviderUsage>()
  private usageReads = new Set<ProviderId>()
  private env: NodeJS.ProcessEnv

  constructor(private db: () => DatabaseSync, private hooks: RegistryHooks, env: NodeJS.ProcessEnv = process.env, private readers: UsageReaders = USAGE_READERS) {
    this.env = env
    this.terminals = new LoginTerminals({
      data: (id, d) => hooks.terminalData(id, d),
      exit: (id, code) => {
        hooks.terminalExit(id, code)
        // the CLI wrote (or did not write) its login: read it back now
        const owner = id.split('-')[0] as ProviderId
        if (ADAPTERS[owner]) void this.check(owner).then((s) => hooks.changed([s]))
      },
    })
  }

  private home() { return this.env.HOME || homedir() }

  private binding(id: ProviderId): Binding {
    const found = readBindings(this.db()).find((b) => b.id === id)
    return found ?? { id, provider: id, label: ADAPTERS[id].name, executable: null, customExecutable: null, configDir: null, version: null, auth: 'unknown', account: null, problem: null, checkedAt: null }
  }

  private status(a: ProviderAdapter, b: Binding, checking = false): ProviderStatus {
    return {
      id: a.id, name: a.name, bindingId: b.id, installed: !!b.executable, executable: b.executable, customExecutable: b.customExecutable, version: b.version,
      configDir: b.configDir, auth: b.auth, account: b.account, problem: b.problem, install: a.install, checkedAt: b.checkedAt, checking,
      usage: b.auth === 'signed-in' ? this.usage.get(a.id) ?? null : null, usageChecking: this.usageReads.has(a.id),
    }
  }

  /**
   * Read the plan usage in the background after a check finds the CLI signed in, and send the row again when it
   * lands. Claude Code and Antigravity report usage; a signed-out CLI forgets the last reading.
   */
  private refreshUsage(id: ProviderId, b: Binding) {
    const read = this.readers[id]
    if (!read || b.auth !== 'signed-in' || !b.executable) { this.usage.delete(id); return }
    if (this.usageReads.has(id)) return
    const tooOld = id === 'antigravity' ? antigravityTooOld(b.version) : null
    if (tooOld) { this.usage.set(id, tooOld); return }
    this.usageReads.add(id)
    const exe = b.executable
    void this.childEnv(ADAPTERS[id], b.configDir)
      .then((env) => read(exe, Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string'))))
      .then((u) => { this.usage.set(id, u) })
      .finally(() => {
        this.usageReads.delete(id)
        this.hooks.changed([this.status(ADAPTERS[id], this.binding(id), this.checks.has(id))])
      })
  }

  /** What friday last saw, without running anything. */
  list(): ProviderStatus[] {
    return PROVIDERS.map((id) => this.status(ADAPTERS[id], this.binding(id), this.checks.has(id)))
  }

  /**
   * The environment a CLI runs with: the full search path as PATH, and the config folder only when it is not the
   * CLI's default. Claude Code names its keychain item after CLAUDE_CONFIG_DIR, so setting it to ~/.claude, the
   * default, makes a signed-in Claude Code report "signed out".
   */
  private async childEnv(a: ProviderAdapter, configDir: string | null) {
    const env: NodeJS.ProcessEnv = { ...this.env, PATH: (await searchPath(this.env)).join(delimiter) }
    if (!configDir) return env
    if (resolve(configDir) === resolve(a.defaultConfigDir(this.home()))) delete env[a.configEnv]
    else env[a.configEnv] = configDir
    return env
  }

  /** Detect the binary, read its version and ask who is signed in. One check per provider at a time. */
  check(id: ProviderId): Promise<ProviderStatus> {
    const running = this.checks.get(id)
    if (running) return running
    const p = this.runCheck(id).finally(() => this.checks.delete(id))
    this.checks.set(id, p)
    return p
  }

  private async runCheck(id: ProviderId): Promise<ProviderStatus> {
    const a = ADAPTERS[id]
    const prev = this.binding(id)
    const dirs = await searchPath(this.env)
    let exe: string | null = null
    let customProblem: string | null = null
    if (prev.customExecutable) {
      if (usable(prev.customExecutable)) exe = prev.customExecutable
      else customProblem = 'Custom CLI path not found or not executable: ' + prev.customExecutable
    } else {
      exe = a.find ? a.find(this.home(), this.env, dirs) : findExecutable(a.binary, dirs)
    }
    const next: Binding = { ...prev, executable: exe, checkedAt: Date.now() }
    if (!exe) Object.assign(next, { version: null, auth: 'unknown', account: null, problem: customProblem })
    else {
      const env = await this.childEnv(a, prev.configDir)
      const [v, s] = await Promise.all([run(exe, ['--version'], env, 5000), a.status(exe, env)])
      Object.assign(next, { version: parseVersion(v.stdout + ' ' + v.stderr) ?? s.version ?? null, auth: s.auth, account: s.account, problem: s.problem, configDir: prev.configDir ?? s.configDir })
    }
    writeBinding(this.db(), next)
    this.refreshUsage(id, next)
    return this.status(a, next)
  }

  /** Set (or clear with null/empty) a custom binary path for a provider, then re-check and notify listeners. */
  async setPath(id: ProviderId, rawPath: string | null): Promise<ProviderStatus> {
    await this.checks.get(id)
    const trimmed = typeof rawPath === 'string' ? rawPath.trim() : ''
    const expanded = trimmed ? (trimmed.startsWith('~/') ? resolve(this.home(), trimmed.slice(2)) : resolve(trimmed)) : null
    const prev = this.binding(id)
    writeBinding(this.db(), { ...prev, customExecutable: expanded })
    const s = await this.check(id)
    this.hooks.changed([s])
    return s
  }

  /**
   * Run the CLI's own sign-out (`claude auth logout`, `codex logout`), then ask the CLI again. The CLI removes its own
   * stored login, so it is signed out for every app and terminal that uses that config folder, not only for friday.
   * Throws with the CLI's own words when it is still signed in afterwards.
   */
  async logout(id: ProviderId): Promise<ProviderStatus> {
    const a = ADAPTERS[id]
    await this.checks.get(id)
    let b = this.binding(id)
    if (!b.executable || !usable(b.executable)) {
      await this.check(id)
      b = this.binding(id)
    }
    if (!b.executable) throw new Error(a.name + ' is not installed')
    const env = await this.childEnv(a, b.configDir)
    const r = a.logout ? await a.logout(b.executable, env) : await run(b.executable, a.logoutArgs, env, 15000)
    const s = await this.check(id)
    this.hooks.changed([s])
    if (s.auth !== 'signed-in') return s
    const said = (r.stderr.trim() || r.stdout.trim()).split('\n')[0].slice(0, 200)
    const command = [a.binary, ...a.logoutArgs].join(' ')
    throw new Error(r.timedOut ? command + ' did not finish within 15 seconds. ' + a.name + ' is still signed in.'
      : a.name + ' is still signed in. ' + command + (r.code ? ' ended with exit code ' + r.code : ' ended') + (said ? ': ' + said : '.'))
  }

  /**
   * The binary and the environment a session runs with: the full search path, and the config folder only when it is not
   * the default. Checks the CLI first when friday has never seen it. Null when it is not installed.
   */
  async launch(id: ProviderId): Promise<{ executable: string; env: Record<string, string> } | null> {
    let b = this.binding(id)
    if (!b.executable || !usable(b.executable)) {
      try { await this.check(id) } catch { /* stays missing */ }
      b = this.binding(id)
    }
    if (!b.executable) return null
    const env = await this.childEnv(ADAPTERS[id], b.configDir)
    return { executable: b.executable, env: Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string')) }
  }

  /** Run the CLI's own sign-in in a terminal shown in friday, or in Terminal.app when node-pty cannot load. */
  async login(id: ProviderId, cols: number, rows: number): Promise<LoginStart> {
    const a = ADAPTERS[id]
    let b = this.binding(id)
    if (!b.executable || !usable(b.executable)) {
      await this.check(id)
      b = this.binding(id)
    }
    if (!b.executable) throw new Error(a.name + ' is not installed')
    const env = await this.childEnv(a, b.configDir)
    const command = [a.binary, ...a.loginArgs].join(' ')
    const terminalId = this.terminals.start(id, b.executable, a.loginArgs, env, cols, rows)
    if (terminalId) return { mode: 'terminal', terminalId, command }
    const extra: Record<string, string> = { PATH: env.PATH ?? '' }
    if (env[a.configEnv]) extra[a.configEnv] = env[a.configEnv]!
    const script = writeLoginScript(id, b.executable, a.loginArgs, extra)
    if (!this.env.FRIDAY_E2E) await this.hooks.openExternal(script.path)
    return { mode: 'external', command }
  }
}
