// Plan usage for a signed-in CLI: the 5-hour and 7-day windows it meters.
// Claude Code: the windows that `/usage` shows. The Agent SDK opens the
// person's own CLI in streaming-input mode and asks it for the structured /usage data. No prompt is ever sent, so no
// model runs and no tokens are spent; the CLI calls the usage endpoint with its own login, which friday never reads.
// The SDK marks the call experimental, so every failure ends in a ProviderUsage with an error, never a throw.
// Antigravity: `agy usage --json`, a read-only subcommand. The CLI finds its own sign-in (on macOS, in the keychain);
// friday never looks for a token file or a keychain item. It fails the same soft way.
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import type { ProviderUsage, UsageGroup, UsageWindow } from '../../bridge/types'
import { arr, num, obj, str } from '../agents/antigravityProtocol'
import { antigravityProbeEnv } from './adapters'
import { byVersionDesc, type RunResult } from './locate'

type RawWindow = { utilization?: number | null; resets_at?: string | null } | null | undefined
interface UsageQuery {
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?(opts?: { skipBehaviors?: boolean }): Promise<{
    rate_limits_available?: boolean
    rate_limits?: { five_hour?: RawWindow; seven_day?: RawWindow } | null
  }>
  close?(): void
}
type Sdk = { query(p: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }): UsageQuery }

let sdk: Promise<Sdk> | null = null
const loadSdk = () => (sdk ??= import('@anthropic-ai/claude-agent-sdk').then((m) => m as unknown as Sdk))

const window = (w: RawWindow): UsageWindow | null => {
  if (!w || typeof w.utilization !== 'number' || !Number.isFinite(w.utilization)) return null
  const resetsAt = w.resets_at ? Date.parse(w.resets_at) : NaN
  return { usedPercent: Math.min(100, Math.max(0, w.utilization)), resetsAt: Number.isFinite(resetsAt) ? resetsAt : null }
}

/** Ask Claude Code at `executable` for its plan usage. Gives up after timeoutMs and stops the CLI either way. */
export async function claudeUsage(executable: string, env: Record<string, string>, timeoutMs = 15000): Promise<ProviderUsage> {
  const checkedAt = Date.now()
  const failed = (error: string): ProviderUsage => ({ fiveHour: null, sevenDay: null, checkedAt, error })
  let release = () => {}
  const prompt = { async *[Symbol.asyncIterator]() { await new Promise<void>((r) => (release = r)) } }
  const abortController = new AbortController()
  let timer: NodeJS.Timeout | undefined
  try {
    const { query } = await loadSdk()
    const q = query({ prompt, options: { pathToClaudeCodeExecutable: executable, env, cwd: tmpdir(), abortController, settingSources: [], tools: [], persistSession: false } })
    if (!q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET) return failed('This Claude Code SDK cannot read plan usage.')
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Claude Code did not report its usage within ' + Math.round(timeoutMs / 1000) + ' seconds.')), timeoutMs) })
    const u = await Promise.race([q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), timeout])
    q.close?.()
    if (!u.rate_limits_available || !u.rate_limits) return failed('Plan limits do not apply to this sign-in.')
    return { fiveHour: window(u.rate_limits.five_hour), sevenDay: window(u.rate_limits.seven_day), checkedAt, error: null }
  } catch (err) {
    return failed(String((err as Error)?.message ?? err).split('\n')[0].slice(0, 200))
  } finally {
    clearTimeout(timer)
    release()
    abortController.abort()
  }
}

/** The first Antigravity CLI with `usage --json`. */
const AGY_USAGE_MIN = '1.5.22'
const AGY_UPDATE = 'Update Antigravity to ' + AGY_USAGE_MIN + ' or newer to see its limits.'

/** The reading for a CLI that is known to be too old, so friday does not run a subcommand it does not have. */
export const antigravityTooOld = (version: string | null): ProviderUsage | null =>
  version && byVersionDesc(version.split(/[-+]/)[0], AGY_USAGE_MIN) > 0 ? { fiveHour: null, sevenDay: null, checkedAt: Date.now(), error: AGY_UPDATE } : null

/**
 * Runs `agy usage --json` with stdin closed. It resolves at the timeout even when a child of the CLI still holds the
 * output pipes open, which execFile's own timeout does not.
 */
function runAgyUsage(executable: string, env: Record<string, string>, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined
    const done = (r: RunResult) => { clearTimeout(timer); resolve(r) }
    try {
      const child = execFile(executable, ['usage', '--json'], {
        // "true", not "1": a limits read must never update the CLI
        env: { ...antigravityProbeEnv(env), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, cwd: tmpdir(), maxBuffer: 256 * 1024, windowsHide: true,
      }, (err, stdout, stderr) => done({ code: err ? (typeof err.code === 'number' ? err.code : null) : 0, stdout: String(stdout), stderr: String(stderr), timedOut: false }))
      child.stdin?.end()
      timer = setTimeout(() => {
        done({ code: null, stdout: '', stderr: '', timedOut: true })
        child.kill('SIGKILL')
        child.stdout?.destroy()
        child.stderr?.destroy()
      }, timeoutMs)
    } catch {
      done({ code: null, stdout: '', stderr: '', timedOut: false })
    }
  })
}

/** One bucket as a window. An untouched bucket reports the Unix epoch as its reset: its window has not started. */
function agyWindow(bucket: Record<string, unknown>): UsageWindow | null {
  const left = num(bucket.remaining_fraction)
  if (left === null) return null
  const resetsAt = Date.parse(str(bucket.reset_time) ?? '')
  return { usedPercent: Math.min(100, Math.max(0, (1 - left) * 100)), resetsAt: resetsAt > 0 ? resetsAt : null }
}

/** `{status, command: {name: "usage", data: {groups: [{name, buckets}]}}}`. Null when the output is anything else. */
function agyGroups(stdout: string): UsageGroup[] | null {
  let json: unknown
  try { json = JSON.parse(stdout) } catch { return null }
  const out = obj(json)
  const command = obj(out.command)
  const groups = obj(command.data).groups
  if (out.status !== 'SUCCESS' || command.name !== 'usage' || !Array.isArray(groups)) return null
  return groups.map((raw) => {
    const g = obj(raw)
    const of = (window: string) => {
      const b = arr(g.buckets).map(obj).find((x) => x.window === window)
      return b ? agyWindow(b) : null
    }
    return { name: (str(g.name) ?? '').trim().slice(0, 60) || 'Antigravity', fiveHour: of('5h'), sevenDay: of('weekly') }
  }).filter((g) => g.fiveHour || g.sevenDay)
}

const tightest = (windows: (UsageWindow | null)[]) => windows.reduce((a, b) => (b && (!a || b.usedPercent > a.usedPercent) ? b : a), null)

/** Ask the Antigravity CLI at `executable` for its plan usage. Gives up after timeoutMs and stops the CLI. */
export async function antigravityUsage(executable: string, env: Record<string, string>, timeoutMs = 30000): Promise<ProviderUsage> {
  const checkedAt = Date.now()
  const failed = (error: string): ProviderUsage => ({ fiveHour: null, sevenDay: null, checkedAt, error })
  const r = await runAgyUsage(executable, env, timeoutMs)
  if (r.timedOut) return failed('Antigravity did not report its usage within ' + Math.round(timeoutMs / 1000) + ' seconds.')
  if (r.code !== 0) {
    // The CLI's own words can name the account, so friday matches them and never passes them on.
    if (/please sign in/i.test(r.stderr)) return failed('Sign in to Antigravity to see its limits.')
    if (/(unexpected argument|unknown (sub)?command)\W+usage\b/i.test(r.stderr)) return failed(AGY_UPDATE)
    return failed('Antigravity could not report its usage.')
  }
  const groups = agyGroups(r.stdout)
  if (!groups) return failed('friday could not read the usage Antigravity reported.')
  if (groups.length === 0) return failed('Antigravity reported no usage limits.')
  return { fiveHour: tightest(groups.map((g) => g.fiveHour)), sevenDay: tightest(groups.map((g) => g.sevenDay)), checkedAt, error: null, groups }
}
