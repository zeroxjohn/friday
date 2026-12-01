import type { LiveBell } from '@friday/sync'

// The live doorbell of the open shared board, on the app's side (packages/sync/src/live.ts, docs/share-v2.md). The
// sync engine asks it two things and never touches a socket: which board to listen to (watch), and what the last bell
// said (bell). While bell answers null the engine pulls the open shared board on every pass, as if there were no
// socket. So this file can be the stub it is until the socket unit lands, and nothing is lost: the board is polled.

export interface LiveDeps {
  api: string
  /** The access token; fresh: the last one was refused (LIVE_CLOSE.unauthorized). null: signed out. */
  token(fresh: boolean): Promise<string | null>
  /** A bell came, or the socket went up or down: the engine runs a pass and the page hears who is here. */
  rang(boardId: string): void
  now(): number
  /** setTimeout in the app; tests run the timers by hand. Returns a cancel. */
  later(fn: () => void, ms: number): () => void
}

export class Live {
  constructor(protected deps: LiveDeps) {}

  /** The board to listen to: the open board when it is shared, else null. One socket at a time; the same id again changes nothing. */
  watch(_boardId: string | null): void {}

  /** The last bell of this board while its socket is up. null: the socket is down or not open yet, or the board is not the watched one. */
  bell(_boardId: string): LiveBell | null {
    return null
  }

  /** The accounts that have the board open now, from the last bell. Empty while bell is null. */
  here(boardId: string): string[] {
    return this.bell(boardId)?.presence ?? []
  }

  /** Signed out, or the app quits: close the socket and forget the board. */
  stop(): void {}
}
