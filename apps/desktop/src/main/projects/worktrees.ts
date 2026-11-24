// The WorktreeManager: one git worktree per writing subagent (docs/project-boards.md §5, §8.3, §8.4) and how its work
// lands (handoffs/landing-changes.md §7).
//
//   delegate ─▶ create()  git worktree add -b friday/<slug> <userData>/worktrees/<project>/<slug>-<hex> <HEAD>; lock()
//   run ends ─▶ finish()  its edits become one commit on the branch; end_sha; refs/friday/runs/<runId>; unlock()
//   person  ─▶ merge()    dry run (git merge-tree, writes nothing), then refs/friday/pre-merge/<id>, then merge --no-ff
//                         a conflict is worked out in the worktree, never in the person's checkout
//            ─▶ openPr()  push, gh pr create; refreshPr() follows it until merged (exact head SHA) or closed
//            ─▶ discard() uncommitted files to refs/friday/snapshots/<id>, then remove --force and branch -D
//            ─▶ undoMerge() reset --keep to the saved HEAD while the merge is still HEAD, else git revert -m 1
//   friday  ─▶ sweep()    at launch and every 30 min: only what landed or was discarded loses its folder
//
// Nothing deletes a folder that holds work which is not landed, except a Discard the person chose. Size is a warning.
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { DryRun, LandResult, WorktreeStatus, WorktreeStorage, WorktreeSummary } from '../../bridge/types'
import { dirtyPaths, exec, git, gitMaybe, gitOut } from './git'
import type { ProjectRow, Projects } from './projects'

export interface WorktreeRow {
  id: string; project_id: string; board_id: string | null; title: string; repo_path: string; path: string; branch: string
  base_sha: string; end_sha: string | null; target_branch: string | null; merge_sha: string | null; pr_url: string | null
  pr_state: 'open' | 'merged' | 'closed' | null; pre_merge_sha: string | null; conflict: string | null
  status: WorktreeStatus; created_at: number; used_at: number; closed_at: number | null
}

/** What friday asks for when a merge conflicts: an agent that resolves it inside the worktree (the service starts it). */
export type ConflictResolver = (w: WorktreeRow, a: { files: string[]; target: string; prompt: string }) => Promise<string | null>

export interface WorktreeDeps {
  db: () => DatabaseSync
  projects: Projects
  /** Where worktrees live: <userData>/worktrees. Cleanup deletes only inside it. */
  root: string
  /** The gh binary, or null when it is not installed. */
  gh: () => Promise<string | null>
  /** A project's worktrees changed: the page refreshes. */
  changed: () => void
  /** Starts an agent on a conflict; returns its run id, or null when no agent can run. */
  resolveConflict?: ConflictResolver
  /** The size above which storage() warns. */
  maxBytes?: number
  now?: () => number
}

export interface SweepReport { removed: string[]; landed: string[]; orphans: string[]; missing: string[]; skipped: { id: string; why: string }[] }

export const DEFAULT_MAX_BYTES = 20 * 1024 ** 3
const OPEN: WorktreeStatus[] = ['creating', 'ready', 'missing']
const rid = () => Date.now().toString(36) + randomBytes(5).toString('hex')
const hex = (n: number) => randomBytes(n).toString('hex')
/** friday's own commits (snapshots, a worktree's run commit) when git has no identity configured. */
const FRIDAY_ID = { GIT_AUTHOR_NAME: 'friday', GIT_AUTHOR_EMAIL: 'friday@localhost', GIT_COMMITTER_NAME: 'friday', GIT_COMMITTER_EMAIL: 'friday@localhost' }

export const slugOf = (s: string) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'task'

const onDisk = (p: string) => {
  try { return statSync(p).isDirectory() } catch { return false }
}
const lines = (s: string | null) => (s ?? '').split('\n').map((x) => x.trim()).filter(Boolean)

/** The person's identity when git has one, else friday's: a run's commit must never fail for want of user.name. */
async function commitEnv(cwd: string): Promise<NodeJS.ProcessEnv> {
  const name = await gitMaybe(cwd, ['config', 'user.name'])
  const email = await gitMaybe(cwd, ['config', 'user.email'])
  return name && email ? {} : FRIDAY_ID
}

async function run(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const r = await git(cwd, args, { env })
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || 'git ' + args[0] + ' failed')
  return r.stdout.trim()
}

export class WorktreeManager {
  private now: () => number
  /** Worktree ids with a git operation in flight: a second click, or the sweep, is refused meanwhile. */
  private locks = new Set<string>()

  constructor(private d: WorktreeDeps) {
    this.now = d.now ?? Date.now
  }

  // ---------- reading ----------

  row(id: string): WorktreeRow | null {
    return (this.d.db().prepare('SELECT * FROM worktrees WHERE id = ?').get(id) as WorktreeRow | undefined) ?? null
  }

  rows(projectId: string, all = false): WorktreeRow[] {
    const q = all
      ? 'SELECT * FROM worktrees WHERE project_id = ? ORDER BY created_at DESC'
      : `SELECT * FROM worktrees WHERE project_id = ? AND status IN ('creating', 'ready', 'missing') ORDER BY created_at DESC`
    return this.d.db().prepare(q).all(projectId) as unknown as WorktreeRow[]
  }

  /** A run is working in it, or friday is: nothing may merge, discard or remove it. */
  busy(id: string): boolean {
    return this.locks.has(id) || !!this.d.db().prepare("SELECT 1 FROM runs WHERE worktree_id = ? AND status IN ('queued', 'running') LIMIT 1").get(id)
  }

  private lastRun(id: string): string | null {
    return (this.d.db().prepare('SELECT id FROM runs WHERE worktree_id = ? ORDER BY created_at DESC LIMIT 1').get(id) as { id: string } | undefined)?.id ?? null
  }

  async summary(w: WorktreeRow): Promise<WorktreeSummary> {
    const there = onDisk(w.path)
    const stat = await this.diffStat(w, there)
    let conflict: string[] | null = null
    try { conflict = w.conflict ? (JSON.parse(w.conflict) as string[]) : null } catch { conflict = null }
    return {
      id: w.id, projectId: w.project_id, boardId: w.board_id, runId: this.lastRun(w.id), title: w.title, branch: w.branch, path: w.path,
      baseSha: w.base_sha, endSha: w.end_sha, targetBranch: w.target_branch, mergeSha: w.merge_sha, prUrl: w.pr_url, prState: w.pr_state,
      conflictFiles: conflict, undoable: w.status === 'merged' && !!w.pre_merge_sha && !!w.merge_sha, status: w.status,
      onDisk: there, ...stat, createdAt: w.created_at, closedAt: w.closed_at,
    }
  }

  async list(projectId: string, all = false): Promise<WorktreeSummary[]> {
    return Promise.all(this.rows(projectId, all).map((w) => this.summary(w)))
  }

  /** files, +lines, -lines against base_sha: the folder's state when it is on disk (uncommitted edits too), else the branch. */
  private async diffStat(w: WorktreeRow, there: boolean): Promise<{ files: number; additions: number; deletions: number }> {
    const zero = { files: 0, additions: 0, deletions: 0 }
    if (w.status === 'discarded') return zero
    if (there) {
      const out = await gitMaybe(w.path, ['diff', '--numstat', w.base_sha])
      if (out === null) return zero
      const s = numstat(out)
      return { ...s, files: s.files + lines(await gitMaybe(w.path, ['ls-files', '--others', '--exclude-standard'])).length }
    }
    if (!onDisk(w.repo_path)) return zero
    const out = await gitMaybe(w.repo_path, ['diff', '--numstat', w.base_sha, w.end_sha ?? w.branch])
    return out === null ? zero : numstat(out)
  }

  // ---------- making one ----------

  /**
   * A worktree for a writing subagent, from the HEAD of the project's checkout (landing-changes.md §7.2: the code the
   * person sees, not the default branch). Uncommitted edits do not come along (project-boards.md §8.3: warn, base on
   * HEAD); dirtyFiles names them so the caller can say so. target_branch is the branch it will merge back into.
   */
  async create(a: { project: ProjectRow; boardId: string | null; title: string; repoPath?: string }): Promise<{ row: WorktreeRow; dirtyFiles: string[] }> {
    const p = this.d.projects.check(a.project)
    if (p.missing_at !== null) throw new Error('The project folder is missing: ' + p.root_path + '. Relink it first.')
    const repo = await gitMaybe(a.repoPath ?? p.root_path, ['rev-parse', '--show-toplevel'])
    if (!repo) throw new Error('The project folder is not a git repository, so a subagent cannot get its own copy. Use isolation "shared" to let it read only.')
    const base = await gitMaybe(repo, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
    if (!base) throw new Error('The repository has no commits yet. Commit once, so a worktree has something to start from.')
    const target = await gitMaybe(repo, ['symbolic-ref', '--short', '-q', 'HEAD'])
    const dirtyFiles = await dirtyPaths(repo)
    const slug = slugOf(a.title)
    const branch = await this.freeBranch(repo, 'friday/' + slug)
    const dir = join(this.d.root, slugOf(p.title) + '-' + p.id.slice(-6), slug + '-' + hex(4))
    const id = rid()
    const t = this.now()
    this.d.db().prepare(`INSERT INTO worktrees(id, project_id, board_id, title, repo_path, path, branch, base_sha, target_branch, status, created_at, used_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 'creating', ?, ?)`).run(id, p.id, a.boardId, a.title.slice(0, 200), repo, dir, branch, base, target || null, t, t)
    mkdirSync(dirname(dir), { recursive: true })
    const r = await git(repo, ['worktree', 'add', '-b', branch, dir, base])
    if (r.code !== 0) {
      this.d.db().prepare("UPDATE worktrees SET status = 'discarded', closed_at = ? WHERE id = ?").run(this.now(), id)
      if (onDisk(dir) && this.inRoot(dir) && !existsSync(join(dir, '.git'))) rmSync(dir, { recursive: true, force: true })
      throw new Error('git could not make the worktree: ' + (r.stderr || r.stdout).trim())
    }
    for (const f of this.d.projects.settings(p).worktreeCopy) {
      const from = resolve(repo, f), to = resolve(dir, f)
      if (!from.startsWith(repo + sep) || !to.startsWith(dir + sep)) continue
      // only an ignored file: a tracked or untracked one would end up in the subagent's commit
      if ((await git(repo, ['check-ignore', '-q', '--', f])).code !== 0) continue
      try { if (statSync(from).isFile() && !existsSync(to)) { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to) } } catch { /* not there: nothing to copy */ }
    }
    this.d.db().prepare("UPDATE worktrees SET status = 'ready' WHERE id = ?").run(id)
    this.d.changed()
    return { row: this.row(id)!, dirtyFiles }
  }

  private async freeBranch(repo: string, want: string): Promise<string> {
    for (let n = 1; n < 1000; n++) {
      const name = n === 1 ? want : want + '-' + n
      if ((await git(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/' + name])).code !== 0) return name
    }
    return want + '-' + hex(3)
  }

  /** While an agent works in it: git worktree lock, so git (and any other tool) refuses to remove it. */
  async lock(id: string, reason: string) {
    const w = this.row(id)
    if (w && onDisk(w.path)) await git(w.repo_path, ['worktree', 'lock', '--reason', reason.slice(0, 200), w.path])
  }

  async unlock(id: string) {
    const w = this.row(id)
    if (w && onDisk(w.path)) await git(w.repo_path, ['worktree', 'unlock', w.path])
  }

  /** Every uncommitted change in the folder becomes one commit on its branch. Returns HEAD. */
  async commitWork(w: WorktreeRow, message: string): Promise<string> {
    if (await gitMaybe(w.path, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) {
      // a conflict merge in progress: commit only when every conflict is resolved and no marker is left
      const unmerged = [...new Set(lines(await gitMaybe(w.path, ['diff', '--name-only', '--diff-filter=U'])))]
      const marked = unmerged.filter((f) => {
        try { return /^(<{7}|>{7}) /m.test(readFileSync(join(w.path, f), 'utf8')) } catch { return false }
      })
      const staged = (await git(w.path, ['diff', '--cached', '--check'])).stdout.includes('conflict marker')
      if (marked.length || staged) throw new Error('The worktree still has unresolved conflicts' + (marked.length ? ' in ' + marked.join(', ') : '') + '.')
    }
    if ((await dirtyPaths(w.path)).length || (await gitMaybe(w.path, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']))) {
      const env = await commitEnv(w.path)
      await run(w.path, ['add', '-A'])
      await run(w.path, ['commit', '--no-verify', '-q', '-m', message], env)
    }
    return gitOut(w.path, ['rev-parse', 'HEAD'])
  }

  /**
   * Uncommitted files (untracked too) as a commit at refs/friday/snapshots/<id>, made with a temporary index: the
   * folder, its index and its branch do not change (t3code's checkpoint trick). Null when there was nothing to keep.
   */
  async snapshotRef(w: WorktreeRow, why: string): Promise<string | null> {
    if (!onDisk(w.path) || !(await dirtyPaths(w.path)).length) return null
    const idx = join(tmpdir(), 'friday-index-' + hex(6))
    const env = { GIT_INDEX_FILE: idx, ...FRIDAY_ID }
    try {
      await run(w.path, ['read-tree', 'HEAD'], env)
      await run(w.path, ['add', '-A'], env)
      const tree = await run(w.path, ['write-tree'], env)
      const sha = await run(w.path, ['commit-tree', tree, '-p', 'HEAD', '-m', 'friday snapshot (' + why + '): ' + (w.title || w.branch)], env)
      await run(w.path, ['update-ref', 'refs/friday/snapshots/' + w.id, sha])
      return sha
    } finally {
      rmSync(idx, { force: true })
    }
  }

  /** A run in this worktree ended: its edits are committed, end_sha and refs/friday/runs/<runId> mark them. */
  async finish(id: string, runId: string | null): Promise<{ endSha: string | null; summary: WorktreeSummary | null }> {
    const w = this.row(id)
    if (!w) return { endSha: null, summary: null }
    await this.unlock(id)
    let end: string | null = null
    if (onDisk(w.path)) {
      try { end = await this.commitWork(w, 'friday: ' + (w.title || 'subagent work')) } catch { end = await gitMaybe(w.path, ['rev-parse', 'HEAD']) }
    }
    if (end && runId) await git(w.repo_path, ['update-ref', 'refs/friday/runs/' + runId, end])
    this.d.db().prepare('UPDATE worktrees SET end_sha = coalesce(?, end_sha), conflict = NULL, used_at = ? WHERE id = ?').run(end, this.now(), id)
    this.d.changed()
    const row = this.row(id)!
    return { endSha: row.end_sha, summary: await this.summary(row) }
  }

  // ---------- landing ----------

  private async guarded(id: string, fn: (w: WorktreeRow) => Promise<LandResult>, states: WorktreeStatus[] = OPEN): Promise<LandResult> {
    const w = this.row(id)
    if (!w || !states.includes(w.status)) return { ok: false, reason: 'gone', message: 'That worktree is already merged, discarded or gone.' }
    if (this.busy(id)) return { ok: false, reason: 'busy', message: 'An agent or friday is still working in it. Wait for it to finish.' }
    this.locks.add(id)
    try {
      return await fn(w)
    } catch (err) {
      return { ok: false, reason: 'error', message: err instanceof Error ? err.message : String(err) }
    } finally {
      this.locks.delete(id)
      this.d.changed()
    }
  }

  /** The tip a merge or a PR would take: the branch, which finish() keeps current. */
  private tip(w: WorktreeRow) {
    return gitOut(w.repo_path, ['rev-parse', 'refs/heads/' + w.branch])
  }

  /** git merge-tree --write-tree HEAD <branch>: exit 0 clean, 1 conflict. It writes objects only, never the checkout. */
  private async mergeTree(repo: string, tip: string): Promise<{ clean: boolean; files: string[] }> {
    const r = await git(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', tip])
    if (r.code === 0) return { clean: true, files: [] }
    if (r.code === 1) return { clean: false, files: lines(r.stdout).slice(1) }
    throw new Error('git merge-tree failed: ' + (r.stderr || r.stdout).trim() + ' (git 2.38 or newer is needed)')
  }

  async dryRun(id: string): Promise<DryRun> {
    const w = this.row(id)
    if (!w || !OPEN.includes(w.status)) return { clean: false, files: [], target: null, message: 'That worktree is already merged, discarded or gone.' }
    if (!onDisk(w.repo_path)) return { clean: false, files: [], target: null, message: 'The project folder is missing.' }
    const target = await gitMaybe(w.repo_path, ['symbolic-ref', '--short', '-q', 'HEAD'])
    const r = await this.mergeTree(w.repo_path, await this.tip(w))
    this.d.db().prepare('UPDATE worktrees SET conflict = ? WHERE id = ?').run(r.clean ? null : JSON.stringify(r.files), id)
    const pending = onDisk(w.path) && (await dirtyPaths(w.path)).length > 0
    return {
      clean: r.clean, files: r.files, target,
      message: (r.clean ? 'Clean' : 'Conflict in ' + r.files.join(', ')) + (pending ? ' (uncommitted edits in the worktree are not included)' : ''),
    }
  }

  /**
   * Local merge, merge commit (landing-changes.md §7.3-7.7). Refused, with nothing changed, when the checkout is detached,
   * on another branch than the one the worktree came from, mid-merge, or has uncommitted edits to tracked files (never
   * auto-stash). A dry run comes first. A conflict is merged into the subagent's branch inside its worktree and handed to
   * an agent; the person reviews the new end_sha and clicks Merge again. Before the real merge, the old HEAD is saved at
   * refs/friday/pre-merge/<id> for Undo. After it, the folder goes and the branch is deleted with -d.
   */
  merge(id: string): Promise<LandResult> {
    return this.guarded(id, async (w) => {
      const repo = w.repo_path
      if (!onDisk(repo)) return { ok: false, reason: 'gone', message: 'The project folder is missing. Relink it first.' }
      const target = await gitMaybe(repo, ['symbolic-ref', '--short', '-q', 'HEAD'])
      if (!target) return { ok: false, reason: 'detached', message: 'Your checkout is not on a branch (detached HEAD). Check out ' + (w.target_branch ?? 'a branch') + ' first.' }
      if (w.target_branch && target !== w.target_branch) return { ok: false, reason: 'other-branch', message: 'Your checkout is on ' + target + ', but this work started from ' + w.target_branch + '. Check out ' + w.target_branch + ' to merge it.' }
      for (const marker of ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD']) {
        const p = await gitMaybe(repo, ['rev-parse', '--git-path', marker])
        if (p && existsSync(isAbsolute(p) ? p : join(repo, p))) return { ok: false, reason: 'busy', message: 'Your checkout is in the middle of a merge, rebase or cherry-pick. Finish it first.' }
      }
      if (onDisk(w.path)) {
        if (await gitMaybe(w.path, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) return { ok: false, reason: 'conflict', message: 'The worktree still has a conflict being resolved. Wait for it, then review again.', files: lines(await gitMaybe(w.path, ['diff', '--name-only', '--diff-filter=U'])) }
        await this.commitWork(w, 'friday: ' + (w.title || 'subagent work'))
      }
      const tip = await this.tip(w)
      const tracked = (await git(repo, ['status', '--porcelain=v1', '--untracked-files=no'])).stdout.split('\n').filter(Boolean).map((l) => l.slice(3))
      if (tracked.length) return { ok: false, reason: 'dirty', message: 'Your checkout has uncommitted edits in ' + tracked.length + (tracked.length === 1 ? ' file' : ' files') + '. Commit or stash them first.', files: tracked }
      const touched = lines(await gitOut(repo, ['diff', '--name-only', 'HEAD', tip]))
      const untracked = new Set(await dirtyPaths(repo))
      const blocked = touched.filter((f) => untracked.has(f))
      if (blocked.length) return { ok: false, reason: 'dirty', message: 'Untracked files in your checkout would be overwritten. Move them first.', files: blocked }

      const dry = await this.mergeTree(repo, tip)
      if (!dry.clean) return this.conflict(w, target, dry.files)

      const pre = await gitOut(repo, ['rev-parse', 'HEAD'])
      await run(repo, ['update-ref', 'refs/friday/pre-merge/' + w.id, pre])
      const r = await git(repo, ['merge', '--no-ff', '--no-edit', '-m', 'Merge ' + w.branch + (w.title ? ': ' + w.title : ''), tip], { env: await commitEnv(repo) })
      if (r.code !== 0) {
        await git(repo, ['merge', '--abort'])
        return { ok: false, reason: 'error', message: 'git merge failed after a clean dry run, and was aborted: ' + (r.stderr || r.stdout).trim() }
      }
      const mergeSha = await gitOut(repo, ['rev-parse', 'HEAD'])
      const runId = this.lastRun(w.id)
      if (runId) await git(repo, ['update-ref', 'refs/friday/runs/' + runId, tip])
      this.d.db().prepare("UPDATE worktrees SET status = 'merged', end_sha = ?, target_branch = ?, merge_sha = ?, pre_merge_sha = ?, conflict = NULL, closed_at = ?, used_at = ? WHERE id = ?")
        .run(tip, target, mergeSha, pre, this.now(), this.now(), w.id)
      await this.unlock(w.id)
      await this.removeFolder(this.row(w.id)!, false)
      await git(repo, ['branch', '-d', w.branch])
      return { ok: true, worktree: await this.summary(this.row(w.id)!) }
    })
  }

  /** A conflict: merge the target into the subagent's branch in its worktree and give the markers to an agent. */
  private async conflict(w: WorktreeRow, target: string, files: string[]): Promise<LandResult> {
    this.d.db().prepare('UPDATE worktrees SET conflict = ? WHERE id = ?').run(JSON.stringify(files), w.id)
    const where = files.length === 1 ? files[0] : files.length + ' files'
    if (!onDisk(w.path)) return { ok: false, reason: 'conflict', message: 'The change conflicts with ' + target + ' in ' + where + '. Nothing was merged.', files }
    const r = await git(w.path, ['merge', '--no-edit', target], { env: await commitEnv(w.path) })
    if (r.code === 0) {
      return { ok: false, reason: 'conflict', message: target + ' moved on; friday merged it into the subagent\'s branch cleanly. Review the new change, then merge again.', files }
    }
    const prompt = [
      'friday merged ' + target + ' into this branch (' + w.branch + ') to land your work, and git stopped on conflicts in:',
      ...files.map((f) => '- ' + f),
      '',
      'Resolve every conflict in this worktree: keep both intents where you can, and do not drop the other side\'s changes. ' +
      'Run the checks the repo has for the files you touched. Then stage the files and finish the merge with git commit --no-edit. ' +
      'Do not push, and do not touch any other checkout. When you are done, say in two lines what you kept from each side.',
    ].join('\n')
    const runId = this.d.resolveConflict ? await this.d.resolveConflict(w, { files, target, prompt }).catch(() => null) : null
    return {
      ok: false, reason: 'conflict', files,
      message: 'The change conflicts with ' + target + ' in ' + where + '. Nothing changed in your checkout. ' +
        (runId ? 'An agent is resolving it in the worktree; review the new change when it finishes.' : 'The worktree has the conflict markers to resolve: ' + w.path),
    }
  }

  /**
   * Undo a local merge (§7.7). While the merge commit is still HEAD and the checkout is clean: git reset --keep to the
   * saved HEAD. Otherwise: git revert -m 1, a new commit. The branch comes back at the run's commits either way.
   */
  undoMerge(id: string): Promise<LandResult> {
    return this.guarded(id, async (w) => {
      if (!w.merge_sha || !w.pre_merge_sha) return { ok: false, reason: 'gone', message: 'There is no merge to undo.' }
      const repo = w.repo_path
      if (!onDisk(repo)) return { ok: false, reason: 'gone', message: 'The project folder is missing. Relink it first.' }
      const head = await gitOut(repo, ['rev-parse', 'HEAD'])
      const tracked = (await git(repo, ['status', '--porcelain=v1', '--untracked-files=no'])).stdout.split('\n').filter(Boolean)
      if (head === w.merge_sha && !tracked.length) await run(repo, ['reset', '--keep', w.pre_merge_sha])
      else {
        if (tracked.length) return { ok: false, reason: 'dirty', message: 'Your checkout has uncommitted edits. Commit or stash them, then undo.', files: tracked.map((l) => l.slice(3)) }
        const r = await git(repo, ['revert', '-m', '1', '--no-edit', w.merge_sha], { env: await commitEnv(repo) })
        if (r.code !== 0) {
          await git(repo, ['revert', '--abort'])
          return { ok: false, reason: 'conflict', message: 'git revert conflicts with later commits. Nothing changed.', files: lines(await gitMaybe(repo, ['diff', '--name-only', '--diff-filter=U'])) }
        }
      }
      if (w.end_sha) await git(repo, ['branch', '-f', w.branch, w.end_sha])
      this.d.db().prepare("UPDATE worktrees SET status = 'removed', pre_merge_sha = NULL, merge_sha = NULL, closed_at = ? WHERE id = ?").run(this.now(), w.id)
      return { ok: true, worktree: await this.summary(this.row(w.id)!) }
    }, ['merged'])
  }

  /** Pushes the branch to origin and opens a pull request with gh against origin's default branch (§7.9). */
  openPr(id: string): Promise<LandResult> {
    return this.guarded(id, async (w) => {
      const repo = w.repo_path
      if (!onDisk(repo)) return { ok: false, reason: 'gone', message: 'The project folder is missing. Relink it first.' }
      if (w.pr_url && w.pr_state === 'open') return { ok: true, worktree: await this.summary(w), url: w.pr_url }
      if (!(await gitMaybe(repo, ['remote', 'get-url', 'origin']))) return { ok: false, reason: 'no-remote', message: 'The repository has no origin remote to push to.' }
      const gh = await this.d.gh()
      if (!gh) return { ok: false, reason: 'no-gh', message: 'The GitHub CLI (gh) is not installed. Install it with “brew install gh”, then sign in with “gh auth login”.' }
      if (onDisk(w.path)) await this.commitWork(w, 'friday: ' + (w.title || 'subagent work'))
      const tip = await this.tip(w)
      const push = await git(repo, ['push', '-u', 'origin', 'refs/heads/' + w.branch + ':refs/heads/' + w.branch], { timeoutMs: 120_000 })
      if (push.code !== 0) return { ok: false, reason: 'error', message: 'git push failed: ' + (push.stderr || push.stdout).trim() }
      const head = await gitMaybe(repo, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'])
      const base = head?.replace(/^origin\//, '') || w.target_branch || 'main'
      const board = w.board_id ? (this.d.db().prepare('SELECT title FROM boards WHERE id = ?').get(w.board_id) as { title: string } | undefined)?.title : undefined
      const body = 'Made by a friday subagent' + (board ? ' on the board “' + board + '”' : '') + '.\n\nBranch ' + w.branch + ', from ' + w.base_sha.slice(0, 7) + '.'
      const r = await exec(gh, ['pr', 'create', '--head', w.branch, '--base', base, '--title', w.title || w.branch, '--body', body], repo, { timeoutMs: 120_000 })
      if (r.code !== 0) return { ok: false, reason: 'error', message: 'gh pr create failed: ' + (r.stderr || r.stdout).trim() }
      const url = lines(r.stdout).pop() ?? ''
      const runId = this.lastRun(w.id)
      if (runId) await git(repo, ['update-ref', 'refs/friday/runs/' + runId, tip])
      this.d.db().prepare("UPDATE worktrees SET pr_url = ?, pr_state = 'open', end_sha = ?, used_at = ? WHERE id = ?").run(url, tip, this.now(), w.id)
      return { ok: true, worktree: await this.summary(this.row(w.id)!), url }
    })
  }

  /**
   * Follows an open PR (§7.10, §7.11). Merged with the exact head SHA friday pushed (a squash or rebase merge too): the
   * work has landed, so the folder goes and the branch is deleted with -D (-d refuses after a squash). Merged with
   * another head: the person pushed more, so friday leaves it. Closed: marked, kept.
   */
  async refreshPr(id: string): Promise<void> {
    const w = this.row(id)
    if (!w?.pr_url || w.pr_state !== 'open' || this.busy(id) || !onDisk(w.repo_path)) return
    const gh = await this.d.gh()
    if (!gh) return
    const r = await exec(gh, ['pr', 'view', w.pr_url, '--json', 'state,headRefOid'], w.repo_path, { timeoutMs: 30_000 })
    if (r.code !== 0) return
    let pr: { state?: string; headRefOid?: string }
    try { pr = JSON.parse(r.stdout) as typeof pr } catch { return }
    if (pr.state === 'CLOSED') this.d.db().prepare("UPDATE worktrees SET pr_state = 'closed' WHERE id = ?").run(id)
    if (pr.state !== 'MERGED') return
    this.d.db().prepare("UPDATE worktrees SET pr_state = 'merged' WHERE id = ?").run(id)
    const local = await gitMaybe(w.repo_path, ['rev-parse', '-q', '--verify', 'refs/heads/' + w.branch])
    const here = onDisk(w.path) ? await gitMaybe(w.path, ['rev-parse', 'HEAD']) : local
    if (!pr.headRefOid || pr.headRefOid !== here || (onDisk(w.path) && (await dirtyPaths(w.path)).length)) return
    this.locks.add(id)
    try {
      await this.removeFolder(w, false)
      if (onDisk(w.path)) return
      await git(w.repo_path, ['branch', '-D', w.branch])
      this.d.db().prepare("UPDATE worktrees SET status = 'merged', closed_at = ? WHERE id = ?").run(this.now(), id)
    } finally {
      this.locks.delete(id)
    }
  }

  /**
   * The person throws the work away. Uncommitted files go to refs/friday/snapshots/<id> and the branch tip to
   * refs/friday/discarded/<id> first, so a mistaken click can be recovered; then remove --force and branch -D.
   */
  discard(id: string): Promise<LandResult> {
    return this.guarded(id, async (w) => {
      if (onDisk(w.path)) await this.snapshotRef(w, 'discarded')
      if (onDisk(w.repo_path)) {
        const tip = await gitMaybe(w.repo_path, ['rev-parse', '-q', '--verify', 'refs/heads/' + w.branch])
        if (tip) await git(w.repo_path, ['update-ref', 'refs/friday/discarded/' + w.id, tip])
      }
      await this.unlock(w.id)
      await this.removeFolder(w, true)
      if (onDisk(w.path)) return { ok: false, reason: 'error', message: 'git could not remove the folder ' + w.path + '.' }
      if (onDisk(w.repo_path)) await git(w.repo_path, ['branch', '-D', w.branch])
      this.d.db().prepare("UPDATE worktrees SET status = 'discarded', closed_at = ? WHERE id = ?").run(this.now(), w.id)
      return { ok: true, worktree: await this.summary(this.row(w.id)!) }
    })
  }

  // ---------- folders ----------

  private inRoot(p: string) {
    const rel = relative(resolve(this.d.root), resolve(p))
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
  }

  /** git worktree remove: without --force it refuses a folder with untracked or changed files, which is the point. */
  private async removeFolder(w: WorktreeRow, force: boolean) {
    if (onDisk(w.path) && onDisk(w.repo_path)) {
      const r = await git(w.repo_path, ['worktree', 'remove', ...(force ? ['--force', '--force'] : []), w.path])
      if (r.code !== 0 && force && onDisk(w.path) && this.inRoot(w.path)) rmSync(w.path, { recursive: true, force: true })
    }
    if (onDisk(w.repo_path)) await git(w.repo_path, ['worktree', 'prune'])
  }

  /** Bytes of every open worktree on disk, against the warning limit (§7.12: a warning, never an automatic delete). */
  async storage(): Promise<WorktreeStorage> {
    const rows = this.d.db().prepare("SELECT * FROM worktrees WHERE status IN ('creating', 'ready', 'missing')").all() as unknown as WorktreeRow[]
    const there = rows.filter((w) => onDisk(w.path))
    let bytes = 0
    for (const w of there) bytes += await sizeOf(w.path)
    const landed = (this.d.db().prepare("SELECT * FROM worktrees WHERE status IN ('merged', 'discarded', 'removed') OR pr_state = 'merged'").all() as unknown as WorktreeRow[]).filter((w) => onDisk(w.path)).length
    const maxBytes = this.d.maxBytes ?? DEFAULT_MAX_BYTES
    return { bytes, maxBytes, over: bytes > maxBytes, count: there.length, landed }
  }

  /**
   * The cleanup (§7.11; John's decision 2), at launch, every 30 minutes, and on "Clean up landed worktrees":
   * 1. git worktree prune in every repo friday made worktrees in;
   * 2. an open PR is looked up: merged with friday's exact head SHA, it has landed (refreshPr);
   * 3. a merged, discarded or removed worktree whose folder is still there loses it (no --force: a folder with new
   *    files stays, and the report says why);
   * 4. an open worktree whose folder is gone becomes removed when its branch still has the work, else missing;
   * 5. a folder under the root that no row knows (a crash mid-create, another library) is kept as refs and removed when
   *    git can do it without --force, or left; a folder with no .git is a failed create and is deleted.
   * Nothing with a run working in it is touched, and nothing is removed for its age or size.
   */
  async sweep(): Promise<SweepReport> {
    const rep: SweepReport = { removed: [], landed: [], orphans: [], missing: [], skipped: [] }
    const db = this.d.db()
    const all = db.prepare('SELECT * FROM worktrees').all() as unknown as WorktreeRow[]
    for (const repo of new Set(all.map((w) => w.repo_path))) if (onDisk(repo)) await git(repo, ['worktree', 'prune'])

    for (const w of all.filter((x) => x.pr_state === 'open' && OPEN.includes(x.status))) {
      await this.refreshPr(w.id)
      if (this.row(w.id)?.status === 'merged') rep.landed.push(w.id)
    }

    for (const w0 of all) {
      const w = this.row(w0.id)!
      if (this.busy(w.id)) continue
      const there = onDisk(w.path)
      if ((w.status === 'merged' || w.status === 'discarded' || w.status === 'removed') && there) {
        await this.removeFolder(w, false)
        if (onDisk(w.path)) rep.skipped.push({ id: w.id, why: 'the folder has files git would not remove without --force' })
        else rep.removed.push(w.id)
      } else if ((w.status === 'ready' || w.status === 'creating') && !there) {
        const branch = onDisk(w.repo_path) && (await git(w.repo_path, ['show-ref', '--verify', '--quiet', 'refs/heads/' + w.branch])).code === 0
        db.prepare('UPDATE worktrees SET status = ?, closed_at = ? WHERE id = ?').run(branch ? 'removed' : 'missing', branch ? this.now() : null, w.id)
        rep.missing.push(w.id)
      }
    }

    const known = new Set(all.map((w) => resolve(w.path)))
    for (const group of listDirs(this.d.root)) {
      for (const name of listDirs(join(this.d.root, group))) {
        const dir = join(this.d.root, group, name)
        if (known.has(resolve(dir))) continue
        const why = await this.orphan(dir)
        if (why) rep.skipped.push({ id: dir, why })
        else rep.orphans.push(dir)
      }
      if (!listDirs(join(this.d.root, group)).length) try { rmSync(join(this.d.root, group), { recursive: true, force: true }) } catch { /* in use */ }
    }
    if (rep.removed.length || rep.landed.length || rep.orphans.length || rep.missing.length) this.d.changed()
    return rep
  }

  /** A folder under the root with no row. Returns why it was left alone, or null when it is gone. */
  private async orphan(dir: string): Promise<string | null> {
    if (!this.inRoot(dir)) return 'outside the worktrees folder'
    if (!existsSync(join(dir, '.git'))) {
      rmSync(dir, { recursive: true, force: true })
      return null
    }
    const common = await gitMaybe(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    const repo = common && common.endsWith(sep + '.git') ? dirname(common) : null
    if (!repo || !onDisk(repo)) return 'its repository was not found'
    const key = slugOf(dir.split(sep).pop() ?? 'worktree')
    const head = await gitMaybe(dir, ['rev-parse', '-q', '--verify', 'HEAD'])
    if (head) await git(repo, ['update-ref', 'refs/friday/orphans/' + key, head])
    const r = await git(repo, ['worktree', 'remove', dir])
    if (r.code !== 0) return 'it has uncommitted files; git would remove it only with --force'
    await git(repo, ['worktree', 'prune'])
    return null
  }

  /**
   * After the project folder moved: git worktree repair, run in the repo with every worktree path, rewrites the links
   * both ways (project-boards.md §7.1 step 3). Rows follow the project's new root. Returns how many it repaired.
   */
  async repair(project: ProjectRow, oldRoot: string): Promise<number> {
    const db = this.d.db()
    for (const w of db.prepare('SELECT * FROM worktrees WHERE project_id = ?').all(project.id) as unknown as WorktreeRow[]) {
      if (w.repo_path === oldRoot || w.repo_path.startsWith(oldRoot + sep)) {
        db.prepare('UPDATE worktrees SET repo_path = ? WHERE id = ?').run(project.root_path + w.repo_path.slice(oldRoot.length), w.id)
      }
    }
    const fixed = (db.prepare('SELECT * FROM worktrees WHERE project_id = ?').all(project.id) as unknown as WorktreeRow[]).filter((w) => onDisk(w.path))
    let n = 0
    for (const repo of new Set(fixed.map((w) => w.repo_path))) {
      if (!onDisk(repo)) continue
      const paths = fixed.filter((w) => w.repo_path === repo).map((w) => w.path)
      if ((await git(repo, ['worktree', 'repair', ...paths])).code === 0) n += paths.length
    }
    this.d.changed()
    return n
  }
}

function numstat(out: string) {
  let files = 0, additions = 0, deletions = 0
  for (const line of out.split('\n')) {
    const m = line.match(/^(\d+|-)\t(\d+|-)\t/)
    if (!m) continue
    files++
    additions += m[1] === '-' ? 0 : Number(m[1])
    deletions += m[2] === '-' ? 0 : Number(m[2])
  }
  return { files, additions, deletions }
}

function listDirs(dir: string): string[] {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) } catch { return [] }
}

/** Bytes on disk, by du (a walk of node_modules in node is far slower). 0 when du cannot say. */
async function sizeOf(dir: string): Promise<number> {
  const r = await exec('du', ['-sk', dir], dirname(dir), { timeoutMs: 120_000 })
  const kb = Number(r.stdout.trim().split(/\s+/)[0])
  return Number.isFinite(kb) ? kb * 1024 : 0
}
