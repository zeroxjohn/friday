import { describe, expect, it } from 'vitest'
import { LIMITS, PushRequest } from '../src/protocol'
import { CHAT_LIMITS, cutMark, decodeChat, decodeElement, decodeNotebook, encodeChat, encodeElement, encodeNotebook, isChatKind, ZKey, type ChatData, type ChatKind } from '../src/records'

describe('element records', () => {
  it('carry the element JSON byte for byte', () => {
    const el = '{"id":"r1", "type":"rectangle","x":1e2,"label":"caf\\u00e9 😀","extra":{"b":1,"a":2}}'
    const data = encodeElement({ z: ZKey.parse('a1'), el })
    expect(data).toBe(`{"z":"a1","el":${el}}`)
    expect(JSON.parse(data)).toEqual({ z: 'a1', el: JSON.parse(el) })
    expect(decodeElement(data)).toEqual({ z: 'a1', el })
  })

  it('read as null when the data is not an element record', () => {
    const bad = [
      '',
      'null',
      '{}',
      '{"z":"a1"}',
      '{"z":"a1","el":[]}',
      '{"z":"a1","el":"box"}',
      '{"z":"a1","el":null}',
      '{"z":"a0","el":{}}',
      '{"z":"","el":{}}',
      '{"z":"a1","el":{}',
      '{"z":"a1","el":{}x',
      '{"z":"a1","el":{}}x',
      '{"z":"a1","el":{}} ',
      '{"z":"a1","el":{},"el":{}}',
      '{"z":"a1","el":{"id":"r1"},"x":1}',
      '{"el":{},"z":"a1"}',
      ' {"z":"a1","el":{}}',
    ]
    for (const data of bad) expect(decodeElement(data), data).toBeNull()
  })
})

describe('chat records', () => {
  const message: ChatData<'message'> = { session: 's1', seq: 3, role: 'user', run: 'r1', at: 1700, text: 'What is missing? "café" 😀', selection: ['box', 'arrow'] }
  const rows: { [K in ChatKind]: ChatData<K> } = {
    session: { kind: 'coordinator', parent: null, title: '', at: 1 },
    message,
    run: { session: 's1', parent: null, ordinal: 1, kind: 'turn', title: 'What is missing?', status: 'running', at: 2, started: 3, ended: null, result: '{"model":"x"}', card: 'c1' },
    tool: { run: 'r1', message: null, name: 'mcp__friday__board_read', status: 'completed', input: '{}', output: '{"ok":true}', started: 4, ended: 5 },
    card: { anchor: ['box'], x: 10.5, y: -4, w: null, h: null, scale: null, dismissed: null, at: 6, name: 'Gaps', named: 1 },
    link: { from: { kind: 'message', id: 'm1' }, to: { kind: 'element', id: 'box' }, role: 'selection', anchor: '{"type":"rectangle"}', at: 7 },
  }

  it('round-trip every kind, and the same row always gives the same data', () => {
    for (const kind of Object.keys(rows) as ChatKind[]) {
      const shuffled = Object.fromEntries(Object.entries(rows[kind]).reverse()) as ChatData
      const a = encodeChat(kind, rows[kind]), b = encodeChat(kind, shuffled as never)
      expect(a?.cut, kind).toBe(false)
      expect(a?.data, kind).toBe(b?.data)
      expect(decodeChat(kind, a!.data), kind).toEqual(rows[kind])
      expect(isChatKind(kind)).toBe(true)
    }
    expect(isChatKind('el')).toBe(false)
  })

  it('cut a long field to fit one record, with a marker, and keep JSON fields JSON', () => {
    const text = 'a'.repeat(CHAT_LIMITS.text * 2)
    const m = encodeChat('message', { ...message, text })!
    expect(m.cut).toBe(true)
    expect(m.data.length).toBeLessThanOrEqual(CHAT_LIMITS.record)
    const got = decodeChat('message', m.data)!
    expect(got.text.endsWith(cutMark(text.length))).toBe(true)
    expect(JSON.stringify(got.text).length).toBeLessThanOrEqual(CHAT_LIMITS.text)
    expect(got.text.length).toBeGreaterThan(CHAT_LIMITS.text - 100)

    const output = JSON.stringify({ stdout: '"quoted"\n'.repeat(100_000) })
    const t = encodeChat('tool', { ...rows.tool, input: JSON.stringify({ command: 'x'.repeat(CHAT_LIMITS.input) }), output })!
    expect(t.cut).toBe(true)
    expect(t.data.length).toBeLessThanOrEqual(CHAT_LIMITS.record)
    const tool = decodeChat('tool', t.data)!
    const out = JSON.parse(tool.output!) as string
    expect(typeof out).toBe('string')
    expect(output.startsWith(out.slice(0, 1000))).toBe(true)
    expect(out.endsWith(cutMark(output.length))).toBe(true)
    expect(typeof JSON.parse(tool.input)).toBe('string')
  })

  it('fit the worst escaping: every record, sent alone, fits one push', () => {
    const nasty = '\u0001"\\'.repeat(200_000)
    for (const [kind, row] of [['message', { ...message, text: nasty, selection: Array.from({ length: CHAT_LIMITS.ids }, (_, i) => 'e'.repeat(100) + i) }], ['tool', { ...rows.tool, input: nasty, output: nasty }], ['run', { ...rows.run, result: nasty }], ['link', { ...rows.link, anchor: nasty }]] as const) {
      const e = encodeChat(kind, row as never)!
      expect(e.data.length, kind).toBeLessThanOrEqual(CHAT_LIMITS.record)
      const body = JSON.stringify({ commandId: 'c'.repeat(64), ops: [{ kind, id: 'x'.repeat(128), base: 1, deleted: false, data: e.data }] })
      expect(PushRequest.safeParse(JSON.parse(body)).success, kind).toBe(true)
      expect(Buffer.byteLength(body), kind).toBeLessThanOrEqual(LIMITS.pushBytes)
      expect(decodeChat(kind, e.data), kind).not.toBeNull()
    }
  })

  it('refuse a row that cannot be a record, and read bad data as null', () => {
    expect(encodeChat('message', { ...message, session: 's'.repeat(129) })).toBeNull()
    expect(encodeChat('message', { ...message, role: 'robot' as never })).toBeNull()
    // every field within its own limit, and the record still over 256 KiB: 1,000 anchor ids of 300 characters
    expect(encodeChat('card', { ...rows.card, anchor: Array.from({ length: CHAT_LIMITS.ids }, (_, i) => String(i).padStart(300, 'x')) })).toBeNull()
    expect(encodeChat('run', { ...rows.run, title: 't'.repeat(500) })?.data).toContain('"title":"' + 't'.repeat(CHAT_LIMITS.title) + '"')
    for (const data of ['', 'null', '{}', '[]', '{"session":"s1"}', encodeChat('run', rows.run)!.data]) expect(decodeChat('message', data), data).toBeNull()
  })
})

describe('notebook records', () => {
  const sha256 = 'c0ffee'.repeat(10) + 'abcd'

  it('carry the version sha256 and the title, and read back the same', () => {
    const v = { sha256, title: 'Gradient descent (numpy) 😀' }
    expect(JSON.parse(encodeNotebook(v))).toEqual(v)
    expect(decodeNotebook(encodeNotebook(v))).toEqual(v)
  })

  it('read the fields this build knows from a newer build\'s record', () => {
    expect(decodeNotebook(JSON.stringify({ sha256, title: 'Fit', cells: 3 }))).toEqual({ sha256, title: 'Fit' })
  })

  it('read as null when the data is not a notebook version', () => {
    const bad = [
      '', 'null', '{}', '[]', 'x',
      JSON.stringify({ sha256 }),
      JSON.stringify({ title: 'Fit' }),
      JSON.stringify({ sha256: sha256.toUpperCase(), title: 'Fit' }),
      JSON.stringify({ sha256: sha256.slice(1), title: 'Fit' }),
      JSON.stringify({ sha256, title: '' }),
      JSON.stringify({ sha256, title: 'x'.repeat(201) }),
      JSON.stringify({ sha256, title: 7 }),
    ]
    for (const data of bad) expect(decodeNotebook(data), data).toBeNull()
  })
})
