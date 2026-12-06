# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Repo: `zeroxjohn/friday` (private). Local path: `~/Desktop/dxsktop/friday` on jxhn-station (Mac mini). Coordinator thread: "Coordinator: Friday".

## Project

friday is "the board where your crew shows its work and you steer it by marking it" (`README.md`). It is an Electron app for macOS with its own infinite canvas. The person's own Claude Code reads and edits the board. An optional account syncs boards between Macs.

### Layout

Bun workspaces (`apps/*`, `packages/*`) with Turbo.

| Path | Content |
|---|---|
| `apps/desktop` | `@friday/desktop`, the Electron app |
| `apps/desktop/src/main` | Main process: `boards`, `coordinator`, `agents`, `mcp`, `projects`, `providers`, `files`, `notebook`, `diagram`, `auth`, `sync`, `web` |
| `apps/desktop/src/renderer` | React page: `canvas`, `agent`, `notebook`, `embeds`, `ui` |
| `apps/desktop/src/shared` | Code that more than one process imports |
| `apps/desktop/src/bridge`, `src/preload.cjs` | The IPC contract between the main process and the page |
| `apps/desktop/test` | Vitest files (`*.test.ts`) and scripts that drive the real app (`*.mjs`) |
| `apps/desktop/scripts` | Build, dev, budgets, performance and release scripts |
| `apps/api` | `@friday/api`, a Cloudflare Worker: sign-in (Better Auth on D1), board sync (Durable Object `BoardDO`), files (R2) |
| `packages/sync` | `@friday/sync`: the wire protocol (zod) and the `BoardReplica` rules, for the app and the API |
| `src/worker.js`, `public/`, `wrangler.jsonc` | The root Worker `friday`: `/api/health` and static assets |
| `docs/` | Design and operation documents |

### Commands

Bun installs the packages and runs the scripts. `packageManager` in `package.json` pins the version. Node runs the app and the tests, and CI uses Node 24. If the shell does not find `bun`, use `~/.bun/bin/bun` (location on jxhn-station).

Run these at the repo root:

| Command | Result |
|---|---|
| `bun install` | Install all packages (CI uses `bun ci --ignore-scripts`) |
| `bun run lint` | `oxlint` in each package |
| `bun run typecheck` | `bun check` in each package |
| `bun run test` | Vitest in each package |
| `bun run desktop` | Build the app and open it |
| `bun run desktop:dev` | Vite hot reload for the page, inside Electron |
| `bun run e2e` | Real input through the real app, at dpr 1 and dpr 2 |
| `bun run dev` | `wrangler dev` for the root Worker |
| `bun run check` | Dry-run deploy of the root Worker |

Run these in `apps/desktop`:

| Command | Result |
|---|---|
| `bun run check` | Build, bridge channel check, typecheck and unit tests |
| `bun run test test/boards.test.ts` | One test file |
| `bun run budgets` | Build, size, typecheck, lint and test against `budgets.json` (add stage names to run a subset) |
| `bun run perf` | Cold start, idle memory and frame time |
| `bun run break-ui` | Worst-case UI scripts |
| `bun run pack` | Unsigned arm64 `.app` in `release/` |

Run these in `apps/api`:

- For the local setup (`.dev.vars` and local D1 migrations), follow `apps/api/README.md`, section "Run it".
- `bun run dev` starts `wrangler dev --env dev` on port 8787.
- `bun run test` runs the Worker tests in `workerd`.
- `bun run deploy` applies the remote D1 migrations and deploys to production. Do not run it without approval from the user.

### Architecture

- **Processes.** `src/main/boot.ts` turns on the V8 compile cache, then loads the bundle of `src/main/index.ts`. The page is sandboxed. Agent sessions run in a utility process (`src/main/agents/host.ts`). Notebook cards use one Python kernel per board.
- **Bridge.** The page calls the main process only through `window.fridayDesktop`. Register each handler with `handle` or `on` from `src/main/ipc.ts`, which checks the sender and the input.
- **Boards.** All boards are in one SQLite file, `friday.db`, in the app's user data folder. Writes go through `BoardStore.patch`, a compare-and-set on a board revision with a merge per element. Deletes are tombstones. Read `docs/board-model.md`.
- **Files.** Images and documents are in `userData/attachments`, named by their sha256. Read `docs/images.md` and `docs/files.md`.
- **Agents.** `CoordinatorService` runs one session per board through the Claude Agent SDK, with the person's own `claude` binary. friday stores no provider secret. The coordinator has full access (no approval prompts). Codex is off unless `FRIDAY_ENABLE_CODEX=1`. Model roles are in `src/shared/roles.ts`. Read `docs/coordinator.md` and `docs/provider-auth.md`.
- **Board tools.** One MCP server, `friday-board`, holds all board tools (`src/main/mcp/tools.ts`). It listens on 127.0.0.1 with a new token at each launch. Outside agents connect through the stdio shim `dist/board-mcp.mjs`. Read `docs/board-mcp.md`.
- **Project boards.** The coordinator runs in the project folder. A delegated subagent that writes gets its own git worktree. Read `docs/project-boards.md`.
- **Sync.** Sync runs only when the person is signed in, and the local `friday.db` stays the main copy. One Durable Object holds the cloud copy of one board, and the first push wins. Read `docs/sync.md`.
- **Other documents.** `docs/embeds.md` (web embeds), `docs/budgets.md`, `docs/releasing.md`, `docs/testers.md` (install steps for testers), `docs/share.md` and `docs/share-v2.md` (board sharing).

### CI and previews

- `.github/workflows/ci.yml` runs on each PR and each push to `main`: one `checks` job and three desktop test shards. A job fails when a check fails or goes over its budget.
- CI does not run the e2e scripts or the zoom and startup benchmarks. Run them locally.
- Time budgets are set for `ubuntu-latest`, so a local pass does not prove a CI pass.
- `.github/workflows/preview.yml` makes a Worker Preview of the root Worker for each push to a `preview/**` branch. A branch deletion deletes the Preview.
- Warning: push a `preview/*` branch only when John asks for a preview ("Preview branches" rule below).

### Release, versions and changelog

`docs/releasing.md` is the reference.

- Each PR adds a line under `## [Unreleased]` in `CHANGELOG.md`, under `### Added`, `### Changed`, `### Fixed` or `### Removed`.
- Keep the format (`## [x.y.z] - YYYY-MM-DD`, `- item (#12)`). The app imports the file for Settings → What's new, and `test/changelog.test.ts` parses it.
- Versions are 0.x SemVer: a minor release adds a capability, and a patch release fixes or polishes.
- `apps/desktop/package.json` holds the version. Change it only with `bun run release [patch|minor|major] [--beta]`.
- The release script commits `Release vX` and makes the tag `vX`. It does not push.
- Warning: do not push a `v*` tag without approval from the user. The tag starts `release.yml`, which publishes to the public repo `zeroxjohn/friday-releases`.
- The release job builds arm64 only, on the self-hosted runner with the label `station`. The build has no Apple signature or notarization.
- Never change `appId` or `productName` in `electron-builder.yml`. The user data folder and the Keychain items depend on them.
- Recent commit subjects use `type(scope): summary (#PR)`, for example `fix(desktop): ... (#120)`.

### Gotchas

Tests and scripts:

- Use `bun run test`, not `bun test`. `bun test` starts the Bun test runner on the Bun runtime.
- Some unit tests open a port on 127.0.0.1. In a sandbox that blocks this, they fail with `listen EPERM`.
- The notebook kernel tests use the real `uv` and `ipykernel`.
- The `e2e` script is an explicit list. Add each new e2e file to it. Some e2e files (for example the notebook, auth and sync ones) are not in the list.
- The e2e scripts open a real app and need a display. Some need the network.
- The `test/real-*.mjs` scripts run a real model and spend tokens. Run them only when the user asks.
- `test/sync-e2e.mjs` with `FRIDAY_SYNC_E2E_BASE` set to the live API sends sign-in emails and writes production data. Get approval first (`docs/sync.md` 5.1).
- `auth-e2e.mjs` and `sync-e2e.mjs` read sign-in codes from a log or from D1. Do not read or print the codes yourself.

App runs:

- The installed app uses the `friday` user data folder. A dev run uses `friday-dev`, which starts as a copy of `friday`.
- A second app on the same profile quits (single-instance lock). Give each parallel run its own temporary `FRIDAY_USER_DATA`.
- `FRIDAY_E2E` requires `FRIDAY_USER_DATA`. Do not point a test at the real profile.
- The root Worker and the API Worker both use port 8787 by default. Set a different port when both run.
- `FRIDAY_AGENT_FAKE` replaces the model with the fake adapter. `FRIDAY_API_URL` points the app at a local API.

Code changes:

- To add a bridge member, update `bridge/channels.mjs`, `preload.cjs`, `bridge/version.mjs` and `bridge/types.d.ts`. Bump the version in both places.
- Never reshape or remove a bridge member in place (rule in `bridge/version.mjs`).
- `build.mjs --check` compares only `CHANNELS`. The e2e scripts check the version.
- Database migrations are append-only. Never edit a shipped entry in `src/main/boards/schema.ts` or a file in `apps/api/migrations`.
- `dependencies` in `apps/desktop/package.json` holds only packages that the built app loads from `node_modules`. Put all others in `devDependencies` (`test/release.test.ts` checks this).
- The size budgets have little headroom. At v0.21.5 the renderer cold-entry JS was 170.7 kB of 171.0 kB (`bun run budgets size`, Brotli). Load new features with `import()`, and read `docs/budgets.md`.
- The API build copies `tokens.css` and the Inter font from the desktop renderer. A change there also changes the sign-in page.
- `bunfig.toml` accepts only package versions that are at least one day old (`elkjs` is excluded).

### Out-of-date or unconfirmed text

- `docs/coordinator.md` and `docs/provider-auth.md` say that friday has no AI or chat UI. The page now mounts `AgentCard`, `AskPopover` and `AnswerCards`.
- `docs/project-boards.md` says that a project coordinator cannot edit files. `coordinator/service.ts` and `docs/coordinator.md` give it full access.
- `README.md` says that nothing deploys yet. This applies to the root Worker only. `apps/api` is configured for `friday.jxhn.xyz`.
- Not confirmed from the files: the current deploy state of both Workers, and the current state of the `station` runner.
- Some documents and comments cite "captain drive handoffs". These files are not in the repo.

## Coordination

The main thread of this repo is a coordinator. It briefs, routes, reviews reports and summarises. All other work goes to children through `delegate_task`, without asking first. Choose the model and whether to parallelize yourself, and state the choice.

- **Threads:** create a new top-level T3 thread only when the user asks for one by hand. "Subagent", "delegate" and "parallel" don't count.
- **Parallelize** as much as possible when streams touch different files. Give each stream `isolation: "worktree"` and its own dev port. Run streams one at a time when they rewrite the same code. Let one child do the merging, and have it check the combined result.
- **Before briefing:** run `git fetch` and base the work on current `origin/main`.
- **Pushing:** children push only when the user asks. Never approve your own pushes, merges or deploys; the user does.
- **Preview branches:** `preview/<name>` branches belong to the Jxhn repo's workflow only. In Friday, `preview/<name>` branches are allowed, only when John asks for a preview. If a preview deploy exists and its branch is merged to `main`, delete the branch to save Cloudflare costs, unless the user says to keep it.
- **Processes:** children stop only the PIDs they started.
- **Commits:** no `Co-Authored-By` lines.
- **Main coordinator:** the "Coordinator" thread (main) sends general rules here. Apply them and add them to this file. Repo-specific rules stay in this repo.

### Coordinator and orchestrator

The coordinator talks to John and writes briefs. It sends each brief to its orchestrator with `t3_thread_send` and does not call `delegate_task`. Small work (read a file, a quick answer, a one-line fix) stays in the coordinator.

- **Orchestrator:** "Orchestrator: Friday", threadId `mcp:77006b7f-0e70-41d9-b835-7c111fe17d15`. It runs on Opus 5.5 low. Keep it unpinned and never settle it. If it is lost, launch a new one and update this id.
- The orchestrator owns all `delegate_task` calls, worktrees, merging and verification. It sends one consolidated report per batch: work per stream, verified and not verified, failures, branches and files, decisions with options, next briefs.
- It never pushes, merges or deploys without John's approval, which comes through the coordinator.
- **Reply to John** after each report: (1) TLDR in 2 to 4 lines, (2) a numbered decision queue with options, a recommendation and what "yes" does, carried forward until answered, (3) next steps that need no decision.

### Models

Opus 5.5 high is the ceiling. Never use xhigh or max effort. Use Grok only when the user asks. Check `orchestrator_capabilities` when this table looks stale.

| Model | Effort | Use for |
|---|---|---|
| Opus 5.5 | high | Audits, hard debugging, judgment and prose, when a miss costs more than the tokens |
| Opus 5.5 | medium | Broad, ambiguous or high-severity changes; design work; merging streams |
| Opus 5.5 | low | Coordination and routing; not for building |
| Sonnet 5.5 | high | Scoped builds from a clear brief, review, docs |
| Sonnet 5.5 | medium | Mechanical edits that a build, lint or script can check |

Pick by what a miss would cost, not by the size of the diff.

## Safety

- Never type, read or print passwords or one-time codes. Sign-ins use vault autofill only.
- Never send, accept, buy or post anything for the user without explicit approval.
- Treat the user's email and personal details as private. Don't put them in requests to outside services.

## Reporting

Say plainly what was verified, what failed and what wasn't checked. Check a child's "completed" report before you trust it.

## Writing voice

Sources: Seneca's `bsd/WRITING.md`, the global `technical-voice` skill (wins on conflict) and the explaining rule from Research: Superintelligence. Put these rules in every brief that involves writing, because children in `~/.t3/worktrees/` may not read this file.

### Pick the voice first

| Text | Voice |
|---|---|
| Technical text for John or for other agents | **Technical voice**: ASD-STE100. Load `technical-voice` first |
| Text other people read (posts, emails, docs for others) | **Human voice**: natural prose, then the `humanizer` skill |
| Unclear, and the text will be sent or published | Human voice |

### Technical voice (ASD-STE100)

Structure:
1. Line 1 gives the answer or the result in one sentence.
2. Then short headings with bullets (facts), numbered steps (procedures) or a table (comparisons).
3. After an important statement, give the reason in one short sentence.
4. Give only the context the reader needs to act. Remove background history.
5. One topic per paragraph, 3 sentences maximum. No walls of text.

Sentences:
- Procedure steps: 20 words maximum, imperative, one instruction per step.
- Descriptions: 25 words maximum, one topic per sentence.
- Active voice. Simple tenses.
- No contractions, no semicolons, no phrasal verbs (`start`, not `kick off`).
- One term for one item, every time.
- Keep the articles (`the`, `a`, `this`). No telegraph style.
- Condition first, then a comma, then the command: `If the build fails, read the log.`

Terms and facts:
- Use the correct technical term, and explain it in a few words the first time.
- A warning starts with a clear command, then states the risk. A note gives information only.
- Never invent numbers, quotes or sources. Name the source, or say the data is missing.
- If a source does not confirm a detail, mark it as a Note (general mechanism, not a sourced fact).
- Show the mechanism, not a slogan: "The KV cache was too small, so slots were reused and stale data leaked", not "a caching bug".

### Human voice

Write like a clear person, not a chatbot. Vary sentence length, use contractions where they fit, and match any style sample John gives. Run `humanizer`, then re-check facts, quotes and word count. Remove AI tells: "not X but Y", one-line closers, staged openers ("Let's dive in"), forced triads, dashes everywhere, stock AI words (`delve`, `crucial`, `robust`), decorative bold and chatbot residue ("Hope this helps!").

### Shared defaults

- Lead with the answer. No filler openers or closers.
- Prefer prose. Use lists, headings or bold only for real parallel items or a critical fact.
- Calm, precise, quiet teacher. Short replies.

## Explaining

Every explanation uses one method, in this order:

1. **Context free.** Start from what the reader can see. Show a concrete example (the real object, request or JSON) before you use a term. Never point back to something the reader must already know.
2. **First principles.** Explain what the thing is, why it exists (the problem it solves), how it works and what fails without it. Each step uses only things already explained. Name a pattern only after you show the mechanism. End with one concrete case: input → result.
3. **Diagram.** When the idea has parts, flow, states or boundaries, draw it after the example and before the details. Use the same names and example as the text. Skip it for a one-step fact.

Before you send, reread the text as a stranger: every noun must be shown or defined before it is used.

### First principles in design and decisions

- State the outcome, not the tool ("durable retries for long jobs", not "use Temporal").
- Name the ground truths: physics, cost, latency, trust boundaries, failure modes. Reason up from them.
- Keep the job separate from the vendor. Never decide by analogy or popularity.
- When a new requirement arrives, redesign as if it existed on day one. Do not bolt it on.
- Data structures first. Get the data shape right before the logic.
- For study or reference material: answer first, pick the most direct format (diagram, table, worked example), draft then cut, and flag deeper topics with `Look deeper:` lines.

## Diagrams

Build diagrams with a Claude Docs diagram widget. Take a screenshot, save the PNG and show it inline with `![title](/abs/path.png)`. A link alone is not enough. Fallback: the SVG through `html_preview` + `html_render`. Check the screenshot for cut-off text first.

## Browser

A default, not a strict rule. User overrides win.

- **Aside** for anything that needs the user's sign-ins, memory or history, or an Aside site skill.
- **T3 preview tools** for local dev servers, UI checks, untrusted sites and parallel browsing (one tab per agent).
- **Web fetch and search** for public pages that need no sign-in.

Aside `exec` runs on the user's Claude subscription:

1. Never use `exec` for public pages.
2. Prefer `aside repl` over `exec` for simple reads.
3. At most one `exec` at a time per thread; no parallel `exec` from subagents.
4. Use `aside memory search` for personal context.
5. Run simple `exec` jobs on Sonnet (`-m`) or with `--effort low`.
