import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseChangelog, releaseDate } from '../src/renderer/ui/whatsnew/changelog'

const raw = readFileSync(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8')

describe('parseChangelog', () => {
  const releases = parseChangelog(raw)

  it('lists dated releases newest first and skips [Unreleased]', () => {
    expect(releases[0].version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(releases.some((r) => r.version === 'Unreleased')).toBe(false)
    const dates = releases.map((r) => r.date)
    expect(dates).toEqual([...dates].sort().reverse())
    expect(releases.at(-1)!.version).toBe('0.1.0')
  })

  it('gives the newest release a headline', () => {
    expect(releases[0].headline).toBeTruthy()
  })

  it('reads groups, items and cited pull requests', () => {
    const r = parseChangelog(['## [0.2.0] - 2026-11-23', '### Added', '- Sign in (#76, #77). Your boards work the same.', '- A thing', '  that wraps.', '### Fixed', '- Kept (#90); not an undo step (#102).'].join('\n'))
    expect(r).toEqual([{ version: '0.2.0', date: '2026-11-23', groups: [
      { kind: 'Added', items: [{ text: 'Sign in. Your boards work the same.', refs: [76, 77] }, { text: 'A thing that wraps.', refs: [] }] },
      { kind: 'Fixed', items: [{ text: 'Kept; not an undo step.', refs: [90, 102] }] },
    ] }])
  })

  it('reads a headline under the heading', () => {
    expect(parseChangelog('## [0.2.0] - 2026-11-23\n> Sign-in and sync\n### Added\n- x')[0].headline).toBe('Sign-in and sync')
  })

  it('names a patch range under one heading', () => {
    expect(parseChangelog('## [0.12.1] – [0.12.4] - 2026-11-26\n### Changed\n- x')[0].version).toBe('0.12.1 – 0.12.4')
  })

  it('leaves no pull request marker in an entry text', () => {
    for (const r of releases) for (const g of r.groups) for (const i of g.items) expect(i.text).not.toMatch(/\(#\d+/)
  })
})

describe('releaseDate', () => {
  it('formats an ISO date without a time zone shift', () => {
    expect(releaseDate('2026-11-29')).toBe('Nov 29, 2026')
  })
})
