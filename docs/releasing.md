# Releasing friday

**Short version.** Each PR adds a line under `## [Unreleased]` in CHANGELOG.md. Before a stable release, put a one-line `> Headline` right under `## [Unreleased]` (what the release is about, in a few words; the What's new popover shows it, and `bun run release` refuses without it). To ship, on an up-to-date main:

```sh
bun run release            # stable: 0.15.0, then a minor if [Unreleased] has "### Added", else a patch
bun run release --beta     # a beta: 0.16.0-beta.1, -beta.2, ... ([Unreleased] stays as it is)
git push origin main && git push origin v0.15.0
```

The tag starts `.github/workflows/release.yml`. It builds the arm64 app on the station (a self-hosted runner on John's Mac), checks what it ships, and publishes the release on [zeroxjohn/friday-releases](https://github.com/zeroxjohn/friday-releases/releases). Installed friday apps see it within 4 hours.

## Reference

```mermaid
flowchart LR
  R["bun run release<br/>bump, CHANGELOG, commit, tag"] --> T["push tag v*"]
  T --> A["station runner: arm64<br/>check, dist, check-app"]
  A --> P["notes from CHANGELOG<br/>gh release create"]
  P --> G["zeroxjohn/friday-releases<br/>release vX (beta: prerelease)"]
  G --> U["installed friday<br/>'friday X is available'"]
```

- **Version.** `apps/desktop/package.json` holds it; only `bun run release` changes it. The workflow stops when the tag is not `v` + that version (`scripts/release/check-tag.mjs`).
- **Channels.** A tag like `v0.16.0-beta.1` is a prerelease. A stable build reads `releases/latest/download/latest-mac.yml` (GitHub's latest skips prereleases). A beta build reads the newest release, beta or stable (`src/main/update.ts`).
- **What ships.** `bun run --cwd apps/desktop dist --arm64` builds without source maps (`build.mjs --release`) and packs `dist/`, `package.json` and the production node_modules into app.asar, without the Agent SDK's native Claude binary (friday uses the person's own `claude`). `scripts/release/check-app.mjs` lists app.asar and fails on `*.map`, our `src/` or tests, `.env` files or the SDK binary.
- **Runtime dependencies.** `dependencies` in apps/desktop/package.json are only what the built app loads from node_modules at run time: the Agent SDK, the MCP SDK, node-pty and zod (the SDK's peer). Everything else is bundled into dist/ and is a devDependency (test/release.test.ts checks it). `node scripts/release/verify-app.mjs release/friday-<version>-arm64.dmg` opens a built dmg and proves the packaged app loads them.
- **Signing.** None yet: `identity: "-"` signs ad hoc, there is no notarization, and testers use Open Anyway (docs/testers.md). With an Apple Developer ID: set the identity, turn `hardenedRuntime` and `notarize` back on, add the certificate and API key secrets, and electron-updater can install updates itself.
- **Runner.** The release job runs on a self-hosted runner on the station (label `station`, installed in `~/actions-runner` as a launchd LaunchAgent, so it runs while John is logged in; work dir `~/actions-runner/_work`). GitHub's macOS runners bill 10x. The repo is private, so only our workflows run on it. There is no Intel (x64) build for now: `merge-mac-feed.ts` and `mergeMacFeeds` stay for when a second arch comes back.
- **Secrets.** `RELEASES_TOKEN` on zeroxjohn/friday: a fine-grained token for zeroxjohn/friday-releases only, with Contents read and write.
- **Data.** The installed app uses `~/Library/Application Support/friday`; dev runs use `friday-dev`. Never change `appId` or `productName`.
- **History.** `scripts/release/retro-tags.sh` makes the 35 tags v0.1.0 to v0.14.3 at the old merges (dry by default; `--apply` tags locally and never pushes). Everything from #40 onwards is in v0.15.0.
