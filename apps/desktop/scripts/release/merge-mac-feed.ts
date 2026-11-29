// The release workflow builds arm64 and x64 on separate runners, and each writes its own latest-mac.yml (and
// beta-mac.yml, alpha-mac.yml) listing only its own files. This writes one copy of each, listing both arches.
//   node scripts/release/merge-mac-feed.ts <out dir> <arm64 dir> <x64 dir>
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mergeMacFeeds, parseMacFeed, stringifyMacFeed } from '../../src/shared/macFeed.ts'

const [out, a, b] = process.argv.slice(2)
if (!out || !a || !b) throw new Error('usage: merge-mac-feed.ts <out dir> <arm64 dir> <x64 dir>')
const names = readdirSync(a).filter((n) => n.endsWith('-mac.yml'))
if (!names.includes('latest-mac.yml') && !names.includes('beta-mac.yml')) throw new Error(`no update files in ${a}`)
for (const name of names) {
  const merged = mergeMacFeeds(parseMacFeed(readFileSync(join(a, name), 'utf8')), parseMacFeed(readFileSync(join(b, name), 'utf8')))
  writeFileSync(join(out, name), stringifyMacFeed(merged))
  console.log(`${name}: ${merged.files.length} files`)
}
