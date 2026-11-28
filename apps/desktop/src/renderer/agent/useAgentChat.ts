import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatEvent, VideoNow } from '../../bridge/types'
import type { NotebookAskScope } from '../../shared/notebook'
import { applyEvent, emptyChat, type ChatState } from './chat'

const api = () => (window.fridayDesktop?.features.includes('coordinator') ? window.fridayDesktop.coordinator : null)

/**
 * The open board's coordinator chat: coordinator.open on every board change, then every ChatEvent for that board
 * (upsert by id; a delta appends to its streaming message). Events that land before the snapshot are kept and
 * replayed on it, so a fast first turn loses nothing.
 *
 * `latest` holds the state as of the last event, set the moment the event arrives. `state` is the same value one
 * render later, so a handler of another channel (the board's scene event comes right behind a turn's run event) reads
 * `latest`, never a stale render.
 */
export function useAgentChat(boardId: string | null) {
  const [state, setState] = useState<ChatState>(() => emptyChat(boardId))
  const latest = useRef(state)
  const commit = useCallback((next: ChatState) => { latest.current = next; setState(next) }, [])
  const [error, setError] = useState<string | null>(null)
  const early = useRef<ChatEvent[]>([])
  const loaded = useRef(false)
  const board = useRef(boardId)
  board.current = boardId

  useEffect(() => api()?.onEvent((e) => {
    if (e.boardId !== board.current) return
    if (!loaded.current) return void early.current.push(e)
    commit(applyEvent(latest.current, e))
  }), [commit])

  useEffect(() => {
    early.current = []
    loaded.current = false
    commit(emptyChat(boardId))
    setError(null)
    const c = api()
    if (!c || !boardId) return
    let dead = false
    c.open(boardId).then((snapshot) => {
      if (dead) return
      const queued = early.current.splice(0)
      loaded.current = true
      commit(queued.reduce((s, e) => applyEvent(s, e), { boardId, snapshot, streamed: {} } as ChatState))
    }, (err: Error) => { if (!dead) setError(err.message) })
    return () => { dead = true }
  }, [boardId, commit])

  const send = useCallback(async (text: string, selection: string[], cardId?: string, videos?: Record<string, VideoNow>, notebook?: NotebookAskScope, scale?: number) => {
    const c = api(), id = board.current
    if (!c || !id || !text.trim()) return false
    setError(null)
    try {
      await c.send({ boardId: id, text, selection, ...(cardId ? { cardId } : {}), ...(videos && Object.keys(videos).length ? { videos } : {}), ...(notebook ? { notebook } : {}), ...(scale && scale !== 1 ? { scale } : {}) })
      return true
    } catch (err) {
      setError(String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      return false
    }
  }, [])

  const interrupt = useCallback(() => { const id = board.current; if (id) void api()?.interrupt(id) }, [])
  const dismissCard = useCallback((cardId: string) => { void api()?.dismissCard(cardId) }, [])
  const moveCard = useCallback((cardId: string, at: [number, number]) => { void api()?.moveCard({ cardId, at }) }, [])
  const resizeCard = useCallback((cardId: string, at: [number, number], size: [number, number], scale: number) => { void api()?.resizeCard({ cardId, at, size, scale }) }, [])
  const showCard = useCallback((cardId: string) => { void api()?.showCard(cardId) }, [])
  const deleteCard = useCallback((cardId: string) => api()?.deleteCard(cardId) ?? Promise.resolve(false), [])

  return { state, latest, error, send, interrupt, dismissCard, moveCard, resizeCard, showCard, deleteCard, available: !!api() }
}

/** The time now, four times a second while on is true: a live duration turns over within 250 ms of the second. */
export function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const t = window.setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [on])
  return now
}
