# Releasing friday

**Short version.** Each PR adds a line under `## [Unreleased]` in CHANGELOG.md. To ship, on an up-to-date main:

```sh
bun run release            # stable: 0.15.0, then a minor if [Unreleased] has "### Added", else a patch
bun run release --beta     # a beta: 0.16.0-beta.1, -beta.2, ... ([Unreleased] stays as it is)
git push origin main && git push origin v0.15.0
```

The tag starts `.github/workflows/release.yml`. It builds the arm64 app on the station (a self-hosted runner), signs and notarizes it, checks what it ships and how it is signed, and publishes the release on [zeroxjohn/friday-releases](https://github.com/zeroxjohn/friday-releases/releases). Installed friday apps see it within 4 hours.

## Signing and notarization

Not yet tested with a real certificate. Run a signed build by hand (below) before the first signed tag.

| Secret | Value | The build sees it as |
| --- | --- | --- |
| `CSC_LINK` | the Developer ID Application certificate and its private key, a .p12 in base64 | `CSC_LINK` |
| `CSC_KEY_PASSWORD` | the .p12's password | `CSC_KEY_PASSWORD` |
| `APPLE_API_KEY_B64` | the App Store Connect API key, the .p8 file in base64 | `APPLE_API_KEY`, the path of the decoded file |
| `APPLE_API_KEY_ID` | the key's ID | `APPLE_API_KEY_ID` |
| `APPLE_API_ISSUER` | the issuer ID of the team's keys | `APPLE_API_ISSUER` |

electron-builder imports the certificate into a temporary keychain, signs every binary in the app, sends the app to Apple with `notarytool`, staples the ticket, then makes the dmg and zip. The dmg itself is not signed or notarized; the app in it is. The temporary keychain is deleted after the build, and the workflow deletes any that a cancelled job left. electron-builder also adds its own root-certificate keychain (in `~/Library/Caches/electron-builder`) to the user's keychain search list and leaves it there.

It only warns and carries on when a secret is missing, so the job has its own stops:

- Before `bun ci`: each of the five secrets is set.
- `-c.forceCodeSigning=true` in `bun run dist`: no certificate, no build.
- Before the publish step, `scripts/release/check-signature.mjs`: `codesign --verify --deep --strict`, a Developer ID authority, the hardened runtime, one Team ID on the app and on node-pty, `xcrun stapler validate` and `spctl --assess --type execute`.

A signed build by hand, in `apps/desktop`:

```sh
export APP_BUILDER_TMP_DIR="$(mktemp -d)"
export CSC_LINK=/path/to/developer-id.p12
read -rs CSC_KEY_PASSWORD && export CSC_KEY_PASSWORD
export APPLE_API_KEY=/path/to/AuthKey.p8 APPLE_API_KEY_ID=<key id> APPLE_API_ISSUER=<issuer id>
bun run dist --arm64
node scripts/release/check-app.mjs release
node scripts/release/check-signature.mjs release
node scripts/release/verify-app.mjs release/friday-<version>-arm64.dmg
```

The entitlements (`build/entitlements.mac.plist`) allow JIT and nothing else. Library validation stays on: node-pty loads because it is signed with the app's Team ID. `check-signature.mjs` checks the signatures, not that the app runs, so after the signed build also open the sign-in terminal and run a notebook cell.

## Reference

```mermaid
flowchart LR
  R["bun run release<br/>bump, CHANGELOG, commit, tag"] --> T["push tag v*"]
  T --> A["station runner: arm64<br/>secrets, check, dist (sign, notarize),<br/>check-app, check-signature"]
  A --> P["notes from CHANGELOG<br/>gh release create"]
  P --> G["zeroxjohn/friday-releases<br/>release vX (beta: prerelease)"]
  G --> U["installed friday<br/>'friday X is available'"]
```

- **Version.** `apps/desktop/package.json` holds it; only `bun run release` changes it. The workflow stops when the tag is not `v` + that version (`scripts/release/check-tag.mjs`).
- **Channels.** A tag like `v0.16.0-beta.1` is a prerelease. A stable build reads `releases/latest/download/latest-mac.yml` (GitHub's latest skips prereleases). A beta build reads the newest release, beta or stable (`src/main/update.ts`).
- **What ships.** `bun run --cwd apps/desktop dist --arm64` builds without source maps (`build.mjs --release`) and packs `dist/`, `package.json` and the production node_modules into app.asar, without the Agent SDK's native Claude binary (friday uses the person's own `claude`). `scripts/release/check-app.mjs` lists app.asar and fails on `*.map`, our `src/` or tests, `.env` files or the SDK binary.
- **Runtime dependencies.** `dependencies` in apps/desktop/package.json are only what the built app loads from node_modules at run time: the Agent SDK, the MCP SDK, node-pty and zod (the SDK's peer). Everything else is bundled into dist/ and is a devDependency (test/release.test.ts checks it). `node scripts/release/verify-app.mjs release/friday-<version>-arm64.dmg` opens a built dmg and proves the packaged app loads them.
- **Signing.** A release is signed with a Developer ID Application certificate, uses the hardened runtime and is notarized (below). `bun run pack` needs no certificate: it signs ad hoc.
- **Updates.** friday does not install updates itself. It has no updater code: the notice's Download opens the new dmg in the browser, and the person replaces the app (`src/main/update.ts`).
- **Runner.** The release job runs on a self-hosted runner on the station (label `station`, installed in `~/actions-runner` as a launchd LaunchAgent, so it runs while its user is logged in; work dir `~/actions-runner/_work`). GitHub's macOS runners bill 10x. The release workflow starts only on a `v*` tag. There is no Intel (x64) build for now: `merge-mac-feed.ts` and `mergeMacFeeds` stay for when a second arch comes back.
- **Secrets.** On zeroxjohn/friday: `RELEASES_TOKEN`, a fine-grained token for zeroxjohn/friday-releases only, with Contents read and write; and the five signing secrets below.
- **Data.** The installed app uses `~/Library/Application Support/friday`; dev runs use `friday-dev`. Never change `appId` or `productName`.
- **History.** `scripts/release/retro-tags.sh` makes the 35 tags v0.1.0 to v0.14.3 at the old merges (dry by default; `--apply` tags locally and never pushes). Everything from #40 onwards is in v0.15.0.
