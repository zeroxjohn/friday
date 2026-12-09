import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { AnswerCard, ChatMessage, ChatRun, ChatSnapshot, ChatToolCall } from '../src/bridge/types'
import { applyEvent, emptyChat, type ChatState } from '../src/renderer/agent/chat'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BELOW_GAP, CARD_GAP, CARD_LIFT, CARD_MAX_SCALE, CARD_MAX_W, CARD_MIN_H, CARD_MIN_SCALE, CARD_MIN_W, CARD_W, cardLabel, cardScale, cardTurns, cardWidth, closeOpenMarks, crosses, editCaption, flyTarget, leaderBetween, placeCard, resizeBox, shownAnswer, type CardTurn } from '../src/renderer/agent/answers'
import { Turn } from '../src/renderer/agent/AnswerCards'
import { fitCardReply } from '../src/main/coordinator/cardReply'
import { Markdown } from '../src/renderer/agent/Markdown'

const B = 'board-1'
const snap = (over: Partial<ChatSnapshot> = {}): ChatSnapshot => ({ boardId: B, cards: [], session: null, messages: [], runs: [], toolCalls: [], links: [], approvals: [], usage: null, ...over })
const loaded = (over: Partial<ChatSnapshot> = {}): ChatState => ({ ...emptyChat(B), snapshot: snap(over) })
const card = (over: Partial<AnswerCard> = {}): AnswerCard => ({ id: 'c1', boardId: B, anchor: ['consumer'], at: null, size: null, scale: 1, createdAt: 1, dismissed: false, name: null, ...over })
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
      { runId: 'r1', question: 'why does it retry 3 times?', answer: 'The consumer reads maxAttempts = 3.', headline: 'The consumer reads maxAttempts = 3.', details: '', steps: ['Read the board · 1s'], status: 'done', activity: 'Read the board · 1s', busy: false },
      { runId: 'r2', question: 'would 5 be safer?', answer: 'Not by itself.', headline: 'Not by itself.', details: '', steps: [], status: 'working', activity: 'Reading the board', busy: true },
    ])
  })

  it("takes a turn's headline from its last message, and puts the rest, code included, and the earlier messages under Details", () => {
    const stored = fitCardReply('Three tries, then the job is dropped.\n\n- 1 s, 4 s, 16 s\n\n```ts\nqueue.onFailed(log)\n```')
    const s = loaded({
      cards: [card()], runs: [run({})], toolCalls: [tool({})],
      messages: [msg({ id: 'q1', text: 'why?' }), msg({ id: 'a0', role: 'assistant', seq: 2, text: 'Let me read the board.' }), msg({ id: 'a1', role: 'assistant', seq: 3, text: stored })],
    })
    expect(cardTurns(s, 'c1', 3000)[0]).toMatchObject({
      headline: 'Three tries, then the job is dropped.', steps: ['Read the board · 1s'],
      details: 'Let me read the board.\n\n- 1 s, 4 s, 16 s\n\n```ts\nqueue.onFailed(log)\n```',
    })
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
    s = applyEvent(s, { type: 'card', boardId: B, card: card({ at: [10, 20] }) })
    expect(s.snapshot!.cards).toEqual([card({ at: [10, 20] })])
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

describe('placeCard', () => {
  const view = { w: 1100, h: 800 }
  const shape = { x: 450, y: 250, w: 200, h: 72 }

  it("sits 48 units right of the shapes, its top 54 above their middle, with a leader from the shape's edge", () => {
    const p = placeCard(shape, 300, 1, view, [])
    expect(p).toEqual({ x: 650 + CARD_GAP, y: 286 - CARD_LIFT, s: 1, side: 'right', leader: { x1: 654, y1: 286, x2: 698, y2: 286 } })
  })

  it('scales with the zoom exactly, as a shape does, with no clamp; the gap scales with the board', () => {
    const p = placeCard({ x: 0, y: 0, w: 100, h: 40 }, 300, 2, view, [])
    expect([p.x, p.y, p.s]).toEqual([100 + CARD_GAP * 2, 20 - CARD_LIFT * 2, 2])
    expect([0.1, 0.5, 1.1, 3, 30].map((z) => placeCard({ x: 0, y: 0, w: 100, h: 40 }, 300, z, { w: 1e5, h: 1e5 }, []).s)).toEqual([0.1, 0.5, 1.1, 3, 30])
  })

  it("lifts a card with a larger content scale by as much, so the leader still meets its first lines", () => {
    const p = placeCard(shape, 300, 0.5, view, [], CARD_W * 2, [], 2)
    expect(p.y).toBe(286 - CARD_LIFT * 2 * 0.5)
    expect(p.leader!.y2).toBe(286)
  })

  it('at any zoom the card and its leader are the 100% placement times the zoom, as a shape is', () => {
    const big = { w: 1e5, h: 1e5 }, at1 = placeCard(shape, 300, 1, big, [])
    for (const z of [0.1, 0.25, 0.5, 2, 4, 30]) {
      const p = placeCard({ x: shape.x * z, y: shape.y * z, w: shape.w * z, h: shape.h * z }, 300, z, big, [])
      expect(p.side).toBe('right')
      expect([p.x, p.y, p.s, p.leader!.x2, p.leader!.y2]).toEqual([at1.x * z, at1.y * z, z, at1.leader!.x2 * z, at1.leader!.y2 * z].map((v) => expect.closeTo(v, 6)))
    }
  })

  it("a placed card's leader runs to the same board point at any zoom; its dot stays 4 px off the shapes", () => {
    const card = { x: 800, y: 100, w: CARD_W, h: 200 }
    const l1 = leaderBetween(shape, card)!
    for (const z of [0.1, 0.5, 2, 30]) {
      const s = (r: typeof card) => ({ x: r.x * z, y: r.y * z, w: r.w * z, h: r.h * z })
      const l = leaderBetween(s(shape), s(card))!
      expect([l.x2, l.y2]).toEqual([l1.x2 * z, l1.y2 * z].map((v) => expect.closeTo(v, 6)))
      expect(Math.hypot(l.x1 - (shape.x + shape.w) * z, l.y1 - l1.y2 * z)).toBeCloseTo(4, 6)
    }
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
    expect(placeCard(null, 100, 1, view, [{ x: 12, y: a.y, w: CARD_W, h: 120, viewport: true }]).y).toBe(a.y - 8 - 100)
  })

  it('whole-board cards ignore board shapes and anchored/placed cards at leftEdge while still stacking above other whole-board cards', () => {
    const boardShapeAtLeftEdge = { x: 12, y: 180, w: 200, h: 80 }
    const anchoredCardAtLeftEdge = { x: 12, y: 300, w: CARD_W, h: 140, viewport: false }
    const a = placeCard(null, 120, 1, view, [boardShapeAtLeftEdge, anchoredCardAtLeftEdge])
    expect(a).toEqual({ x: 12, y: view.h - 64 - 120, s: 1, side: 'viewport', leader: null })
    const b = placeCard(null, 100, 1, view, [boardShapeAtLeftEdge, anchoredCardAtLeftEdge, { x: a.x, y: a.y, w: CARD_W, h: 120, viewport: true }])
    expect(b).toEqual({ x: 12, y: a.y - 8 - 100, s: 1, side: 'viewport', leader: null })
  })

  it('shifts whole-board cards right of the open floating sidebar, stacks them there, and returns to 12 when collapsed', () => {
    const sbClear = 268
    const a = placeCard(null, 120, 1, view, [], CARD_W, [], 1, sbClear)
    expect(a).toEqual({ x: sbClear + 12, y: 800 - 64 - 120, s: 1, side: 'viewport', leader: null })
    const b = placeCard(null, 100, 1, view, [{ x: a.x, y: a.y, w: CARD_W, h: 120, viewport: true }], CARD_W, [], 1, sbClear)
    expect(b).toEqual({ x: sbClear + 12, y: a.y - 8 - 100, s: 1, side: 'viewport', leader: null })
    expect(placeCard(null, 120, 1, view, [], CARD_W, [], 1, 0).x).toBe(12)
  })

  it('keeps anchored cards that flip left or go below clear of the open floating sidebar', () => {
    const sbClear = 268
    // shape near right edge whose left side would land under the open sidebar (550 - 48 - 400 = 102 < 280)
    const p = placeCard({ x: 550, y: 250, w: 200, h: 72 }, 200, 1, { w: 1000, h: 800 }, [], 400, [], 1, sbClear)
    expect(p.side).toBe('below')
    expect(p.x).toBeGreaterThanOrEqual(sbClear + 12)
  })
})

describe('cardWidth', () => {
  const words = (n: number) => 'word '.repeat(Math.ceil(n / 5)).slice(0, n)
  it('keeps a short answer narrow, and an empty one', () => {
    expect(cardWidth([])).toBe(CARD_W)
    expect(cardWidth(['The consumer reads maxAttempts = 3.'])).toBe(CARD_W)
    expect(cardWidth([words(500)])).toBe(CARD_W)
  })
  it('widens a longer answer step by step, up to the most', () => {
    const w = [600, 800, 1000].map((n) => cardWidth([words(n)]))
    expect(w).toEqual([...w].sort((a, b) => a - b))
    expect(new Set(w).size).toBe(3)
    expect(w.every((x) => x > CARD_W && x < CARD_MAX_W && x % 20 === 0)).toBe(true)
    expect(cardWidth([words(800)])).toBe(340)
    expect(cardWidth([words(20_000)])).toBe(CARD_MAX_W)
  })
  it('counts every turn in the card', () => expect(cardWidth([words(750), words(750)])).toBeGreaterThan(cardWidth([words(750)])))
  it("fits a code block's longest line, within the bounds", () => {
    expect(cardWidth(['Run:\n\n```ts\n' + 'x'.repeat(40) + '\n```'])).toBe(340)
    expect(cardWidth(['```\n' + 'x'.repeat(200) + '\n```'])).toBe(CARD_MAX_W)
    expect(cardWidth(['short: ' + 'x'.repeat(50)])).toBe(CARD_W)
  })
  it('widens for a long question, so it starts wide before its answer arrives', () => {
    expect(cardWidth([], ['why does it retry 3 times?'])).toBe(CARD_W)
    expect(cardWidth([], ['why does the consumer retry three times before it drops the job?'])).toBe(CARD_MAX_W)
    const w = cardWidth([], ['why does the consumer retry three times?'])
    expect(w).toBeGreaterThan(CARD_W)
    expect(w).toBeLessThan(CARD_MAX_W)
    expect(w % 20).toBe(0)
    expect(cardWidth([], ['x'.repeat(2000)])).toBe(CARD_MAX_W)
  })
  it("takes the longest question of the chain, and counts its words, not its line breaks", () => {
    const long = 'okay, as far as i understand the next step is defining the loss'
    expect(cardWidth(['Yes.'], ['why?', long, 'and then?'])).toBe(cardWidth([], [long]))
    expect(cardWidth([], ['why   does\n\n  it retry?'])).toBe(cardWidth([], ['why does it retry?']))
  })
  it('keeps the wider of the question and the answer', () => {
    const code = '```\n' + 'x'.repeat(200) + '\n```'
    expect(cardWidth([code], ['why?'])).toBe(CARD_MAX_W)
    expect(cardWidth(['short'], ['why does the consumer retry three times?'])).toBe(cardWidth([], ['why does the consumer retry three times?']))
  })
})

describe('cardScale', () => {
  it('keeps 1 at about 100%', () => expect([0.9, 1, 1.1].map(cardScale)).toEqual([1, 1, 1]))
  it('starts a card asked zoomed out larger on the board, so it reads at about its 100% size on screen', () => {
    expect(cardScale(0.5)).toBe(2)
    expect(cardScale(0.25)).toBe(4)
    expect(cardScale(0.4) * 0.4).toBeCloseTo(1, 2)
  })
  it('starts a card asked zoomed in smaller, down to the smallest corner scale', () => {
    expect(cardScale(1.25)).toBe(0.8)
    expect(cardScale(3)).toBe(CARD_MIN_SCALE)
  })
  it('stops at the largest corner scale, and ignores a zoom that is not one', () => {
    expect(cardScale(0.05)).toBe(CARD_MAX_SCALE)
    expect([0, -1, NaN].map(cardScale)).toEqual([1, 1, 1])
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

describe('a turn as design D: headline and details', () => {
  it('a card shows the headline, and the details only while they are open', () => {
    const t = { headline: 'Head.', details: 'The rest.' }
    expect(shownAnswer(t, false)).toBe('Head.')
    expect(shownAnswer(t, true)).toBe('Head.\n\nThe rest.')
    expect(shownAnswer({ headline: '', details: '```ts\nx\n```' }, false)).toBe('```ts\nx\n```')
  })

  const renderTurn = (over: Partial<CardTurn>, open = false, reply: (() => void) | null = null) =>
    renderToStaticMarkup(createElement(Turn, {
      turn: { runId: 'r1', question: 'why?', answer: 'Head.', headline: 'Head.', details: '', steps: ['Read the board · 1s'], status: 'done', activity: 'Read the board · 1s', busy: false, ...over },
      open,
      onToggle: () => {},
      grow: () => {},
      reply,
    }))

  it('has two zones: the question in its band with no label, then the headline, the details and last the footer', () => {
    const html = renderTurn({ details: 'More explanation.' }, true, () => {})
    const at = ['class="an-prompt"', 'class="an-q"', 'class="an-res"', 'class="an-hl"', 'class="an-a"', 'class="an-row"', 'class="an-more"', 'class="an-reply"'].map((c) => html.indexOf(c))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(html).not.toContain('Request')
    // "more" is offered only once the question is measured as cut off
    expect(html).not.toContain('an-expand')
  })

  it('cuts the question at two lines until it is expanded', () => {
    const css = readFileSync(new URL('../src/renderer/styles/answers.css', import.meta.url), 'utf8')
    expect(css.match(/\n\.an-q \{[^}]*\}/)?.[0]).toContain('-webkit-line-clamp: 2')
    expect(css).toContain('.an-q[data-full] { -webkit-line-clamp: none; }')
  })

  it('shows the live activity line while working (spinner for running tool, check for latest completed step)', () => {
    const running = renderTurn({ status: 'working', busy: true, activity: 'Reading the board', steps: [] })
    expect(running).toContain('class="an-meta"')
    expect(running).toContain('class="an-spin"')
    expect(running).toContain('Reading the board')
    expect(running).not.toContain('an-steps')

    const betweenTools = renderTurn({ status: 'working', busy: false, activity: 'Read the board · 1s' })
    expect(betweenTools).toContain('class="an-meta"')
    expect(betweenTools).toContain('Read the board · 1s')
    expect(betweenTools).not.toContain('an-steps')
  })

  it('hides completed tool-call steps and omits the Details toggle when only steps exist on finished turns', () => {
    for (const status of ['done', 'failed', 'stopped'] as const) {
      const html = renderTurn({ status, details: '', steps: ['Read the board · 1s'] }, true)
      expect(html).not.toContain('an-steps')
      expect(html).not.toContain('an-more')
    }
  })

  it('shows the Details toggle and markdown details without completed tool-call steps when details exist', () => {
    const html = renderTurn({ status: 'done', details: 'More explanation.', steps: ['Read the board · 1s'] }, true)
    expect(html).toContain('class="an-more"')
    expect(html).toContain('More explanation.')
    expect(html).not.toContain('an-steps')
  })
})

describe('a card the person placed (FRID-55)', () => {
  const shape = { x: 100, y: 100, w: 200, h: 40 }
  it('its leader takes the shortest way: edge to edge, straight across where they overlap', () => {
    expect(leaderBetween(shape, { x: 400, y: 80, w: 300, h: 200 })).toEqual({ x1: 304, y1: 120, x2: 400, y2: 120 })
    expect(leaderBetween(shape, { x: 150, y: 300, w: 300, h: 200 })).toEqual({ x1: 225, y1: 144, x2: 225, y2: 300 })
    const d = leaderBetween(shape, { x: -400, y: -300, w: 300, h: 200 })!
    expect([d.x2, d.y2]).toEqual([-100, -100])
    expect(Math.hypot(d.x1 - 100, d.y1 - 100)).toBeCloseTo(4)
  })
  it('has no leader while it covers the shapes', () => expect(leaderBetween(shape, { x: 150, y: 90, w: 300, h: 200 })).toBeNull())
  it('crosses: a leader through a box, past it, or ending before it', () => {
    const l = { x1: 0, y1: 0, x2: 100, y2: 100 }
    expect(crosses(l, { x: 40, y: 40, w: 20, h: 20 })).toBe(true)
    expect(crosses(l, { x: 60, y: 0, w: 20, h: 20 })).toBe(false)
    expect(crosses(l, { x: 120, y: 120, w: 20, h: 20 })).toBe(false)
  })
})

describe('placeCard: the leader never runs through other shapes (FRID-55)', () => {
  const view = { w: 880, h: 700 }
  // John's board: a link at the top left, and the agent's diagram right under it and to its right
  const link = { x: 78, y: 104, w: 300, h: 18 }
  const diagram = [{ x: 78, y: 172, w: 135, h: 60 }, { x: 255, y: 172, w: 135, h: 60 }, { x: 430, y: 172, w: 137, h: 60 }, { x: 605, y: 165, w: 128, h: 80 },
    { x: 78, y: 288, w: 160, h: 72 }, { x: 268, y: 288, w: 165, h: 60 }, { x: 78, y: 410, w: 165, h: 60 }, { x: 78, y: 525, w: 140, h: 50 }]
  it('sits above the shapes when every place beside or below them would run its leader across the diagram', () => {
    const p = placeCard(link, 260, 1, view, diagram, CARD_W, diagram)
    expect(p.side).toBe('above')
    expect(p.y + 260).toBe(link.y - CARD_GAP)
    expect(diagram.some((d) => crosses(p.leader!, d))).toBe(false)
    expect(p.leader!.y2 - p.leader!.y1).toBe(-(CARD_GAP - 4))
  })
  it('without obstacles it places the card as before', () => {
    expect(placeCard(link, 260, 1, view, diagram, CARD_W)).toEqual(placeCard(link, 260, 1, view, diagram, CARD_W, []))
    expect(placeCard(link, 260, 1, view, diagram, CARD_W).side).not.toBe('above')
  })
  it('keeps the right side when its leader is clear', () => {
    expect(placeCard(link, 60, 1, view, [], CARD_W, [{ x: 78, y: 400, w: 100, h: 50 }]).side).toBe('right')
  })
})

describe('resizeBox: a side reflows the card, a corner scales it', () => {
  const b = { x: 100, y: 50, w: 400, h: 300 }
  const at = (r: { x: number; y: number; w: number; h: number; k: number }) => [r.x, r.y, r.w, r.h, r.k].map((n) => Math.round(n * 1000) / 1000)
  it('a side moves only that side and keeps the scale: the text reflows', () => {
    expect(resizeBox(b, 1, 'e', 60, 99, false)).toEqual({ x: 100, y: 50, w: 460, h: 300, k: 1 })
    expect(resizeBox(b, 1, 'w', 60, 99, false)).toEqual({ x: 160, y: 50, w: 340, h: 300, k: 1 })
    expect(resizeBox(b, 1.5, 's', 99, -40, false)).toEqual({ x: 100, y: 50, w: 400, h: 260, k: 1.5 })
    expect(resizeBox(b, 1, 'n', 99, -40, false)).toEqual({ x: 100, y: 10, w: 400, h: 340, k: 1 })
  })
  it('a corner scales the box about the opposite corner, and the content with it', () => {
    expect(resizeBox(b, 1, 'se', 200, 30, false)).toEqual({ x: 100, y: 50, w: 600, h: 450, k: 1.5 })
    expect(resizeBox(b, 1, 'nw', -200, 0, false)).toEqual({ x: -100, y: -100, w: 600, h: 450, k: 1.5 })
    expect(at(resizeBox(b, 1, 'ne', -40, 30, false))).toEqual([100, 80, 360, 270, 0.9])
    expect(at(resizeBox(b, 1.2, 'sw', 0, 60, false))).toEqual([20, 50, 480, 360, 1.44])
  })
  it('the font stops at the largest scale; the box keeps growing and the text reflows into it', () => {
    expect(resizeBox(b, 1, 'se', 2000, 0, false)).toEqual({ x: 100, y: 50, w: 2400, h: 1800, k: CARD_MAX_SCALE })
    expect(resizeBox(b, 1, 'se', 4000, 0, false)).toEqual({ x: 100, y: 50, w: 4400, h: 3300, k: CARD_MAX_SCALE })
    expect(resizeBox(b, 1, 'se', 1999, 0, false).k).toBeCloseTo(5.9975)
    expect(resizeBox(b, CARD_MAX_SCALE, 'se', 400, 0, false).k).toBe(CARD_MAX_SCALE)
    expect(CARD_MAX_SCALE).toBe(6)
  })
  it('a corner stops shrinking at the smallest scale and never flips', () => {
    expect(resizeBox(b, 1, 'se', -1000, -1000, false)).toEqual({ x: 100, y: 50, w: 400 * CARD_MIN_SCALE, h: 300 * CARD_MIN_SCALE, k: CARD_MIN_SCALE })
    expect(resizeBox(b, 1, 'nw', 1000, 1000, false)).toEqual({ x: 200, y: 125, w: 300, h: 225, k: CARD_MIN_SCALE })
    expect(resizeBox(b, CARD_MIN_SCALE, 'se', -100, -100, false)).toEqual({ ...b, k: CARD_MIN_SCALE })
  })
  it('Shift frees a corner: both sides move and the text reflows at the same scale', () => {
    expect(resizeBox(b, 1, 'se', 20, 30, true)).toEqual({ x: 100, y: 50, w: 420, h: 330, k: 1 })
    expect(resizeBox(b, 1.5, 'nw', 20, 30, true)).toEqual({ x: 120, y: 80, w: 380, h: 270, k: 1.5 })
  })
  it('a reflowing resize never gets smaller than the minimum at its scale', () => {
    expect(resizeBox(b, 1, 'se', -1000, -1000, true)).toEqual({ x: 100, y: 50, w: CARD_MIN_W, h: CARD_MIN_H, k: 1 })
    expect(resizeBox(b, 1, 'nw', 1000, 1000, true)).toEqual({ x: 500 - CARD_MIN_W, y: 350 - CARD_MIN_H, w: CARD_MIN_W, h: CARD_MIN_H, k: 1 })
    expect(resizeBox({ ...b, w: 600 }, 2, 'e', -1000, 0, false)).toEqual({ x: 100, y: 50, w: CARD_MIN_W * 2, h: 300, k: 2 })
  })
})
