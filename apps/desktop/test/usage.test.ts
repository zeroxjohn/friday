import { describe, expect, it } from 'vitest'
import { planRows } from '../src/renderer/ui/Usage'

const now = Date.UTC(2026, 10, 30, 12)
const hour = 3_600_000

describe('planRows', () => {
  it('gives Session then Weekly, with what is left and when each resets', () => {
    const rows = planRows({ fiveHour: { usedPercent: 24, resetsAt: now + 2 * hour }, sevenDay: { usedPercent: 65, resetsAt: now + 3 * 24 * hour }, checkedAt: now, error: null }, now)
    expect(rows.map((r) => [r.label, r.meter.text, r.resets])).toEqual([['Session', '76%', 'Resets in 2h'], ['Weekly', '35%', 'Resets in 3d']])
  })
  it('leaves out a window the CLI did not report, and says nothing of a missing reset', () => {
    const rows = planRows({ fiveHour: null, sevenDay: { usedPercent: 96, resetsAt: null }, checkedAt: now, error: null }, now)
    expect(rows.map((r) => [r.id, r.meter.level, r.resets])).toEqual([['weekly', 'empty', null]])
  })
  it('is empty without usage', () => {
    expect(planRows(null, now)).toEqual([])
  })
})
