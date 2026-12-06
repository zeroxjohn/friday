// The coordinator's rows in friday.db: sessions, messages, runs, tool_calls, links (docs/board-model.md §6). friday's
// own copy is the truth; the harness's session store is never read at run time, only resumed through
// sessions.provider_resume. Every write is short and transactional, like BoardStore.
import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { boardToolName } from '../mcp/tools'
import type {
  AnswerCard, ChatLink, ChatMessage, ChatRun, ChatSession, ChatToolCall, ChatUsage, LinkAnchor, PermissionMode, ProviderId, RunStatus,
} from '../../bridge/types'
import type { RoleId, RoleModel } from '../../shared/roles'

/** The role a run ran as, with the model, effort and fast mode it asked for. */
export type RoleModelRun = RoleModel & { role: RoleId }

const id = () => Date.now().toString(36) + randomBytes(6).toString('hex')
const now = () => Date.now()

/** What sessions.provider_resume holds. Only the adapter reads resume.native. */
export interface ResumeState { native: unknown; model: string | null; permissionMode: PermissionMode }

interface SessionRow {
  id: string; board_id: string | null; kind: string; status: string; provider_binding_id: string | null; provider_resume: string | null
  created_at: number; updated_at: number; cwd: string | null; parent_session_id: string | null
}
interface MessageRow { id: string; session_id: string; seq: number; role: string; run_id: string | null; created_at: number; content: string; author: string | null }
interface RunRow {
  id: string; session_id: string; parent_run_id: string | null; board_id: string | null; ordinal: number; kind: string; title: string
  status: string; provider_ref: string | null; base_rev: number | null; end_rev: number | null; created_at: number; started_at: number | null
  ended_at: number | null; result: string | null; worktree_id: string | null; base_sha: string | null; end_sha: string | null
  card_id: string | null; remote: number; author: string | null
}
interface CardRow { id: string; board_id: string; anchor: string; x: number | null; y: number | null; w: number | null; h: number | null; scale: number | null; dismissed_at: number | null; created_at: number; name: string | null; named_turns: number }
interface ToolRow {
  id: string; run_id: string; message_id: string | null; name: string; status: string; input: string; output: string | null
  scene_rev: number | null; started_at: number; ended_at: number | null
}
interface LinkRow {
  id: string; board_id: string; from_kind: string; from_id: string; to_kind: string; to_id: string; role: string; anchor: string | null; created_at: number
}

const parse = <T>(s: string | null, fallback: T): T => {
  if (!s) return fallback
  try { return JSON.parse(s) as T } catch { return fallback }
}

const toSession = (r: SessionRow, provider: ProviderId, resume: ResumeState | null): ChatSession => ({
  id: r.id, boardId: r.board_id ?? '', provider, model: resume?.model ?? null, permissionMode: resume?.permissionMode ?? 'full-access',
  status: (r.status as ChatSession['status']) ?? 'idle', nativeRef: nativeRefOf(resume), error: null, createdAt: r.created_at, updatedAt: r.updated_at,
})

/** The native session id or thread id, as one string, for display and drift checks. */
export function nativeRefOf(resume: ResumeState | null): string | null {
  const n = resume?.native as { kind?: string; sessionId?: string; threadId?: string } | null | undefined
  if (!n) return null
  return n.kind === 'codex' ? n.threadId ?? null : n.sessionId ?? null
}

const toMessage = (r: MessageRow): ChatMessage => {
  const c = parse<{ text?: string; selection?: string[] }>(r.content, {})
  return {
    id: r.id, sessionId: r.session_id, seq: r.seq, role: r.role as ChatMessage['role'], runId: r.run_id, createdAt: r.created_at,
    text: c.text ?? '', streaming: false, selection: c.selection ?? [],
    ...(r.author ? { by: r.author } : {}),
  }
}

const toRun = (r: RunRow): ChatRun => {
  const head = parse<{ title?: string }>(null, {})
  const res = parse<{ usage?: ChatUsage; model?: string | null; error?: string | null; role?: RoleId | null; effort?: string | null; fast?: boolean }>(r.result, {})
  return {
    id: r.id, sessionId: r.session_id, parentRunId: r.parent_run_id, ordinal: r.ordinal, kind: r.kind as ChatRun['kind'],
    title: r.title || head.title || (r.kind === 'subagent' ? 'Subagent' : 'Turn'), status: r.status as RunStatus,
    providerRef: r.provider_ref, baseRev: r.base_rev, endRev: r.end_rev, createdAt: r.created_at, startedAt: r.started_at, endedAt: r.ended_at,
    model: res.model ?? null, role: res.role ?? null, effort: res.effort ?? null, fast: res.fast === true,
    usage: res.usage ?? null, error: res.error ?? null,
    worktreeId: r.worktree_id ?? null, baseSha: r.base_sha ?? null, endSha: r.end_sha ?? null, cardId: r.card_id ?? null,
    ...(r.remote ? { remote: true as const } : {}),
    ...(r.author ? { by: r.author } : {}),
  }
}

const toCard = (r: CardRow): AnswerCard => ({
  id: r.id, boardId: r.board_id, anchor: parse<string[]>(r.anchor, []),
  at: r.x === null || r.y === null ? null : [r.x, r.y], size: r.w === null || r.h === null ? null : [r.w, r.h], scale: r.scale ?? 1, createdAt: r.created_at, dismissed: r.dismissed_at !== null,
  name: r.name ?? null,
})

const toTool = (r: ToolRow, label: string[], board: boolean): ChatToolCall => ({
  id: r.id, runId: r.run_id, messageId: r.message_id, name: r.name, label: label[0], summary: label[1], board,
  status: r.status as ChatToolCall['status'], input: parse<unknown>(r.input, {}), output: parse<unknown>(r.output, null),
  sceneRev: r.scene_rev, startedAt: r.started_at, endedAt: r.ended_at,
})

const toLink = (r: LinkRow): ChatLink => ({
  id: r.id, boardId: r.board_id, fromKind: r.from_kind as ChatLink['fromKind'], fromId: r.from_id,
  toKind: r.to_kind as ChatLink['toKind'], toId: r.to_id, role: r.role, anchor: parse<LinkAnchor | null>(r.anchor, null), createdAt: r.created_at,
})

const KIND_TO_PROVIDER: Record<string, ProviderId> = { claude: 'claude', codex: 'codex', antigravity: 'antigravity' }

/** Everything stored for one board's coordinator chat, plus the writes a turn makes. */
export class CoordinatorStore {
  constructor(private db: () => DatabaseSync) {}

  /** The board's coordinator session row, created on first use. providerBindingId picks the harness (default claude). */
  ensureSession(boardId: string, provider?: ProviderId): { session: ChatSession; resume: ResumeState | null; bindingId: string | null } {
    const existing = this.session(boardId)
    if (existing) return existing
    const binding = provider ? this.bindingFor(provider) : this.anyBinding()
    const sid = id()
    const t = now()
    this.db().prepare("INSERT INTO sessions(id, board_id, kind, title, status, provider_binding_id, created_at, updated_at) VALUES(?, ?, 'coordinator', '', 'idle', ?, ?, ?)")
      .run(sid, boardId, binding, t, t)
    return { session: this.session(boardId)!.session, resume: null, bindingId: binding }
  }

  session(boardId: string): { session: ChatSession; resume: ResumeState | null; bindingId: string | null } | null {
    const r = this.db().prepare("SELECT * FROM sessions WHERE board_id = ? AND kind = 'coordinator' ORDER BY created_at, id LIMIT 1").get(boardId) as SessionRow | undefined
    if (!r) return null
    const binding = r.provider_binding_id ? (this.db().prepare('SELECT provider FROM provider_bindings WHERE id = ?').get(r.provider_binding_id) as { provider: string } | undefined) : undefined
    const provider = KIND_TO_PROVIDER[binding?.provider ?? 'claude'] ?? 'claude'
    const resume = parse<ResumeState | null>(r.provider_resume, null)
    return { session: toSession(r, provider, resume), resume, bindingId: r.provider_binding_id }
  }

  bindingFor(provider: ProviderId): string | null {
    const r = this.db().prepare('SELECT id FROM provider_bindings WHERE provider = ? ORDER BY created_at LIMIT 1').get(provider) as { id: string } | undefined
    return r?.id ?? null
  }

  private anyBinding(): string | null {
    const r = this.db().prepare("SELECT id FROM provider_bindings WHERE provider = 'claude' LIMIT 1").get() as { id: string } | undefined
    return r?.id ?? this.bindingFor('claude')
  }

  setSession(id: string, patch: { status?: ChatSession['status']; bindingId?: string | null; resume?: ResumeState | null; cwd?: string | null }) {
    const sets: string[] = ['updated_at = ?']
    const args: (string | number | null)[] = [now()]
    if (patch.status !== undefined) { sets.push('status = ?'); args.push(patch.status) }
    if (patch.bindingId !== undefined) { sets.push('provider_binding_id = ?'); args.push(patch.bindingId) }
    if (patch.resume !== undefined) { sets.push('provider_resume = ?'); args.push(patch.resume ? JSON.stringify(patch.resume) : null) }
    if (patch.cwd !== undefined) { sets.push('cwd = ?'); args.push(patch.cwd) }
    this.db().prepare(`UPDATE sessions SET ${sets.join(', ')} WHERE id = ?`).run(...args, id)
  }

  /** The folder the session's native CLI session was made in (sessions.cwd): part of that session's identity. */
  sessionCwd(sessionId: string): string | null {
    return (this.db().prepare('SELECT cwd FROM sessions WHERE id = ?').get(sessionId) as { cwd: string | null } | undefined)?.cwd ?? null
  }

  /** A subagent's own conversation: a sessions row of kind 'run' under the coordinator's (docs/project-boards.md §5.1 B). */
  addRunSession(a: { boardId: string; parentSessionId: string; title: string; bindingId: string | null; cwd: string }): string {
    const sid = id()
    const t = now()
    this.db().prepare("INSERT INTO sessions(id, board_id, kind, parent_session_id, title, status, provider_binding_id, cwd, created_at, updated_at) VALUES(?, ?, 'run', ?, ?, 'idle', ?, ?, ?, ?)")
      .run(sid, a.boardId, a.parentSessionId, a.title.slice(0, 200), a.bindingId, a.cwd, t, t)
    return sid
  }

  /** A place in the code (code_refs). The excerpt keeps what it looked like when the file later changes. */
  addCodeRef(a: { projectId: string; kind: 'file' | 'range' | 'symbol' | 'diff'; path: string; repoPath: string; commitSha: string | null; startLine?: number | null; endLine?: number | null; symbol?: string | null; runId?: string | null; excerpt?: string | null }): string {
    const cid = id()
    this.db().prepare('INSERT INTO code_refs(id, project_id, kind, path, repo_path, commit_sha, start_line, end_line, symbol, run_id, excerpt, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(cid, a.projectId, a.kind, a.path, a.repoPath, a.commitSha, a.startLine ?? null, a.endLine ?? null, a.symbol ?? null, a.runId ?? null, a.excerpt ?? null, now())
    return cid
  }

  /** A run's code refs made against its working tree get the commit the run ended at. */
  pinCodeRefs(runId: string, sha: string) {
    this.db().prepare('UPDATE code_refs SET commit_sha = ? WHERE run_id = ? AND commit_sha IS NULL').run(sha, runId)
  }

  codeRef(id: string): Record<string, unknown> | null {
    return (this.db().prepare('SELECT * FROM code_refs WHERE id = ?').get(id) as Record<string, unknown> | undefined) ?? null
  }

  messages(sessionId: string): ChatMessage[] {
    return (this.db().prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY seq').all(sessionId) as unknown as MessageRow[]).map(toMessage)
  }

  runs(sessionId: string): ChatRun[] {
    return (this.db().prepare('SELECT * FROM runs WHERE session_id = ? ORDER BY ordinal, created_at').all(sessionId) as unknown as RunRow[]).map(toRun)
  }

  toolCalls(sessionId: string): ChatToolCall[] {
    const rows = this.db().prepare(`SELECT t.* FROM tool_calls t JOIN runs r ON r.id = t.run_id WHERE r.session_id = ? ORDER BY t.started_at, t.rowid`).all(sessionId) as unknown as ToolRow[]
    return rows.map((r) => toTool(r, describeTool(r.name, r.input, r.output), isBoardTool(r.name)))
  }

  /**
   * The board's chat as the page shows it: every coordinator session of the board, so two devices that each started one
   * before they synced both show (docs/sync.md 4.9). Messages and runs in time order.
   */
  chat(boardId: string): { messages: ChatMessage[]; runs: ChatRun[]; toolCalls: ChatToolCall[]; usage: ChatUsage | null } {
    const db = this.db()
    const ids = (db.prepare("SELECT id FROM sessions WHERE board_id = ? AND kind = 'coordinator' ORDER BY created_at, id").all(boardId) as { id: string }[]).map((s) => s.id)
    if (ids.length === 1) return { messages: this.messages(ids[0]), runs: this.runs(ids[0]), toolCalls: this.toolCalls(ids[0]), usage: this.usage(ids[0]) }
    const usage = ids.map((s) => this.usage(s)).filter((u): u is ChatUsage => u !== null).reduce<ChatUsage | null>((a, u) => (a ? {
      inputTokens: a.inputTokens + u.inputTokens, outputTokens: a.outputTokens + u.outputTokens, cacheReadTokens: a.cacheReadTokens + u.cacheReadTokens,
      cacheWriteTokens: a.cacheWriteTokens + u.cacheWriteTokens, costUsd: a.costUsd === null && u.costUsd === null ? null : (a.costUsd ?? 0) + (u.costUsd ?? 0),
      durationMs: a.durationMs === null && u.durationMs === null ? null : (a.durationMs ?? 0) + (u.durationMs ?? 0),
    } : u), null)
    return {
      messages: ids.flatMap((s) => this.messages(s)).sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq),
      runs: ids.flatMap((s) => this.runs(s)).sort((a, b) => a.createdAt - b.createdAt || a.ordinal - b.ordinal),
      toolCalls: ids.flatMap((s) => this.toolCalls(s)).sort((a, b) => a.startedAt - b.startedAt),
      usage,
    }
  }

  message(id: string): ChatMessage | null {
    const r = this.db().prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined
    return r ? toMessage(r) : null
  }

  run(id: string): ChatRun | null {
    const r = this.db().prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined
    return r ? toRun(r) : null
  }

  link(id: string): ChatLink | null {
    const r = this.db().prepare('SELECT * FROM links WHERE id = ?').get(id) as LinkRow | undefined
    return r ? toLink(r) : null
  }

  links(boardId: string): ChatLink[] {
    return (this.db().prepare('SELECT * FROM links WHERE board_id = ? ORDER BY created_at').all(boardId) as unknown as LinkRow[]).map(toLink)
  }

  addMessage(a: { sessionId: string; role: ChatMessage['role']; text: string; runId?: string | null; selection?: string[]; id?: string }): ChatMessage {
    const db = this.db()
    const next = (db.prepare('SELECT coalesce(max(seq), 0) + 1 AS n FROM messages WHERE session_id = ?').get(a.sessionId) as { n: number }).n
    const mid = a.id ?? id()
    const content = JSON.stringify({ text: a.text, ...(a.selection?.length ? { selection: a.selection } : {}) })
    db.prepare('INSERT INTO messages(id, session_id, seq, role, run_id, created_at, content) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(mid, a.sessionId, next, a.role, a.runId ?? null, now(), content)
    return toMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(mid) as unknown as MessageRow)
  }

  addRun(a: { sessionId: string; boardId: string | null; kind: ChatRun['kind']; parentRunId?: string | null; title?: string; bindingId?: string | null; baseRev?: number | null; cardId?: string | null }): ChatRun {
    const db = this.db()
    const next = (db.prepare('SELECT coalesce(max(ordinal), 0) + 1 AS n FROM runs WHERE session_id = ?').get(a.sessionId) as { n: number }).n
    const rid = id()
    db.prepare(`INSERT INTO runs(id, session_id, parent_run_id, board_id, ordinal, kind, title, status, provider_binding_id, base_rev, card_id, created_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`)
      .run(rid, a.sessionId, a.parentRunId ?? null, a.boardId, next, a.kind, a.title ?? '', a.bindingId ?? null, a.baseRev ?? null, a.cardId ?? null, now())
    return toRun(db.prepare('SELECT * FROM runs WHERE id = ?').get(rid) as unknown as RunRow)
  }

  /** A run's status, timing, scene revisions and result. result merges into what is stored. */
  updateRun(runId: string, patch: { status?: RunStatus; startedAt?: number; endedAt?: number; endRev?: number | null; providerRef?: string | null; model?: string | null; usage?: ChatUsage | null; error?: string | null; title?: string; worktreeId?: string | null; baseSha?: string | null; endSha?: string | null; role?: RoleModelRun }) {
    const db = this.db()
    const row = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRow | undefined
    if (!row) return
    const result = { ...parse<Record<string, unknown>>(row.result, {}) }
    if (patch.model !== undefined) result.model = patch.model
    if (patch.usage !== undefined) result.usage = patch.usage
    if (patch.error !== undefined) result.error = patch.error
    if (patch.role) Object.assign(result, { role: patch.role.role, model: result.model ?? patch.role.model, effort: patch.role.effort, fast: patch.role.fast })
    const sets: string[] = []
    const args: (string | number | null)[] = []
    const set = (col: string, v: string | number | null) => { sets.push(col + ' = ?'); args.push(v) }
    if (patch.status !== undefined) set('status', patch.status)
    if (patch.startedAt !== undefined) set('started_at', patch.startedAt)
    if (patch.endedAt !== undefined) set('ended_at', patch.endedAt)
    if (patch.endRev !== undefined) set('end_rev', patch.endRev)
    if (patch.providerRef !== undefined) set('provider_ref', patch.providerRef)
    if (patch.title !== undefined) set('title', patch.title)
    if (patch.worktreeId !== undefined) set('worktree_id', patch.worktreeId)
    if (patch.baseSha !== undefined) set('base_sha', patch.baseSha)
    if (patch.endSha !== undefined) set('end_sha', patch.endSha)
    if (patch.model !== undefined || patch.usage !== undefined || patch.error !== undefined || patch.role) set('result', JSON.stringify(result))
    if (!sets.length) return
    db.prepare(`UPDATE runs SET ${sets.join(', ')} WHERE id = ?`).run(...args, runId)
  }

  addToolCall(a: { id?: string; runId: string; name: string; input: unknown; messageId?: string | null }): ChatToolCall {
    const tid = a.id ?? id()
    this.db().prepare("INSERT INTO tool_calls(id, run_id, message_id, name, status, input, started_at) VALUES(?, ?, ?, ?, 'running', ?, ?)")
      .run(tid, a.runId, a.messageId ?? null, a.name, JSON.stringify(a.input ?? {}), now())
    return this.toolCall(tid)!
  }

  toolCall(id: string): ChatToolCall | null {
    const r = this.db().prepare('SELECT * FROM tool_calls WHERE id = ?').get(id) as ToolRow | undefined
    return r ? toTool(r, describeTool(r.name, r.input, r.output), isBoardTool(r.name)) : null
  }

  finishToolCall(id: string, patch: { status: ChatToolCall['status']; output: unknown; sceneRev?: number | null }) {
    this.db().prepare('UPDATE tool_calls SET status = ?, output = ?, scene_rev = coalesce(?, scene_rev), ended_at = ? WHERE id = ?')
      .run(patch.status, JSON.stringify(patch.output ?? null), patch.sceneRev ?? null, now(), id)
  }

  addLink(a: { boardId: string; fromKind: ChatLink['fromKind']; fromId: string; toKind: ChatLink['toKind']; toId: string; role: string; anchor: unknown }) {
    const dup = this.db().prepare('SELECT id FROM links WHERE from_kind = ? AND from_id = ? AND to_kind = ? AND to_id = ?').get(a.fromKind, a.fromId, a.toKind, a.toId) as { id: string } | undefined
    if (dup) return
    this.db().prepare('INSERT INTO links(id, board_id, from_kind, from_id, to_kind, to_id, role, anchor, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id(), a.boardId, a.fromKind, a.fromId, a.toKind, a.toId, a.role, a.anchor ? JSON.stringify(a.anchor) : null, now())
  }

  // ---------- answer cards ----------

  /** The board's answer cards, oldest first, hidden ones too (dismissed). */
  cards(boardId: string): AnswerCard[] {
    return (this.db().prepare('SELECT * FROM answer_cards WHERE board_id = ? ORDER BY created_at, rowid').all(boardId) as unknown as CardRow[]).map(toCard)
  }

  card(cardId: string): AnswerCard | null {
    const r = this.db().prepare('SELECT * FROM answer_cards WHERE id = ?').get(cardId) as CardRow | undefined
    return r ? toCard(r) : null
  }

  /** scale: the content scale it starts at (null is 1); a corner resize changes it (resizeCard). */
  addCard(a: { boardId: string; anchor: string[]; scale?: number }): AnswerCard {
    const cid = id()
    const scale = a.scale && a.scale !== 1 ? a.scale : null
    this.db().prepare('INSERT INTO answer_cards(id, board_id, anchor, created_at, scale) VALUES(?, ?, ?, ?, ?)').run(cid, a.boardId, JSON.stringify(a.anchor), now(), scale)
    return this.card(cid)!
  }

  dismissCard(cardId: string): AnswerCard | null {
    this.db().prepare('UPDATE answer_cards SET dismissed_at = coalesce(dismissed_at, ?) WHERE id = ?').run(now(), cardId)
    return this.card(cardId)
  }

  showCard(cardId: string): AnswerCard | null {
    this.db().prepare('UPDATE answer_cards SET dismissed_at = NULL WHERE id = ?').run(cardId)
    return this.card(cardId)
  }

  /**
   * Delete a thread for good: the answer card, its turns and every run under them (subagents, drawing steps), their
   * messages, tool calls and links, and the subagents' own sessions. The board's coordinator session stays: other
   * threads share it. Refused (null) while one of its runs works. Returns the run ids it removed.
   */
  deleteCard(cardId: string): { boardId: string; runIds: string[] } | null {
    const db = this.db()
    const card = db.prepare('SELECT board_id FROM answer_cards WHERE id = ?').get(cardId) as { board_id: string } | undefined
    if (!card) return null
    const runs = db.prepare(`WITH RECURSIVE t(id) AS (SELECT id FROM runs WHERE card_id = ? UNION SELECT r.id FROM runs r JOIN t ON r.parent_run_id = t.id)
      SELECT r.id, r.status FROM runs r JOIN t ON t.id = r.id`).all(cardId) as { id: string; status: string }[]
    if (runs.some((r) => r.status === 'running' || r.status === 'queued')) return null
    const ids = JSON.stringify(runs.map((r) => r.id))
    const inRuns = 'IN (SELECT value FROM json_each(?))'
    db.exec('SAVEPOINT delete_card')
    try {
      const sessions = JSON.stringify((db.prepare(`SELECT id FROM sessions WHERE kind = 'run' AND (id IN (SELECT session_id FROM runs WHERE id ${inRuns})
        OR id IN (SELECT session_id FROM messages WHERE run_id ${inRuns}))`).all(ids, ids) as { id: string }[]).map((s) => s.id))
      const messages = `SELECT id FROM messages WHERE run_id ${inRuns}`, tools = `SELECT id FROM tool_calls WHERE run_id ${inRuns}`
      const linked = (side: 'from' | 'to') => `(${side}_kind = 'run' AND ${side}_id ${inRuns}) OR (${side}_kind = 'message' AND ${side}_id IN (${messages})) OR (${side}_kind = 'tool_call' AND ${side}_id IN (${tools}))`
      db.prepare(`DELETE FROM links WHERE ${linked('from')} OR ${linked('to')}`).run(ids, ids, ids, ids, ids, ids)
      db.prepare(`DELETE FROM tool_calls WHERE run_id ${inRuns}`).run(ids)
      db.prepare(`DELETE FROM messages WHERE run_id ${inRuns}`).run(ids)
      db.prepare(`DELETE FROM runs WHERE id ${inRuns}`).run(ids)
      db.prepare(`DELETE FROM sessions WHERE id ${inRuns}`).run(sessions)
      db.prepare('DELETE FROM answer_cards WHERE id = ?').run(cardId)
      db.exec('RELEASE delete_card')
    } catch (err) {
      db.exec('ROLLBACK TO delete_card; RELEASE delete_card')
      throw err
    }
    return { boardId: card.board_id, runIds: runs.map((r) => r.id) }
  }

  /** A card's completed turns, oldest first: each one's question and its last reply, as stored. */
  cardChain(cardId: string): { question: string; reply: string }[] {
    const rows = this.db().prepare(`SELECT
        (SELECT content FROM messages WHERE run_id = r.id AND role = 'user' ORDER BY seq LIMIT 1) AS q,
        (SELECT content FROM messages WHERE run_id = r.id AND role = 'assistant' ORDER BY seq DESC LIMIT 1) AS a
      FROM runs r WHERE r.card_id = ? AND r.kind = 'turn' AND r.status = 'completed' ORDER BY r.created_at, r.ordinal`).all(cardId) as { q: string | null; a: string | null }[]
    return rows.map((r) => ({ question: parse<{ text?: string }>(r.q, {}).text ?? '', reply: parse<{ text?: string }>(r.a, {}).text ?? '' }))
  }

  /** How many replies the card's name has read. */
  namedTurns(cardId: string): number {
    return (this.db().prepare('SELECT named_turns FROM answer_cards WHERE id = ?').get(cardId) as { named_turns: number } | undefined)?.named_turns ?? 0
  }

  /** Name a card's thread (or keep its name) after the namer read its first turns replies. */
  nameCard(cardId: string, name: string | null, turns: number): AnswerCard | null {
    this.db().prepare('UPDATE answer_cards SET name = ?, named_turns = ? WHERE id = ?').run(name, turns, cardId)
    return this.card(cardId)
  }

  /** Keep the card where the person put it: at is its top-left in board units. */
  moveCard(cardId: string, at: [number, number]): AnswerCard | null {
    this.db().prepare('UPDATE answer_cards SET x = ?, y = ? WHERE id = ? AND dismissed_at IS NULL').run(at[0], at[1], cardId)
    return this.card(cardId)
  }

  /** Keep the card at the size and scale the person resized it to, at at (a resize from the left or top moves it too). */
  resizeCard(cardId: string, at: [number, number], size: [number, number], scale: number): AnswerCard | null {
    this.db().prepare('UPDATE answer_cards SET x = ?, y = ?, w = ?, h = ?, scale = ? WHERE id = ? AND dismissed_at IS NULL').run(at[0], at[1], size[0], size[1], scale, cardId)
    return this.card(cardId)
  }

  /** Sum of every finished turn's usage. */
  usage(sessionId: string): ChatUsage | null {
    const rows = this.db().prepare("SELECT result FROM runs WHERE session_id = ? AND kind = 'turn' AND result IS NOT NULL").all(sessionId) as { result: string }[]
    let total: ChatUsage | null = null
    for (const r of rows) {
      const u = parse<{ usage?: ChatUsage }>(r.result, {}).usage
      if (!u) continue
      total ??= { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null, durationMs: null }
      total.inputTokens += u.inputTokens
      total.outputTokens += u.outputTokens
      total.cacheReadTokens += u.cacheReadTokens
      total.cacheWriteTokens += u.cacheWriteTokens
      if (u.costUsd != null) total.costUsd = (total.costUsd ?? 0) + u.costUsd
      if (u.durationMs != null) total.durationMs = (total.durationMs ?? 0) + u.durationMs
    }
    return total
  }

  /**
   * A turn that was running when friday quit did not finish: say so, instead of leaving it "running" forever. Only this
   * device's own runs: a run from another device (remote, docs/sync.md 4.6) works there, and only that device ends it.
   */
  recover(): number {
    const db = this.db()
    const t = now()
    const runs = db.prepare("UPDATE runs SET status = 'interrupted', ended_at = ?, result = json_set(coalesce(result, '{}'), '$.error', 'friday quit while this run was working') WHERE status IN ('queued', 'running') AND remote = 0").run(t)
    db.prepare("UPDATE tool_calls SET status = 'failed', ended_at = ? WHERE status = 'running' AND run_id IN (SELECT id FROM runs WHERE remote = 0)").run(t)
    db.prepare("UPDATE sessions SET status = 'idle' WHERE status IN ('running', 'starting', 'awaiting-approval')").run()
    return Number(runs.changes ?? 0)
  }

  /** The board's last assistant message, for the sidebar's preview line. */
  lastAssistant(boardId: string): string | null {
    const r = this.db().prepare(`SELECT m.content FROM sessions s JOIN messages m ON m.session_id = s.id
      WHERE s.board_id = ? AND s.kind = 'coordinator' AND m.role = 'assistant' ORDER BY m.created_at DESC, m.seq DESC LIMIT 1`).get(boardId) as { content: string } | undefined
    return r ? parse<{ text?: string }>(r.content, {}).text ?? null : null
  }
}

/**
 * "Run a shell command: npm test". The chat shows these two strings; the full input is on the expanded row. A notebook
 * run names its cells by number and first line, which only its result knows (rawOutput, once it is done).
 */
export function describeTool(name: string, rawInput: string, rawOutput: string | null = null): [string, string] {
  const input = parse<Record<string, unknown>>(rawInput, {})
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
  const one = (t: string, n = 90) => t.replace(/\s+/g, ' ').trim().slice(0, n)
  switch (boardToolName(name) ?? name) {
    case 'board_read': return ['board.read', s('focus').length ? 'focused read' : 'read the board']
    case 'board_apply_patch': return ['board.apply_patch', one(s('summary') || `${Array.isArray(input.put) ? input.put.length : 0} changed, ${Array.isArray(input.del) ? input.del.length : 0} deleted`)]
    case 'board_add_note': return ['board.add_note', one(s('text'))]
    case 'board_add_files': {
      const paths = Array.isArray(input.paths) ? input.paths.map(String) : []
      return ['board.add_files', one(paths.map((p) => p.split('/').pop()).join(', ')) || 'files']
    }
    case 'board_graph':
    case 'board_matrix': {
      const title = typeof (input.spec as { title?: unknown } | undefined)?.title === 'string' ? String((input.spec as { title: string }).title) : ''
      return ['board.' + String(boardToolName(name) ?? name).slice(6), one(title.replace(/\$/g, '') || (s('id') ? 'change ' + s('id') : 'draw a new one'))]
    }
    case 'link': return ['link', Array.isArray(input.elementIds) ? `${input.elementIds.length} elements` : 'elements']
    case 'delegate': return ['delegate', one(s('title') || s('task'))]
    case 'notebook_create': {
      const cells = Array.isArray(input.cells) ? input.cells.length : 0
      return ['notebook.create', one(s('title') + (cells ? ' · ' + cells + (cells === 1 ? ' cell' : ' cells') : '') + (input.run === true ? ', run' : ''))]
    }
    case 'notebook_add_cell': return ['notebook.add_cell', one(s('source')) || 'empty cell']
    case 'notebook_edit': return ['notebook.edit', one(s('source')) || 'empty cell']
    case 'notebook_run': {
      const done = parse<{ step?: unknown } | null>(String(parse<unknown>(rawOutput, '')), null)
      return ['notebook.run', typeof done?.step === 'string' ? one(done.step) : s('cellId') ? 'Run cell ' + s('cellId') : 'Run all code cells']
    }
    case 'notebook_read': return ['notebook.read', s('notebookId')]
    case 'Bash':
    case 'run_command': return ['Run a command', one(s('command') || s('CommandLine'))]
    case 'Read':
    case 'read_file': return ['Read a file', one(s('file_path') || s('Path'))]
    case 'Write':
    case 'write_file': return ['Write a file', one(s('file_path') || s('Path'))]
    case 'Edit':
    case 'edit_file': return ['Edit a file', one(s('file_path') || s('Path'))]
    case 'Glob': return ['Find files', one(s('pattern'))]
    case 'Grep': return ['Search files', one(s('pattern'))]
    case 'WebSearch': return ['Search the web', one(s('query'))]
    case 'WebFetch': return ['Read a web page', one(s('url'))]
    case 'Task':
    case 'Agent': return ['Subagent', one(s('description') || s('prompt'))]
    case 'TodoWrite': return ['Plan', 'update the plan']
    default: return [name, one(JSON.stringify(input))]
  }
}

export const isBoardTool = (name: string) => boardToolName(name) !== null
