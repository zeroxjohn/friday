import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatEvent, ChatSnapshot } from '../../bridge/types'

const desktop = () => window.fridayDesktop?.coordinator

export interface ChatState {
  snapshot: ChatSnapshot | null
  /** Text still arriving, by message id. The stored message replaces it when its text is done. */
  streamed: Record<string, string>
  loading: boolean
  error: string | null
}

/**
 * The board's coordinator chat: the stored snapshot, kept current by the events the main process sends
 * (src/main/coordinator/service.ts). One subscription for the open board; switching boards loads again.
 */
export function useChat(boardId: string | null) {
  const [state, setState] = useState<ChatState>({ snapshot: null, streamed: {}, loading: true, error: null })
  const boardRef = useRef(boardId)
  boardRef.current = boardId

  const apply = useCallback((e: ChatEvent) => {
    if (e.boardId !== boardRef.current) return
    setState((s) => {
      const snap = s.snapshot
      if (!snap) return s
      switch (e.type) {
        case 'session':
          return { ...s, snapshot: { ...snap, session: e.session } }
        case 'message': {
          const streamed = { ...s.streamed }
          delete streamed[e.message.id]
          const exists = snap.messages.some((m) => m.id === e.message.id)
          const messages = exists ? snap.messages.map((m) => (m.id === e.message.id ? e.message : m)) : [...snap.messages, e.message]
          return { ...s, streamed, snapshot: { ...snap, messages } }
        }
        case 'delta':
          return { ...s, streamed: { ...s.streamed, [e.messageId]: (s.streamed[e.messageId] ?? '') + e.text } }
        case 'run': {
          const exists = snap.runs.some((r) => r.id === e.run.id)
          const runs = exists ? snap.runs.map((r) => (r.id === e.run.id ? e.run : r)) : [...snap.runs, e.run]
          return { ...s, snapshot: { ...snap, runs } }
        }
        case 'tool': {
          const exists = snap.toolCalls.some((t) => t.id === e.toolCall.id)
          const toolCalls = exists ? snap.toolCalls.map((t) => (t.id === e.toolCall.id ? e.toolCall : t)) : [...snap.toolCalls, e.toolCall]
          return { ...s, snapshot: { ...snap, toolCalls } }
        }
        case 'link':
          return { ...s, snapshot: { ...snap, links: snap.links.some((l) => l.id === e.link.id) ? snap.links : [...snap.links, e.link] } }
        case 'approval':
          return { ...s, snapshot: { ...snap, approvals: [...snap.approvals.filter((a) => a.id !== e.approval.id), e.approval] } }
        case 'approval.resolved':
          return { ...s, snapshot: { ...snap, approvals: snap.approvals.filter((a) => a.id !== e.approvalId) } }
      }
    })
  }, [])

  useEffect(() => {
    const off = desktop()?.onEvent(apply)
    return off
  }, [apply])

  const load = useCallback(async (id: string | null) => {
    const api = desktop()
    if (!api || !id) return setState({ snapshot: null, streamed: {}, loading: false, error: null })
    setState((s) => ({ ...s, loading: true }))
    try {
      const snapshot = await api.open(id)
      if (boardRef.current !== id) return
      setState({ snapshot, streamed: {}, loading: false, error: null })
    } catch (err) {
      setState({ snapshot: null, streamed: {}, loading: false, error: (err as Error).message })
    }
  }, [])

  useEffect(() => {
    void load(boardId)
  }, [boardId, load])

  const send = useCallback(async (text: string, selection: string[]) => {
    if (!boardId || !desktop()) return
    setState((s) => ({ ...s, error: null }))
    try {
      await desktop()!.send({ boardId, text, selection })
    } catch (err) {
      setState((s) => ({ ...s, error: (err as Error).message }))
    }
  }, [boardId])

  return { ...state, send, reload: () => load(boardId) }
}
