import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChatApproval, ChatLink, ChatMessage, ChatRun, ChatSnapshot, ChatToolCall, ProviderId, ProviderStatus } from '../../bridge/types'
import type { Editor } from '../canvas/editor'
import { MorphTooltip } from '../components/MorphTooltip'
import { useChat } from './useChat'

const desktop = window.fridayDesktop

interface Props {
  boardId: string | null
  editor: Editor
  selectionCount: number
  onClose: () => void
  onSettings: () => void
}

const PROVIDER_LABEL: Record<ProviderId, string> = { claude: 'Claude Code', codex: 'Codex' }
const MODES = [
  { id: 'ask', label: 'Ask', hint: 'Shell commands and file writes ask you first. Board tools never ask.' },
  { id: 'accept-edits', label: 'Accept edits', hint: 'File edits run without asking. Shell commands still ask.' },
  { id: 'full-access', label: 'Full access', hint: 'Everything runs without asking. Only for a harness you trust.' },
] as const

const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
const money = (n: number) => (n < 0.01 ? '<' + usd.format(0.01) : usd.format(n))

/** What every finished turn in this chat cost, from the runs the panel holds; the stored total when there are none. */
function sumUsage(runs: ChatRun[], stored: ChatSnapshot['usage']): ChatSnapshot['usage'] {
  const acc = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, durationMs: 0 }
  const hasCost = { cost: false, duration: false }
  let any = false
  for (const r of runs) {
    if (r.kind !== 'turn' || !r.usage) continue
    if (r.status !== 'completed' && r.status !== 'failed' && r.status !== 'interrupted') continue
    any = true
    acc.inputTokens += r.usage.inputTokens
    acc.outputTokens += r.usage.outputTokens
    acc.cacheReadTokens += r.usage.cacheReadTokens
    acc.cacheWriteTokens += r.usage.cacheWriteTokens
    if (r.usage.costUsd != null) { acc.costUsd += r.usage.costUsd; hasCost.cost = true }
    if (r.usage.durationMs != null) { acc.durationMs += r.usage.durationMs; hasCost.duration = true }
  }
  return any ? { ...acc, costUsd: hasCost.cost ? acc.costUsd : null, durationMs: hasCost.duration ? acc.durationMs : null } : stored
}
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const tokens = (n: number) => compact.format(n)

/** One chat per board: the coordinator, its tool calls, its subagents and its questions. */
export function ChatPanel({ boardId, editor, selectionCount, onClose, onSettings }: Props) {
  const { snapshot, streamed, loading, error, send } = useChat(boardId)
  const [text, setText] = useState('')
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [models, setModels] = useState<{ id: string | null; label: string }[]>([{ id: null, label: 'Default' }])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const session = snapshot?.session ?? null
  const busy = session?.status === 'starting' || session?.status === 'running' || session?.status === 'awaiting-approval'

  // the stored list says "not installed" until a CLI has been checked once, so check it rather than warn wrongly
  useEffect(() => {
    if (!desktop) return
    let dead = false
    void desktop.providers.list().then((l) => {
      if (dead) return
      setProviders(l)
      if (l.some((s) => !s.checkedAt)) void desktop.providers.check('all').then((c) => { if (!dead) setProviders(c) }).catch(() => {})
    })
    const off = desktop.providers.onChanged((changed) => setProviders((cur) => cur.map((s) => changed.find((c) => c.id === s.id) ?? s)))
    return () => { dead = true; off() }
  }, [])
  const provider = session?.provider ?? 'claude'
  useEffect(() => {
    if (!desktop) return
    void desktop.coordinator.models(provider).then((m) => setModels(m.map((x) => ({ id: x.id, label: x.label })))).catch(() => {})
  }, [provider])

  // follow the bottom while a turn is running, unless the person scrolled up to read
  const stick = useRef(true)
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el || !stick.current) return
    el.scrollTop = el.scrollHeight
  }, [snapshot?.messages.length, Object.keys(streamed).length, snapshot?.toolCalls.length])

  const onScroll = () => {
    const el = listRef.current
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  }

  const configure = useCallback((patch: { provider?: ProviderId; model?: string | null; permissionMode?: 'ask' | 'accept-edits' | 'full-access' }) => {
    if (!boardId || !desktop) return
    void desktop.coordinator.configure({ boardId, ...patch })
  }, [boardId])

  const submit = useCallback(() => {
    const value = text.trim()
    if (!value || busy) return
    setText('')
    stick.current = true
    void send(value, [...editor.selection])
  }, [busy, editor, send, text])

  const highlight = useCallback((links: ChatLink[]) => {
    editor.setLinked(links.filter((l) => l.toKind === 'element').map((l) => l.toId))
  }, [editor])
  const clearHighlight = useCallback(() => editor.setLinked([]), [editor])

  const usage = useMemo(() => sumUsage(snapshot?.runs ?? [], snapshot?.usage ?? null), [snapshot?.runs, snapshot?.usage])
  const blocks = useMemo(() => buildBlocks(snapshot?.messages ?? [], snapshot?.runs ?? [], snapshot?.toolCalls ?? []), [snapshot])
  const linksFor = useCallback((ids: string[], snapshotLinks: ChatLink[]) => snapshotLinks.filter((l) => ids.includes(l.fromId) && l.toKind === 'element'), [])

  const providerStatus = providers.find((p) => p.id === provider)
  const notReady = providerStatus?.checkedAt && (!providerStatus.installed || providerStatus.auth !== 'signed-in')

  return (
    <aside className="chat" aria-label="Coordinator chat">
      <header className="chat-head">
        <div className="chat-title">
          <span className="chat-mark" aria-hidden="true" />
          <span>Coordinator</span>
        </div>
        <MorphTooltip className="chat-actions" aria-label="Chat" side="bottom"
          tools={[
            { id: 'settings', label: settingsOpen ? 'Hide settings' : 'Chat settings', ariaLabel: 'Chat settings', icon: gear },
            { id: 'hide', label: 'Hide chat', shortcut: '⌘⇧C', ariaLabel: 'Hide the chat', icon: closeIcon },
          ]}
          onValueChange={(id) => (id === 'hide' ? onClose() : setSettingsOpen((v) => !v))}
        />
      </header>

      {settingsOpen && (
        <div className="chat-settings">
          {providers.length > 1 && (
            <label className="chat-field">
              <span>Harness</span>
              <select value={provider} onChange={(e) => configure({ provider: e.target.value as ProviderId })}>
                {providers.map((st) => (
                  <option key={st.id} value={st.id}>{PROVIDER_LABEL[st.id]}{!st.installed ? ' (not installed)' : st.auth === 'signed-out' ? ' (signed out)' : ''}</option>
                ))}
              </select>
            </label>
          )}
          <label className="chat-field">
            <span>Model</span>
            <select value={session?.model ?? ''} onChange={(e) => configure({ model: e.target.value || null })}>
              {models.map((m) => <option key={m.id ?? 'default'} value={m.id ?? ''}>{m.label}</option>)}
            </select>
          </label>
          <label className="chat-field">
            <span>Permissions</span>
            <select value={session?.permissionMode ?? 'ask'} onChange={(e) => configure({ permissionMode: e.target.value as 'ask' })}>
              {MODES.map((m) => <option key={m.id} value={m.id} title={m.hint}>{m.label}</option>)}
            </select>
          </label>
          <p className="chat-hint">{MODES.find((m) => m.id === (session?.permissionMode ?? 'ask'))?.hint}</p>
          {session?.permissionMode === 'full-access' && <p className="chat-warn">Full access runs shell commands and writes files without asking.</p>}
        </div>
      )}

      <div className="chat-list" ref={listRef} onScroll={onScroll}>
        {!boardId && <p className="chat-empty">Open a board to talk to its coordinator.</p>}
        {boardId && loading && <p className="chat-empty">Loading the chat…</p>}
        {boardId && !loading && !blocks.length && (
          <div className="chat-empty">
            <p className="chat-empty-title">Ask about this board.</p>
            <p>Select shapes first, then ask a question about them, or ask for a change: “Add a note next to Consumer explaining the retries.”</p>
            <p className="chat-empty-note">
              The coordinator runs on your own {PROVIDER_LABEL[provider]}, with your own sign-in. friday stores the chat in its board library.
            </p>
            {notReady && (
              <p className="chat-warn">
                {PROVIDER_LABEL[provider]} is {providerStatus?.installed ? 'signed out' : 'not installed'}. <button className="chat-link" onClick={onSettings}>Open Settings</button>
              </p>
            )}
          </div>
        )}

        {blocks.map((b) => (
          <section className="chat-turn" key={b.turn.id}>
            {b.user && (
              <MessageRow message={b.user} links={linksFor([b.user.id], snapshot?.links ?? [])} streamed={undefined}
                onHover={highlight} onLeave={clearHighlight} onReveal={(id) => editor.revealElement(id)} />
            )}
            {b.items.map((item) => item.kind === 'message'
              ? <MessageRow key={item.message.id} message={item.message} streamed={item.message.role === 'assistant' ? streamed[item.message.id] : undefined}
                  links={linksFor([item.message.id, ...(item.message.runId ? [item.message.runId] : [])], snapshot?.links ?? [])}
                  onHover={highlight} onLeave={clearHighlight} onReveal={(id) => editor.revealElement(id)} />
              : <ToolRow key={item.tool.id} call={item.tool} />)}
            {b.subagents.map((sub) => (
              <SubagentBlock key={sub.run.id} run={sub.run} messages={sub.messages} toolCalls={sub.tools} streamed={streamed} />
            ))}
            {b.turn.error && <p className="chat-error">{b.turn.error}</p>}
          </section>
        ))}

        {(snapshot?.approvals ?? []).map((a) => (
          <ApprovalCard key={a.id} approval={a} onAnswer={(decision) => void desktop?.coordinator.answer({ approvalId: a.id, decision })} onReveal={() => {}} />
        ))}

        {busy && (
          <p className="chat-working" role="status">
            <span className="chat-dots" aria-hidden="true"><i /><i /><i /></span>
            {session?.status === 'awaiting-approval' ? 'Waiting for your answer' : 'Working'}
          </p>
        )}
        {error && <p className="chat-error">{error}</p>}
      </div>

      <footer className="chat-compose">
        {selectionCount > 0 && (
          <p className="chat-selection">{selectionCount} shape{selectionCount === 1 ? '' : 's'} selected</p>
        )}
        <div className="chat-input">
          <textarea
            value={text}
            rows={Math.min(8, Math.max(1, text.split('\n').length))}
            placeholder={busy ? 'Working…' : 'Ask about this board'}
            aria-label="Message the coordinator"
            data-testid="chat-input"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
              if (e.key === 'Escape' && busy) void desktop?.coordinator.interrupt(boardId!)
              e.stopPropagation()
            }}
          />
          {busy
            ? <button className="chat-send chat-stop" title="Stop  Esc" aria-label="Stop the coordinator" onClick={() => boardId && void desktop?.coordinator.interrupt(boardId)}>{stopIcon}</button>
            : <button className="chat-send" title="Send  ↵" aria-label="Send" data-testid="chat-send" disabled={!text.trim()} onClick={submit}>{sendIcon}</button>}
        </div>
        {usage && (
          <p className="chat-usage" title="What the CLI reports for this chat. A subscription plan bills against its own limits.">
            {usage.costUsd != null && <span>{money(usage.costUsd)}</span>}
            <span>{tokens(usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens)} in · {tokens(usage.outputTokens)} out</span>
            {session?.model && <span className="chat-usage-model">{session.model}</span>}
          </p>
        )}
      </footer>
    </aside>
  )
}

interface Block { turn: ChatRun; user: ChatMessage | null; items: ({ kind: 'message'; message: ChatMessage } | { kind: 'tool'; tool: ChatToolCall })[]; subagents: { run: ChatRun; messages: ChatMessage[]; tools: ChatToolCall[] }[] }

/** Messages, tool calls and subagents grouped into turns, in the order they happened. */
export function buildBlocks(messages: ChatMessage[], runs: ChatRun[], tools: ChatToolCall[]): Block[] {
  const users = messages.filter((m) => m.role === 'user')
  const turns = runs.filter((r) => r.kind === 'turn').sort((a, b) => a.ordinal - b.ordinal)
  const subagents = runs.filter((r) => r.kind === 'subagent')
  const system = messages.filter((m) => m.role === 'system')
  return turns.map((turn, i) => {
    const at = (m: ChatMessage) => m.createdAt
    const turnMessages = messages.filter((m) => m.runId === turn.id && m.role === 'assistant')
    const turnTools = tools.filter((t) => t.runId === turn.id)
    const items = [
      ...turnMessages.map((message) => ({ kind: 'message' as const, message, at: at(message) })),
      ...turnTools.map((tool) => ({ kind: 'tool' as const, tool, at: tool.startedAt })),
    ].sort((a, b) => a.at - b.at).map(({ at: _at, ...rest }) => rest)
    return {
      turn,
      user: users[i] ?? null,
      items,
      subagents: subagents.filter((s) => s.parentRunId === turn.id).map((run) => ({
        run,
        messages: messages.filter((m) => m.runId === run.id && m.role === 'assistant'),
        tools: tools.filter((t) => t.runId === run.id),
      })),
    }
  }).concat(system.length ? [] : [])
}

function MessageRow({ message, streamed, links, onHover, onLeave, onReveal }: {
  message: ChatMessage; streamed?: string; links: ChatLink[]
  onHover: (l: ChatLink[]) => void; onLeave: () => void; onReveal: (id: string) => void
}) {
  const value = streamed ?? message.text
  const isUser = message.role === 'user'
  const chips = links.map((l) => ({ id: l.toId, label: l.anchor?.text ?? l.anchor?.type ?? 'shape', gone: !l.anchor?.text && !l.anchor }))
  return (
    <article className={'chat-msg' + (isUser ? ' chat-msg-user' : '') + (message.role === 'system' ? ' chat-msg-system' : '')}
      data-testid={'chat-message-' + message.role}
      onMouseEnter={() => onHover(links)} onMouseLeave={onLeave}>
      {value && <Markdown text={value} />}
      {isUser && message.selection.length > 0 && (
        <p className="chat-chips">
          {(chips.length ? chips : message.selection.map((id) => ({ id, label: 'shape' }))).map((c) => (
            <button key={c.id} className="chat-chip" title={c.label} onClick={() => onReveal(c.id)}>{c.label}</button>
          ))}
        </p>
      )}
      {!isUser && chips.length > 0 && (
        <p className="chat-chips">
          {chips.map((c) => <button key={c.id} className="chat-chip" title={c.label} onClick={() => onReveal(c.id)}>{c.label}</button>)}
        </p>
      )}
    </article>
  )
}

/** Paragraphs, lists, inline code and fenced code: enough for an answer, with no HTML injection. */
function Markdown({ text }: { text: string }) {
  const parts = text.split(/```/)
  return (
    <div className="chat-text">
      {parts.map((part, i) => i % 2 === 1
        ? <pre key={i} className="chat-code">{part.replace(/^\w*\n/, '')}</pre>
        : part.split(/\n{2,}/).filter(Boolean).map((para, j) => {
            const lines = para.split('\n')
            if (lines.every((l) => /^\s*([-*]|\d+\.)\s/.test(l))) {
              return <ul key={j}>{lines.map((l, k) => <li key={k} dir="auto">{inline(l.replace(/^\s*([-*]|\d+\.)\s/, ''))}</li>)}</ul>
            }
            return <p key={j} dir="auto">{inline(para)}</p>
          }))}
    </div>
  )
}

function inline(text: string) {
  const bits = text.split(/(`[^`]+`)/)
  return bits.map((b, i) => (b.startsWith('`') && b.endsWith('`') && b.length > 2 ? <code key={i}>{b.slice(1, -1)}</code> : b))
}

function ToolRow({ call }: { call: ChatToolCall }) {
  const [open, setOpen] = useState(false)
  const running = call.status === 'running'
  return (
    <div className={'chat-tool' + (call.board ? ' chat-tool-board' : '')} data-status={call.status} data-testid="chat-tool">
      <button className="chat-tool-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="chat-tool-dot" aria-hidden="true" />
        <span className="chat-tool-label">{call.label}</span>
        <span className="chat-tool-summary" dir="auto">{running ? '…' : call.summary}</span>
        {call.sceneRev != null && <span className="chat-tool-rev" title="The board revision this call produced">rev {call.sceneRev}</span>}
      </button>
      {open && (
        <div className="chat-tool-body">
          <p className="chat-tool-title">Input</p>
          <pre className="chat-code">{pretty(call.input)}</pre>
          <p className="chat-tool-title">Output</p>
          <pre className="chat-code">{pretty(call.output)}</pre>
        </div>
      )}
    </div>
  )
}

const pretty = (v: unknown) => {
  if (v == null) return '—'
  if (typeof v === 'string') return v.length > 4000 ? v.slice(0, 4000) + '\n…' : v
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

function SubagentBlock({ run, messages, toolCalls, streamed }: { run: ChatRun; messages: ChatMessage[]; toolCalls: ChatToolCall[]; streamed: Record<string, string> }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="chat-sub" data-status={run.status} data-testid="chat-subagent">
      <button className="chat-sub-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="chat-sub-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="chat-sub-title">{run.title || 'Subagent'}</span>
        <span className="chat-sub-status">{run.status}</span>
      </button>
      {open && (
        <div className="chat-sub-body">
          {messages.map((m) => <Markdown key={m.id} text={streamed[m.id] ?? m.text} />)}
          {toolCalls.map((t) => <ToolRow key={t.id} call={t} />)}
          {run.usage && <p className="chat-hint">{tokens(run.usage.inputTokens + run.usage.outputTokens)} tokens</p>}
        </div>
      )}
    </div>
  )
}

function ApprovalCard({ approval, onAnswer }: { approval: ChatApproval; onAnswer: (d: 'allow' | 'allow-session' | 'deny') => void; onReveal: () => void }) {
  return (
    <div className="chat-approval" role="alertdialog" aria-label={approval.title} data-testid="chat-approval">
      <p className="chat-approval-title">{approval.title}</p>
      <p className="chat-approval-detail" dir="auto">{approval.detail}</p>
      <div className="chat-approval-actions">
        <button className="btn" data-primary="" onClick={() => onAnswer('allow')}>Allow once</button>
        <button className="btn" onClick={() => onAnswer('allow-session')}>Always for this chat</button>
        <button className="btn" data-danger="" onClick={() => onAnswer('deny')}>Deny</button>
      </div>
    </div>
  )
}

const sendIcon = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 8h11M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
const stopIcon = <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" /></svg>
const closeIcon = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
const gear = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" /><path d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
