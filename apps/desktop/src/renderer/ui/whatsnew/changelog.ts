export interface ChangeItem {
  text: string
  /** Pull request numbers the entry cited: "(#76, #77)". */
  refs: number[]
}

export interface ChangeGroup {
  /** The Keep a Changelog heading: Added, Changed, Fixed or Removed. */
  kind: string
  items: ChangeItem[]
}

export interface Release {
  /** "0.16.0", or "0.12.1 – 0.12.4" for a patch range under one heading. */
  version: string
  /** ISO date: "2026-11-29". */
  date: string
  /** A "> headline" line under the heading: what the release is about, in a few words. */
  headline?: string
  groups: ChangeGroup[]
}

const HEADING = /^## (.+?) - (\d{4}-\d{2}-\d{2})\s*$/
const REFS = /\s*\((#\d+(?:,\s*#\d+)*)\)/g

/**
 * CHANGELOG.md as releases, newest first. [Unreleased] has no date, so it never matches. The file is Keep a Changelog:
 * "## [version] - date", "### Kind" and "- item" lines; an indented line continues the item above it.
 */
export function parseChangelog(raw: string): Release[] {
  const releases: Release[] = []
  let release: Release | null = null
  let group: ChangeGroup | null = null
  for (const line of raw.split('\n')) {
    const head = HEADING.exec(line)
    if (head) {
      const versions = [...head[1].matchAll(/\[([^\]]+)\]/g)].map((m) => m[1])
      release = { version: versions.length > 1 ? versions[0] + ' – ' + versions[versions.length - 1] : versions[0], date: head[2], groups: [] }
      group = null
      releases.push(release)
    } else if (line.startsWith('## ')) {
      release = null
    } else if (!release) {
      continue
    } else if (line.startsWith('### ')) {
      group = { kind: line.slice(4).trim(), items: [] }
      release.groups.push(group)
    } else if (!group && line.startsWith('> ')) {
      release.headline = line.slice(2).trim()
    } else if (group && line.startsWith('- ')) {
      group.items.push({ text: line.slice(2).trim(), refs: [] })
    } else if (group && /^\s+\S/.test(line) && group.items.length) {
      group.items[group.items.length - 1].text += ' ' + line.trim()
    }
  }
  for (const r of releases) for (const g of r.groups) for (const item of g.items) {
    item.text = item.text.replace(REFS, (_, list: string) => { for (const n of list.matchAll(/\d+/g)) item.refs.push(Number(n[0])); return '' })
  }
  return releases
}

/** "Nov 29, 2026" from "2026-11-29", the same in every time zone. */
export function releaseDate(iso: string): string {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}
