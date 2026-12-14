# Install a friday test build

friday runs on Apple silicon Macs only (M1 or later; Apple menu → About This Mac says "Chip: Apple M…"). There is no Intel build.

1. Download `friday-<version>-arm64.dmg` from the [latest release](https://github.com/zeroxjohn/friday-releases/releases/latest).
2. Open the dmg and drag **friday** into **Applications**.
3. Open friday from Applications.

**Versions 0.22.11 and older are not signed by Apple**, so macOS asks you to allow them once:

1. Open friday from Applications. macOS says it "cannot verify" friday. Click **Done** (not Move to Trash).
2. Open **System Settings → Privacy & Security**, scroll to Security, and click **Open Anyway** next to "friday was blocked". Confirm with **Open Anyway** and your password or Touch ID.
3. friday opens. From now on it opens like any other app.

**Or, in Terminal** (instead of those steps): `xattr -dr com.apple.quarantine /Applications/friday.app`, then open friday.

Versions after 0.22.11 are set up to be signed with an Apple Developer ID and notarized, so macOS should only ask you to confirm that you want to open an app from the internet. No signed version has been tested yet. If macOS blocks one, tell us.

**Updates.** friday does not install updates itself. When a newer version is out, it shows "friday X is available" at the bottom of the window. Click **Download**, open the new dmg and replace the app in Applications (quit friday first; your boards stay). friday → Check for Updates… checks now.

**Your first signed version.** Moving from 0.22.11 or older is the same manual install, once. Because the app's signature changes, macOS may then ask:

- for your login password, so friday can use "friday Safe Storage" in your keychain (only if you are signed in to a friday account). Click **Always Allow**. If you deny it, friday opens signed out.
- again for access to folders such as Desktop or Documents.

**Before you start.** friday uses your own [Claude Code](https://claude.com/claude-code) login for AI, and [uv](https://docs.astral.sh/uv/) for notebook cards. Both are optional to try the canvas. Your boards stay on your Mac in `~/Library/Application Support/friday`.
