// Plan usage for a signed-in Claude Code: the 5-hour and 7-day windows that `/usage` shows. The Agent SDK opens the
// person's own CLI in streaming-input mode and asks it for the structured /usage data. No prompt is ever sent, so no
// model runs and no tokens are spent; the CLI calls the usage endpoint with its own login, which friday never reads.
// The SDK marks the call experimental, so every failure ends in a ProviderUsage with an error, never a throw.
import { tmpdir } from 'node:os'
import type { ProviderUsage, UsageWindow } from '../../bridge/types'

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
