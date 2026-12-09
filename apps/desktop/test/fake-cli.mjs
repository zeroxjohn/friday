// Fake `claude` and `codex` CLIs for the provider tests. They answer the calls friday makes (version, sign-in status,
// the sign-in flow, the sign-out, the Codex app-server handshake) from a state file, and refuse anything that would run a model:
// a test can never spend tokens, and calls.log proves which commands friday ran.
//   installFakes(dir, stateDir, { claude: {...}, codex: {...} })  writes ./claude and ./codex into dir
//   FAKE_CLI_STATE=<stateDir> is how the fakes find their state (friday passes its environment through).
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { runAppServer } from './fake-codex.mjs'

const self = fileURLToPath(import.meta.url)

/** Writes executable fakes for the named CLIs into binDir, with their starting state in stateDir. */
export function installFakes(binDir, stateDir, states) {
  mkdirSync(binDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  for (const [name, state] of Object.entries(states)) {
    setFake(stateDir, name, state)
    const bin = join(binDir, name)
    writeFileSync(bin, `#!${process.execPath}\nimport(${JSON.stringify(self)}).then((m) => m.main(${JSON.stringify(name)}))\n`)
    chmodSync(bin, 0o755)
  }
}
export const setFake = (stateDir, name, state) => writeFileSync(join(stateDir, name + '.json'), JSON.stringify(state))
export const getFake = (stateDir, name) => JSON.parse(readFileSync(join(stateDir, name + '.json'), 'utf8'))
export const calls = (stateDir) => { try { return readFileSync(join(stateDir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }

/** What `agy usage --json` 1.5.26 prints, with made-up numbers and the descriptions trimmed. */
export function agyUsageOutput() {
  const at = (ms) => new Date(Date.now() + ms).toISOString().replace(/\.\d+Z$/, 'Z')
  const bucket = (id, window, left, reset) => ({ id, name: window === '5h' ? 'Five Hour Limit Remaining' : 'Weekly Limit Remaining', description: '…', window, remaining_fraction: left, reset_time: reset })
  return {
    conversation_id: '', status: 'SUCCESS', response: '…', duration_seconds: 0, num_turns: 0,
    usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
    command: {
      name: 'usage',
      data: {
        description: '…',
        groups: [
          { name: 'Gemini Models', description: '…', buckets: [bucket('gemini-weekly', 'weekly', 0.75, at(6 * 86_400_000)), bucket('gemini-5h', '5h', 0.4, at(62 * 60_000))] },
          // an untouched pool reports the Unix epoch as its reset time
          { name: 'Claude and GPT models', description: '…', buckets: [bucket('3p-weekly', 'weekly', 0.1, at(3 * 86_400_000)), bucket('3p-5h', '5h', 1, '1970-01-01T00:00:00Z')] },
        ],
      },
    },
  }
}

export async function main(name) {
  const dir = process.env.FAKE_CLI_STATE
  const args = process.argv.slice(2)
  const state = getFake(dir, name)
  const env = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null, CODEX_HOME: process.env.CODEX_HOME ?? null, GEMINI_HOME: process.env.GEMINI_HOME ?? null, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ? 'set' : null }
  appendFileSync(join(dir, 'calls.log'), JSON.stringify({ name, args, env }) + '\n')
  const out = (s) => process.stdout.write(s)
  const save = (patch) => setFake(dir, name, { ...getFake(dir, name), ...patch })
  const line = () => new Promise((resolve) => { const rl = createInterface({ input: process.stdin }); rl.once('line', (l) => { rl.close(); resolve(l.trim()) }) })
  // state.logoutFails: the sign-out fails the way a locked keychain or a read-only auth.json would, and the login stays
  const logout = (done) => {
    if (state.logoutFails) { process.stderr.write('error: could not remove the stored login: permission denied\n'); process.exitCode = 1; return }
    save({ loggedIn: false })
    out(done + '\n')
  }
  const refuse = () => { appendFileSync(join(dir, 'calls.log'), JSON.stringify({ name, args, forbidden: true }) + '\n'); process.stderr.write('fake ' + name + ': refusing ' + args.join(' ') + '\n'); process.exitCode = 3 }

  if (args[0] === '--version') return out(name === 'claude' ? state.version + ' (Claude Code)\n' : name === 'agy' ? 'antigravity ' + state.version + '\n' : 'codex-cli ' + state.version + '\n')

  if (name === 'claude') {
    // the Agent SDK's stream-json mode (plan usage): answer initialize and get_usage; any user message is a prompt,
    // which would run a model, so it is refused and logged as forbidden
    if (args.includes('--input-format') && args[args.indexOf('--input-format') + 1] === 'stream-json') {
      const rl = createInterface({ input: process.stdin })
      for await (const raw of rl) {
        let m
        try { m = JSON.parse(raw) } catch { continue }
        if (m.type === 'user') { appendFileSync(join(dir, 'calls.log'), JSON.stringify({ name, args: ['<prompt>'], forbidden: true }) + '\n'); process.exitCode = 3; break }
        if (m.type !== 'control_request') continue
        const sub = m.request?.subtype
        const answer = (response) => out(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } }) + '\n')
        appendFileSync(join(dir, 'calls.log'), JSON.stringify({ name, args: ['<sdk>', sub] }) + '\n')
        if (sub === 'initialize') answer({ commands: [], models: [], account: {} })
        else if (sub === 'get_usage') {
          const s = getFake(dir, name)
          if (s.usageDelayMs) await new Promise((r) => setTimeout(r, s.usageDelayMs))
          const u = s.usage ?? { five: 24, seven: 28 }
          const at = (ms) => new Date(Date.now() + ms).toISOString()
          answer({
            session: { total_cost_usd: 0, total_api_duration_ms: 0, total_duration_ms: 0, total_lines_added: 0, total_lines_removed: 0, model_usage: {} },
            subscription_type: s.loggedIn ? 'max' : null, rate_limits_available: !!s.loggedIn,
            rate_limits: s.loggedIn ? { five_hour: { utilization: u.five, resets_at: at(62 * 60_000) }, seven_day: { utilization: u.seven, resets_at: at(6 * 86_400_000) } } : null,
          })
        } else out(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'fake claude: ' + sub + ' is not supported' } }) + '\n')
      }
      return
    }
    if (args[0] === 'auth' && args[1] === 'status') {
      if (state.statusDelayMs) await new Promise((r) => setTimeout(r, state.statusDelayMs))
      if (state.noAuthStatus) { process.stderr.write("error: unknown command 'auth'\n"); process.exitCode = 1; return }
      const home = process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME || '/', '.claude')
      out(JSON.stringify(state.loggedIn
        ? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', configDirectory: home, email: state.email, orgName: state.email + "'s Organization", subscriptionType: 'max', planTier: 'max_5x' }
        : { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty', configDirectory: home }, null, 2) + '\n')
      process.exitCode = state.loggedIn ? 0 : 1
      return
    }
    if (args[0] === 'auth' && args[1] === 'login') {
      out('Opening your browser to sign in to Claude…\r\nIf it did not open, visit: https://claude.ai/oauth/authorize?code=true&client_id=fake\r\n\r\nPaste the code here: ')
      const code = await line()
      if (code !== 'fake-code') { out('\r\nThat code did not work.\r\n'); process.exitCode = 1; return }
      save({ loggedIn: true })
      out('\r\nLogin successful.\r\n')
      return
    }
    if (args[0] === 'auth' && args[1] === 'logout' && args.length === 2) return logout('Successfully logged out from your Anthropic account.')
    return refuse()
  }

  if (name === 'agy') {
    // `agy usage --json` (1.5.22+), in the real CLI's shape and with its real error lines
    if (args[0] === 'usage' && args[1] === '--json' && args.length === 2) {
      if (process.env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true') return refuse()
      if (state.usageDelayMs) await new Promise((r) => setTimeout(r, state.usageDelayMs))
      const fail = (line) => { process.stderr.write(line + '\n'); process.exitCode = 1 }
      if (state.noUsageCommand) return fail('Error: unexpected argument "usage".')
      if (!state.loggedIn) return fail('Error: Please sign in to view account usage.')
      return out(state.usageOutput ?? JSON.stringify(agyUsageOutput()))
    }
    if (args[0] === 'acp' && args[1] === '--login') {
      out('Open this URL to sign in: https://accounts.google.com/o/oauth2/auth?fake=1\r\nPaste code: ')
      await line()
      save({ loggedIn: true })
      out('\r\nSigned in.\r\n')
      return
    }
    if (args[0] === 'acp' && args[1] === '--logout') return logout('Signed out of Antigravity.')
    if (args[0] === 'acp' && args.length === 1) {
      const rl = createInterface({ input: process.stdin })
      rl.on('line', (l) => {
        let m
        try { m = JSON.parse(l) } catch { return }
        const s = getFake(dir, name)
        if (m.method === 'initialize') {
          out(JSON.stringify({
            jsonrpc: '2.0', id: m.id,
            result: {
              protocolVersion: 2,
              agentInfo: { name: 'antigravity-acp', version: s.version || '1.5.8' },
              agentCapabilities: { auth: s.noRpcLogout ? {} : { logout: {} } },
            },
          }) + '\n')
        } else if (m.method === 'authenticate') {
          if (s.authUrl) {
            out('Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/v2/auth?fake=1\n')
          } else if (s.loggedIn) {
            out(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { email: s.email ?? null, plan: s.plan ?? null } }) + '\n')
          } else {
            out(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Authentication required' } }) + '\n')
          }
        } else if (m.method === 'logout') {
          if (s.logoutFails) out(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'logout failed' } }) + '\n')
          else { save({ loggedIn: false }); out(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }) + '\n') }
        } else {
          appendFileSync(join(dir, 'calls.log'), JSON.stringify({ name, args: ['acp', m.method], forbidden: true }) + '\n')
          out(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -1, message: 'fake: refused ' + m.method } }) + '\n')
        }
      })
      rl.on('close', () => process.exit(0))
      return
    }
    return refuse()
  }

  // codex
  if (args[0] === 'logout' && args.length === 1) return state.loggedIn || state.logoutFails ? logout('Successfully logged out') : out('Not logged in\n')
  if (args[0] === 'login' && args[1] === 'status') {
    process.stderr.write(state.loggedIn ? 'Logged in using ChatGPT\n' : 'Not logged in\n')
    process.exitCode = state.loggedIn ? 0 : 1
    return
  }
  if (args[0] === 'login' && args.length === 1) {
    out('Starting local login server on http://localhost:1455.\r\nIf your browser did not open, navigate to this URL to authenticate:\r\n\r\nhttps://auth.openai.com/oauth/authorize?client_id=fake\r\n\r\nPress Enter once the browser says you are signed in. ')
    await line()
    save({ loggedIn: true })
    out('\r\nSuccessfully logged in\r\n')
    return
  }
  if (args[0] === 'app-server') {
    // a scenario turns the handshake into a scripted app-server (test/fake-codex.mjs); without one this stays the
    // status-only fake the providers tests use.
    if (state.scenario) return runAppServer({ dir, state })
    if (state.noAppServer) { process.stderr.write("error: unrecognized subcommand 'app-server'\n"); process.exitCode = 2; return }
    const rl = createInterface({ input: process.stdin })
    rl.on('line', (l) => {
      const m = JSON.parse(l)
      const s = getFake(dir, name)
      if (m.method === 'initialize') out(JSON.stringify({ id: m.id, result: { userAgent: 'fake', codexHome: process.env.CODEX_HOME || join(process.env.HOME || '/', '.codex'), platformFamily: 'unix', platformOs: 'macos' } }) + '\n')
      else if (m.method === 'initialized') {}
      else if (m.method === 'account/read') out(JSON.stringify({ id: m.id, result: { account: s.loggedIn ? { type: 'chatgpt', email: s.email, planType: 'pro', workspaceName: null } : null, userId: null, requiresOpenaiAuth: true } }) + '\n')
      else { appendFileSync(join(dir, 'calls.log'), JSON.stringify({ name, args: ['app-server', m.method], forbidden: true }) + '\n'); out(JSON.stringify({ id: m.id, error: { code: -1, message: 'fake: refused ' + m.method } }) + '\n') }
    })
    rl.on('close', () => process.exit(0))
    return
  }
  return refuse()
}
