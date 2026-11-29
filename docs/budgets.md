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
| startup | `scripts/perf.mjs`: spawn to first frame, median of 7 | local (Electron, display) |

- `node scripts/budgets.mjs` runs build, size, typecheck, lint and test. `node scripts/budgets.mjs zoom startup` runs the local
  benchmarks. Name any stages to run only those.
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
- Time budgets are set for CI's runners (ubuntu-latest). A Mac is faster, so a local pass is not proof of a CI pass.
- CI runs four jobs through Turbo (`turbo.json`). The `checks` job runs this script for build, size, typecheck and lint,
  then `typecheck`, `lint` and `test` of the api and sync packages. Three jobs run the test shards. Each job also has a
  budget in seconds in `.github/workflows/ci.yml` and fails when its checks take longer.
- On a PR, a package's checks run only when the diff can reach the package: a file in the package, a workspace package it
  depends on, or a root file that reruns everything (`package.json`, `bun.lock`, `bunfig.toml`, `tsconfig.base.json`,
  `.oxlintrc.json`, `turbo.json`, `.github/workflows/ci.yml`). A push to main runs every check.
- From the repo root, `bun run typecheck`, `bun run lint` and `bun run test` run that check in every package.
- A release workflow reuses the CI file: `jobs: { check: { uses: ./.github/workflows/ci.yml } }`.
