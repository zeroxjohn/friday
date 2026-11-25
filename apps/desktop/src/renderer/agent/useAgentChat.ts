import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatEvent } from '../../bridge/types'
import { applyEvent, emptyChat, type ChatState } from './chat'

const api = () => (window.fridayDesktop?.features.includes('coordinator') ? window.fridayDesktop.coordinator : null)

/**
 * The open board's coordinator chat: coordinator.open on every board change, then every ChatEvent for that board
 * (upsert by id; a delta appends to its streaming message). Events that land before the snapshot are kept and
 * replayed on it, so a fast first turn loses nothing.
 */
export function useAgentChat(boardId: string | null) {
  const [state, setState] = useState<ChatState>(() => emptyChat(boardId))
  const [error, setError] = useState<string | null>(null)
  const early = useRef<ChatEvent[]>([])
  const loaded = useRef(false)
  const board = useRef(boardId)
  board.current = boardId

  useEffect(() => api()?.onEvent((e) => {
    if (e.boardId !== board.current) return
    if (!loaded.current) return void early.current.push(e)
    setState((s) => applyEvent(s, e))
  }), [])

  useEffect(() => {
    early.current = []
    loaded.current = false
    setState(emptyChat(boardId))
    setError(null)
    const c = api()
    if (!c || !boardId) return
    let dead = false
    c.open(boardId).then((snapshot) => {
      if (dead) return
      const queued = early.current.splice(0)
      loaded.current = true
      setState(queued.reduce((s, e) => applyEvent(s, e), { boardId, snapshot, streamed: {} } as ChatState))
    }, (err: Error) => { if (!dead) setError(err.message) })
    return () => { dead = true }
  }, [boardId])

  const send = useCallback(async (text: string, selection: string[], cardId?: string) => {
    const c = api(), id = board.current
    if (!c || !id || !text.trim()) return false
    setError(null)
    try {
      await c.send({ boardId: id, text, selection, ...(cardId ? { cardId } : {}) })
      return true
    } catch (err) {
      setError(String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      return false
    }
  }, [])

  const interrupt = useCallback(() => { const id = board.current; if (id) void api()?.interrupt(id) }, [])
  const dismissCard = useCallback((cardId: string) => { void api()?.dismissCard(cardId) }, [])
  const moveCard = useCallback((cardId: string, at: [number, number] | null) => { void api()?.moveCard({ cardId, at }) }, [])
  const resizeCard = useCallback((cardId: string, at: [number, number], size: [number, number]) => { void api()?.resizeCard({ cardId, at, size }) }, [])
  const showCard = useCallback((cardId: string) => { void api()?.showCard(cardId) }, [])

  return { state, error, send, interrupt, dismissCard, moveCard, resizeCard, showCard, available: !!api() }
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
