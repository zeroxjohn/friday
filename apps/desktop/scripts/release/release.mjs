// bun run release [patch|minor|major] [--beta]: turn CHANGELOG.md's [Unreleased] into a release commit and tag.
//   - The version: package.json's own version when it has no tag yet (the first build, v0.15.0); otherwise a bump,
//     minor when [Unreleased] has "### Added", else patch (or the bump you name).
//   - --beta makes a prerelease (0.16.0-beta.1, then -beta.2, ...) for the beta channel and leaves [Unreleased] as is.
//   - It commits "Release vX" and makes the annotated tag vX. It never pushes: the last lines say what to push.
// docs/releasing.md
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { bump, bumpFor, CHANGELOG, readChangelog, release, section } from './changelog.mjs'

const args = process.argv.slice(2)
const beta = args.includes('--beta')
const kind = args.find((a) => ['patch', 'minor', 'major'].includes(a))
const unknown = args.filter((a) => a !== '--beta' && a !== kind)
if (unknown.length) fail(`unknown argument ${unknown.join(' ')}: bun run release [patch|minor|major] [--beta]`)

// /usr/bin/git, not whatever git is first on PATH: a wrapper there (an agent's co-author guard) can add trailers to the
// release commit
const git = (...a) => execFileSync('/usr/bin/git', a, { encoding: 'utf8' }).trim()
const fail = (msg) => { console.error(`bun run release: ${msg}`); process.exit(1) }
const PKG = new URL('../../package.json', import.meta.url)

if (git('status', '--porcelain')) fail('commit or stash your changes first')
const branch = git('branch', '--show-current')
if (branch !== 'main') console.warn(`note: releasing from ${branch}, not main`)
git('fetch', '-q', 'origin', '--tags')
const tagged = (v) => git('tag', '--list', `v${v}`) !== ''

const pkgText = readFileSync(PKG, 'utf8')
const current = JSON.parse(pkgText).version
const text = readChangelog()
const notes = section(text, 'Unreleased')
if (!notes) fail('CHANGELOG.md has nothing under ## [Unreleased]')

let version
if (beta) {
  const base = current.includes('-') ? current.split('-')[0] : bump(current, kind ?? bumpFor(notes))
  let n = 1
  while (tagged(`${base}-beta.${n}`)) n++
  version = `${base}-beta.${n}`
} else if (!tagged(current) && !current.includes('-') && !kind) version = current
else version = bump(current, kind ?? bumpFor(notes))
if (tagged(version)) fail(`v${version} is already tagged`)

writeFileSync(PKG, pkgText.replace(/"version": "[^"]*"/, `"version": "${version}"`))
if (!beta) {
  const d = new Date()
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  writeFileSync(CHANGELOG, release(text, version, date))
}
execFileSync('bun', ['install', '--lockfile-only', '--ignore-scripts'], { cwd: new URL('../../../..', import.meta.url), stdio: 'ignore' })
git('add', '--', PKG.pathname, CHANGELOG.pathname, new URL('../../../../bun.lock', import.meta.url).pathname)
if (git('diff', '--cached', '--name-only')) git('commit', '-q', '-m', `Release v${version}`)
git('tag', '-a', `v${version}`, '-m', `friday ${version}`)
console.log(`v${version}: committed and tagged on ${branch}.`)
console.log(`Push the commit, then the tag (the tag starts the release workflow):\n  git push origin ${branch}\n  git push origin v${version}`)
