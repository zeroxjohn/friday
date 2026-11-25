import { describe, expect, it } from 'vitest'
import type { AnswerCard, ChatMessage, ChatRun, ChatSnapshot, ChatToolCall } from '../src/bridge/types'
import { applyEvent, emptyChat, type ChatState } from '../src/renderer/agent/chat'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BELOW_GAP, CARD_GAP, CARD_LIFT, CARD_MAX_W, CARD_W, cardLabel, cardScale, cardTurns, cardWidth, closeOpenMarks, editCaption, flyTarget, placeCard, shownAnswer, splitFullAnswer } from '../src/renderer/agent/answers'
import { fitCardReply } from '../src/main/coordinator/cardReply'
import { Markdown } from '../src/renderer/agent/Markdown'
import { clearNote, gist, NOTE_GAP } from '../src/renderer/agent/note'

const B = 'board-1'
const snap = (over: Partial<ChatSnapshot> = {}): ChatSnapshot => ({ boardId: B, cards: [], session: null, messages: [], runs: [], toolCalls: [], links: [], approvals: [], usage: null, ...over })
const loaded = (over: Partial<ChatSnapshot> = {}): ChatState => ({ ...emptyChat(B), snapshot: snap(over) })
const card = (over: Partial<AnswerCard> = {}): AnswerCard => ({ id: 'c1', boardId: B, anchor: ['consumer'], noteId: null, createdAt: 1, dismissed: false, ...over })
const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: 'm', sessionId: 's', seq: 1, role: 'user', runId: 'r1', createdAt: 1, text: '', streaming: false, selection: [], ...over })
const run = (over: Partial<ChatRun>): ChatRun => ({
  id: 'r1', sessionId: 's', parentRunId: null, ordinal: 1, kind: 'turn', title: 'why does it retry 3 times?', status: 'completed', providerRef: null, baseRev: 0, endRev: null,
  createdAt: 1000, startedAt: 1000, endedAt: 2400, model: null, usage: null, error: null, worktreeId: null, baseSha: null, endSha: null, cardId: 'c1', ...over,
})
const tool = (over: Partial<ChatToolCall>): ChatToolCall => ({ id: 't', runId: 'r1', messageId: null, name: 'mcp__friday-board__board_read', label: 'board.read', summary: '', board: true, status: 'completed', input: {}, output: null, sceneRev: null, startedAt: 1100, endedAt: 2200, ...over })

describe('cardTurns', () => {
  it("lists the card's turns oldest first, each with its question, its answer and its activity line", () => {
    const s = loaded({
      cards: [card()],
      runs: [run({ id: 'r2', ordinal: 3, title: 'would 5 be safer?', status: 'running', endedAt: null }), run({}), run({ id: 'other', ordinal: 2, cardId: 'c2' }), run({ id: 'sub', ordinal: 4, kind: 'subagent', parentRunId: 'r2' })],
      messages: [
        msg({ id: 'q1', text: 'why does it retry 3 times?' }), msg({ id: 'a1', role: 'assistant', seq: 2, text: 'The consumer reads maxAttempts = 3.' }),
        msg({ id: 'q2', runId: 'r2', seq: 3, createdAt: 5, text: 'would 5 be safer?' }), msg({ id: 'sub-a', runId: 'sub', role: 'assistant', seq: 4, createdAt: 6, text: 'subagent words' }),
      ],
      toolCalls: [tool({}), tool({ id: 't2', runId: 'r2', status: 'running', endedAt: null }), tool({ id: 'task', runId: 'r2', name: 'Task', label: 'Subagent', startedAt: 1300 })],
    })
    const turns = cardTurns(applyEvent(s, { type: 'delta', boardId: B, messageId: 'r2:msg_1', text: 'Not by itself.' }, 3000), 'c1', 3000)
    expect(turns).toEqual([
      { runId: 'r1', question: 'why does it retry 3 times?', answer: 'The consumer reads maxAttempts = 3.', status: 'done', activity: 'Read the board · 1s', busy: false },
      { runId: 'r2', question: 'would 5 be safer?', answer: 'Not by itself.', status: 'working', activity: 'Reading the board', busy: true },
    ])
  })

  it('shows a finished step while the answer streams, with a check and its time', () => {
    const s = loaded({ runs: [run({ status: 'running', endedAt: null })], toolCalls: [tool({})] })
    expect(cardTurns(s, 'c1', 9000)[0]).toMatchObject({ status: 'working', busy: false, activity: 'Read the board · 1s' })
  })

  it('says Thinking before the first tool call, Answered without one, and why a turn failed or stopped', () => {
    const s = loaded({ runs: [run({ status: 'running', endedAt: null }), run({ id: 'r2', ordinal: 2 }), run({ id: 'r3', ordinal: 3, status: 'failed', error: 'no network' }), run({ id: 'r4', ordinal: 4, status: 'interrupted' })] })
    expect(cardTurns(s, 'c1', 1500).map((t) => [t.status, t.activity, t.question])).toEqual([
      ['working', 'Thinking', 'why does it retry 3 times?'], ['done', 'Answered · 1s', 'why does it retry 3 times?'],
      ['failed', 'Failed: no network', 'why does it retry 3 times?'], ['stopped', 'Stopped · 1s', 'why does it retry 3 times?'],
    ])
  })

  it('a card event adds, updates and hides (dismissed) a card, and keeps it to show again', () => {
    let s = loaded()
    s = applyEvent(s, { type: 'card', boardId: B, card: card() })
    s = applyEvent(s, { type: 'card', boardId: B, card: card({ noteId: 'note' }) })
    expect(s.snapshot!.cards).toEqual([card({ noteId: 'note' })])
    s = applyEvent(s, { type: 'card', boardId: 'other', card: card({ id: 'x' }) })
    s = applyEvent(s, { type: 'card', boardId: B, card: card({ dismissed: true }) })
    expect(s.snapshot!.cards).toEqual([card({ dismissed: true })])
    s = applyEvent(s, { type: 'card', boardId: B, card: card() })
    expect(s.snapshot!.cards).toEqual([card()])
  })
})

describe('cardLabel', () => {
  it("names the shapes like the ask box, the whole board without an anchor, and says when the shapes are gone", () => {
    expect(cardLabel(card(), [{ type: 'rectangle', text: 'Queue consumer', label: 'Queue consumer' }])).toBe('Queue consumer')
    expect(cardLabel(card(), [{ type: 'rectangle' }, { type: 'ellipse' }])).toBe('2 shapes')
    expect(cardLabel(card({ anchor: [] }), [])).toBe('Whole board')
    expect(cardLabel(card(), [])).toBe('Removed shapes')
  })
})

describe('editCaption', () => {
  const box = (words: string[] = []) => ({ type: 'rectangle', words })
  it('names what a turn added, then what it changed, then what it removed', () => {
    expect(editCaption({ added: [box(['Dead-letter queue']), { type: 'arrow', words: [] }], changed: [box(['Queue consumer'])], removed: 0 })).toBe('Added Dead-letter queue')
    expect(editCaption({ added: [box(['A']), box(['B'])], changed: [], removed: 0 })).toBe('Added A and B')
    expect(editCaption({ added: [box(['A']), box(['B']), box(['C'])], changed: [], removed: 0 })).toBe('Added A and 2 more')
    expect(editCaption({ added: [box(), box()], changed: [], removed: 0 })).toBe('Added 2 shapes')
    expect(editCaption({ added: [], changed: [box(['Queue', 'consumer'])], removed: 1 })).toBe('Changed Queue consumer')
    expect(editCaption({ added: [], changed: [], removed: 1 })).toBe('Removed 1 shape')
  })
})

describe('flyTarget', () => {
  it('moves the view so the card ends 36 px left of the agent card, at the same zoom', () => {
    expect(flyTarget({ x: 100, y: 200, w: 300, h: 200 }, 1100, { w: 1400, h: 900 }, 2, [500, 400])).toEqual([500 - (1100 - 36 - 400) / 2, 400])
  })
  it('brings a card above or below the canvas to its middle', () => {
    const [, y] = flyTarget({ x: 700, y: -500, w: 300, h: 200 }, 1100, { w: 1400, h: 900 }, 1, [0, 0])
    expect(y).toBe(-(450 - -400))
  })
})

describe('gist', () => {
  it("is the answer's first sentences up to 160 characters, else the start cut at a word", () => {
    const a = 'The consumer reads maxAttempts = 3 from the Jobs queue config. A charge that fails on a network error is tried again after 1 s, then 4 s, then 16 s. Three tries cover a blip.'
    expect(gist('Short  answer.\n\nTwo.')).toBe('Short answer. Two.')
    expect(gist(a)).toBe('The consumer reads maxAttempts = 3 from the Jobs queue config. A charge that fails on a network error is tried again after 1 s, then 4 s, then 16 s.')
    const run = 'word '.repeat(60)
    expect(gist(run)).toBe('word '.repeat(32).trim() + '…')
  })
})

describe('placeCard', () => {
  const view = { w: 1100, h: 800 }
  const shape = { x: 450, y: 250, w: 200, h: 72 }

  it("sits 48 units right of the shapes, its top 54 above their middle, with a leader from the shape's edge", () => {
    const p = placeCard(shape, 300, 1, view, [])
    expect(p).toEqual({ x: 650 + CARD_GAP, y: 286 - CARD_LIFT, s: 1, side: 'right', leader: { x1: 654, y1: 286, x2: 698, y2: 286 } })
  })

  it('scales with the zoom within 80–120%; the gap scales with the board', () => {
    expect([cardScale(0.5), cardScale(1.1), cardScale(3)]).toEqual([0.8, 1.1, 1.2])
    const p = placeCard({ x: 0, y: 0, w: 100, h: 40 }, 300, 2, view, [])
    expect([p.x, p.y, p.s]).toEqual([100 + CARD_GAP * 2, 20 - CARD_LIFT * 2, 1.2])
  })

  it('the leader meets the card at least 24 px from its corners', () => {
    const short = placeCard({ x: 0, y: 0, w: 100, h: 600 }, 60, 1, view, [])
    expect(short.leader!.y2).toBe(short.y + 60 - 24)
  })

  it('goes below the shapes, centred, when the right side would cover an earlier card', () => {
    const first = placeCard(shape, 300, 1, view, [])
    const p = placeCard({ x: 220, y: 250, w: 170, h: 72 }, 120, 1, view, [{ x: first.x - 200, y: first.y, w: CARD_W, h: 300 }])
    expect(p).toMatchObject({ side: 'below', x: 305 - CARD_W / 2, y: 322 + CARD_GAP, leader: { x1: 305, y1: 326, x2: 305, y2: 370 } })
  })

  describe('after an agent adds shapes where the card stands (a re-place after each patch)', () => {
    const note = { x: 698, y: 200, w: 300, h: 160 }
    const box = { x: 380, y: 400, w: 200, h: 80 }, arrow = { x: 548, y: 322, w: 4, h: 78 }
    it('was below the shapes while only a note took the right', () => {
      expect(placeCard(shape, 120, 1, view, [note])).toMatchObject({ side: 'below', y: 322 + CARD_GAP })
    })
    it('steps down the right column, past the note, so it covers none of them', () => {
      const p = placeCard(shape, 120, 1, view, [note, arrow, box])
      expect(p).toEqual({ x: 698, y: 360 + BELOW_GAP, s: 1, side: 'right', leader: { x1: 654, y1: 286, x2: 698, y2: 384 + 24 } })
    })
    it('steps down below them when the right column would run off the canvas', () => {
      const p = placeCard(shape, 120, 1, { w: 1100, h: 500 }, [note, arrow, box])
      expect(p).toMatchObject({ side: 'below', x: 550 - CARD_W / 2, y: 480 + BELOW_GAP, leader: { x1: 550, y1: 326 } })
    })
  })

  it('sits left of the shapes when the right side runs off the canvas', () => {
    const p = placeCard({ x: 900, y: 250, w: 150, h: 72 }, 200, 1, view, [])
    expect(p).toMatchObject({ side: 'left', x: 900 - CARD_GAP - CARD_W, leader: { x1: 896, y1: 286, x2: 900 - CARD_GAP, y2: 286 } })
  })

  it('a whole-board card sits at the bottom left, above the zoom controls, and stacks', () => {
    const a = placeCard(null, 120, 2, view, [])
    expect(a).toEqual({ x: 12, y: 800 - 64 - 120, s: 1, side: 'viewport', leader: null })
    expect(placeCard(null, 100, 1, view, [{ x: 12, y: a.y, w: CARD_W, h: 120 }]).y).toBe(a.y - 8 - 100)
  })
})

describe('cardWidth', () => {
  const words = (n: number) => 'word '.repeat(Math.ceil(n / 5)).slice(0, n)
  it('keeps a short answer narrow, and an empty one', () => {
    expect(cardWidth([])).toBe(CARD_W)
    expect(cardWidth(['The consumer reads maxAttempts = 3.'])).toBe(CARD_W)
    expect(cardWidth([words(600)])).toBe(CARD_W)
  })
  it('widens a longer answer step by step, up to the most', () => {
    const w = [800, 1200, 1500, 2000].map((n) => cardWidth([words(n)]))
    expect(w).toEqual([...w].sort((a, b) => a - b))
    expect(new Set(w).size).toBe(4)
    expect(w.every((x) => x > CARD_W && x < CARD_MAX_W && x % 20 === 0)).toBe(true)
    expect(cardWidth([words(1500)])).toBe(480)
    expect(cardWidth([words(20_000)])).toBe(CARD_MAX_W)
  })
  it('counts every turn in the card', () => expect(cardWidth([words(750), words(750)])).toBeGreaterThan(cardWidth([words(750)])))
  it("fits a code block's longest line, within the bounds", () => {
    expect(cardWidth(['Run:\n\n```ts\n' + 'x'.repeat(50) + '\n```'])).toBe(420)
    expect(cardWidth(['```\n' + 'x'.repeat(200) + '\n```'])).toBe(CARD_MAX_W)
    expect(cardWidth(['short: ' + 'x'.repeat(50)])).toBe(CARD_W)
  })
})

describe('closeOpenMarks', () => {
  it('closes bold, inline code and a fence the stream has opened', () => {
    expect(closeOpenMarks('The **Revision')).toBe('The **Revision**')
    expect(closeOpenMarks('See `BoardStore.pat')).toBe('See `BoardStore.pat`')
    expect(closeOpenMarks('Run:\n\n```ts\nconst a = 1')).toBe('Run:\n\n```ts\nconst a = 1\n```')
    expect(closeOpenMarks('Run:\n\n```ts\nconst a = 1\n')).toBe('Run:\n\n```ts\nconst a = 1\n```')
  })
  it('drops a mark that has nothing after it yet', () => {
    expect(closeOpenMarks('- **')).toBe('- ')
    expect(closeOpenMarks('Yes *')).toBe('Yes ')
  })
  it('leaves finished markdown, code and earlier paragraphs alone', () => {
    const done = '# Head\n\n- **Revision**: `a ** b` at `store.ts:264`\n\n```\nx ** y\n```\n\n2 * 3 is *six*'
    expect(closeOpenMarks(done)).toBe(done)
    expect(closeOpenMarks('a ** b\n\nfine')).toBe('a ** b\n\nfine')
  })
})

describe('Markdown', () => {
  const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))
  it('renders bold, inline code, lists, links and headings, with no raw ** or backticks', () => {
    const out = html('# Board gate\n\nYes. **Revision**: `BoardStore.patch` at [store.ts](https://example.com/store.ts).\n\n- one\n- **two**\n\n1. first')
    expect(out).toContain('<h1')
    expect(out).toContain('<strong>Revision</strong>')
    expect(out).toContain('<code>BoardStore.patch</code>')
    expect(out).toContain('<a href="https://example.com/store.ts" title="https://example.com/store.ts" target="_blank" rel="noreferrer noopener">store.ts</a>')
    expect(out).toMatch(/<ul><li>one<\/li><li><strong>two<\/strong><\/li><\/ul><ol[^>]*><li>first<\/li><\/ol>/)
    expect(out).not.toMatch(/\*\*|`/)
  })
  it('renders a code block in monospace markup with its language, and while it streams', () => {
    expect(html('```ts\nconst a = 1\n```')).toBe('<pre class="an-code" data-lang="ts"><code>const a = 1</code></pre>')
    expect(html('Run:\n\n```bash\npnpm che')).toContain('<pre class="an-code" data-lang="bash"><code>pnpm che</code></pre>')
    expect(html('The **Revisi')).toBe('<p>The <strong>Revisi</strong></p>')
  })
  it('sanitizes: raw HTML shows as text, script links lose their href, images load nothing', () => {
    const out = html('<script>alert(1)</script> <img src=x onerror=alert(1)> [x](javascript:alert(1)) ![diagram](https://example.com/a.png)')
    expect(out).not.toMatch(/<script|<img|javascript:|href=/)
    expect(out).toContain('&lt;script&gt;')
    expect(out).toContain('<span class="an-md-img">diagram</span>')
  })
})

describe('placeCard with a wider card', () => {
  it('goes below, kept on the canvas, when it runs off the right and has no room on the left', () => {
    const p = placeCard({ x: 300, y: 100, w: 200, h: 72 }, 200, 1, { w: 900, h: 800 }, [], 560)
    expect(p).toMatchObject({ side: 'below', x: 400 - 280, y: 172 + CARD_GAP })
    expect(placeCard({ x: 560, y: 100, w: 300, h: 72 }, 200, 1, { w: 1000, h: 800 }, [], 560)).toMatchObject({ side: 'below', x: 1000 - 12 - 560 })
  })
  it('sits left of the shapes by its own width, and a whole-board card keeps its corner', () => {
    const view = { w: 1000, h: 800 }
    const p = placeCard({ x: 600, y: 250, w: 150, h: 72 }, 200, 1, view, [], 480)
    expect(p).toMatchObject({ side: 'left', x: 600 - CARD_GAP - 480 })
    expect(placeCard({ x: 100, y: 250, w: 150, h: 72 }, 200, 1, view, [], 480)).toMatchObject({ side: 'right', x: 250 + CARD_GAP })
  })
})

describe('splitFullAnswer', () => {
  const long = 'The short answer first. ' + 'word '.repeat(80) + '\n\n- **one**\n- two'
  it("splits what cardReply.ts stores into the short answer and the rest, and leaves a short reply whole", () => {
    const parts = splitFullAnswer(fitCardReply(long))
    expect(parts.rest).toBeTruthy()
    expect((parts.head + ' ' + parts.rest).replace(/\s+/g, ' ')).toBe(long.replace(/\s+/g, ' ').trim())
    expect(splitFullAnswer('Short.')).toEqual({ head: 'Short.', rest: null })
  })
  it('a card shows the rest only while Full answer is open', () => {
    const stored = 'Head.\n\nFull answer\nThe rest.'
    expect(shownAnswer(stored, false)).toBe('Head.')
    expect(shownAnswer(stored, true)).toBe('Head.\n\nThe rest.')
    expect(shownAnswer('Short.', true)).toBe('Short.')
  })
})

describe('gist of a markdown answer', () => {
  it('writes plain words on the note, without markdown marks', () => {
    expect(gist('The consumer reads `maxAttempts = 3` from the **Jobs queue** config.\n\n- **Why 3:** a [blip](https://x.y).'))
      .toBe('The consumer reads maxAttempts = 3 from the Jobs queue config. Why 3: a blip.')
  })
})

describe('clearNote', () => {
  const b = (minX: number, minY: number, w: number, h: number) => ({ minX, minY, maxX: minX + w, maxY: minY + h })
  const note = b(0, 0, 236, 100)
  it('stays when the new shapes do not cover it', () => expect(clearNote(note, [b(300, 0, 100, 50)], [])).toBeNull())
  it('moves the shortest way off the new shapes', () => {
    expect(clearNote(note, [b(0, 90, 236, 72)], [])).toEqual([0, -(100 - (90 - NOTE_GAP))])
    expect(clearNote(note, [b(200, -50, 216, 300)], [])).toEqual([-(236 - (200 - NOTE_GAP)), 0])
  })
  it('steps past other shapes in the way, and clears every new shape', () => {
    const d = clearNote(note, [b(0, 90, 236, 72)], [b(-50, -200, 400, 160)])!
    const moved = b(d[0], d[1], 236, 100), over = (a: ReturnType<typeof b>, o: ReturnType<typeof b>) => a.minX < o.maxX && o.minX < a.maxX && a.minY < o.maxY && o.minY < a.maxY
    expect(over(moved, b(0, 90, 236, 72)) || over(moved, b(-50, -200, 400, 160))).toBe(false)
  })
})
