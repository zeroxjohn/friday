# Install a friday test build

friday is not signed by Apple yet, so macOS asks you to allow it once. It takes about a minute.

1. Download the dmg for your Mac from the [latest release](https://github.com/zeroxjohn/friday-releases/releases/latest):
   - `friday-<version>-arm64.dmg` for Apple silicon (M1 or later; Apple menu → About This Mac says "Chip: Apple M…").
   - `friday-<version>-x64.dmg` for an Intel Mac.
2. Open the dmg and drag **friday** into **Applications**.
3. Open friday from Applications. macOS says it "cannot verify" friday. Click **Done** (not Move to Trash).
4. Open **System Settings → Privacy & Security**, scroll to Security, and click **Open Anyway** next to "friday was blocked". Confirm with **Open Anyway** and your password or Touch ID.
5. friday opens. From now on it opens like any other app.

**Or, in Terminal** (instead of steps 3–4): `xattr -dr com.apple.quarantine /Applications/friday.app`, then open friday.

**Updates.** When a newer version is out, friday shows "friday X is available" at the bottom of the window. Click **Download**, then repeat steps 2–5 with the new dmg (replace the old app; your boards stay). friday → Check for Updates… checks now.

**Before you start.** friday uses your own [Claude Code](https://claude.com/claude-code) login for AI, and [uv](https://docs.astral.sh/uv/) for notebook cards. Both are optional to try the canvas. Your boards stay on your Mac in `~/Library/Application Support/friday`.
