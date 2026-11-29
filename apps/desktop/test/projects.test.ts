// Project boards in the main process, against real git in temp folders: the migration, Projects (one project per
// folder, relink by fingerprint), the WorktreeManager (create, finish, merge with a dry run, conflicts in the worktree,
// undo, PR with a fake gh, discard, the cleanup), and the coordinator's delegate tool with the replay harness.
// No model runs and no token is spent. Every repo is made here, in tmpdir; nothing outside it is touched.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatEvent } from '../src/bridge/types'
import { fakeFactory } from '../src/main/agents/fake'
import type { OpenOptions, ProviderSession } from '../src/main/agents/protocol'
import { MIGRATIONS } from '../src/main/boards/schema'
import { BoardStore } from '../src/main/boards/store'
import { resolveSessionPlace } from '../src/main/coordinator/cwd'
import { CoordinatorService, type AgentHostLike } from '../src/main/coordinator/service'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { startBoardMcp, type BoardMcp } from '../src/main/mcp/server'
import { BOARD_SERVER } from '../src/main/mcp/tools'
import { normalizeRemote } from '../src/main/projects/git'
import { Projects } from '../src/main/projects/projects'
import { WorktreeManager, type WorktreeRow } from '../src/main/projects/worktrees'

const dirs: string[] = []
const servers: BoardMcp[] = []
afterEach(async () => {
  for (const m of servers.splice(0)) await m.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const temp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d }
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim()

/** A repo with one commit on main, and its own identity: the person's git config is never used. */
function repo(dir: string, files: Record<string, string> = { 'config/queue.ts': 'export const retry = 3\n', 'README.md': 'q\n' }) {
  mkdirSync(dir, { recursive: true })
  g(dir, 'init', '-q', '-b', 'main')
  g(dir, 'config', 'user.name', 'Test')
  g(dir, 'config', 'user.email', 'test@example.com')
  g(dir, 'config', 'commit.gpgsign', 'false')
  for (const [f, t] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), t) }
  g(dir, 'add', '-A')
  g(dir, 'commit', '-q', '-m', 'first')
  return dir
}

function library() {
  const root = temp('friday-proj-')
  const boards = new BoardStore(join(root, 'friday.db'))
  const coord = new CoordinatorStore(() => boards.db)
  const projects = new Projects(() => boards.db)
  let changes = 0
  const resolved: { w: WorktreeRow; files: string[] }[] = []
  const gh = { path: null as string | null }
  const worktrees = new WorktreeManager({
    db: () => boards.db, projects, root: join(root, 'worktrees'), gh: async () => gh.path, changed: () => { changes++ },
    resolveConflict: async (w, a) => { resolved.push({ w, files: a.files }); return 'run-x' },
  })
  return { root, boards, coord, projects, worktrees, resolved, gh, changes: () => changes }
}

describe('the migration', () => {
  it('upgrades a v1 library: links keep their rows and accept code_ref, boards get project_id', () => {
    const root = temp('friday-mig-')
    const path = join(root, 'friday.db')
    const old = new DatabaseSync(path)
    old.exec('BEGIN')
    old.exec(MIGRATIONS[0])
    old.exec('PRAGMA user_version = 1')
    old.prepare("INSERT INTO boards(id, title, created_at, updated_at) VALUES('b1', 'Old', 1, 1)").run()
    old.prepare("INSERT INTO links(id, board_id, from_kind, from_id, to_kind, to_id, role, created_at) VALUES('l1', 'b1', 'message', 'm', 'element', 'e', 'selection', 1)").run()
    old.exec('COMMIT')
    old.close()
    const boards = new BoardStore(path)
    expect((boards.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.length)
    expect(boards.db.prepare('SELECT id, role FROM links').all()).toEqual([{ id: 'l1', role: 'selection' }])
    boards.db.prepare("INSERT INTO links(id, board_id, from_kind, from_id, to_kind, to_id, created_at) VALUES('l2', 'b1', 'element', 'e', 'code_ref', 'c', 2)").run()
    expect(() => boards.db.prepare("INSERT INTO links(id, board_id, from_kind, from_id, to_kind, to_id, created_at) VALUES('l3', 'b1', 'element', 'e', 'nope', 'c', 2)").run()).toThrow()
    expect(boards.get('b1')?.projectId).toBeNull()
    for (const t of ['projects', 'project_folders', 'worktrees', 'code_refs']) expect(boards.db.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(t)).toBeTruthy()
    const cols = (t: string) => (boards.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name)
    expect(cols('sessions')).toContain('cwd')
    expect(cols('runs')).toEqual(expect.arrayContaining(['worktree_id', 'base_sha', 'end_sha']))
    boards.close()
  })
})

describe('projects', () => {
  it('normalizes origin URLs to one key', () => {
    for (const u of ['git@github.com:zeroxjohn/friday.git', 'https://x@github.com/zeroxjohn/friday', 'ssh://git@github.com:22/zeroxjohn/friday.git', 'https://github.com/ZeroxJohn/friday.git/'])
      expect(normalizeRemote(u)).toBe('github.com/zeroxjohn/friday')
  })

  it('one project per folder, with its fingerprints; a project board runs in it with user, project and local settings', async () => {
    const { projects, boards, root } = library()
    const r = repo(join(temp('friday-repo-'), 'shop'))
    g(r, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git')
    const a = await projects.ensure(r)
    const b = await projects.ensure(r + '/')
    expect(b.id).toBe(a.id)
    expect(a.repo_key).toBe('github.com/acme/shop')
    expect(a.root_commit).toBe(g(r, 'rev-list', '--max-parents=0', 'HEAD'))
    const board = boards.create({ title: 'b', projectId: a.id })
    expect(board.projectId).toBe(a.id)
    const place = resolveSessionPlace(board, root, projects)
    expect(place).toMatchObject({ mode: 'project', cwd: a.root_path, settingSources: ['user', 'project', 'local'], missing: false })
    const plain = boards.create({ title: 'c' })
    expect(resolveSessionPlace(plain, root, projects)).toMatchObject({ mode: 'scratch', cwd: join(root, 'scratch', plain.id), settingSources: [] })
    await expect(projects.ensure(join(r, 'README.md'))).rejects.toThrow(/file, not a folder/)
  })

  it('a moved folder goes missing, relinks by its first commit, refuses a different repo, and asks for a folder without git', async () => {
    const { projects } = library()
    const base = temp('friday-move-')
    const r = repo(join(base, 'shop'))
    const p = await projects.ensure(r)
    renameSync(r, join(base, 'shop2'))
    expect((await projects.summary(projects.row(p.id)!)).missing).toBe(true)
    const other = repo(join(base, 'other'), { 'x.txt': 'other history\n' })
    expect(await projects.relink(p.id, other)).toMatchObject({ ok: false, reason: 'mismatch' })
    expect(await projects.relink(p.id, join(base, 'shop2'))).toMatchObject({ ok: true })
    expect((await projects.summary(projects.row(p.id)!)).missing).toBe(false)

    mkdirSync(join(base, 'notes'))
    const plain = await projects.ensure(join(base, 'notes'))
    mkdirSync(join(base, 'notes2'))
    expect(await projects.relink(plain.id, join(base, 'notes2'))).toMatchObject({ ok: false, reason: 'needs-confirm' })
    expect(await projects.relink(plain.id, join(base, 'notes2'), true)).toMatchObject({ ok: true })
  })
})

describe('worktrees', () => {
  async function made(title = 'Implement backoff') {
    const lib = library()
    const r = repo(join(temp('friday-wt-'), 'shop'))
    const project = await lib.projects.ensure(r)
    const board = lib.boards.create({ title: 'b', projectId: project.id })
    const { row, dirtyFiles } = await lib.worktrees.create({ project, boardId: board.id, title })
    return { ...lib, r: project.root_path, project, board, w: row, dirtyFiles }
  }

  it('makes a worktree from HEAD on friday/<slug>, warns about uncommitted files, and finishes with a commit and a run ref', async () => {
    const lib = library()
    const r = repo(join(temp('friday-wt-'), 'shop'))
    writeFileSync(join(r, '.gitignore'), '.env\n')
    g(r, 'add', '.gitignore')
    g(r, 'commit', '-qm', 'ignore .env')
    writeFileSync(join(r, 'README.md'), 'half-written\n')
    writeFileSync(join(r, '.env'), 'SECRET=1\n')
    writeFileSync(join(r, '.env.local'), 'not ignored\n')
    const project = await lib.projects.ensure(r)
    const { row: w, dirtyFiles } = await lib.worktrees.create({ project, boardId: null, title: 'Implement backoff' })
    expect(w.branch).toBe('friday/implement-backoff')
    expect(w.base_sha).toBe(g(r, 'rev-parse', 'HEAD'))
    expect(w.target_branch).toBe('main')
    expect(dirtyFiles.sort()).toEqual(['.env.local', 'README.md'])
    expect(readFileSync(join(w.path, 'README.md'), 'utf8')).toBe('q\n')
    expect(readFileSync(join(w.path, '.env'), 'utf8')).toBe('SECRET=1\n')
    expect(existsSync(join(w.path, '.env.local'))).toBe(false)
    expect(w.path.startsWith(join(lib.root, 'worktrees'))).toBe(true)
    const again = await lib.worktrees.create({ project, boardId: null, title: 'Implement backoff' })
    expect(again.row.branch).toBe('friday/implement-backoff-2')

    writeFileSync(join(w.path, 'config/queue.ts'), 'export const retry = "backoff"\n')
    const done = await lib.worktrees.finish(w.id, 'run1')
    expect(done.endSha).toBe(g(w.path, 'rev-parse', 'HEAD'))
    expect(g(r, 'rev-parse', 'refs/friday/runs/run1')).toBe(done.endSha)
    expect(done.summary).toMatchObject({ files: 1, additions: 1, deletions: 1 })
  })

  it('merges with a merge commit after a clean dry run, saves an undo point, removes the folder and the branch', async () => {
    const t = await made()
    writeFileSync(join(t.w.path, 'config/queue.ts'), 'export const retry = "backoff"\n')
    await t.worktrees.finish(t.w.id, null)
    expect(await t.worktrees.dryRun(t.w.id)).toMatchObject({ clean: true, target: 'main' })
    const before = g(t.r, 'rev-parse', 'HEAD')
    const res = await t.worktrees.merge(t.w.id)
    expect(res).toMatchObject({ ok: true })
    expect(readFileSync(join(t.r, 'config/queue.ts'), 'utf8')).toContain('backoff')
    expect(g(t.r, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3)
    expect(g(t.r, 'rev-parse', 'refs/friday/pre-merge/' + t.w.id)).toBe(before)
    expect(existsSync(t.w.path)).toBe(false)
    expect(g(t.r, 'branch', '--list', t.w.branch)).toBe('')
    const row = t.worktrees.row(t.w.id)!
    expect(row.status).toBe('merged')

    const undo = await t.worktrees.undoMerge(t.w.id)
    expect(undo).toMatchObject({ ok: true })
    expect(g(t.r, 'rev-parse', 'HEAD')).toBe(before)
    expect(g(t.r, 'rev-parse', t.w.branch)).toBe(row.end_sha)
  })

  it('refuses a merge into a dirty checkout, a detached HEAD or another branch, and never stashes', async () => {
    const t = await made()
    writeFileSync(join(t.w.path, 'config/queue.ts'), 'export const retry = "backoff"\n')
    await t.worktrees.finish(t.w.id, null)
    writeFileSync(join(t.r, 'README.md'), 'mine\n')
    expect(await t.worktrees.merge(t.w.id)).toMatchObject({ ok: false, reason: 'dirty', files: ['README.md'] })
    expect(readFileSync(join(t.r, 'README.md'), 'utf8')).toBe('mine\n')
    g(t.r, 'checkout', '-q', 'README.md')
    g(t.r, 'checkout', '-q', '-b', 'other')
    expect(await t.worktrees.merge(t.w.id)).toMatchObject({ ok: false, reason: 'other-branch' })
    g(t.r, 'checkout', '-q', '--detach')
    expect(await t.worktrees.merge(t.w.id)).toMatchObject({ ok: false, reason: 'detached' })
    expect(t.worktrees.row(t.w.id)!.status).toBe('ready')
  })

  it('a conflict leaves the checkout alone: git merges main into the worktree and an agent gets the markers', async () => {
    const t = await made()
    writeFileSync(join(t.w.path, 'config/queue.ts'), 'export const retry = "backoff"\n')
    await t.worktrees.finish(t.w.id, null)
    writeFileSync(join(t.r, 'config/queue.ts'), 'export const retry = 5\n')
    g(t.r, 'commit', '-qam', 'mine')
    const head = g(t.r, 'rev-parse', 'HEAD')
    expect(await t.worktrees.dryRun(t.w.id)).toMatchObject({ clean: false, files: ['config/queue.ts'] })
    const res = await t.worktrees.merge(t.w.id)
    expect(res).toMatchObject({ ok: false, reason: 'conflict', files: ['config/queue.ts'] })
    expect(g(t.r, 'rev-parse', 'HEAD')).toBe(head)
    expect(g(t.r, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(t.w.path, 'config/queue.ts'), 'utf8')).toContain('<<<<<<<')
    expect(t.resolved.map((x) => x.files)).toEqual([['config/queue.ts']])
    // the agent's work is not committed while markers are left
    await expect(t.worktrees.commitWork(t.worktrees.row(t.w.id)!, 'x')).rejects.toThrow(/unresolved/)
    writeFileSync(join(t.w.path, 'config/queue.ts'), 'export const retry = { max: 5, kind: "backoff" }\n')
    await t.worktrees.finish(t.w.id, null)
    expect(await t.worktrees.merge(t.w.id)).toMatchObject({ ok: true })
    expect(readFileSync(join(t.r, 'config/queue.ts'), 'utf8')).toContain('max: 5')
  })

  it('opens a PR with gh against the pushed branch, and cleans up only when the PR merged with that exact head', async () => {
    const t = await made()
    const remote = join(temp('friday-remote-'), 'shop.git')
    g(tmpdir(), 'init', '-q', '--bare', '-b', 'main', remote)
    g(t.r, 'remote', 'add', 'origin', remote)
    g(t.r, 'push', '-q', 'origin', 'main')
    g(t.r, 'remote', 'set-head', 'origin', 'main')
    expect(await t.worktrees.openPr(t.w.id)).toMatchObject({ ok: false, reason: 'no-gh' })
    const bin = temp('friday-gh-')
    const log = join(bin, 'calls.log')
    const state = join(bin, 'state.json')
    t.gh.path = join(bin, 'gh')
    writeFileSync(t.gh.path, `#!/bin/sh
echo "$@" >> "${log}"
if [ "$1 $2" = "pr create" ]; then echo "https://github.com/acme/shop/pull/7"; exit 0; fi
if [ "$1 $2" = "pr view" ]; then cat "${state}"; exit 0; fi
exit 1
`)
    chmodSync(t.gh.path, 0o755)
    writeFileSync(join(t.w.path, 'config/queue.ts'), 'export const retry = "backoff"\n')
    const res = await t.worktrees.openPr(t.w.id)
    expect(res).toMatchObject({ ok: true, url: 'https://github.com/acme/shop/pull/7' })
    const tip = g(t.w.path, 'rev-parse', 'HEAD')
    expect(g(remote, 'rev-parse', 'refs/heads/' + t.w.branch)).toBe(tip)
    expect(readFileSync(log, 'utf8')).toContain('pr create --head friday/implement-backoff --base main')

    writeFileSync(state, JSON.stringify({ state: 'MERGED', headRefOid: 'someone-else-pushed' }))
    await t.worktrees.sweep()
    expect(existsSync(t.w.path)).toBe(true)
    t.boards.db.prepare("UPDATE worktrees SET pr_state = 'open' WHERE id = ?").run(t.w.id)
    writeFileSync(state, JSON.stringify({ state: 'MERGED', headRefOid: tip }))
    const rep = await t.worktrees.sweep()
    expect(rep.landed).toEqual([t.w.id])
    expect(existsSync(t.w.path)).toBe(false)
    expect(g(t.r, 'branch', '--list', t.w.branch)).toBe('')
  })

  it('discard keeps uncommitted files at refs/friday/snapshots and the tip at refs/friday/discarded, then removes both', async () => {
    const t = await made()
    writeFileSync(join(t.w.path, 'new.txt'), 'scratch\n')
    expect(await t.worktrees.discard(t.w.id)).toMatchObject({ ok: true })
    expect(existsSync(t.w.path)).toBe(false)
    expect(g(t.r, 'branch', '--list', t.w.branch)).toBe('')
    expect(g(t.r, 'show', 'refs/friday/snapshots/' + t.w.id + ':new.txt')).toBe('scratch')
    expect(g(t.r, 'rev-parse', 'refs/friday/discarded/' + t.w.id)).toBe(t.w.base_sha)
  })

  it('the cleanup removes only landed or discarded folders, adopts orphans as refs, and leaves open work alone', async () => {
    const t = await made()
    writeFileSync(join(t.w.path, 'config/queue.ts'), 'unmerged work\n')
    // a merged row whose folder removal failed earlier
    const done = await t.worktrees.create({ project: t.project, boardId: null, title: 'Done' })
    t.boards.db.prepare("UPDATE worktrees SET status = 'merged' WHERE id = ?").run(done.row.id)
    // an orphan worktree no row knows, with a commit only it has
    const orphan = join(t.root, 'worktrees', 'shop-x', 'lost-1234')
    g(t.r, 'worktree', 'add', '-q', '-b', 'lost', orphan)
    writeFileSync(join(orphan, 'lost.txt'), 'lost\n')
    g(orphan, 'add', '-A')
    g(orphan, 'commit', '-qm', 'lost work')
    const lost = g(orphan, 'rev-parse', 'HEAD')
    // a failed create: a folder with no .git
    mkdirSync(join(t.root, 'worktrees', 'shop-x', 'half'), { recursive: true })
    const rep = await t.worktrees.sweep()
    expect(rep.removed).toEqual([done.row.id])
    expect(existsSync(done.row.path)).toBe(false)
    expect(existsSync(orphan)).toBe(false)
    expect(g(t.r, 'rev-parse', 'refs/friday/orphans/lost-1234')).toBe(lost)
    expect(existsSync(join(t.root, 'worktrees', 'shop-x'))).toBe(false)
    expect(readFileSync(join(t.w.path, 'config/queue.ts'), 'utf8')).toBe('unmerged work\n')
    expect(t.worktrees.row(t.w.id)!.status).toBe('ready')
    const size = await t.worktrees.storage()
    expect(size).toMatchObject({ count: 1, over: false })
    expect(size.bytes).toBeGreaterThan(0)
  })

  it('a worktree with a running run is busy: no merge, no discard', async () => {
    const t = await made()
    const s = t.coord.ensureSession(t.board.id)
    const run = t.coord.addRun({ sessionId: s.session.id, boardId: t.board.id, kind: 'subagent' })
    t.coord.updateRun(run.id, { status: 'running', worktreeId: t.w.id })
    expect(await t.worktrees.merge(t.w.id)).toMatchObject({ ok: false, reason: 'busy' })
    expect(await t.worktrees.discard(t.w.id)).toMatchObject({ ok: false, reason: 'busy' })
  })

  it('after the project folder moves, relink plus git worktree repair keeps the worktree working', async () => {
    const t = await made()
    const old = t.r
    const moved = old + '-moved'
    renameSync(old, moved)
    const r = await t.projects.relink(t.project.id, moved)
    expect(r.ok).toBe(true)
    expect(await t.worktrees.repair(t.projects.row(t.project.id)!, old)).toBe(1)
    expect(t.worktrees.row(t.w.id)!.repo_path).toBe(moved)
    expect(g(t.w.path, 'status', '--porcelain')).toBe('')
    writeFileSync(join(t.w.path, 'config/queue.ts'), 'after the move\n')
    await t.worktrees.finish(t.w.id, null)
    expect(await t.worktrees.merge(t.w.id)).toMatchObject({ ok: true })
    expect(readFileSync(join(moved, 'config/queue.ts'), 'utf8')).toBe('after the move\n')
  })
})

/** The agent host, replaced: every session gets a replay adapter in this process. */
class FakeHost implements AgentHostLike {
  sessions = new Map<string, ProviderSession>()
  opened: OpenOptions[] = []
  constructor(private scenario: string, private sinkFor: (id: string) => { event: (e: never) => void; approve: (r: never) => Promise<'allow'> }) {}
  async open(o: OpenOptions) {
    this.opened.push(o)
    this.sessions.set(o.sessionId, await fakeFactory(this.scenario).open(o, this.sinkFor(o.sessionId) as never))
  }
  async turn(id: string, input: { text: string; handoff: string | null }) { await this.sessions.get(id)!.turn(input) }
  async interrupt(id: string) { await this.sessions.get(id)?.interrupt() }
  async setModel() {}
  async setPermissionMode() {}
  async close(id: string) { await this.sessions.get(id)?.close(); this.sessions.delete(id) }
  async models() { return [{ id: null, label: 'Default', description: null }] }
}

describe('delegate', () => {
  async function setup() {
    const lib = library()
    const r = repo(join(temp('friday-del-'), 'shop'))
    const project = await lib.projects.ensure(r)
    const events: ChatEvent[] = []
    let service!: CoordinatorService
    const host = new FakeHost('delegate', (sessionId) => ({
      event: (e: never) => service.onHostEvent(sessionId, e),
      approve: async () => 'allow' as const,
    }))
    const m = await startBoardMcp({
      discoveryFile: null,
      dispatch: (c) => (c.sessionId ? service.runBoardTool(c.sessionId, c.name, c.args, c.callId) : Promise.resolve({ text: 'outside', isError: false })),
    })
    servers.push(m)
    service = new CoordinatorService({
      boards: () => lib.boards, coord: () => lib.coord, host: () => host,
      registry: () => ({ launch: async () => ({ executable: '/fake/claude', env: {} }) }),
      cwd: (id) => join(lib.root, 'scratch', id),
      place: (id) => resolveSessionPlace({ id, projectId: lib.boards.get(id)?.projectId ?? null }, lib.root, lib.projects),
      projects: () => lib.projects, worktrees: () => lib.worktrees,
      emit: (e) => events.push(e), emitScene: () => {},
      mcp: (sessionId) => ({ name: BOARD_SERVER, url: m.url, headers: m.headers(sessionId) }),
    })
    const board = lib.boards.create({ title: 'friday: retry backoff', projectId: project.id, elements: [{ id: 'consumer', type: 'rectangle', x: 0, y: 0, width: 160, height: 80, text: 'Consumer' }] })
    return { ...lib, r: project.root_path, project, host, service, board, events, m }
  }

  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10))
    expect(ok()).toBe(true)
  }

  it('the coordinator reads in the project folder; a writer subagent edits in its worktree; the note links to the code', async () => {
    const t = await setup()
    await t.service.send({ boardId: t.board.id, text: 'Change the retry to exponential backoff', selection: ['consumer'] })
    await until(() => t.host.opened.length === 2)
    const [coordinator, sub] = t.host.opened
    expect(coordinator).toMatchObject({ cwd: t.r, settingSources: ['user', 'project', 'local'], disallowedTools: ['mcp__friday-board__plan_submit', 'mcp__friday-board__board_layout'], permissionMode: 'full-access' })
    expect(coordinator).not.toHaveProperty('tools')
    expect(coordinator.instructions).toContain(t.r)
    expect(coordinator.instructions).toMatch(/WebSearch and WebFetch/)
    expect(coordinator.instructions).toMatch(/delegate/)
    expect(coordinator.instructions).not.toContain('You do not edit files here')
    const w = t.worktrees.rows(t.project.id)[0]
    expect(sub).toMatchObject({ cwd: w.path, permissionMode: 'accept-edits', disallowedTools: [], settingSources: ['user', 'project', 'local'] })
    expect(sub.instructions).toContain(w.branch)
    expect(sub.mcp.headers['X-Friday-Session']).not.toBe(coordinator.mcp.headers['X-Friday-Session'])

    const subRun = () => t.boards.db.prepare("SELECT * FROM runs WHERE kind = 'subagent'").get() as { id: string; status: string; worktree_id: string; base_sha: string; end_sha: string | null }
    await until(() => subRun()?.status === 'completed')
    const run = subRun()
    expect(run.worktree_id).toBe(w.id)
    expect(run.base_sha).toBe(w.base_sha)
    expect(run.end_sha).toBe(g(w.path, 'rev-parse', 'HEAD'))
    expect(g(w.path, 'show', 'HEAD:config/queue.ts')).toContain('backoff')
    expect(readFileSync(join(t.r, 'config/queue.ts'), 'utf8')).toBe('export const retry = 3\n')
    expect(g(t.r, 'rev-parse', 'refs/friday/runs/' + run.id)).toBe(run.end_sha)

    const refs = t.boards.db.prepare('SELECT kind, path, commit_sha, start_line, excerpt FROM code_refs ORDER BY created_at').all() as { kind: string; path: string; commit_sha: string; start_line: number; excerpt: string }[]
    expect(refs.find((x) => x.kind === 'range')).toMatchObject({ path: 'config/queue.ts', commit_sha: run.end_sha, start_line: 1 })
    expect(refs.find((x) => x.kind === 'range')?.excerpt).toContain('backoff')
    expect(refs.find((x) => x.kind === 'diff')).toMatchObject({ commit_sha: run.end_sha })
    const links = t.coord.links(t.board.id)
    expect(links.some((l) => l.fromKind === 'element' && l.toKind === 'code_ref' && l.role === 'about')).toBe(true)
    expect(links.some((l) => l.fromKind === 'run' && l.fromId === run.id && l.toKind === 'element' && l.toId === 'consumer')).toBe(true)
    expect(links.some((l) => l.fromKind === 'run' && l.toKind === 'code_ref' && l.role === 'shows')).toBe(true)
    expect(t.host.sessions.size).toBe(1)

    expect(await t.worktrees.merge(w.id)).toMatchObject({ ok: true })
    expect(readFileSync(join(t.r, 'config/queue.ts'), 'utf8')).toContain('backoff')
  })

  it('a board without a project refuses delegate, and outside agents never see the tool', async () => {
    const t = await setup()
    const plain = t.boards.create({ title: 'Queue design', elements: [{ id: 'consumer', type: 'rectangle', x: 0, y: 0, width: 160, height: 80 }] })
    await t.service.send({ boardId: plain.id, text: 'go' })
    await until(() => (t.boards.db.prepare("SELECT status FROM tool_calls WHERE name LIKE '%delegate'").get() as { status: string } | undefined)?.status === 'failed')
    expect(t.worktrees.rows(t.project.id)).toEqual([])
    expect(t.host.opened[0]).toMatchObject({ cwd: join(t.root, 'scratch', plain.id), settingSources: [], disallowedTools: ['mcp__friday-board__delegate', 'mcp__friday-board__plan_submit', 'mcp__friday-board__board_layout'], permissionMode: 'full-access' })

    const list = async (headers: Record<string, string>) => {
      const res = await fetch(t.m.url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })
      return ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((x) => x.name)
    }
    expect(await list(t.m.headers())).not.toContain('delegate')
    expect(await list(t.m.headers('some-session'))).toContain('delegate')
    // the tools that make a board are for outside agents only
    expect(await list(t.m.headers())).toEqual(expect.arrayContaining(['board_create', 'project_board_create']))
    expect(await list(t.m.headers('some-session'))).not.toContain('board_create')
    expect(await list(t.m.headers('some-session'))).not.toContain('project_board_create')
  })

  it('a missing project folder stops the turn with a reason, and a moved folder gets a new native session', async () => {
    const t = await setup()
    renameSync(t.r, t.r + '-gone')
    await t.service.send({ boardId: t.board.id, text: 'hello' })
    await until(() => t.coord.messages(t.coord.session(t.board.id)!.session.id).some((m) => m.role === 'system'))
    expect(t.coord.messages(t.coord.session(t.board.id)!.session.id).find((m) => m.role === 'system')?.text).toMatch(/is missing/)
    expect(t.host.opened).toEqual([])
  })
})
