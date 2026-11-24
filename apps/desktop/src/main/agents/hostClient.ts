// The main process's side of the agent host (host.ts). One utility process for every chat; requests are numbered and
// answered, events come back tagged with the chat's session id, and the host asks upward for approvals and board tools.
import { utilityProcess, type UtilityProcess } from 'electron'
import { join } from 'node:path'
import type { ApprovalDecision, PermissionMode, ProviderId } from '../../bridge/types'
import type { HostMessage, HostRequest, HostRequestInput, OpenOptions, ProviderEvent, ToolResult } from './protocol'

export interface AgentHostHooks {
  event(sessionId: string, e: ProviderEvent): void
  approval(sessionId: string, r: Extract<HostMessage, { type: 'approval' }>['request']): Promise<ApprovalDecision>
  tool(sessionId: string, name: string, args: unknown, callId: string | null): Promise<ToolResult>
  log(message: string): void
}

export class AgentHost {
  private proc: UtilityProcess | null = null
  private reqs = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error & { lost?: boolean }) => void }>()
  private next = 1

  constructor(private hooks: AgentHostHooks, private entry = join(import.meta.dirname, 'agent-host.mjs')) {}

  private ensure() {
    if (this.proc) return this.proc
    const proc = utilityProcess.fork(this.entry, [], { serviceName: 'friday agent host', stdio: 'pipe' })
    proc.on('message', (m: HostMessage) => this.receive(m))
    proc.on('exit', (code) => {
      this.hooks.log('agent host exited with ' + code)
      for (const [, r] of this.reqs) r.reject(new Error('the agent host stopped'))
      this.reqs.clear()
      this.proc = null
    })
    proc.stdout?.on('data', (d: Buffer) => this.hooks.log('agent host: ' + d.toString().trim()))
    proc.stderr?.on('data', (d: Buffer) => this.hooks.log('agent host: ' + d.toString().trim()))
    this.proc = proc
    return proc
  }

  private receive(m: HostMessage) {
    if (m.type === 'reply') {
      const r = this.reqs.get(m.reqId)
      if (!r) return
      this.reqs.delete(m.reqId)
      if (m.ok) r.resolve(m.value)
      else r.reject(Object.assign(new Error(m.error), { lost: m.lost === true }))
      return
    }
    if (m.type === 'event') return this.hooks.event(m.sessionId, m.event)
    if (m.type === 'log') return this.hooks.log(m.message)
    if (m.type === 'approval') {
      void this.hooks.approval(m.sessionId, m.request).then(
        (decision) => this.ensure().postMessage({ type: 'approval.answer', reqId: m.reqId, decision } satisfies HostMessage),
        () => this.ensure().postMessage({ type: 'approval.answer', reqId: m.reqId, decision: 'deny' } satisfies HostMessage),
      )
      return
    }
    if (m.type === 'tool') {
      void this.hooks.tool(m.sessionId, m.name, m.args, m.callId).then(
        (result) => this.ensure().postMessage({ type: 'tool.answer', reqId: m.reqId, result } satisfies HostMessage),
        (err: Error) => this.ensure().postMessage({ type: 'tool.answer', reqId: m.reqId, result: { text: 'friday could not run this tool: ' + err.message, isError: true } } satisfies HostMessage),
      )
    }
  }

  private request(m: HostRequestInput): Promise<unknown> {
    const reqId = this.next++
    return new Promise((resolve, reject) => {
      this.reqs.set(reqId, { resolve, reject })
      this.ensure().postMessage({ ...m, reqId } as HostRequest)
    })
  }

  open(options: OpenOptions) { return this.request({ type: 'open', options }) }
  turn(sessionId: string, input: { text: string; handoff: string | null }) { return this.request({ type: 'turn', sessionId, input }) }
  interrupt(sessionId: string) { return this.request({ type: 'interrupt', sessionId }) }
  setModel(sessionId: string, model: string | null) { return this.request({ type: 'setModel', sessionId, model }) }
  setPermissionMode(sessionId: string, mode: PermissionMode) { return this.request({ type: 'setPermissionMode', sessionId, mode }) }
  async close(sessionId: string) { try { await this.request({ type: 'close', sessionId }) } catch { /* host gone */ } }
  models(provider: ProviderId, executable: string, env: Record<string, string>) { return this.request({ type: 'models', provider, executable, env }) }

  stop() {
    this.proc?.kill()
    this.proc = null
  }
}
