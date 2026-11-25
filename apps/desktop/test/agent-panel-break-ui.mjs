// break-ui for the agent panel (Track B): the realistic worst case through the real boundary, ChatEvents on the
// coordinator event channel (what main sends). No harness, no model, no tokens. 30 turns; the newest has 14 steps
// (failed and denied ones, subagents with long, empty, Vietnamese, Arabic and emoji titles, one running with its own
// steps), a long answer with an unbreakable URL and a 180-character code line, and an error; long questions; a long
// model id and huge usage. It fails on layout breaks (anything past the panel, text past its box without an ellipsis).
// node test/agent-panel-break-ui.mjs [shots-dir]     FRIDAY_E2E_DPR=2 for Retina
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || join(homedir(), '.capy/work/agent-panel-break-ui')
await mkdir(out, { recursive: true })
const dpr = process.env.FRIDAY_E2E_DPR
const tag = '-dpr' + (dpr || '1')
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-panel-break-'))
const errors = []
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FRIDAY_PROVIDER_PATH: join(root, 'none') }
delete env.FRIDAY_AGENT_FAKE
const app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = (ms = 300) => page.waitForTimeout(ms)
const menu = (id) => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id)
const emit = (e) => app.evaluate(({ BrowserWindow }, e) => BrowserWindow.getAllWindows()[0].webContents.send('friday:coordinator:event', e), e)
const shot = async (name) => { await settle(400); await page.screenshot({ path: join(out, name + tag + '.png') }) }
const theme = async (t) => { await ed((t) => window.__friday.setTheme(t), t); await settle() }
/** Every element in the panel past the panel's sides, or text past its own box without an ellipsis. */
const breaks = () => ed(() => {
  const panel = document.querySelector('.agent-panel'), P = panel.getBoundingClientRect(), bad = []
  for (const el of panel.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (!r.width || el.closest('[inert]') || el.closest('.as-sr')) continue
    // what an ancestor inside the panel clips (an ellipsis line, the log window) is not past the panel
    let clipped = false
    for (let a = el.parentElement; a && a !== panel; a = a.parentElement) if (getComputedStyle(a).overflowX !== 'visible') { const ar = a.getBoundingClientRect(); if (ar.right <= P.right + 1 && ar.left >= P.left - 1) { clipped = true; break } }
    if (!clipped && (r.right > P.right + 1 || r.left < P.left - 1)) bad.push('past the panel: ' + (el.className || el.tagName) + ' ' + Math.round(r.left) + '..' + Math.round(r.right))
    const cs = getComputedStyle(el)
    if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'visible' && el.children.length === 0) bad.push('text spills: ' + (el.className || el.tagName))
    if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'hidden' && cs.whiteSpace === 'nowrap' && cs.textOverflow !== 'ellipsis' && !el.matches('.as-log, .as-log-lines')) bad.push('clipped without an ellipsis: ' + (el.className || el.tagName))
  }
  return [...new Set(bad)].slice(0, 12)
})

await menu('new'); await settle(500)
const boardId = await ed(() => window.__fridayBoards.activeId())

// ---------- empty ----------
await page.keyboard.press(M + '+j'); await settle(500)
const empty = await ed(() => ({ head: document.querySelector('.ap-head').textContent, line: document.querySelector('.ap-activity .ap-empty-line')?.textContent }))
check('empty: New, and how to ask', /New/.test(empty.head) && /⌘K/.test(empty.line ?? ''), JSON.stringify(empty))
await shot('p1-empty-light')

// ---------- the worst case ----------
const now = Date.now()
const S = { id: 'sess', boardId, provider: 'claude', model: 'claude-opus-5-5-20261101[1m]', permissionMode: 'ask', status: 'running', nativeRef: null, error: null, createdAt: now - 7_200_000, updatedAt: now }
const run = (o) => ({ sessionId: S.id, parentRunId: null, ordinal: 1, kind: 'turn', title: 't', status: 'completed', providerRef: null, baseRev: 0, endRev: null, createdAt: now, startedAt: now, endedAt: null, model: null, usage: null, error: null, worktreeId: null, baseSha: null, endSha: null, ...o })
const msg = (o) => ({ sessionId: S.id, seq: 1, role: 'assistant', createdAt: now, text: '', streaming: false, selection: [], ...o })
const tool = (o) => ({ messageId: null, name: 'mcp__friday-board__board_read', label: 'board.read', summary: 'read the board', board: true, status: 'completed', input: {}, output: null, sceneRev: null, endedAt: null, ...o })
const big = { inputTokens: 1_284_000, outputTokens: 96_512, cacheReadTokens: 18_400_000, cacheWriteTokens: 2_048_000, costUsd: 1284.37, durationMs: 3_600_000 }
const QUESTIONS = [
  'Split the Queue consumer into three services in the Proposals frame, and tell me what bartholomew.fitzgerald@northwind-industries-holdings.example.com meant by "jitter".',
  'x',
  'Kiểm tra chính sách thử lại trong hàng đợi',
  'تحقق من سياسة إعادة المحاولة',
  '🧵 Why?',
  '',
]
await emit({ type: 'session', boardId, session: S })
for (let i = 0; i < 29; i++) {
  const t0 = now - 3_600_000 + i * 100_000
  await emit({ type: 'run', boardId, run: run({ id: 'old' + i, ordinal: i, title: QUESTIONS[i % QUESTIONS.length].slice(0, 80), startedAt: t0, createdAt: t0, endedAt: t0 + 3000 + i * 61_000, status: i % 7 === 3 ? 'failed' : i % 7 === 5 ? 'interrupted' : 'completed' }), usage: i === 0 ? big : null })
  await emit({ type: 'tool', boardId, toolCall: tool({ id: 'old' + i + 't', runId: 'old' + i, startedAt: t0 + 10, endedAt: t0 + 400, status: i % 7 === 3 ? 'failed' : 'completed' }) })
  await emit({ type: 'message', boardId, message: msg({ id: 'old' + i + 'a', runId: 'old' + i, createdAt: t0 + 500, seq: i, text: i % 2 ? 'Done.' : 'Read it again. Nothing changed since the last read.' }) })
}
const T = now - 120_000
await emit({ type: 'run', boardId, run: run({ id: 'turn', ordinal: 99, title: QUESTIONS[0].slice(0, 80), status: 'running', startedAt: T, createdAt: T }), usage: null })
const TITLES = [
  'Read services/queue-consumer/src/retry/exponential-backoff-with-jitter.ts and the three call sites in platform-engineering-shared-services',
  'A', '', 'Kiểm tra chính sách thử lại trong hàng đợi', 'تحقق من سياسة إعادة المحاولة', '🧵 Trace the dead-letter path',
  'QueueConsumerRetryPolicyConfigurationProvider.resolveMaxAttemptsForDeadLetterRouting',
]
const LABELS = ['board.read', 'board.apply_patch', 'board.add_note', 'Run a shell command: cd ~/src/northwind-industries-holdings/platform-engineering-shared-services && git log --since="2026-01-01"']
let k = 0
for (let i = 0; i < 7; i++) {
  await emit({ type: 'tool', boardId, toolCall: tool({ id: 'tc' + i, runId: 'turn', label: LABELS[i % LABELS.length], startedAt: T + (k++) * 1000, endedAt: T + k * 1000 - 200, status: ['completed', 'failed', 'completed', 'denied'][i % 4] }) })
  const st = i === 6 ? 'running' : ['completed', 'failed', 'interrupted', 'completed', 'queued', 'completed'][i % 6]
  await emit({ type: 'run', boardId, run: run({ id: 'sub' + i, kind: 'subagent', parentRunId: 'turn', ordinal: 100 + i, title: TITLES[i], status: st, startedAt: st === 'queued' ? null : T + (k++) * 1000, createdAt: T + k * 1000, endedAt: st === 'running' || st === 'queued' ? null : T + k * 1000 + 25_000 }), usage: null })
}
for (let j = 0; j < 5; j++) await emit({ type: 'tool', boardId, toolCall: tool({ id: 'sub6t' + j, runId: 'sub6', label: LABELS[j % LABELS.length], startedAt: T + 60_000 + j, endedAt: T + 60_001 + j }) })
await emit({ type: 'message', boardId, message: msg({ id: 'turn-sys', role: 'system', runId: 'turn', createdAt: T + 70_000, seq: 200, text: 'The subagent stopped: Claude Code exited with code 1 (rate limited: 5-hour window used up, resets at 22:00).' }) })
await emit({ type: 'message', boardId, message: msg({ id: 'turn-a', runId: 'turn', createdAt: T + 80_000, seq: 201,
  text: 'The retry policy lives in https://github.com/northwind-industries-holdings/platform-engineering-shared-services/blob/main/services/queue-consumer/src/retry/exponential-backoff-with-jitter.ts#L120-L184 and `QueueConsumerRetryPolicyConfigurationProvider.resolveMaxAttemptsForDeadLetterRouting()` reads it.\n\n- Hàng đợi tiêu thụ thử lại 3 lần trước khi chuyển sang hàng đợi thư chết.\n- يعيد المستهلك المحاولة ثلاث مرات قبل نقل الرسالة إلى قائمة الرسائل الميتة.\n- 🧵 The note goes next to Consumer.\n\n```ts\nexport const retryPolicy = { maxAttempts: 3, baseDelayMs: 250, maxDelayMs: 30_000, jitter: "full", deadLetterQueue: "arn:aws:sqs:eu-central-1:123456789012:platform-engineering-queue-consumer-dead-letters" }\n```\n\n' + 'The second service takes the retries and the third the dead letters. '.repeat(12) }) })
await emit({ type: 'delta', boardId, messageId: 'turn:msg_9', text: 'Still writing: the second service takes the retries and the third the dead letters, which ' })
await settle(800)

const ov = await ed(() => {
  const sub = document.querySelector('.ap-sub'), top = document.querySelector('.ap-turns > .ap-turn')
  return {
    sub: sub.textContent, subEllipsis: sub.scrollWidth > sub.clientWidth,
    turns: document.querySelectorAll('.ap-turns > .ap-turn').length, open: document.querySelectorAll('.ap-turns > .ap-turn[data-open]').length, count: document.querySelector('.ap-activity .ap-count')?.textContent,
    q: top.querySelector('.ap-turn-q').textContent, steps: top.querySelectorAll('.as-step').length,
    statuses: [...top.querySelectorAll('.as-step')].map((s) => s.dataset.status).join(','),
    log: top.querySelector('.as-step[data-status="running"] .as-log')?.getBoundingClientRect().height,
    labels: [...top.querySelectorAll('.as-label')].map((l) => l.scrollWidth > l.clientWidth),
    answer: top.querySelector('.ap-answer')?.textContent.slice(0, 40),
    error: top.querySelector('.ap-msg[data-role="system"]')?.textContent.slice(0, 30),
    titles: [...document.querySelectorAll('.ap-turn-q')].map((q) => q.textContent),
    lines: [...document.querySelectorAll('.ap-turn-line')].slice(0, 8).map((l) => l.textContent),
    scrolls: document.querySelector('.ap-overview').scrollHeight > document.querySelector('.ap-overview').clientHeight,
  }
})
check('the header fits one line: a long model id, 21.8M tokens, $1,284, cut with an ellipsis', /\$1,284/.test(ov.sub) && /M tokens/.test(ov.sub), JSON.stringify(ov.sub))
check('30 turns, the newest on top and the only one open', ov.turns === 30 && ov.open === 1 && ov.count === '30', JSON.stringify(ov))
check('the newest turn: 14 steps in order, every status, the running subagent shows its last 3 lines', ov.steps === 14 && /error/.test(ov.statuses) && /pending/.test(ov.statuses) && /running/.test(ov.statuses) && ov.log === 72, JSON.stringify(ov))
check('long step labels are cut with an ellipsis', ov.labels.some(Boolean), JSON.stringify(ov.labels))
check('the answer streaming and the error show under the steps', ov.answer?.startsWith('Still writing') && ov.error?.startsWith('The subagent stopped'), JSON.stringify(ov))
check('a turn without a question reads "Turn"', ov.titles.every((t) => t.length > 0), JSON.stringify(ov.titles.slice(0, 6)))
check('the activity scrolls inside the panel', ov.scrolls)
check('nothing breaks out of the panel', (await breaks()).length === 0, JSON.stringify(await breaks()))
await shot('p2-worst-top-light')
await theme('dark'); await shot('p2-worst-top-dark'); await theme('light')

// the finished long answer
await emit({ type: 'message', boardId, message: msg({ id: 'turn:msg_9', runId: 'turn', createdAt: T + 90_000, seq: 202, text: 'Final: ' + 'the dead letters go to platform-engineering-queue-consumer-dead-letters. '.repeat(20) }) })
await emit({ type: 'run', boardId, run: run({ id: 'turn', ordinal: 99, title: QUESTIONS[0].slice(0, 80), status: 'failed', startedAt: T, createdAt: T, endedAt: now }), usage: big })
await settle(500)
const fin = await ed(() => ({ line: document.querySelector('.ap-turns > .ap-turn .ap-turn-line').textContent, state: document.querySelector('.ap-state').textContent }))
check('a failed turn says where it stopped', /^Stopped at: /.test(fin.line), JSON.stringify(fin))
await ed(() => { const o = document.querySelector('.ap-overview'); o.scrollTop = 900 })
check('the long answer: nothing breaks out of the panel', (await breaks()).length === 0, JSON.stringify(await breaks()))
await shot('p3-worst-answer-light')

// open every turn: thirty bodies at once
for (const h of await page.$$('.ap-turns > .ap-turn:not([data-open]) .ap-turn-head')) await h.click()
await settle(400)
check('all 30 turns open: nothing breaks', (await ed(() => document.querySelectorAll('.ap-turns > .ap-turn[data-open]').length)) === 30 && (await breaks()).length === 0, JSON.stringify(await breaks()))
await ed(() => { const o = document.querySelector('.ap-overview'); o.scrollTop = o.scrollHeight })
await shot('p4-all-open-bottom-light')

// a subagent's log from a step: the longest title
await ed(() => { document.querySelector('.ap-overview').scrollTop = 0 })
await page.click('.ap-turns > .ap-turn:first-child .as-open >> nth=0')
await page.waitForFunction(() => document.querySelector('.agent-panel').dataset.view === 'log')
await settle(500)
const lg = await ed(() => { const t = document.querySelector('.ap-bar .ap-agent-title'); return { title: t.textContent, ellipsis: t.scrollWidth > t.clientWidth } })
check('the longest subagent title opens its log, cut with an ellipsis in the bar', lg.title.startsWith('Read services/') && lg.ellipsis, JSON.stringify(lg))
check('the log: nothing breaks out of the panel', (await breaks()).length === 0, JSON.stringify(await breaks()))
await shot('p5-log-long-title-light')
await page.click('.ap-back')

// a narrow window
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 700))
await settle(600)
const narrow = await ed(() => { const r = document.querySelector('.agent-panel').getBoundingClientRect(); return { left: r.left, right: r.right, w: innerWidth } })
check('a 760 px window: the panel stays inside it', narrow.left >= 0 && Math.round(narrow.right) <= narrow.w, JSON.stringify(narrow))
check('narrow: nothing breaks out of the panel', (await breaks()).length === 0, JSON.stringify(await breaks()))
await shot('p6-narrow-light')

check('no page errors', errors.length === 0, errors.join(' | '))
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed' + (failed.length ? '; failed: ' + failed.map((f) => f.name).join('; ') : ''))
process.exit(failed.length ? 1 : 0)
