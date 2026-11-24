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

export async function main(name) {
  const dir = process.env.FAKE_CLI_STATE
  const args = process.argv.slice(2)
  const state = getFake(dir, name)
  const env = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null, CODEX_HOME: process.env.CODEX_HOME ?? null, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ? 'set' : null }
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

  if (args[0] === '--version') return out(name === 'claude' ? state.version + ' (Claude Code)\n' : 'codex-cli ' + state.version + '\n')

  if (name === 'claude') {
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
