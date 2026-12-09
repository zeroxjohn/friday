// One adapter per harness. An adapter knows how to ask its CLI who is signed in, and which command signs in. It never
// reads the CLI's credential files or keychain items, and nothing it returns is a secret: an email, a plan name, a
// config folder. Neither status check runs a model, so it spends no tokens.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { ProviderAccount, ProviderAuth, ProviderId } from '../../bridge/types'
import { findAntigravityExecutable, run } from './locate'
import {
  ACP_PROTOCOL_VERSION,
  ANTIGRAVITY_AUTH_STDOUT_PREFIX,
  antigravityClientInfo,
  isAntigravitySignInRequiredError,
  num,
  obj,
} from '../agents/antigravityProtocol'

export interface StatusResult {
  auth: ProviderAuth
  account: ProviderAccount | null
  /** The config folder the CLI says it uses (~/.claude, ~/.codex, ~/.gemini), when it says. */
  configDir: string | null
  problem: string | null
  /** Optional version discovered during the status probe (fallback when `--version` prints nothing). */
  version?: string | null
}

export interface ProviderAdapter {
  id: ProviderId
  name: string
  binary: string
  /** The variable that points the CLI at another config folder, for a second account. */
  configEnv: 'CLAUDE_CONFIG_DIR' | 'CODEX_HOME' | 'GEMINI_HOME'
  defaultConfigDir(home: string): string
  install: { command: string; url: string }
  /** Arguments for the CLI's own sign-in flow, run in a terminal. */
  loginArgs: string[]
  /** Arguments for the CLI's own sign-out. It removes the CLI's stored login, so the CLI is signed out everywhere. */
  logoutArgs: string[]
  /** Custom locator when the CLI may also live outside standard PATH folders. */
  find?(home: string, env: NodeJS.ProcessEnv, dirs: string[]): string | null
  /** Custom sign-out implementation when logout happens over JSON-RPC instead of a subcommand. */
  logout?(exe: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>
  status(exe: string, env: NodeJS.ProcessEnv): Promise<StatusResult>
}

const PLANS: Record<string, string> = { pro: 'Pro', max: 'Max', ultra: 'Ultra', team: 'Team', enterprise: 'Enterprise', free: 'Free' }
const plan = (raw: unknown) => {
  if (typeof raw !== 'string' || !raw) return null
  const [base, tier] = raw.toLowerCase().split('_')
  return (PLANS[base] ?? raw.charAt(0).toUpperCase() + raw.slice(1)) + (tier && /^\d+x$/.test(tier) ? ' ' + tier : '')
}
const str = (v: unknown) => (typeof v === 'string' && v ? v : null)

export const claude: ProviderAdapter = {
  id: 'claude',
  name: 'Claude Code',
  binary: 'claude',
  configEnv: 'CLAUDE_CONFIG_DIR',
  defaultConfigDir: (home) => join(home, '.claude'),
  install: { command: 'curl -fsSL https://claude.ai/install.sh | bash', url: 'https://code.claude.com/docs/en/setup' },
  loginArgs: ['auth', 'login'],
  logoutArgs: ['auth', 'logout'],
  // `claude auth status --json` reads the stored login and prints {loggedIn, authMethod, email, subscriptionType, …}.
  async status(exe, env) {
    const r = await run(exe, ['auth', 'status', '--json'], env)
    let j: Record<string, unknown> | null = null
    try { j = JSON.parse(r.stdout) } catch { /* an old CLI has no auth status */ }
    if (!j || typeof j.loggedIn !== 'boolean') {
      return { auth: 'unknown', account: null, configDir: null, problem: r.timedOut ? 'Claude Code did not answer within 8 seconds.' : 'This Claude Code cannot report its sign-in. Update it (claude update), then check again.' }
    }
    const configDir = str(j.configDirectory)
    if (!j.loggedIn) return { auth: 'signed-out', account: null, configDir, problem: null }
    const method = j.authMethod === 'claude.ai' ? 'Claude subscription' : /key|console/i.test(String(j.authMethod)) ? 'API key' : str(j.authMethod)
    return {
      auth: 'signed-in', configDir, problem: null,
      account: { email: str(j.email), plan: plan(j.planTier ?? j.subscriptionType), method, org: str(j.orgName) },
    }
  },
}

/**
 * Asks `codex app-server` (JSON-RPC over stdio, one JSON object per line) for the account: initialize, initialized,
 * then account/read without a token refresh. About 150 ms. Null when the server does not answer.
 */
export function codexAccount(exe: string, env: NodeJS.ProcessEnv, timeout = 8000): Promise<{ codexHome: string | null; result: Record<string, unknown> } | null> {
  return new Promise((resolve) => {
    let done = false
    let codexHome: string | null = null
    let buf = ''
    const p = spawn(exe, ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const finish = (v: { codexHome: string | null; result: Record<string, unknown> } | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      p.stdin.end()
      p.kill()
      resolve(v)
    }
    const timer = setTimeout(() => finish(null), timeout)
    const send = (m: object) => p.stdin.write(JSON.stringify(m) + '\n')
    p.on('error', () => finish(null))
    p.on('exit', () => finish(null))
    p.stdin.on('error', () => finish(null))
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (chunk: string) => {
      buf += chunk
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        let m: { id?: number; result?: Record<string, unknown>; error?: unknown }
        try { m = JSON.parse(line) } catch { continue }
        if (m.id === 1) {
          if (!m.result) return finish(null)
          codexHome = str(m.result.codexHome)
          send({ method: 'initialized' })
          send({ id: 2, method: 'account/read', params: { refreshToken: false } })
        } else if (m.id === 2) finish(m.result ? { codexHome, result: m.result } : null)
      }
    })
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'friday', title: 'friday', version: process.env.npm_package_version ?? '0.0.1' }, capabilities: null } })
  })
}

export const codex: ProviderAdapter = {
  id: 'codex',
  name: 'Codex',
  binary: 'codex',
  configEnv: 'CODEX_HOME',
  defaultConfigDir: (home) => join(home, '.codex'),
  install: { command: 'npm install -g @openai/codex', url: 'https://github.com/openai/codex' },
  loginArgs: ['login'],
  logoutArgs: ['logout'],
  async status(exe, env) {
    const a = await codexAccount(exe, env)
    if (a) {
      const acc = a.result.account as Record<string, unknown> | null
      if (!acc) return { auth: 'signed-out', account: null, configDir: a.codexHome, problem: null }
      const method = acc.type === 'chatgpt' ? 'ChatGPT plan' : acc.type === 'apiKey' ? 'API key' : str(acc.type)
      return { auth: 'signed-in', configDir: a.codexHome, problem: null, account: { email: str(acc.email), plan: plan(acc.planType), method, org: str(acc.workspaceName) } }
    }
    // older Codex, or an app-server that failed to start: `codex login status` exits 0 when signed in
    const r = await run(exe, ['login', 'status'], env)
    const text = (r.stdout + r.stderr).trim()
    if (r.code === 0) return { auth: 'signed-in', configDir: null, problem: null, account: { email: null, plan: null, method: /api key/i.test(text) ? 'API key' : /chatgpt/i.test(text) ? 'ChatGPT plan' : null, org: null } }
    if (/not logged in/i.test(text)) return { auth: 'signed-out', account: null, configDir: null, problem: null }
    return { auth: 'unknown', account: null, configDir: null, problem: r.timedOut ? 'Codex did not answer within 8 seconds.' : 'Codex could not report its sign-in: ' + (text.split('\n')[0] || 'no output').slice(0, 200) }
  },
}

/** Clean env for non-interactive Antigravity ACP probes: suppresses browser launch and auto-update. */
export function antigravityProbeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    const u = k.toUpperCase()
    if (u === 'DISPLAY' || u === 'WAYLAND_DISPLAY' || u === 'ELECTRON_RUN_AS_NODE' || u === 'CHROME_CRASHPAD_PIPE_NAME') continue
    out[k] = v
  }
  out.AGY_CLI_DISABLE_AUTO_UPDATE = '1'
  out.PYTHONUNBUFFERED = '1'
  out.BROWSER = 'false'
  return out
}

export interface AntigravityProbeResult {
  signedIn: boolean
  version: string | null
  email: string | null
  plan: string | null
  problem?: string
}

/**
 * Probes `agy acp` (JSON-RPC 2.0 over stdio) for sign-in status without sending a prompt or opening a browser:
 * initialize, then authenticate (oauth-personal). Returns null when the server does not answer in time.
 */
export function antigravityAccount(exe: string, env: NodeJS.ProcessEnv, timeout = 30000): Promise<AntigravityProbeResult | null> {
  return new Promise((resolve) => {
    let done = false
    let version: string | null = null
    let buf = ''
    let errBuf = ''
    const p = spawn(exe, ['acp'], { env: antigravityProbeEnv(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const finish = (v: AntigravityProbeResult | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      p.stdin.end()
      p.kill()
      resolve(v)
    }
    const timer = setTimeout(() => finish(null), timeout)
    const send = (m: object) => p.stdin.write(JSON.stringify(m) + '\n')
    p.on('error', () => finish(null))
    p.on('exit', () => finish(null))
    p.stdin.on('error', () => finish(null))
    p.stderr.setEncoding('utf8')
    p.stderr.on('data', (chunk: string) => {
      errBuf += chunk
      if (errBuf.includes(ANTIGRAVITY_AUTH_STDOUT_PREFIX)) finish({ signedIn: false, version, email: null, plan: null })
      if (errBuf.length > 8000) errBuf = errBuf.slice(-4000)
    })
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (chunk: string) => {
      buf += chunk
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        if (line.startsWith(ANTIGRAVITY_AUTH_STDOUT_PREFIX)) return finish({ signedIn: false, version, email: null, plan: null })
        let m: { id?: number; result?: Record<string, unknown>; error?: { code?: number; message?: string } }
        try { m = JSON.parse(line) } catch { continue }
        if (m.id === 1) {
          if (!m.result) return finish(null)
          version = str(obj(m.result.agentInfo).version)
          send({ jsonrpc: '2.0', id: 2, method: 'authenticate', params: { methodId: 'oauth-personal' } })
        } else if (m.id === 2) {
          if (m.error) {
            const code = num(m.error.code)
            const msg = str(m.error.message) ?? ''
            if (isAntigravitySignInRequiredError(code, msg)) return finish({ signedIn: false, version, email: null, plan: null })
            if (code === -32601) return finish({ signedIn: true, version, email: null, plan: null })
            return finish({ signedIn: false, version, email: null, plan: null, problem: msg || 'Antigravity authentication check failed.' })
          }
          const res = obj(m.result)
          finish({ signedIn: true, version, email: str(res.email), plan: plan(res.plan) })
        }
      }
    })
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: antigravityClientInfo(process.env.npm_package_version ?? '0.0.1'),
      },
    })
  })
}

/** Sign out of Antigravity via ACP `logout` RPC when advertised, falling back to `agy acp --logout`. */
export function antigravityLogout(exe: string, env: NodeJS.ProcessEnv, timeout = 30000): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let done = false
    let buf = ''
    let stderr = ''
    const p = spawn(exe, ['acp'], { env: antigravityProbeEnv(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const finish = (v: { code: number | null; stdout: string; stderr: string; timedOut: boolean } | 'fallback') => {
      if (done) return
      done = true
      clearTimeout(timer)
      p.stdin.end()
      p.kill()
      if (v === 'fallback') void run(exe, ['acp', '--logout'], env, 15000).then(resolve)
      else resolve(v)
    }
    const timer = setTimeout(() => finish({ code: null, stdout: '', stderr: '', timedOut: true }), timeout)
    const send = (m: object) => p.stdin.write(JSON.stringify(m) + '\n')
    p.on('error', () => finish('fallback'))
    p.on('exit', () => finish('fallback'))
    p.stdin.on('error', () => finish('fallback'))
    p.stderr.setEncoding('utf8')
    p.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-2000) })
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (chunk: string) => {
      buf += chunk
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        let m: { id?: number; result?: Record<string, unknown>; error?: { message?: string } }
        try { m = JSON.parse(line) } catch { continue }
        if (m.id === 1) {
          const caps = obj(obj(m.result).agentCapabilities)
          if (obj(caps.auth).logout != null) send({ jsonrpc: '2.0', id: 2, method: 'logout', params: {} })
          else finish('fallback')
        } else if (m.id === 2) {
          if (m.error) finish({ code: 1, stdout: '', stderr: str(m.error.message) ?? stderr, timedOut: false })
          else finish({ code: 0, stdout: 'Signed out', stderr: '', timedOut: false })
        }
      }
    })
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: antigravityClientInfo(process.env.npm_package_version ?? '0.0.1'),
      },
    })
  })
}

export const antigravity: ProviderAdapter = {
  id: 'antigravity',
  name: 'Antigravity',
  binary: 'agy',
  configEnv: 'GEMINI_HOME',
  defaultConfigDir: (home) => join(home, '.gemini'),
  install: { command: 'agy acp --login', url: 'https://antigravity.google' },
  loginArgs: ['acp', '--login'],
  logoutArgs: ['acp', '--logout'],
  find: findAntigravityExecutable,
  logout: antigravityLogout,
  async status(exe, env) {
    const a = await antigravityAccount(exe, env)
    if (a) {
      const configDir = env.GEMINI_HOME || (env.HOME ? join(env.HOME, '.gemini') : null)
      if (a.problem) return { auth: 'unknown', account: null, configDir, problem: a.problem, version: a.version }
      if (!a.signedIn) return { auth: 'signed-out', account: null, configDir, problem: null, version: a.version }
      return {
        auth: 'signed-in',
        configDir,
        problem: null,
        version: a.version,
        account: { email: a.email, plan: a.plan, method: 'Google account', org: null },
      }
    }
    return { auth: 'unknown', account: null, configDir: null, problem: 'Antigravity did not answer within 30 seconds.' }
  },
}

export const ADAPTERS: Record<ProviderId, ProviderAdapter> = { claude, codex, antigravity }
