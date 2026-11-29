import { describe, expect, it } from 'vitest'
import { decodeElement, encodeElement, ZKey } from '../src/records'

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
