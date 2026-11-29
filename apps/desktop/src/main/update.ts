import { app, net } from 'electron'
import { compareVersions, dmgFor, feedValue, isPrerelease, parseMacFeed } from '../shared/macFeed'

// The "friday X is available" notice. friday is not signed yet, so it cannot install updates itself (Squirrel.Mac
// needs a Developer ID): it reads the public release feed, and Download opens the dmg for this Mac in the browser.
// docs/releasing.md has the release side.
const REPO = 'zeroxjohn/friday-releases'
const EVERY = 4 * 60 * 60_000

export type UpdateState =
  | { status: 'available'; version: string; url: string }
  | { status: 'current'; version: string }
  | { status: 'error'; message: string }

// A stable build reads the latest stable release's latest-mac.yml. A beta build reads the newest release, beta or
// stable (a beta release has beta-mac.yml, a stable one latest-mac.yml), so a beta tester also gets the next stable.
async function feedUrl(): Promise<string> {
  if (process.env.FRIDAY_UPDATE_FEED) return process.env.FRIDAY_UPDATE_FEED
  if (!isPrerelease(app.getVersion())) return `https://github.com/${REPO}/releases/latest/download/latest-mac.yml`
  const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases?per_page=1`, { headers: { accept: 'application/vnd.github+json' } })
  if (!res.ok) throw new Error(`releases: HTTP ${res.status}`)
  const [newest] = (await res.json()) as { assets: { name: string; browser_download_url: string }[] }[]
  const asset = newest?.assets.find((a) => a.name === 'beta-mac.yml') ?? newest?.assets.find((a) => a.name === 'latest-mac.yml')
  if (!asset) throw new Error('no update file in the newest release')
  return asset.browser_download_url
}

export async function checkForUpdate(): Promise<UpdateState> {
  try {
    const res = await net.fetch(await feedUrl(), { cache: 'no-store' })
    if (!res.ok) throw new Error(`feed: HTTP ${res.status}`)
    const feed = parseMacFeed(await res.text())
    const version = feedValue(feed.top, 'version')
    if (!version) throw new Error('feed: no version')
    const current = app.getVersion()
    if (compareVersions(version, current) <= 0) return { status: 'current', version: current }
    // an x64 friday under Rosetta on Apple silicon gets the arm64 build
    const arch = app.runningUnderARM64Translation ? 'arm64' : process.arch
    const dmg = dmgFor(feed, arch) ?? `friday-${version}-${arch}.dmg`
    return { status: 'available', version, url: `https://github.com/${REPO}/releases/download/v${version}/${dmg}` }
  } catch (err) {
    return { status: 'error', message: err instanceof Error ? err.message : String(err) }
  }
}

/** Checks a few seconds after launch and every 4 hours, in packaged builds (or with FRIDAY_UPDATE_FEED). */
export function startUpdateChecks(onResult: (state: UpdateState) => void) {
  if (!app.isPackaged && !process.env.FRIDAY_UPDATE_FEED) return
  const run = () => void checkForUpdate().then(onResult)
  setTimeout(run, process.env.FRIDAY_UPDATE_FEED ? 0 : 5_000).unref()
  setInterval(run, EVERY).unref()
}
