// The answer card's limit, in code as well as in the prompt (instructions.ts): a reply is a short answer of at most
// CARD_WORDS words and CARD_BULLETS bullets. A longer reply keeps its first part on the card and puts the rest, word for
// word, under a "Full answer" line, which the card shows past its Show more clamp. Nothing is dropped.

export const CARD_WORDS = 60
export const CARD_BULLETS = 3
/** The line between the short answer and the rest of a long reply. */
export const FULL_ANSWER = 'Full answer'

const wordsIn = (s: string) => s.split(/\s+/).filter(Boolean).length
const isBullet = (line: string) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(line)
const isFence = (line: string) => /^\s*```/.test(line)

/** The reply's first part and the rest, or null when the reply fits the card. Cuts at a line, else at a sentence, else at a word. */
export function splitCardReply(reply: string): { head: string; rest: string } | null {
  const text = reply.trim()
  const lines = text.split('\n')
  if (wordsIn(text) <= CARD_WORDS && lines.filter(isBullet).length <= CARD_BULLETS) return null
  let words = 0, bullets = 0, inFence = false, cut = 0
  for (let i = 0; i < lines.length; i++) {
    words += wordsIn(lines[i])
    if (isBullet(lines[i]) && !inFence) bullets++
    if (words > CARD_WORDS || bullets > CARD_BULLETS) break
    if (isFence(lines[i])) inFence = !inFence
    if (!inFence) cut = i + 1
  }
  let head = lines.slice(0, cut).join('\n').trim()
  let rest = lines.slice(cut).join('\n').trim()
  if (!head) {
    // the first line alone is too long: keep its first sentences, or its first words
    const first = lines[0]
    const sentences = first.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? [first]
    let n = 0, taken = ''
    for (const s of sentences) {
      if (wordsIn(taken + s) > CARD_WORDS) break
      taken += s
      n++
    }
    if (!n) taken = first.match(new RegExp(`^\\s*(?:\\S+\\s+){0,${CARD_WORDS - 1}}\\S+`))?.[0] ?? first
    head = taken.trim()
    rest = [first.slice(taken.length).trim(), ...lines.slice(1)].join('\n').trim()
  }
  return rest ? { head, rest } : null
}

/** A reply as the card stores it: unchanged when it fits, else its first part, then "Full answer" and the rest. */
export function fitCardReply(reply: string): string {
  const parts = splitCardReply(reply)
  return parts ? `${parts.head}\n\n${FULL_ANSWER}\n${parts.rest}` : reply
}
