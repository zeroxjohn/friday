// Release notes for a tag: CHANGELOG.md's section for that version (a beta prints [Unreleased]), then the install
// steps from docs/testers.md.   node scripts/release/changelog-section.mjs v0.15.0 > notes.md
import { readFileSync } from 'node:fs'
import { readChangelog, section } from './changelog.mjs'

const version = (process.argv[2] ?? '').replace(/^v/, '')
const notes = section(readChangelog(), version.includes('-') ? 'Unreleased' : version)
if (!notes) {
  console.error(`CHANGELOG.md has no notes for ${version || '(no version)'}`)
  process.exit(1)
}
const testers = readFileSync(new URL('../../../../docs/testers.md', import.meta.url), 'utf8').replace(/^# .*\n+/, '')
process.stdout.write(`${notes}\n\n## Install\n\n${testers.trim()}\n`)
