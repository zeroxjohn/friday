import type { Element } from './types'

/** Board parts that run live in the app (docs/share.md). A snapshot link freezes them: the viewer draws each as the canvas does when it is not live, with a "Frozen" chip. */
export const LIVE_WORDS: Record<string, [string, string]> = {
  notebook: ['notebook', 'notebooks'], 'notebook-output': ['notebook output', 'notebook outputs'], graph: ['graph', 'graphs'],
  matrix: ['matrix', 'matrices'], web: ['web page', 'web pages'],
}

export const isLive = (e: Element) => Object.hasOwn(LIVE_WORDS, e.type)

/** "2 notebooks and 1 web page", or null when the board has no live parts. */
export function liveParts(elements: readonly Element[]): string | null {
  const counts = new Map<string, number>()
  for (const e of elements) if (isLive(e)) counts.set(e.type, (counts.get(e.type) ?? 0) + 1)
  const parts = [...counts].map(([t, n]) => `${n} ${LIVE_WORDS[t][n === 1 ? 0 : 1]}`)
  if (!parts.length) return null
  return parts.length === 1 ? parts[0] : parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1)
}
