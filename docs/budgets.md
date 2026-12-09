# Budgets

**Short version.** Each check has a number. `bun run --filter @friday/desktop budgets` runs the check and fails a stage
that goes over its number. CI runs the same script on every PR and on main. The numbers are in
`apps/desktop/budgets.json`. Lower a number when a change makes the stage faster; raise one only with a reason in the PR.

| Stage | What is measured | Where it runs |
|---|---|---|
| build | `scripts/build.mjs --check` time | CI, local |
| size | renderer cold-entry JS, first-view CSS and all chunks (Brotli); main-process JS and the board-mcp shim (raw) | CI, local |
| typecheck | `bun check` time (the same errors as `tsc --noEmit`) | CI, local |
| lint | `oxlint` time (`.oxlintrc.json` at the repo root); any lint error fails | CI, local |
| test | `vitest run` time; CI runs 3 shards and each shard has this budget | CI, local |
| zoom | `scripts/perf-embeds.mjs`: zoom and pan frame p95 and worst frame, median of 3 runs | local (Electron, display, network) |
| messy | `scripts/perf-embeds.mjs --scene messy`: zoom and pan on a messy board, light and dark; informational, no budget | local (Electron, display) |
| startup | `scripts/perf.mjs`: spawn to first frame, median of 7 | local (Electron, display) |

- `node scripts/budgets.mjs` runs build, size, typecheck, lint and test. `node scripts/budgets.mjs zoom startup` runs the local
  benchmarks. Name any stages to run only those.
- The messy stage measures a board after a long working session (`scripts/perf-messy-board.mjs`): 425 drawn elements, six
  answer cards, two local web pages, a graph, a matrix, maths and the open sidebar. Run `node scripts/budgets.mjs build messy`
  (it takes a few minutes). For each of zoom and pan it prints frame p50 and p95, the worst frame outside system stalls and
  the stall count, the app page's main-thread time per drawn frame, the GPU process's CPU time per burst and the load
  average. Nothing is checked: only a run that crashes fails. `renderTimes` is not used, because it does not count raster
  time. Compare two builds on the same machine, one after the other.
- The size stage measures the shipped build. Dev-only pages (the break-ui data toggles, the startup perf run) are left out of it;
  `build.mjs --dev-tools` builds them in (`bun run break-ui`, `bun run perf`, and the startup stage, which leaves that build in
  `dist/`: run the build stage again before size).
- Cold-entry JS is the page's entry script and every chunk it imports statically. A chunk loaded with `import()` is not
  counted. The target is 150 kB.
- The Brotli sizes are measured with every hashed asset name (`index-BP1eIHtT.js`) replaced by a fixed string of the same
  length. A built file names other assets by their hashes, and Brotli's result moved by up to 300 B when only those
  hashes changed, so a CSS-only change could fail the cold-entry JS budget. The numbers are about 0.4 kB lower than the
  files as built, and the cold-entry budget was lowered by 0.3 kB with the change.
- The measure still moves by more than a small change adds. Three versions of one page rule (who may stop a turn) had
  raw entry sizes of 597,952 B, 597,927 B and 597,876 B, and measured 167,779 B, 167,692 B and 167,635 B: 25 raw bytes
  moved the result by 87 B. So headroom under about 100 B is inside the noise of the measure, and a small page change can
  fail the cold-entry budget with no real growth. Try another way to write the change before you look for bytes to cut.
- The zoom stage's worst frame is one frame out of about 750, so a single stall of the machine decides it. Every process
  on a Mac can stop for 40-80 ms at once: a bare Node process with one 4 ms timer showed 40-76 ms gaps about every 11 s, an
  empty Electron page lost frames at the same moments, and a quiet machine ran six bursts in a row with no frame over 11.1
  ms. `perf-embeds.mjs` runs the same kind of timer in its own process (not the app) and reports `systemStalls`, the slow
  frames during which it was also stopped, and `maxApp`, the worst frame without them. The zoom stage prints both and checks
  neither; the budget is on the worst frame as measured. If the worst frame is over and the p95 is not, read those two rows
  first, then run it again on a quiet machine.
- Time budgets are set for CI's runners (ubuntu-latest). A Mac is faster, so a local pass is not proof of a CI pass.
- CI runs four jobs through Turbo (`turbo.json`). The `checks` job runs this script for build, size, typecheck and lint,
  then `typecheck`, `lint` and `test` of the api and sync packages. Three jobs run the test shards. Each job also has a
  budget in seconds in `.github/workflows/ci.yml` and fails when its checks take longer.
- On a PR, a package's checks run only when the diff can reach the package: a file in the package, a workspace package it
  depends on, or a root file that reruns everything (`package.json`, `bun.lock`, `bunfig.toml`, `tsconfig.base.json`,
  `.oxlintrc.json`, `turbo.json`, `.github/workflows/ci.yml`). A push to main runs every check.
- From the repo root, `bun run typecheck`, `bun run lint` and `bun run test` run that check in every package.
- A release workflow reuses the CI file: `jobs: { check: { uses: ./.github/workflows/ci.yml } }`.
