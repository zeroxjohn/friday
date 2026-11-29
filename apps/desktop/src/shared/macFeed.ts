// electron-builder's update files (latest-mac.yml, beta-mac.yml). friday reads them for the "new version" notice,
// and the release workflow merges the arm64 and x64 copies into one (scripts/release/merge-mac-feed.ts).
// Erasable TypeScript only and no imports: node runs this file directly in the release workflow.

export interface MacFeed {
  /** Top-level keys in file order, each value as written (quotes kept): version, path, sha512, releaseDate, ... */
  top: [string, string][]
  /** One entry per file (url, sha512, size, ...), values as written. */
  files: [string, string][][]
}

const unquote = (v: string) => (/^'.*'$|^".*"$/.test(v) ? v.slice(1, -1) : v)

export function parseMacFeed(text: string): MacFeed {
  const feed: MacFeed = { top: [], files: [] }
  let inFiles = false
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const item = line.match(/^\s+-\s+([\w.]+):\s*(.*)$/)
    const field = line.match(/^\s+([\w.]+):\s*(.*)$/)
    const top = line.match(/^([\w.]+):\s*(.*)$/)
    if (top) {
      inFiles = top[1] === 'files' && top[2] === ''
      if (!inFiles) feed.top.push([top[1], top[2]])
    } else if (inFiles && item) feed.files.push([[item[1], item[2]]])
    else if (inFiles && field && feed.files.length) feed.files[feed.files.length - 1].push([field[1], field[2]])
  }
  return feed
}

export function stringifyMacFeed(feed: MacFeed): string {
  const out: string[] = []
  const [version, ...rest] = feed.top
  if (version) out.push(`${version[0]}: ${version[1]}`)
  out.push('files:')
  for (const f of feed.files) f.forEach(([k, v], i) => out.push(`${i ? '    ' : '  - '}${k}: ${v}`))
  for (const [k, v] of rest) out.push(`${k}: ${v}`)
  return out.join('\n') + '\n'
}

export const feedValue = (pairs: [string, string][], key: string) => {
  const v = pairs.find(([k]) => k === key)?.[1]
  return v === undefined ? undefined : unquote(v)
}

/** Both arches' files in one feed. The top-level path and sha512 stay the first feed's (electron-updater reads files). */
export function mergeMacFeeds(a: MacFeed, b: MacFeed): MacFeed {
  if (feedValue(a.top, 'version') !== feedValue(b.top, 'version')) throw new Error('the feeds have different versions')
  const seen = new Set(a.files.map((f) => feedValue(f, 'url')))
  return { top: a.top, files: [...a.files, ...b.files.filter((f) => !seen.has(feedValue(f, 'url')))] }
}

/** The dmg for this Mac: friday-<version>-<arch>.dmg (electron-builder.yml's artifactName). */
export function dmgFor(feed: MacFeed, arch: string): string | null {
  const urls = feed.files.map((f) => feedValue(f, 'url') ?? '')
  return urls.find((u) => u.endsWith(`-${arch}.dmg`)) ?? null
}

/** SemVer order: 1 when a is newer, -1 when b is newer, 0 when equal. A prerelease comes before its release. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [main, pre] = v.replace(/^v/, '').split('+')[0].split(/-(.*)/s)
    return { nums: main.split('.').map(Number), pre: pre ? pre.split('.') : [] }
  }
  const x = split(a)
  const y = split(b)
  for (let i = 0; i < 3; i++) if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) > (y.nums[i] ?? 0) ? 1 : -1
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    if (p === q) continue
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) return Number(p) > Number(q) ? 1 : -1
    if (pn !== qn) return pn ? -1 : 1
    return p > q ? 1 : -1
  }
  return 0
}

export const isPrerelease = (v: string) => /-/.test(v.split('+')[0])
