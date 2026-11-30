import { describe, expect, it } from 'vitest'
import { compareVersions, dmgFor, feedValue, isPrerelease, mergeMacFeeds, parseMacFeed, stringifyMacFeed } from '../src/shared/macFeed'
import { bump, bumpFor, hasHeadline, release, section } from '../scripts/release/changelog.mjs'

const feed = (arch: string, version = '0.15.0') => `version: ${version}
files:
  - url: friday-${version}-${arch}.zip
    sha512: zip${arch}==
    size: 147870879
  - url: friday-${version}-${arch}.dmg
    sha512: dmg${arch}==
    size: 152258832
path: friday-${version}-${arch}.zip
sha512: zip${arch}==
releaseDate: '2026-11-29T04:12:01.736Z'
`

describe('release headline', () => {
  it('wants a one-line "> Headline" in the notes', () => {
    expect(hasHeadline('> Sign-in and sync\n### Added\n- x')).toBe(true)
    expect(hasHeadline('### Added\n- x')).toBe(false)
  })
})

describe('mac update feed', () => {
  it('reads the version and the dmg for an arch', () => {
    const f = parseMacFeed(feed('arm64'))
    expect(feedValue(f.top, 'version')).toBe('0.15.0')
    expect(feedValue(f.top, 'releaseDate')).toBe('2026-11-29T04:12:01.736Z')
    expect(dmgFor(f, 'arm64')).toBe('friday-0.15.0-arm64.dmg')
    expect(dmgFor(f, 'x64')).toBeNull()
  })

  it('writes back what it read', () => {
    expect(stringifyMacFeed(parseMacFeed(feed('arm64')))).toBe(feed('arm64'))
  })

  it('merges the arm64 and x64 feeds into one listing both', () => {
    const m = parseMacFeed(stringifyMacFeed(mergeMacFeeds(parseMacFeed(feed('arm64')), parseMacFeed(feed('x64')))))
    expect(m.files.map((f) => feedValue(f, 'url'))).toEqual(['friday-0.15.0-arm64.zip', 'friday-0.15.0-arm64.dmg', 'friday-0.15.0-x64.zip', 'friday-0.15.0-x64.dmg'])
    expect(dmgFor(m, 'x64')).toBe('friday-0.15.0-x64.dmg')
    expect(feedValue(m.top, 'path')).toBe('friday-0.15.0-arm64.zip')
    expect(() => mergeMacFeeds(parseMacFeed(feed('arm64')), parseMacFeed(feed('x64', '0.15.1')))).toThrow()
  })

  it('orders versions as SemVer does', () => {
    const sorted = ['0.15.0', '0.16.0-beta.1', '0.14.3', '0.16.0', '0.16.0-beta.10', '0.16.0-beta.2', '1.0.0', '0.16.0-alpha.1']
      .sort(compareVersions)
    expect(sorted).toEqual(['0.14.3', '0.15.0', '0.16.0-alpha.1', '0.16.0-beta.1', '0.16.0-beta.2', '0.16.0-beta.10', '0.16.0', '1.0.0'])
    expect(compareVersions('v0.15.0', '0.15.0')).toBe(0)
    expect(isPrerelease('0.16.0-beta.1')).toBe(true)
    expect(isPrerelease('0.16.0')).toBe(false)
  })
})

describe('changelog and bun run release', () => {
  const text = '# Changelog\n\n## [Unreleased]\n### Added\n- Downloads (#74).\n\n## [0.14.3] - 2026-11-27\n### Fixed\n- Wheel (#39).\n'

  it('reads a section and picks the bump', () => {
    expect(section(text, 'Unreleased')).toBe('### Added\n- Downloads (#74).')
    expect(section(text, '0.14.3')).toBe('### Fixed\n- Wheel (#39).')
    expect(section(text, '0.9.9')).toBeNull()
    expect(bumpFor('### Added\n- x')).toBe('minor')
    expect(bumpFor('### Fixed\n- x\n### Changed\n- Added y')).toBe('patch')
    expect([bump('0.14.3', 'minor'), bump('0.14.3', 'patch'), bump('0.14.3', 'major'), bump('0.16.0-beta.2', 'patch')]).toEqual(['0.15.0', '0.14.4', '1.0.0', '0.16.1'])
  })

  it('turns [Unreleased] into a dated release under a new empty [Unreleased]', () => {
    const out = release(text, '0.15.0', '2026-11-29')
    expect(section(out, 'Unreleased')).toBe('')
    expect(section(out, '0.15.0')).toBe('### Added\n- Downloads (#74).')
    expect(out).toContain('## [0.15.0] - 2026-11-29\n')
  })
})


describe('what ships in app.asar', () => {
  it('has as dependencies only the packages the built app loads from node_modules', async () => {
    const { readFileSync } = await import('node:fs')
    const build = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8')
    const externals = [...build.matchAll(/external: \[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]))
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    // zod: a peer of the Agent SDK, which loads from node_modules; everything else is bundled into dist/
    const runtime = new Set([...externals.filter((e) => e !== 'electron'), 'zod'])
    expect(Object.keys(pkg.dependencies).sort()).toEqual([...runtime].sort())
  })
})

