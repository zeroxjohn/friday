// The release workflow's first step: the pushed tag must be v + apps/desktop/package.json's version, so an old or
// mistyped tag builds nothing.   node scripts/release/check-tag.mjs v0.15.0
import { readFileSync } from 'node:fs'

const tag = process.argv[2] ?? ''
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
if (tag !== `v${version}`) {
  console.error(`tag ${tag || '(none)'} does not match apps/desktop/package.json version ${version}: nothing to build`)
  process.exit(1)
}
console.log(`tag ${tag} matches the app version`)
