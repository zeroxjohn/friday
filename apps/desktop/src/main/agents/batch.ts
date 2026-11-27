// Joins a harness's token stream into one message per frame on the way from the agent host to the main process. Claude
// and Codex report one text.delta per token, and each one was a utility-process message, a ChatEvent send to the page and
// a reducer update. Consecutive deltas of one message (same session, item and parent call) are joined into one and sent at
// most every 16 ms. Anything else sends the held delta first, so the order the main process sees does not change, and a
// turn's end, an approval, an error reply or a close is never held behind the text before it.
import type { HostMessage } from './protocol'

type EventMessage = Extract<HostMessage, { type: 'event' }>

export function batchDeltas(post: (m: HostMessage) => void, delayMs = 16) {
  let held: EventMessage | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    const m = held
    held = null
    if (m) post(m)
  }
  const send = (m: HostMessage) => {
    if (m.type !== 'event' || m.event.type !== 'text.delta') {
      flush()
      post(m)
      return
    }
    const a = held?.event, b = m.event
    if (held && a?.type === 'text.delta' && held.sessionId === m.sessionId && a.itemId === b.itemId && a.parentCallId === b.parentCallId) {
      held = { ...held, event: { ...a, text: a.text + b.text } }
      return
    }
    flush()
    held = m
    timer = setTimeout(flush, delayMs)
  }
  return { send, flush }
}
