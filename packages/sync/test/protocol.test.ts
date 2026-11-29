import { describe, expect, it } from 'vitest'
import { LIMITS, PushRequest } from '../src/protocol'

const op = (data = '') => ({ kind: 'el', id: 'r1', base: 0, deleted: false, data })
const parses = (ops: unknown[]) => PushRequest.safeParse({ commandId: 'command-1', ops }).success

describe('PushRequest', () => {
  it('refuses a record over LIMITS.dataLength', () => {
    expect(parses([op('x'.repeat(LIMITS.dataLength))])).toBe(true)
    expect(parses([op('x'.repeat(LIMITS.dataLength + 1))])).toBe(false)
  })

  it('refuses more than LIMITS.pushOps ops, and none', () => {
    expect(parses(Array.from({ length: LIMITS.pushOps }, () => op()))).toBe(true)
    expect(parses(Array.from({ length: LIMITS.pushOps + 1 }, () => op()))).toBe(false)
    expect(parses([])).toBe(false)
  })
})
