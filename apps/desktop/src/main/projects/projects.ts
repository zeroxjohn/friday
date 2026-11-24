// Projects: folders on this machine that a board's agents run in (docs/project-boards.md §2.1, §6, §7). A project is
// found by its folder, not by an id: picking the same folder twice gives the same project (t3code ProjectService.ts:686).
// git is optional. When the folder is a git repo, its origin URL (repo_key) and first commit (root_commit) are kept as
// fingerprints, so a moved folder can be found again and checked before friday trusts it (Relink, §7.1).
import { randomBytes } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { ProjectSummary, RelinkResult } from '../../bridge/types'
import { gitMaybe, identify } from './git'

export type SettingSource = 'user' | 'project' | 'local'

export interface ProjectSettings {
  /**
   * The Claude Code settings an agent in this project loads (John, 2026-11-24: user, project and local). user is the
   * person's own ~/.claude settings and MCP servers; project and local are the repo's CLAUDE.md, .claude/ and .mcp.json.
   */
  settingSources: SettingSource[]
  /** Ignored files that a new worktree gets a copy of (a checkout has no .env). Paths relative to the repo root. */
  worktreeCopy: string[]
}

export const DEFAULT_SETTINGS: ProjectSettings = { settingSources: ['user', 'project', 'local'], worktreeCopy: ['.env', '.env.local'] }

export interface ProjectRow {
  id: string; title: string; root_path: string; repo_key: string | null; root_commit: string | null; settings: string
  created_at: number; updated_at: number; missing_at: number | null; archived_at: number | null
}

const newId = () => Date.now().toString(36) + randomBytes(5).toString('hex')

const isDir = (p: string) => {
  try { return statSync(p).isDirectory() } catch { return false }
}

export class Projects {
  constructor(private db: () => DatabaseSync, private now: () => number = Date.now) {}

  row(id: string): ProjectRow | null {
    return (this.db().prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined) ?? null
  }

  rows(): ProjectRow[] {
    return this.db().prepare('SELECT * FROM projects WHERE archived_at IS NULL ORDER BY title COLLATE NOCASE, created_at').all() as unknown as ProjectRow[]
  }

  forBoard(boardId: string): ProjectRow | null {
    const r = this.db().prepare('SELECT project_id FROM boards WHERE id = ?').get(boardId) as { project_id: string | null } | undefined
    return r?.project_id ? this.row(r.project_id) : null
  }

  settings(p: ProjectRow): ProjectSettings {
    let s: Partial<ProjectSettings> = {}
    try { s = JSON.parse(p.settings) as Partial<ProjectSettings> } catch { /* a broken value falls back to the defaults */ }
    return {
      settingSources: Array.isArray(s.settingSources) ? s.settingSources.filter((x): x is SettingSource => ['user', 'project', 'local'].includes(x)) : DEFAULT_SETTINGS.settingSources,
      worktreeCopy: Array.isArray(s.worktreeCopy) ? s.worktreeCopy.filter((x) => typeof x === 'string') : DEFAULT_SETTINGS.worktreeCopy,
    }
  }

  /** Folders outside root_path that the project also covers (project_folders). */
  folders(projectId: string): string[] {
    return (this.db().prepare('SELECT path FROM project_folders WHERE project_id = ? ORDER BY path').all(projectId) as { path: string }[]).map((r) => r.path)
  }

  /**
   * The project for the folder at path, made on first use. The path is resolved (symlinks, ~ already expanded by the
   * dialog) and must be a folder. A git repo is recorded at the folder picked, not at its top: a project may be a
   * folder inside a repo, or a folder that holds several repos.
   */
  async ensure(path: string): Promise<ProjectRow> {
    let root: string
    try { root = realpathSync(path) } catch { throw new Error('That folder does not exist: ' + path) }
    if (!isDir(root)) throw new Error('That is a file, not a folder: ' + root)
    const found = this.db().prepare('SELECT * FROM projects WHERE root_path = ? AND archived_at IS NULL').get(root) as ProjectRow | undefined
    if (found) return this.clearMissing(found)
    const id = await identify(root)
    const t = this.now()
    const pid = newId()
    this.db().prepare('INSERT INTO projects(id, title, root_path, repo_key, root_commit, settings, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(pid, (basename(root) || root).slice(0, 200), root, id.repoKey, id.rootCommit, JSON.stringify(DEFAULT_SETTINGS), t, t)
    return this.row(pid)!
  }

  /** Looks at the folder: sets missing_at when it is gone, clears it when it is back. Returns the row as it is now. */
  check(p: ProjectRow): ProjectRow {
    const there = isDir(p.root_path)
    if (there && p.missing_at !== null) return this.clearMissing(p)
    if (!there && p.missing_at === null) {
      this.db().prepare('UPDATE projects SET missing_at = ?, updated_at = ? WHERE id = ?').run(this.now(), this.now(), p.id)
      return this.row(p.id)!
    }
    return p
  }

  private clearMissing(p: ProjectRow): ProjectRow {
    if (p.missing_at === null) return p
    this.db().prepare('UPDATE projects SET missing_at = NULL, updated_at = ? WHERE id = ?').run(this.now(), p.id)
    return this.row(p.id)!
  }

  setBoard(boardId: string, projectId: string | null) {
    this.db().prepare('UPDATE boards SET project_id = ? WHERE id = ?').run(projectId, boardId)
  }

  async summary(p: ProjectRow): Promise<ProjectSummary> {
    const row = this.check(p)
    const missing = row.missing_at !== null
    const branch = missing ? null : await gitMaybe(row.root_path, ['symbolic-ref', '--short', '-q', 'HEAD'])
    const git = missing ? row.repo_key !== null || row.root_commit !== null : (await gitMaybe(row.root_path, ['rev-parse', '--is-inside-work-tree'])) === 'true'
    const open = (this.db().prepare("SELECT count(*) AS n FROM worktrees WHERE project_id = ? AND status IN ('creating', 'ready', 'missing')").get(row.id) as { n: number }).n
    return {
      id: row.id, title: row.title, rootPath: row.root_path, repoKey: row.repo_key, git, branch: branch || null, missing,
      openWorktrees: open, createdAt: row.created_at, updatedAt: row.updated_at,
    }
  }

  async summaries(): Promise<ProjectSummary[]> {
    return Promise.all(this.rows().map((p) => this.summary(p)))
  }

  /**
   * Points a project at the folder it moved to. friday accepts the folder when it has the project's origin URL or its
   * first commit. A project without git has no fingerprint, so the person confirms (confirm: true). The caller repairs
   * the worktrees afterwards (WorktreeManager.repair): git rewrites the links between the repo and its worktrees.
   */
  async relink(projectId: string, path: string, confirm = false): Promise<RelinkResult | { ok: true; row: ProjectRow }> {
    const p = this.row(projectId)
    if (!p) return { ok: false, reason: 'not-found', message: 'That project is gone.' }
    let root: string
    try { root = realpathSync(path) } catch { return { ok: false, reason: 'not-found', message: 'That folder does not exist: ' + path } }
    if (!isDir(root)) return { ok: false, reason: 'not-found', message: 'That is a file, not a folder: ' + root }
    const other = this.db().prepare('SELECT id, title FROM projects WHERE root_path = ? AND archived_at IS NULL AND id != ?').get(root, p.id) as { id: string; title: string } | undefined
    if (other) return { ok: false, reason: 'taken', message: 'That folder is already the project “' + other.title + '”.' }
    const id = await identify(root)
    const fingerprinted = p.repo_key !== null || p.root_commit !== null
    if (fingerprinted) {
      const same = (p.repo_key !== null && p.repo_key === id.repoKey) || (p.root_commit !== null && p.root_commit === id.rootCommit)
      if (!same) {
        return {
          ok: false, reason: 'mismatch',
          message: id.git
            ? 'That folder is a different repository' + (id.repoKey ? ' (' + id.repoKey + ')' : '') + '. Pick the folder that has ' + (p.repo_key ?? 'the same history') + '.'
            : 'That folder is not a git repository. Pick the folder that has ' + (p.repo_key ?? 'the project') + '.',
        }
      }
    } else if (!confirm) {
      return { ok: false, reason: 'needs-confirm', message: 'friday cannot check that this is the same folder, because the project has no git history. Use it anyway?' }
    }
    this.db().prepare('UPDATE projects SET root_path = ?, missing_at = NULL, repo_key = coalesce(?, repo_key), root_commit = coalesce(?, root_commit), updated_at = ? WHERE id = ?')
      .run(root, id.repoKey, id.rootCommit, this.now(), p.id)
    return { ok: true, row: this.row(p.id)! }
  }
}
