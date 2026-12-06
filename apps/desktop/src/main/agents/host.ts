// The agent host: a utility process that owns the live harness sessions. t3code keeps its adapters in a backend
// process apart from Electron's main process (apps/desktop/src/backend/DesktopBackendConfiguration.ts:570-580 spawns the
// server with ELECTRON_RUN_AS_NODE); a utility process is Electron's own version of that. The reason is the same: a
// CLI, an SDK and a JSON-RPC child process must not share a thread with the window's IPC, and a crashing adapter must
// not take friday with it. friday.db is not touched here: the host reports events and asks the main process for
// everything it needs (docs/coordinator.md §2).
import type { ApprovalDecision, PermissionMode, ProviderId } from '../../bridge/types'
import { antigravityFactory } from './antigravity'
import { batchDeltas } from './batch'
import { claudeFactory } from './claude'
import { codexFactory } from './codex'
import { fakeFactory } from './fake'
import type { HostAnswer, HostMessage, HostRequest, ProviderSession, ProviderSessionFactory, SessionSink } from './protocol'

interface Live { session: ProviderSession; factory: ProviderSessionFactory }

const live = new Map<string, Live>()
const pending = new Map<number, (m: HostAnswer) => void>()
let nextRequest = 1

/** Electron adds parentPort to a utility process's global process; @types/node does not describe it. */
const parentPort = (process as unknown as {
  parentPort: { postMessage(m: unknown): void; on(event: 'message', fn: (e: { data: unknown }) => void): void }
}).parentPort

const { send } = batchDeltas((m) => parentPort.postMessage(m))

function factories(): Record<ProviderId, ProviderSessionFactory> {
  const fake = process.env.FRIDAY_AGENT_FAKE
  if (fake) {
    const f = fakeFactory(fake)
    return { claude: f, codex: f, antigravity: f }
  }
  return {
    claude: claudeFactory,
    codex: process.env.FRIDAY_ENABLE_CODEX === '1' ? codexFactory : codexOff,
    antigravity: antigravityFactory,
  }
}

/** Codex's slot while it is switched off (see PROVIDERS in ../providers/registry.ts): it says so and spawns nothing. */
const codexOff = {
  id: 'codex',
  open() { return Promise.reject(new Error('Codex is switched off in this build. friday runs Claude Code.')) },
  models() { return Promise.resolve([]) },
} as unknown as ProviderSessionFactory

/** Asks the main process and waits for its answer. */
function ask(m: Extract<HostMessage, { type: 'approval' }>): Promise<ApprovalDecision> {
  const reqId = nextRequest++
  return new Promise<ApprovalDecision>((resolve) => {
    pending.set(reqId, (reply) => {
      pending.delete(reqId)
      resolve(reply.decision)
    })
    send({ ...m, reqId })
  })
}

const sinkFor = (sessionId: string): SessionSink => ({
  event: (event) => send({ type: 'event', sessionId, event }),
  approve: (r) => ask({ type: 'approval', reqId: 0, sessionId, request: r }),
})

async function handle(req: HostRequest) {
  try {
    switch (req.type) {
      case 'open': {
        const f = factories()[req.options.provider]
        const session = await f.open(req.options, sinkFor(req.options.sessionId))
        live.get(req.options.sessionId)?.session.close().catch(() => {})
        live.set(req.options.sessionId, { session, factory: f })
        return { value: undefined }
      }
      case 'turn': {
        const l = live.get(req.sessionId)
        if (!l) throw new Error('no open session for this chat')
        await l.session.turn({ text: req.input.text, handoff: req.input.handoff })
        return { value: undefined }
      }
      case 'interrupt': return { value: await l(req.sessionId).session.interrupt() }
      case 'setModel': await l(req.sessionId).session.setModel(req.model); return { value: undefined }
      case 'setPermissionMode': await l(req.sessionId).session.setPermissionMode(req.mode as PermissionMode); return { value: undefined }
      case 'close': {
        const found = live.get(req.sessionId)
        live.delete(req.sessionId)
        await found?.session.close()
        return { value: undefined }
      }
      case 'models': return { value: await factories()[req.provider].models({ executable: req.executable, env: req.env }) }
      case 'complete': {
        const f = factories()[req.provider]
        return { value: f.complete ? await f.complete(req.options) : null }
      }
      default:
        throw new Error('unknown request')
    }
  } catch (err) {
    const e = err as Error & { name?: string }
    throw Object.assign(new Error(e.message), { lost: e.name === 'SessionLostError' })
  }
}

function l(sessionId: string): Live {
  const found = live.get(sessionId)
  if (!found) throw new Error('no open session for this chat')
  return found
}

parentPort.on('message', (e) => {
  const m = e.data as HostMessage
  if (m.type === 'approval.answer') {
    pending.get(m.reqId)?.(m)
    return
  }
  const req = e.data as HostRequest
  void handle(req).then(
    (r) => send({ type: 'reply', reqId: req.reqId, ok: true, value: (r as { value?: unknown }).value }),
    (err: Error & { lost?: boolean }) => send({ type: 'reply', reqId: req.reqId, ok: false, error: err.message, ...(err.lost ? { lost: true } : {}) }),
  )
})

process.on('uncaughtException', (err) => send({ type: 'log', level: 'error', message: String(err?.stack ?? err) }))
process.on('unhandledRejection', (err) => send({ type: 'log', level: 'error', message: String((err as Error)?.stack ?? err) }))
