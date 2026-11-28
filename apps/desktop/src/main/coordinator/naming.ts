// Thread names (FRID-111): a thread is an answer card, the question that opened it and its chain of replies. A small,
// fast model (Haiku) names it in a few words after its first reply, and after each later reply it reads the chain again
// and renames it only when the topic moved a lot. One call does both the judging and the naming, so a reply costs one
// call: "KEEP", or the new name. The call has no tools and a few-line system prompt (agents/claude.ts completeOnce).

/** The model that names threads: the cheapest fast one Claude Code runs. */
export const NAMER_MODEL = 'claude-haiku-5-5'
/** The most words a name keeps. The model is asked for 2 to 4. */
export const NAME_WORDS = 6
/** The most characters a name keeps: a row may overflow a little, never a lot. */
export const NAME_CHARS = 44
/** The newest replies the namer reads; older ones are counted, not sent. */
export const NAMING_TURNS = 8

/** One reply in a thread: the person's question and the reply's headline (cardReply.ts). */
export interface ChainTurn { question: string; headline: string }

export const NAMER_SYSTEM = [
  'You name threads in the sidebar of a sketching app. A thread is a person\'s questions to an assistant, each with the',
  'one-line takeaway of its answer. A name says what the thread is about in 2 to 4 words (under 32 characters), as a',
  'noun phrase, like a short note title: "NLL and cross-entropy", "Queue retry policy", "Linear SVM notebook". Name the',
  'subject, not the step the person is on. Sentence case, no quotes, no colon, no final period. Reply with one line only.',
].join('\n')

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t
}

/** What the namer reads: the chain (newest NAMING_TURNS replies), and the current name when there is one. */
export function namingPrompt(turns: ChainTurn[], current: string | null): string {
  const shown = turns.slice(-NAMING_TURNS)
  const skipped = turns.length - shown.length
  const lines = shown.map((t, i) => {
    const last = i === shown.length - 1 && current !== null
    return (last ? 'New ' : '') + 'Q: ' + clip(t.question, 200) + (t.headline ? '\nA: ' + clip(t.headline, 160) : '')
  })
  const chain = (skipped > 0 ? '(' + skipped + ' earlier replies)\n' : '') + lines.join('\n')
  if (current === null) return 'Thread:\n' + chain + '\n\nName this thread.'
  return 'Thread, named "' + current + '":\n' + chain + '\n\nA new reply came (New Q). Is "' + current + '" still the right name? It is'
    + ' wrong when the thread has moved on to a subject the name does not cover: the newest replies weigh most. A new detail'
    + ' of the same subject does not make it wrong. Still right: reply KEEP. Wrong: reply the new name.'
}

/**
 * The namer's reply: keep the name, a new name, or null when the reply is empty. The answer is its last line: now and
 * then the model says why before it answers.
 */
export function parseName(reply: string): { keep: true } | { name: string } | null {
  const line = reply.split('\n').map((l) => l.trim()).filter(Boolean).at(-1)
  if (!line) return null
  if (/^\**keep\b/i.test(line)) return { keep: true }
  let name = line.replace(/^(?:new\s+)?name\s*:\s*/i, '').replace(/^[#>*\-\s]+/, '').replace(/\*\*/g, '').replace(/^["'“‘`]+|["'”’`]+$/g, '').replace(/[.。]+$/, '').trim()
  const words = name.split(/\s+/)
  if (words.length > NAME_WORDS) name = words.slice(0, NAME_WORDS).join(' ')
  if (name.length > NAME_CHARS) name = name.slice(0, NAME_CHARS).replace(/\s+\S*$/, '') || name.slice(0, NAME_CHARS)
  // a cut name never ends on a word that leads into the part cut off ("Plotting data before training in")
  if (name !== line) name = name.replace(/(?:[\s:,;–—-]+(?:a|an|the|and|or|of|on|in|for|to|with|by|at|from|vs\.?|times|into|over))+[\s:,;–—-]*$/i, '').replace(/[\s:,;–—-]+$/, '')
  return name ? { name } : null
}
