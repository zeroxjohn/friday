# Changelog

All notable changes to friday are in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and friday uses [Semantic Versioning](https://semver.org/) (0.x: a minor adds a capability, a patch fixes or polishes).

## [Unreleased]
### Changed
- Release builds are now set up to be signed with an Apple Developer ID and notarized. Coming from 0.22.11 or older, install the new dmg by hand once; if you are signed in, macOS may ask to let friday use its keychain item.

## [0.22.11] - 2026-12-09
### Fixed
- Answer cards keep their glass while you zoom and pan. Their blur no longer switches off to a near-solid tint and back.

### Changed
- "more" and "less" on an answer card's question now slide it open and closed instead of jumping, and the button gives a little when you press it. With reduced motion on, the change is instant.

## [0.22.10] - 2026-12-09
### Changed
- Answer cards look calmer: each question sits in a soft rounded pill instead of a band across the card, the close button has its own spot beside it, and a thin line separates each follow-up from the answer before it.

## [0.22.9] - 2026-12-09
### Changed
- Answer cards are easier to scan: each question sits in its own band at the top, cut at two lines with "more" to read the rest, the answer is under it, and Details and Reply are at the bottom. Text on glass is crisper, and the app now uses the system font (SF Pro and SF Mono) on macOS.

## [0.22.8] - 2026-12-09
### Changed
- The minimap (bottom right) and its collapsed map button now use the same glass as the other board chrome: the open map is panel glass and the button is control glass. Both fall back to solid chrome under Reduce transparency and Increase contrast.
- Opening and closing the boards sidebar (the button, ⌘B, or the menu) now slides it with a smooth GPU transition, and the pills, style panel and title that make room for it slide with it, instead of a per-frame width animation that stuttered. Peeking at the left edge uses the same slide, and with reduced motion on it only fades.
### Removed
- The Claude "Session left" and "Weekly left" meters (and the context meter) are gone from the Agents sidebar. The Usage popover in the left sidebar and Settings → Usage still show the plan limits.

## [0.22.7] - 2026-12-09
### Fixed
- Antigravity can use `board_apply_patch` and `board_graph` again. Their schemas had a tuple (`points`, and the graph ranges, lines and vectors), which Antigravity's schema converter drops, so it refused both tools as "not enabled for server friday-board". The board tools now send a two-number array instead, and a test fails if any tool schema has a tuple.

## [0.22.6] - 2026-12-09
### Added
- Antigravity plan limits: the Usage popover and Settings → Usage show the 5-hour and weekly windows of each model pool (Gemini, and Claude and GPT) next to Claude Code, read with `agy usage --json` (Antigravity 1.5.22 or newer). friday asks the CLI and never reads its keychain item or token file, so it also works on macOS, where the CLI keeps its sign-in in the keychain.

## [0.22.5] - 2026-12-08
### Added
- Developer tooling: a local, informational `messy` perf stage (`node scripts/budgets.mjs build messy`) that measures zoom and pan on a crowded board in light and dark mode.

### Changed
- Panning and zooming use less GPU: answer cards swap their backdrop blur for a near-solid tint while the board moves, the glass rim is a 9-slice that is no longer redrawn on every resize, and the board's own updates no longer re-measure the glass surfaces.
- friday loads less JavaScript at launch: the agent panel loads when it first opens, and What's new reads the changelog from the app when you open it.
- Zooming and panning a board with answer cards does less work on each frame: the page lays out once, not once per card (with 6 cards, a zoom frame went from about 4 ms of main-thread time to about 2 ms).
- Pointing and dragging on a board with many labelled shapes does far less work. Hit tests no longer measure every label's text on each pointer move, a label's line widths are measured once, a drag moves labels with their shapes without laying them out again, and the hover cursor is worked out at most once a frame.

### Fixed
- With reduced motion on, an answer card that has to move out of the way of a new shape no longer overflows the stack and takes the cards off the screen.
- A board with 9 or more file cards on page 2 or later no longer reloads and redraws them forever.
- Faster zoom and pan on boards with embeds: off-screen web pages are not re-rastered, a graph, matrix or notebook under its live view is not redrawn on every frame, a long notebook stream is read once, and after a zoom the views on screen are re-rendered a few per frame (the others when they come into view).

## [0.22.4] - 2026-12-06
### Changed
- Answer cards no longer render completed tool-call step lists once a turn finishes (and omit the Details toggle when only tool steps existed), while keeping the single live activity line while working.

## [0.22.3] - 2026-12-06
### Changed
- Glass chrome switches to the thinner Gossamer Sheer style (0.65px specular rim, 6px control blur with subtle refraction bend, 12px panel blur) and extends Panel glass to all Answer Cards (`.acard`) with full reduced-transparency and reduced-motion fallbacks.
- Answer cards now drag from anywhere on the card (except interactive controls and resize handles) when unfocused; clicking a card focuses it for text selection and copying, and clicking outside returns it to drag-anywhere mode.
### Fixed
- Whole-board answer cards no longer jump or teleport while panning the board when an agent-drawn shape or anchored card crosses the left edge.

## [0.22.2] - 2026-12-06
### Fixed
- Sidebar menus, Usage popover, and project Changes popover now portal to `document.body` so the floating glass sidebar's `backdrop-filter` and `overflow: hidden` no longer offset or clip them.
- Whole-board answer cards pinned to the bottom-left and the ⌘E ask popover now stay clear of the open floating boards sidebar and shift with it when it opens, collapses, or resizes.

## [0.22.1] - 2026-12-06
### Changed
- The boards sidebar now floats over the full-width canvas when open and uses Panel Liquid Glass (16px frost and 1.22px rim, no bend), shifting left-anchored overlays clear of it.

## [0.22.0] - 2026-12-06
### Added
- Liquid Glass chrome on the top toolbar, zoom and history pills (control glass with Chromium SVG refraction bend and 1.22px rim), Style panel, and Agents card (panel glass with frost and rim, no bend), loaded lazily after first paint with reduced-transparency, increased-contrast, and reduced-motion fallbacks.
- Antigravity BYO-CLI provider (`agy acp`): connect, check sign-in status, sign in (`agy acp --login`), sign out, set a custom CLI path, and choose Antigravity models (such as Gemini 4 Neon with `thought_level` mapping) per role in Settings → General.
### Changed
- The dev-only pages (the break-ui data toggles and the startup perf run, about 2.8 kB brotli) are no longer in the shipped build. `bun run break-ui` and `bun run perf` build them in with `scripts/build.mjs --dev-tools`.
- Claude skills under `.claude/skills/` are no longer tracked in the repo; they stay local and gitignored.
### Fixed
- Images in dark mode keep their own colours. The board is inverted by a filter, and a pre-inverted copy of a photo came out pale (pure red at 188,87,87, pure blue at 56,56,96, mid grey 20 levels lighter). An image now sits on a canvas with no filter; shapes drawn over it stay over it. Snapshot links (the viewer) follow. A board with images has a second square in its sidebar thumbnail for dark mode, so the sidebar shows the images in their colours there too (boards saved before this keep their old thumbnail until they change).
- bun install no longer rewrites bun.lock: `bun run release` refreshes the lockfile with the version bump, and CI fails when bun.lock is out of date.

## [0.21.5] - 2026-12-03
### Fixed
- Spelling: the ask box, thread replies, board text and notebook markdown underline misspelled words with the macOS dictionary. Right-click one for suggestions, Learn Spelling, Look Up, Substitutions and Speech. Code cells, URLs, emails and search fields stay unchecked.

## [0.21.4] - 2026-12-02
### Fixed
- Embed page is offered only for text that reads as a web address as a whole (an http(s) URL, a domain with a real TLD, localhost or an IPv4). Text like "15", 3.14, 1.2.3, 12:30, an email or notes.txt no longer offers it.

## [0.21.3] - 2026-12-01
### Fixed
- Share card: the green presence ring of an avatar in the people list is whole again. The list scroller (0.21.2) clipped its left edge; it now keeps 4px inside on each side and gives it back with a negative margin, so the rows stay aligned. The share-card e2e fails if any ancestor clips the ring of an avatar in view, at the top and bottom of a long list.

## [0.21.2] - 2026-12-01
### Changed
- Share card, layout "Access" (John's pick): "Anyone with the link" is a row under the people, with View / Edit for the owner (the same "Anyone can edit" setting, no server change) and "Can view" / "Can edit" as text for a member. The two links are equal copy buttons, Online link and Offline link, under it. Long people lists scroll so the link row and the buttons stay in view. The share-card e2e checks that nothing leaves its row, the View / Edit control or a button at 400, 320 and 260 px.

## [0.21.1] - 2026-12-01
### Fixed
- Share card: in the Online link tile, "Anyone can edit" and its switch sit on their own row under Copy, so the switch no longer spills over the tile into the Offline link tile. A long or translated label wraps inside the tile. The share-card e2e now fails if anything leaves a tile, at 400, 320 and 260 px.
- Sharing: an offline link, or the "Anyone can edit" switch alone, no longer makes a board shared. A board is in the Shared section and shows people in the top bar only while someone else is on it (a member, an invite, or someone who joined by the link). Server change in the library read (friday-api deploy).

## [0.21.0] - 2026-12-01
### Added
- Sharing v2, "Anyone can edit": the board link always works. Someone who opens it while the owner's "Anyone can edit" is off views the board: the server refuses their pushes (403), the app only pulls it, shows "View only" in place of the toolbar, turns a drag into a pan, and lets them read the agent threads but not ask, reply, stop or change a card. With it on they edit, as an invited person always does. D1 migration 0008.
- The groundwork for sharing a board with other people, with no visible change yet: the contracts of sharing v2 (docs/share-v2.md). These are the wire shapes for the people of a board, the board link with "Anyone with the link can join", the offline link that always gives the latest board, and the live socket that tells an open board to pull; D1 migration 0006; bridge v28; and the new routes, which answer "not built yet" until each part lands. The server now records which account pushed each version of a record.
- Sharing v2 contracts: the join link carries its own random key, friday.jxhn.xyz/b/<board>#k=<key>, and the owner can reset it (a new key; the old link stops working and nobody is removed). D1 migration 0007, `BoardPeople.joinUrl`, `SetPeople.resetJoinKey`, `JoinBoard` and the bridge's `share.resetBoardLink`. No visible change yet.
- Sharing v2: the live socket. A shared board's Durable Object now rings every open copy when a push lands (about 12 ms from push to bell on wrangler dev) and says who has the board open; the app keeps one socket for the open shared board, with keep-alive, backed-off reconnects and a fresh token after 4401. The socket carries no board data. No visible change yet.
- Sharing v2 on the server: a board's owner invites people by email, removes them and turns on "Anyone with the link can join" (with Reset link); people on a board push, pull and read its files, see it in their library, and join from the board link. Invite mails go out once per invite. A member cannot trash the board. No app UI yet.
- Sharing v2, the offline link: the owner's link routes (`/v1/boards/<id>/link`) make one live link per board, which gives the board as it is when someone opens it; a signed-in reader gets the view, the files and every record (`/v1/s/<id>/pull`), and a signed-out one only the title card. Opening the link in friday makes a new board of the reader's own with the shapes, files, scratch notebooks and agent chat under new ids, which then syncs to the reader's account only. A 0.20.0 link keeps its frozen copy behind sign-in until its owner copies the link again, which makes it live. The Share card comes with unit 3.
- Sync for shared boards: a board shared with this account arrives at the first pull with its people (`BoardSummary.shared`); the open shared board is pulled every 3 s while its live socket is down and only on a bell past its cursor while it is up, and a local change is pushed after 250 ms with the socket up; a shared board's files are checked and fetched through the board file routes; chat rows keep whose they are (`by` on ChatMessage and ChatRun); a 404 on a board shared with this account removes it and tells the page (`sync.onRemoved`), and `SyncEngine.left` removes it quietly after Leave; `friday://board/<id>` opens a board after a library read (`boards.onShow`). friday.db migration 14 adds columns only.
- Browser pages for shared boards and offline links: friday.jxhn.xyz/b/<board> and /s/<link> ask a signed-out visitor to sign in with an email code on the same page (a new email makes the account), then show the board view only, with Open in friday. A shared board also shows its people and Get friday, joins an invited person or a valid join link (otherwise "You don't have access" or "This link was reset or is invalid"), and stays live: a bell on the board's socket, or a read every 3 s while it is down. New route GET /v1/b/<board>, with ?rev= for a cheap re-read.
- Project UI skills for Claude Code from emilkowalski/skills (aiforui.dev): /prototype, /animate, /break-ui, /review-animations and /learn-taste in .claude/skills, pinned in skills-lock.json, plus a DESIGN.md stub that learn-taste writes rules into.
- Offline links include notebooks from project boards and project folders: when the owner makes or opens the link, each one's .ipynb goes through the same file sync as a scratch notebook, outputs and images included (up to the 200 MiB file cap), and the reader gets it as a scratch notebook. A missing or oversized file is still left out.
- Sharing v2, the offline link: a notebook whose file is not in the copy (missing on the owner's Mac, or over the 200 MiB cap) now says "This notebook was not in the copy." instead of an error.

### Changed
- CI: the `checks` job's time budget goes from 50 s to 75 s. Main already took 56 s after the sharing v2 server and live-socket tests landed; a faster API test suite is on the backlog.
- Sharing v2 in the app: the Share card has three flows and no descriptions: invite by email (with the people below), and two tiles you press to copy, the online link with its "Anyone can edit" switch and the offline link. A missing project folder in the sidebar shows only a warning glyph, with the path in its tooltip and Locate folder… in its menu. Shared boards sit in a collapsible Shared section in the sidebar with small avatars, the open shared board shows its people in the top bar, and a member's board offers Leave board instead of Delete. The tabs, Update link, Expires and "Import a copy" of 0.20.0 are gone.

## [0.20.0] - 2026-11-30
### Added
- Share a board as a snapshot link: the Share button at the top right (beside the agents toggle) freezes the board into a friday.jxhn.xyz/s/… link that anyone can open in a browser, view only, with pan, zoom and Import a copy. Update link freezes the board again behind the same link, links can expire after 1, 7 or 30 days, and Revoke stops a link at once. Live sharing is marked Soon.

## [0.19.1] - 2026-11-30
### Fixed
- PDF page strip: it lists every page of a PDF (or a converted Office file), not just the first 24, and the "24 of 51 pages shown" note is gone. Thumbnails are made as they scroll into view, over a light placeholder, and only those near the view are held, so a 300-page file costs what 20 do. The strip also opens with the card's page marked and scrolled into view, where before it could mark page 1 while the card showed page 16.

## [0.19.0] - 2026-11-30
### Added
- Agents can put files from your Mac on the board: ask the chat to open or add PDFs, Office files, images or .ipynb notebooks and it adds them as cards (PDFs with page previews), side by side in free space at the centre of your view, in one undo step. It no longer sends them to an outside viewer. Files it cannot add are named with the reason.
- Word, PowerPoint and other Office files on the board show every page: when LibreOffice is installed, friday converts each .docx, .doc, .pptx, .ppt, .xlsx, .xls, .odt, .odp, .ods or .rtf to a PDF in the background (the card says "Converting…"), then it is a PDF card with the page strip and the reader, and Open original opens the file itself. The PDF syncs, so your other Mac needs no LibreOffice. Without LibreOffice the card shows page 1 from Quick Look, Open preview shows the whole document in the Quick Look panel, and a link points to LibreOffice's download page. friday installs nothing.

## [0.18.3] - 2026-11-30
### Fixed
- Matrix cards: the value shown over a hovered cell is no longer cut off by the card's top edge, as it was for a top-row cell in the maximized view. It is drawn above the card's clip, goes below the cell when there is no room above, and stays inside the window.

## [0.18.2] - 2026-11-30
### Fixed
- PDF page strip: the selected page shows one thin accent ring and a bold page number. Before, a keyboard-focused page stacked the focus ring on the selection ring, which looked like a thick double outline.

## [0.18.1] - 2026-11-30
### Fixed
- Answer cards: a focused card's outline and resize handles stay the board's size (8 px handles, a 1 px outline) at every zoom. Before, a whole-board card's handles grew as you zoomed out (about 53 px at 15%) and ran over the zoom and undo controls, and a card's outline thickened when you zoomed in.
- Threads panel: the usage numbers show whole ("Session left 100%", not "100…").

## [0.18.0] - 2026-11-30
### Added
- PDF cards: click a page in the strip (or press PageUp/PageDown) to show it on the card, which keeps that page and syncs it. Press Enter or Read to read the whole document in a full-window reader; Esc closes it. Long PDFs render their later pages as you reach them.

## [0.17.1] - 2026-11-30
### Changed
- Removed the version chip and its What's new popover from the sidebar's bottom bar. Settings → What's new still lists every release.

### Fixed
- Threads panel: a reply with a long title is cut with "…" on one line and keeps the same right padding as a thread, instead of running past the panel's edge.
- Threads panel: dragging its bottom edge resizes it again when its threads do not fill it (for example one thread). Before, the drag stuck the panel at its full height.

## [0.17.0] - 2026-11-30
### Added
- Style panel: close it with the × (or ⌥P) and it stays closed for every tool and selection, also after a restart; the sliders button in the sidebar's bottom bar, next to the lock, brings it back.
- What's new: Settings → What's new lists every release from this changelog, newest first, with its date, version and what was added, changed or fixed. The version beside the sidebar's bottom bar opens the latest notes, with a dot until you have seen them.
- Threads panel: drag its bottom edge (or press ↑ ↓ on it) to make it shorter. It stops at its height before #72, and friday keeps the height.

### Changed
- Settings is a window with sections: General (Providers and Models), Account (sign-in, sync and devices), Usage and About (version, update, releases). Open it with the gear or ⌘,; close it with × or Esc. A new Usage button beside the gear shows what is left of your Claude plan without opening Settings.

## [0.16.0] - 2026-11-29
### Added
- Sign in to an optional friday account from Settings (#76, #77). Your boards work the same without one.
- Sync: when you are signed in, boards sync between your Macs through friday.jxhn.xyz, with each board's elements, images, documents, scratch notebooks, chats, agent runs, answer cards and links (#83, #85, #91, #94, #99, #100, #101, #103, #105). Files over 100 MB upload straight to storage (#108). A change another device makes shows in the board list and the agent panel (#96, #104). When two devices edit the same thing, the first to reach the server wins and your version stays in history with a Restore toast (#96).

### Changed
- Settings shows sync's status (#96).

### Fixed
- Unsaved board edits are kept when a change from outside lands (#90); a change from another device is not an undo step (#102).
- Sign-in and sync calls to friday.jxhn.xyz go through Chromium's network stack (#79).
- Dev runs: the board-mcp shim of a dev build reads `friday-dev` (#78).

## [0.15.0] - 2026-11-28
### Added
- Downloadable builds: a dmg and a zip for Apple silicon and for Intel Macs, published to zeroxjohn/friday-releases from a `v*` tag. The builds are not signed by Apple yet (docs/testers.md).
- "friday X is available": friday checks for a newer release at launch and every 4 hours, and Download opens the dmg for your Mac. Also in friday → Check for Updates… (#74).
- Agent card: a Threads list, with replies nested under each card's first ask; short thread names from Haiku (#63, #68); a taller Threads card with its own scrolling list, folding threads, and delete a thread for good (#72).
- Notebook: a real terminal, terminal-true command output and a live install log with Cancel (#51); ask about a selection with ⌘E, and plots that render well (#52); Jupyter command and edit modes, cell operations and kernel help (#55); rename the title and its file (#56).
- Ask about a YouTube embed: ⌘E from the page, with the live video time in the prompt (#50).
- Answer cards: select and copy their text (#49).
- Minimap: marks for an agent run's new work (#46).

### Changed
- Smaller download: app.asar ships only what the app loads at run time (98.5 MB to 32.7 MB; the arm64 dmg 151 MB to 128 MB) (#75).
- Dev runs (`pnpm desktop`) keep their data in `~/Library/Application Support/friday-dev`, first copied from `friday`, so a dev build never upgrades the installed app's library (#74).
- Threads card: a table-of-contents rail with 45° jogs and a blue stretch for the picked row (#73).
- Selects get a right-inset arrow; the agent card shows Session and Weekly like Settings → Providers (#71).
- Answer card: starts wide for long questions, at a readable size at any zoom, and follows new replies (#64); open Details grow a scaled card by their scaled height (#67).
- Notebook: one cell toolbar in the header (#66), lifted above the cell so it never covers code (#60); the card scales from a corner like an answer card (#48); the corner-drag maximum is 6x (#53).
- Explanations of operations on your data use your real values (#61).
- Faster: the V8 compile cache turns on before the main bundle is parsed (#44); the agent host joins a message's tokens into one send per 16 ms (#40); the board lint is fast on large boards (#47).

### Fixed
- Board embeds: a view always sits on its element and never jumps when a zoom settles (#69, #70), and stays crisp after a zoom (#57).
- A focused notebook or page keeps its keys, clipboard and Edit menu commands (#62); ⌘X and Backspace in a cell no longer reach the board (#65).
- Notebook: the caret stays visible at the start of a line (#59); the + glyph is centred (#58).
- Minimap: crisp at any display scale (#46).

## [0.14.3] - 2026-11-27
### Fixed
- Answer card: a wheel over a scrolling card body stays in the card (#39).

## [0.14.2] - 2026-11-27
### Changed
- Answer card: the card morphs with its Details (#38).

## [0.14.1] - 2026-11-27
### Changed
- Faster web embeds, page zoom inside embeds, UI polish (#37).

## [0.14.0] - 2026-11-27
### Added
- Web embeds: links get an Embed button for a live YouTube video or web page (#36).

## [0.13.0] - 2026-11-27
### Added
- Notebook cards: Jupyter cells on the board, one kernel per board, uv environments, agent notebook tools (#35).

## [0.12.1] – [0.12.4] - 2026-11-26
### Changed
- Draw: one drawing per board in free space, trees drawn as trees (#31); explainer boxes with a sourced definition and a worked example (#32); square elbow arrows, crossings and detours linted (#34); explainer sections pick a format: map, steps, compare, timeline, cycle, card or bullets (#33).

## [0.12.0] - 2026-11-26
### Added
- File cards: docx, pptx, xlsx and PDF on the board, with page previews, readable by agents (#30).

## [0.11.1] – [0.11.2] - 2026-11-26
### Fixed
- Answer cards take the pointer again on boards with graphs or maths (#28).
### Changed
- Agent card: design C, in the answer-card style (#29).

## [0.11.0] - 2026-11-26
### Added
- Interactive maths on the board: graphs, matrices, KaTeX, and agent tools for them (#27).

## [0.10.0] - 2026-11-25
### Added
- Model roles: Opus coordinator and planner, Sonnet drawer, Haiku fixer; elkjs layout (#26).

## [0.9.1] – [0.9.2] - 2026-11-25
### Changed
- Answer cards sit on the board under the chrome; a corner scales the text (#24).
- Board self-check: bound arrows clip to outlines, a layout check on every patch, board_snapshot (#25).

## [0.9.0] - 2026-11-25
### Added
- AI step 2: answer cards, images on the board, full coordinator access (#23).

## [0.8.0] - 2026-11-24
### Added
- AI step 1: the ⌘E ask box and a floating agent card (#19).

## [0.7.1] - 2026-11-24
### Changed
- Keyboard hints open with ⌘? instead of ? (#18).

## [0.7.0] - 2026-11-24
### Added
- Minimap at the bottom right, with a collapse button and ⇧M (#17).

## [0.6.1] – [0.6.2] - 2026-11-24
### Changed
- Board MCP keeps bindings, groups and text size; adds board_create and project_board_create (#15).
### Fixed
- The open text editor follows the board when it pans or zooms (#16).

## [0.6.0] - 2026-11-24
### Added
- Project boards, bound text and side resize; scratch-folder cwd fix (#14).

## [0.5.1] - 2026-11-24
### Removed
- Experiment leftovers and unused code; the Cloudflare setup is documented (#13).

## [0.5.0] - 2026-11-24
### Added
- Providers panel, redesigned, with plan usage (bridge v6) (#12).

## [0.4.1] – [0.4.2] - 2026-11-24
### Changed
- Architecture board v2: a 30-second story, a layout check, in-place upgrade (#11).
### Fixed
- Dev runs never fail on the renamed Electron.app, and say why signing fails (#10).

## [0.4.0] - 2026-11-24
### Added
- Agent backend: Claude Agent SDK session service and the friday-board MCP server, no AI UI yet (#9).

## [0.3.0] - 2026-11-24
### Added
- Providers: detect, status, sign in and sign out (#8).

## [0.2.1] - 2026-11-23
### Changed
- Sidebar: canvas controls in the bottom bar, ⌘B, hover to peek; toggle fix (#7).

## [0.2.0] - 2026-11-23
### Added
- Boards: a SQLite library, a scene event log and a boards sidebar (#6).

## [0.1.1] – [0.1.3] - 2026-11-23
### Fixed
- Arrows and lines finish unselected (#3).
- Hit-testing: drag selected shapes from inside, wider edge tolerance (#4).
- Text editing: the caret follows the stroke colour, the style panel stays while editing (#5).

## [0.1.0] - 2026-11-23
### Added
- friday v0: the Electron infinite-canvas app (#2).
