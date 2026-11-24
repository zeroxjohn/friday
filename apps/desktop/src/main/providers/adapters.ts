// One adapter per harness. An adapter knows how to ask its CLI who is signed in, and which command signs in. It never
// reads the CLI's credential files or keychain items, and nothing it returns is a secret: an email, a plan name, a
// config folder. Neither status check runs a model, so it spends no tokens.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { ProviderAccount, ProviderAuth, ProviderId } from '../../bridge/types'
import { run } from './locate'

export interface StatusResult {
  auth: ProviderAuth
  account: ProviderAccount | null
  /** The config folder the CLI says it uses (~/.claude, ~/.codex), when it says. */
  configDir: string | null
  problem: string | null
}

export interface ProviderAdapter {
  id: ProviderId
  name: string
  binary: string
  /** The variable that points the CLI at another config folder, for a second account. */
  configEnv: 'CLAUDE_CONFIG_DIR' | 'CODEX_HOME'
  defaultConfigDir(home: string): string
  install: { command: string; url: string }
  /** Arguments for the CLI's own sign-in flow, run in a terminal. */
  loginArgs: string[]
  /** Arguments for the CLI's own sign-out. It removes the CLI's stored login, so the CLI is signed out everywhere. */
  logoutArgs: string[]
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

export const ADAPTERS: Record<ProviderId, ProviderAdapter> = { claude, codex }
