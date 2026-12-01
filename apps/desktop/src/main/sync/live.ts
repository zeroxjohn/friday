import { afterClose, LIVE, LiveBell, liveProtocols, liveUrl, PROTOCOL, retryDelay, type BoardId } from '@friday/sync'

// The live doorbell of the open shared board, on the app's side (packages/sync/src/live.ts, docs/share-v2.md). The
// sync engine asks it two things and never touches a socket: which board to listen to (watch), and what the last bell
// said (bell). While bell answers null the engine pulls the open shared board on every pass, as if there were no
// socket. One socket at a time: hello on open, a ping every 30 s, a reconnect after silence or a close, backed off by
// retryDelay from the last bell, and no reconnect after a close that says stop.

/** What Live needs of a WebSocket; the WebSocket of Node and Electron's main process has it. */
export interface LiveSocket {
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: ((ev: { code: number }) => void) | null
  onerror: ((ev: unknown) => void) | null
}

export interface LiveDeps {
  api: string
  /** The access token; fresh: the last one was refused (LIVE_CLOSE.unauthorized). null: signed out. */
  token(fresh: boolean): Promise<string | null>
  /** A bell came, or the socket went up or down: the engine runs a pass and the page hears who is here. */
  rang(boardId: string): void
  now(): number
  /** setTimeout in the app; tests run the timers by hand. Returns a cancel. */
  later(fn: () => void, ms: number): () => void
  /** Opens a socket; tests pass a fake. */
  socket?(url: string, protocols: string[]): LiveSocket
}

const none = () => {}

export class Live {
  private boardId: string | null = null
  private ws: LiveSocket | null = null
  private last: LiveBell | null = null
  /** Reconnect attempts since the last bell. */
  private attempt = 0
  /** Boards a close said to stop for (removed, upgrade required), until sign-out. */
  private stopped = new Set<string>()
  /** Bumped on each watch and stop, so a token or a socket of a board that is no longer watched does nothing. */
  private run = 0
  private cancelRetry = none
  private cancelPing = none
  private cancelDead = none

  constructor(protected deps: LiveDeps) {}

  /** The board to listen to: the open board when it is shared, else null. One socket at a time; the same id again changes nothing. */
  watch(boardId: string | null): void {
    if (boardId === this.boardId) return
    const was = this.boardId
    const up = this.last !== null
    this.halt()
    this.boardId = boardId
    this.attempt = 0
    if (was !== null && up) this.deps.rang(was)
    if (boardId !== null) void this.connect(false)
  }

  /** The last bell of this board while its socket is up. null: the socket is down or not open yet, or the board is not the watched one. */
  bell(boardId: string): LiveBell | null {
    return boardId === this.boardId ? this.last : null
  }

  /** The accounts that have the board open now, from the last bell. Empty while bell is null. */
  here(boardId: string): string[] {
    return this.bell(boardId)?.presence ?? []
  }

  /** Signed out, or the app quits: close the socket and forget the board. */
  stop(): void {
    this.halt()
    this.boardId = null
    this.attempt = 0
    this.stopped.clear()
  }

  /** Closes the socket, if any, and cancels every timer. The socket's own events are dropped. */
  private halt() {
    this.run++
    this.cancelRetry()
    this.cancelTimers()
    const ws = this.ws
    this.ws = null
    this.last = null
    if (!ws) return
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
    try {
      ws.close(1000)
    } catch {
      // closed already
    }
  }

  private cancelTimers() {
    this.cancelPing()
    this.cancelDead()
    this.cancelRetry = this.cancelPing = this.cancelDead = none
  }

  private async connect(fresh: boolean) {
    const run = this.run
    const boardId = this.boardId
    if (boardId === null || this.stopped.has(boardId)) return
    let token: string | null
    try {
      token = await this.deps.token(fresh)
    } catch {
      if (run === this.run) this.retry(false)
      return
    }
    if (run !== this.run || token === null) return
    const ws = (this.deps.socket ?? ((url, protocols) => new WebSocket(url, protocols) as unknown as LiveSocket))(liveUrl(this.deps.api, boardId as BoardId), liveProtocols(token))
    this.ws = ws
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL }))
      this.heard()
      this.ping()
    }
    ws.onmessage = (ev) => {
      this.heard()
      if (typeof ev.data !== 'string' || ev.data === LIVE.keepAlive.answer) return
      let frame: unknown
      try {
        frame = JSON.parse(ev.data)
      } catch {
        return
      }
      const bell = LiveBell.safeParse(frame)
      if (!bell.success) return
      this.last = bell.data
      this.attempt = 0
      this.deps.rang(boardId)
    }
    ws.onclose = (ev) => this.closed(ev.code)
  }

  /** Any frame: the socket is alive for another LIVE.keepAlive.deadMs. */
  private heard() {
    this.cancelDead()
    this.cancelDead = this.deps.later(() => this.closed(undefined), LIVE.keepAlive.deadMs)
  }

  private ping() {
    this.cancelPing = this.deps.later(() => {
      this.ws?.send(LIVE.keepAlive.send)
      this.ping()
    }, LIVE.keepAlive.everyMs)
  }

  /** The socket closed with this code, or went silent (undefined): tell the engine it is down, then retry or stop. */
  private closed(code: number | undefined) {
    const boardId = this.boardId
    if (boardId === null) return
    const up = this.last !== null
    this.halt()
    if (up) this.deps.rang(boardId)
    const then = afterClose(code)
    if (then === 'stop') this.stopped.add(boardId)
    else this.retry(then === 'fresh-token')
  }

  private retry(fresh: boolean) {
    this.cancelRetry = this.deps.later(() => {
      this.cancelRetry = none
      void this.connect(fresh)
    }, retryDelay(this.attempt++))
  }
}
