// CHANGELOG.md (repo root, Keep a Changelog): read a version's section, and turn [Unreleased] into a release.
import { readFileSync } from 'node:fs'

export const CHANGELOG = new URL('../../../../CHANGELOG.md', import.meta.url)
export const readChangelog = () => readFileSync(CHANGELOG, 'utf8')

/** The body of "## [name]" up to the next "## [" heading, trimmed; null when there is no such heading. */
export function section(text, name) {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l.startsWith(`## [${name}]`))
  if (start < 0) return null
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## ['))
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim()
}

/** [Unreleased]'s lines become "## [version] - date", under a new empty [Unreleased]. */
export const release = (text, version, date) => text.replace('## [Unreleased]\n', `## [Unreleased]\n\n## [${version}] - ${date}\n`)

/** A release has a one-line "> Headline" under its heading: what it is about, in a few words (the sidebar's What's new popover shows it). */
export const hasHeadline = (notes) => /^> \S/m.test(notes)

/** Added makes a minor (a new capability, 0.x); only Changed, Fixed or Removed makes a patch. */
export const bumpFor = (notes) => (/^### Added\b/m.test(notes) ? 'minor' : 'patch')

export function bump(version, kind) {
  const [major, minor, patch] = version.split('-')[0].split('.').map(Number)
  if (kind === 'major') return `${major + 1}.0.0`
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}
