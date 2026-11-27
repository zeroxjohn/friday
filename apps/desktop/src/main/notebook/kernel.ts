// One Python kernel per board (spec §2 "Kernel transport"). Main spawns <env>/bin/python -u kernel_bridge.py, which
// starts ipykernel and relays Jupyter messages as JSON lines; this file speaks that line protocol. A kernel that dies
// is marked dead and the next run starts a fresh one. Only the bridge PIDs started here are ever signalled.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { KernelState, KernelStatus } from '../../shared/notebook'
import { BRIDGE_PY } from './bridge.py'

/** One Jupyter message as the bridge relays it: the type, the request it answers, and its content. */
export interface JupyterMsg { type: string; parent: string | null; content: Record<string, unknown> }

export interface ExecuteReply { status: 'ok' | 'error' | 'aborted'; executionCount: number | null; ename?: string; evalue?: string }

export interface KernelSpec {
  python: string
  /** The kernel's working folder: the project, or the board's scratch folder. */
  cwd: string
  /** The env folder (VIRTUAL_ENV) and the PATH the kernel's shell escapes see. */
  envDir: string
  path: string[]
}

interface Run { onMsg(m: JupyterMsg): void; reply: Record<string, unknown> | null; idle: boolean; done(r: ExecuteReply): void }
interface Pending { sent?(msgId: string): void; ack(): void; fail(err: Error): void }

const START_TIMEOUT_MS = 120_000

export class Kernel {
  state: KernelState = 'starting'
  detail: string | null = null
  private proc: ChildProcess
  private seq = 0
  private pending = new Map<number, Pending>()
  private runs = new Map<string, Run>()
  private replies = new Map<string, (c: Record<string, unknown>) => void>()
  private stderr: string[] = []
  readonly ready: Promise<void>

  constructor(readonly spec: KernelSpec, bridge: string, private onState: (state: KernelState, detail: string | null) => void) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      VIRTUAL_ENV: spec.envDir,
      PATH: [dirname(spec.python), ...spec.path].join(process.platform === 'win32' ? ';' : ':'),
      MPLBACKEND: 'module://matplotlib_inline.backend_inline',
      PYTHONUNBUFFERED: '1',
      PYDEVD_DISABLE_FILE_VALIDATION: '1',
    }
    delete env.PYTHONHOME
    delete env.PYTHONPATH
    this.proc = spawn(spec.python, ['-u', bridge], { cwd: spec.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let ready!: () => void
    let failed!: (err: Error) => void
    this.ready = new Promise((res, rej) => { ready = res; failed = rej })
    this.ready.catch(() => {})
    const timer = setTimeout(() => { failed(new Error('The Python kernel did not start in time.')); this.kill() }, START_TIMEOUT_MS)
    let buf = ''
    this.proc.stdout!.setEncoding('utf8')
    this.proc.stdout!.on('data', (d: string) => {
      buf += d
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const l of lines) {
        if (!l.trim()) continue
        let m: Record<string, unknown>
        try { m = JSON.parse(l) } catch { continue }
        if (m.ev === 'ready') { clearTimeout(timer); this.set('idle', null); ready() }
        else if (m.ev === 'fatal') { clearTimeout(timer); failed(new Error(String(m.error))) }
        else this.line(m)
      }
    })
    this.proc.stderr!.setEncoding('utf8')
    this.proc.stderr!.on('data', (d: string) => {
      this.stderr.push(...d.split('\n').filter((l) => l.trim()))
      this.stderr.splice(0, Math.max(0, this.stderr.length - 20))
    })
    this.proc.stdin!.on('error', () => {})
    this.proc.on('error', (err) => { clearTimeout(timer); failed(err); this.died(err.message) })
    this.proc.on('exit', (code, signal) => {
      clearTimeout(timer)
      const why = this.stderr.slice(-3).join('\n') || 'The Python kernel stopped (' + (signal ?? 'code ' + code) + ').'
      failed(new Error(why))
      this.died(why)
    })
  }

  get alive() { return this.state !== 'dead' && this.proc.exitCode === null && this.proc.signalCode === null }
  get pid() { return this.proc.pid ?? null }

  /** Runs code; onMsg gets every iopub message of this request. Resolves on the reply and the kernel's idle. */
  async execute(code: string, onMsg: (m: JupyterMsg) => void): Promise<ExecuteReply> {
    await this.ready
    return new Promise((resolve, reject) => {
      const run: Run = { onMsg, reply: null, idle: false, done: resolve }
      this.send({ op: 'execute', code }, (msgId) => this.runs.set(msgId, run)).catch(reject)
    })
  }

  async complete(code: string, cursor: number): Promise<Record<string, unknown>> {
    await this.ready
    return new Promise((resolve, reject) => {
      this.send({ op: 'complete', code, cursor }, (msgId) => this.replies.set(msgId, resolve)).catch(reject)
    })
  }

  async inspect(code: string, cursor: number): Promise<Record<string, unknown>> {
    await this.ready
    return new Promise((resolve, reject) => {
      this.send({ op: 'inspect', code, cursor }, (msgId) => this.replies.set(msgId, resolve)).catch(reject)
    })
  }

  async interrupt() { await this.ready; await this.send({ op: 'interrupt' }) }

  /** Kills the kernel and starts a fresh one in the same bridge; the run in flight ends as aborted. */
  async restart() {
    await this.ready
    this.set('restarting', null)
    await this.send({ op: 'restart' })
    this.endRuns('Kernel restarted')
    this.set('idle', null)
  }

  /** Asks the bridge to shut the kernel down, then signals the bridge if it has not gone within 3 s. */
  async shutdown() {
    if (!this.alive) return
    const gone = new Promise<void>((res) => this.proc.once('exit', () => res()))
    try { this.proc.stdin!.write(JSON.stringify({ op: 'shutdown' }) + '\n') } catch { /* closed already */ }
    const t = setTimeout(() => this.kill(), 3000)
    await gone
    clearTimeout(t)
  }

  kill() {
    if (this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill('SIGTERM')
  }

  private send(cmd: Record<string, unknown>, sent?: (msgId: string) => void): Promise<void> {
    if (!this.alive) return Promise.reject(new Error(this.detail ?? 'The Python kernel is not running.'))
    const id = ++this.seq
    return new Promise((ack, fail) => {
      this.pending.set(id, { sent, ack, fail })
      this.proc.stdin!.write(JSON.stringify({ ...cmd, id }) + '\n')
    })
  }

  private line(m: Record<string, unknown>) {
    if (m.ev === 'sent' || m.ev === 'ack' || m.ev === 'bad') {
      const p = this.pending.get(m.id as number)
      if (!p) return
      this.pending.delete(m.id as number)
      if (m.ev === 'bad') return p.fail(new Error(String(m.error)))
      if (m.ev === 'sent') p.sent?.(m.msg_id as string)
      return p.ack()
    }
    if (m.ev === 'dead') return this.died('The Python kernel died.')
    if (m.ev !== 'iopub' && m.ev !== 'shell') return
    const msg: JupyterMsg = { type: m.type as string, parent: (m.parent as string) ?? null, content: (m.content as Record<string, unknown>) ?? {} }
    if (m.ev === 'iopub' && msg.type === 'status') {
      const s = msg.content.execution_state
      if (s === 'busy' || s === 'idle') this.set(s, null)
    }
    if (!msg.parent) return
    if (m.ev === 'shell' && this.replies.has(msg.parent)) {
      const r = this.replies.get(msg.parent)!
      this.replies.delete(msg.parent)
      return r(msg.content)
    }
    const run = this.runs.get(msg.parent)
    if (!run) return
    if (m.ev === 'shell' && msg.type === 'execute_reply') run.reply = msg.content
    else if (msg.type === 'status' && msg.content.execution_state === 'idle') run.idle = true
    else if (m.ev === 'iopub') run.onMsg(msg)
    if (run.reply && run.idle) {
      this.runs.delete(msg.parent)
      const c = run.reply
      run.done({
        status: c.status === 'ok' ? 'ok' : c.status === 'aborted' ? 'aborted' : 'error',
        executionCount: typeof c.execution_count === 'number' ? c.execution_count : null,
        ename: c.ename as string | undefined, evalue: c.evalue as string | undefined,
      })
    }
  }

  private endRuns(why: string) {
    for (const r of this.runs.values()) r.done({ status: 'error', executionCount: null, ename: 'KernelError', evalue: why })
    this.runs.clear()
    for (const r of this.replies.values()) r({ status: 'error', matches: [], cursor_start: 0, cursor_end: 0 })
    this.replies.clear()
  }

  private died(why: string) {
    if (this.state === 'dead') return
    for (const p of this.pending.values()) p.fail(new Error(why))
    this.pending.clear()
    this.endRuns(why)
    this.set('dead', why)
  }

  private set(state: KernelState, detail: string | null) {
    if (this.state === state && this.detail === detail) return
    this.state = state
    this.detail = detail
    this.onState(state, detail)
  }
}

/** The kernels of every board, and the status the page shows for each, including before a kernel exists. */
export class KernelManager {
  private kernels = new Map<string, Kernel>()
  private starting = new Map<string, Promise<Kernel>>()
  private statuses = new Map<string, KernelStatus>()

  constructor(private o: { bridgePath: string; emit(s: KernelStatus): void }) {}

  get(boardId: string): Kernel | null {
    const k = this.kernels.get(boardId)
    return k?.alive ? k : null
  }

  status(boardId: string): KernelStatus {
    return this.statuses.get(boardId) ?? { boardId, state: 'off', detail: null }
  }

  setStatus(boardId: string, state: KernelState, detail: string | null = null) {
    const s = { boardId, state, detail }
    this.statuses.set(boardId, s)
    this.o.emit(s)
  }

  /** The board's running kernel, or a new one on spec (an old kernel on another python is shut down first). */
  start(boardId: string, spec: KernelSpec): Promise<Kernel> {
    const live = this.get(boardId)
    if (live && live.spec.python === spec.python) return Promise.resolve(live)
    const inFlight = this.starting.get(boardId)
    if (inFlight) return inFlight
    const p = (async () => {
      if (live) await this.shutdown(boardId)
      this.writeBridge()
      this.setStatus(boardId, 'starting')
      const k = new Kernel(spec, this.o.bridgePath, (state, detail) => { if (this.kernels.get(boardId) === k) this.setStatus(boardId, state, detail) })
      this.kernels.set(boardId, k)
      try {
        await k.ready
      } catch (err) {
        k.kill()
        this.setStatus(boardId, 'dead', (err as Error).message)
        throw err
      }
      return k
    })()
    this.starting.set(boardId, p)
    void p.catch(() => {}).finally(() => this.starting.delete(boardId))
    return p
  }

  async shutdown(boardId: string) {
    const k = this.kernels.get(boardId)
    this.kernels.delete(boardId)
    if (k) await k.shutdown()
    this.setStatus(boardId, 'off')
  }

  async shutdownAll() {
    await Promise.all([...this.kernels.keys()].map((b) => this.shutdown(b)))
  }

  private writeBridge() {
    const p = this.o.bridgePath
    try { if (readFileSync(p, 'utf8') === BRIDGE_PY) return } catch { /* written below */ }
    if (!existsSync(dirname(p))) mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, BRIDGE_PY)
  }
}

export const bridgeFile = (userData: string) => join(userData, 'notebook', 'kernel_bridge.py')
