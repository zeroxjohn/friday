// The answer card's headline (FRID-60, design D): every reply leads with a one-line headline, the takeaway in one
// sentence, which the card shows in large type; the rest of the reply sits under "Details". The coordinator is told to
// write it (instructions.ts), and friday makes sure of it here: a reply is stored as its headline, then a "Full answer"
// line and the rest, word for word. A reply whose first line is not a short headline falls back to its first sentence,
// else its first HEADLINE_WORDS words. Nothing is dropped.

/** The most words a headline has before friday cuts it at a sentence or a word. */
export const HEADLINE_WORDS = 25
/** The line between the headline and the rest of a reply. */
export const FULL_ANSWER = 'Full answer'

const wordsIn = (s: string) => s.split(/\s+/).filter(Boolean).length
const isFence = (line: string) => /^\s*(```|~~~)/.test(line)

/**
 * A reply's headline and the rest. The headline is the first line (a heading's or a bullet's marker and wrapping bold
 * taken off) when it has at most HEADLINE_WORDS words, else that line's first sentence, else its first words. A reply
 * that opens with code has no headline. A reply stored with a "Full answer" line (fitCardReply, or a reply stored
 * before FRID-60, whose first part could be several lines) takes its headline from the first part the same way.
 */
export function splitHeadline(reply: string): { headline: string; rest: string } {
  const mark = '\n\n' + FULL_ANSWER + '\n', at = reply.indexOf(mark)
  const text = (at < 0 ? reply : reply.slice(0, at) + '\n\n' + reply.slice(at + mark.length)).trim()
  const nl = text.indexOf('\n'), first = nl < 0 ? text : text.slice(0, nl), after = nl < 0 ? '' : text.slice(nl + 1).trim()
  if (!first.trim() || isFence(first)) return { headline: '', rest: text }
  const line = first.trim().replace(/^#{1,6}\s+/, '').replace(/^(?:[-*•]|\d+[.)])\s+/, '').replace(/^\*\*([^*]+)\*\*$/, '$1').trim()
  if (wordsIn(line) <= HEADLINE_WORDS) return { headline: line, rest: after }
  const sentence = /^.+?[.!?](?=\s|$)/.exec(line)?.[0]
  const cut = sentence && wordsIn(sentence) <= HEADLINE_WORDS ? sentence : line.match(new RegExp(`^(?:\\S+\\s+){${HEADLINE_WORDS - 1}}\\S+`))![0]
  const tail = line.slice(cut.length).trim()
  return { headline: cut.trim(), rest: [tail, after].filter(Boolean).join('\n\n') }
}

/** A reply as the card stores it: its headline alone, or its headline, then "Full answer" and the rest. */
export function fitCardReply(reply: string): string {
  const { headline, rest } = splitHeadline(reply)
  if (!headline) return reply.trim()
  return rest ? `${headline}\n\n${FULL_ANSWER}\n${rest}` : headline
}
