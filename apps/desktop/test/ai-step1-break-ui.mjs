// break-ui for AI step 1's UI: the ask box and the agent panel with the realistic worst case. The data enters at
// the real boundary: ChatEvents on the coordinator event channel (what main sends), and real elements on the canvas.
// No harness runs, no model, no tokens. It saves screenshots and prints what it measured; it fails on layout breaks
// (overflow out of the panel, text past its box, the box off screen).
// node test/ai-step1-break-ui.mjs [shots-dir]     FRIDAY_E2E_DPR=2 for Retina
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || join(homedir(), '.capy/work/ai-step1-break-ui')
await mkdir(out, { recursive: true })
const dpr = process.env.FRIDAY_E2E_DPR
const tag = '-dpr' + (dpr || '1')
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-ai-step1-break-'))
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
/** Every element inside root whose box spills past root's, or whose text runs past its own box without an ellipsis. */
const spills = (sel) => ed((sel) => {
  const root = document.querySelector(sel)
  if (!root) return ['missing ' + sel]
  const R = root.getBoundingClientRect(), bad = []
  for (const el of root.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (!r.width || getComputedStyle(el).visibility === 'hidden') continue
    if (el.closest('.ap-log, .ap-overview') && !el.matches('.ap-log, .ap-overview')) {
      const sc = el.closest('.ap-log, .ap-overview').getBoundingClientRect()
      if (r.right > sc.right + 1 || r.left < sc.left - 1) bad.push((el.className || el.tagName) + ' x ' + Math.round(r.left) + '..' + Math.round(r.right))
      continue
    }
    if (r.right > R.right + 1 || r.left < R.left - 1) bad.push((el.className || el.tagName) + ' x ' + Math.round(r.left) + '..' + Math.round(r.right))
  }
  return [...new Set(bad)].slice(0, 12)
}, sel)

// ---------- a board whose shapes have the labels people really write ----------
const LABELS = [
  'Queue consumer (legacy, do not touch until the Q3 migration to the new platform-engineering event bus lands)',
  'x',
  'https://github.com/northwind-industries-holdings/platform-engineering-shared-services/blob/main/services/queue-consumer/src/retry/exponential-backoff-with-jitter.ts',
  'Hàng đợi tiêu thụ',
  'مستهلك قائمة الانتظار',
  '🧵 Dead letters',
  'QueueConsumerRetryPolicyConfigurationProvider',
  'Producer',
  'API gateway',
  'Billing',
  'Auth',
  'Notifications',
]
await menu('new'); await settle(500)
const ids = await ed((labels) => {
  const e = window.__friday
  const base = { angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: true, groupIds: [], locked: false }
  const [ox, oy] = e.screenToWorld(120, 140)
  const out = []
  labels.forEach((t, i) => {
    const id = 'w' + i, x = ox + (i % 4) * 230, y = oy + Math.floor(i / 4) * 130
    e.scene.add({ ...base, id, type: 'rectangle', x, y, width: 200, height: 90 })
    e.scene.add({ ...base, id: id + '-l', type: 'text', x: x + 10, y: y + 32, width: 180, height: 25, text: t, fontSize: 16, fontFamily: 'normal', textAlign: 'center', verticalAlign: 'middle', lineHeight: 1.25, containerId: id })
    out.push(id)
  })
  e.commit?.(); e.invalidate()
  return out
}, LABELS)
await ed(() => window.__fridayBoards.flush())
const boardId = await ed(() => window.__fridayBoards.activeId())

// ---------- empty: no session, nothing selected ----------
await page.keyboard.press(M + '+j'); await settle(400)
const empty = await ed(() => ({ head: document.querySelector('.ap-head').textContent, agents: document.querySelector('.ap-agents .ap-empty-line')?.textContent }))
check('empty: the header says New, the subagents say none yet and how to ask', /New/.test(empty.head) && /None yet/.test(empty.agents) && /⌘K/.test(empty.agents), JSON.stringify(empty))
const boxOf = () => ed(() => {
  const p = document.querySelector('.ask-box'), r = p.getBoundingClientRect(), c = p.querySelector('.ask-ctx-text'), t = p.querySelector('textarea')
  const g = p.querySelector('.ask-ghost')
  return {
    ctx: c.textContent, ctxClipped: c.scrollWidth > c.clientWidth, ghost: g ? [...g.childNodes].filter((n) => !n.matches?.('.ask-tab')).map((n) => n.textContent).join('') : null,
    h: Math.round(r.height), fieldH: t.offsetHeight, scrolls: t.scrollHeight > t.clientHeight, inside: r.top >= 52 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
  }
})
await ed(() => window.__friday.setSelection([]))
await page.keyboard.press(M + '+k'); await page.waitForSelector('.ask-box'); await settle(500)
const whole = await boxOf()
check('no selection: the box says "Whole board" and suggests a summary', whole.ctx === 'Whole board' && whole.ghost === 'Summarize this board', JSON.stringify(whole))
check('no selection: the box stays inside the canvas left of the panel', whole.inside && (await spills('.ask-box')).length === 0, JSON.stringify(await spills('.ask-box')))
await shot('b1-empty-light')
await page.keyboard.press('Escape')

// ---------- many shapes, and one with a very long label ----------
await ed((ids) => window.__friday.setSelection(ids), ids); await settle()
await page.keyboard.press(M + '+k'); await page.waitForSelector('.ask-box'); await settle(500)
const many = await boxOf()
check('12 selected shapes: "12 shapes", one line, no chips', many.ctx === '12 shapes' && many.ghost === 'Explain how these 12 shapes connect' && many.h < 90, JSON.stringify(many))
await shot('b2-many-shapes-light')
await page.keyboard.press('Escape')
for (const [id, name] of [['w0', 'long-label'], ['w2', 'url-label'], ['w4', 'rtl-label']]) {
  await ed((id) => window.__friday.setSelection([id]), id); await settle()
  await page.keyboard.press(M + '+k'); await page.waitForSelector('.ask-box'); await settle(500)
  const one = await boxOf()
  const sp = await spills('.ask-box')
  check(name + ': the context label stays on one line, the suggestion stays short, nothing spills', one.h < 90 && one.ghost.length <= 50 && sp.length === 0, JSON.stringify({ one, sp }))
  if (name === 'long-label') {
    check('long-label: the label is cut with an ellipsis and the suggestion names the type', one.ctxClipped && one.ghost === 'Explain this rectangle', JSON.stringify(one))
    await shot('b2-long-label-light')
    await theme('dark'); await shot('b2-long-label-dark'); await theme('light')
  }
  if (name === 'rtl-label') await shot('b2-rtl-label-light')
  await page.keyboard.press('Escape')
}

// ---------- a very long prompt: the field grows to four lines, then scrolls ----------
await ed(() => window.__friday.setSelection(['w1'])); await settle()
await page.keyboard.press(M + '+k'); await page.waitForSelector('.ask-box')
await page.fill('.ask-box textarea', 'Split the Queue consumer into three services in the Proposals frame and tell me what bartholomew.fitzgerald@northwind-industries-holdings.example.com meant by jitter in https://github.com/northwind-industries-holdings/platform-engineering-shared-services/blob/main/services/queue-consumer/src/retry/exponential-backoff-with-jitter.ts#L120-L184, then QueueConsumerRetryPolicyConfigurationProvider.resolveMaxAttemptsForDeadLetterRouting, Hàng đợi tiêu thụ, مستهلك قائمة الانتظار 🧵')
await settle(800)
const long = await boxOf()
check('a long prompt: the field stops at 88 px and scrolls; the box stays on screen; nothing spills', long.fieldH <= 89 && long.fieldH >= 80 && long.scrolls && long.inside && (await spills('.ask-box')).length === 0, JSON.stringify(long))
await shot('b5-long-prompt-light')
await theme('dark'); await shot('b5-long-prompt-dark'); await theme('light')
await page.keyboard.press('Escape')

// ---------- the worst-case chat, through the event channel ----------
const now = Date.now()
const S = { id: 'sess-worst', boardId, provider: 'claude', model: 'claude-opus-5-5-20261101[1m]', permissionMode: 'ask', status: 'running', nativeRef: null, error: null, createdAt: now - 7_200_000, updatedAt: now }
const run = (o) => ({ sessionId: S.id, parentRunId: null, ordinal: 1, kind: 'turn', title: 't', status: 'running', providerRef: null, baseRev: 0, endRev: null, createdAt: now - 3_700_000, startedAt: now - 3_700_000, endedAt: null, model: null, usage: null, error: null, worktreeId: null, baseSha: null, endSha: null, ...o })
const msg = (o) => ({ sessionId: S.id, seq: 1, role: 'assistant', runId: 'turn1', createdAt: now - 3_600_000, text: '', streaming: false, selection: [], ...o })
const big = { inputTokens: 1_284_000, outputTokens: 96_512, cacheReadTokens: 18_400_000, cacheWriteTokens: 2_048_000, costUsd: 1284.37, durationMs: 3_600_000 }
const TITLES = [
  'Read services/queue-consumer/src/retry/exponential-backoff-with-jitter.ts and the three call sites in platform-engineering-shared-services',
  'A',
  '',
  'Kiểm tra chính sách thử lại trong hàng đợi',
  'تحقق من سياسة إعادة المحاولة',
  '🧵 Trace the dead-letter path',
  'QueueConsumerRetryPolicyConfigurationProvider.resolveMaxAttemptsForDeadLetterRouting',
]
const STATUSES = ['running', 'completed', 'failed', 'interrupted', 'queued', 'completed', 'running']
await emit({ type: 'session', boardId, session: S })
await emit({ type: 'run', boardId, run: run({ id: 'turn0', status: 'completed', endedAt: now - 3_650_000, usage: big }), usage: big })
await emit({ type: 'run', boardId, run: run({ id: 'turn1', title: LABELS[0].slice(0, 80) }), usage: null })
await emit({ type: 'message', boardId, message: msg({ id: 'u1', role: 'user', runId: null, createdAt: now - 3_700_000, seq: 0, selection: ids,
  text: 'Split the Queue consumer into three services in the Proposals frame, and tell me what bartholomew.fitzgerald@northwind-industries-holdings.example.com meant by "jitter".' }) })
await emit({ type: 'tool', boardId, toolCall: { id: 'tc1', runId: 'turn1', messageId: null, name: 'mcp__friday-board__board_read', label: 'board.read', summary: 'read the board', board: true, status: 'completed', input: {}, output: null, sceneRev: 3, startedAt: now - 3_690_000, endedAt: now - 3_689_000 } })
await emit({ type: 'tool', boardId, toolCall: { id: 'tc2', runId: 'turn1', messageId: null, name: 'mcp__friday-board__board_add_note', label: 'board.add_note', summary: 'Retries: 3 (maxAttempts in exponential-backoff-with-jitter.ts), full jitter capped at 30 s, then the dead-letter queue platform-engineering-queue-consumer-dead-letters', board: true, status: 'failed', input: {}, output: null, sceneRev: null, startedAt: now - 3_680_000, endedAt: now - 3_679_000 } })
for (let i = 0; i < 40; i++) {
  const status = STATUSES[i % STATUSES.length]
  const start = now - 3_650_000 + i * 60_000
  await emit({ type: 'run', boardId, run: run({ id: 'sub' + i, kind: 'subagent', parentRunId: 'turn1', ordinal: i + 2, title: TITLES[i % TITLES.length], status, startedAt: status === 'queued' ? null : start,
    endedAt: status === 'running' || status === 'queued' ? null : start + 25_000 + i * 1000, error: status === 'failed' ? 'The subagent stopped: Claude Code exited with code 1 (rate limited: 5-hour window used up, resets at 22:00).' : null }), usage: null })
}
await emit({ type: 'message', boardId, message: msg({ id: 'sub0:m', runId: 'sub0', createdAt: now - 3_640_000, text: 'All three call sites pass maxAttempts: 3. The jitter is full jitter (AWS style), capped at 30 s.' }) })
await emit({ type: 'message', boardId, message: msg({ id: 'a1', seq: 5, createdAt: now - 1000,
  text: 'The retry policy lives in https://github.com/northwind-industries-holdings/platform-engineering-shared-services/blob/main/services/queue-consumer/src/retry/exponential-backoff-with-jitter.ts#L120-L184 and `QueueConsumerRetryPolicyConfigurationProvider.resolveMaxAttemptsForDeadLetterRouting()` reads it.\n\n- Hàng đợi tiêu thụ thử lại 3 lần trước khi chuyển sang hàng đợi thư chết.\n- يعيد المستهلك المحاولة ثلاث مرات قبل نقل الرسالة إلى قائمة الرسائل الميتة.\n- 🧵 The note goes next to Consumer.\n\n```ts\nexport const retryPolicy = { maxAttempts: 3, baseDelayMs: 250, maxDelayMs: 30_000, jitter: "full", deadLetterQueue: "arn:aws:sqs:eu-central-1:123456789012:platform-engineering-queue-consumer-dead-letters" }\n```' }) })
await emit({ type: 'message', boardId, message: msg({ id: 'sys1', role: 'system', seq: 6, createdAt: now - 500, text: 'Claude Code is not installed. Open Settings (⌘,) to install it.' }) })
await emit({ type: 'delta', boardId, messageId: 'turn1:msg_9', text: 'Still writing: the second service takes the retries and the third the dead letters, which ' })
await settle(500)

// overview
await ed(() => window.__friday.setSelection([]))
const ov = await ed(() => ({
  sub: document.querySelector('.ap-sub').textContent, subClipped: document.querySelector('.ap-sub').scrollWidth > document.querySelector('.ap-sub').clientWidth,
  rows: document.querySelectorAll('.ap-overview .ap-agent').length, more: document.querySelector('.ap-more')?.textContent, count: document.querySelector('.ap-agents .ap-count')?.textContent,
  runs: [...document.querySelectorAll('.ap-overview .ap-agent')].map((r) => r.querySelector('.ap-agent-title').textContent + ' | ' + r.querySelector('.ap-run').textContent),
}))
check('40 subagents: 5 rows, the running ones first, then "Show 35 more"', ov.rows === 5 && ov.more === 'Show 35 more' && ov.count === '40', JSON.stringify(ov))
check('the header facts fit or truncate: a long model id and 21.8M tokens, $1,284', /21M tokens|22M tokens/.test(ov.sub) && /\$1,284/.test(ov.sub), ov.sub)
check('a subagent without a title reads "Subagent"', (await ed(() => [...document.querySelectorAll('.ap-agent-title')].map((t) => t.textContent))).every((t) => t.length > 0))
check('overview: nothing spills out of the panel', (await spills('.agent-panel')).length === 0, JSON.stringify(await spills('.agent-panel')))
await shot('b3-overview-worst-light')
await theme('dark'); await shot('b3-overview-worst-dark'); await theme('light')
await page.click('.ap-more'); await settle()
await ed(() => { const o = document.querySelector('.ap-overview'); o.scrollTop = o.scrollHeight / 2 })
check('Show more lists all 40 and scrolls inside the panel', (await ed(() => document.querySelectorAll('.ap-overview .ap-agent').length)) === 40 && (await spills('.agent-panel')).length === 0)
await shot('b4-overview-all-light')

// the box during a running turn: Working, and Stop in place of Send
await ed(() => window.__friday.setSelection(['w0'])); await settle()
await page.keyboard.press(M + '+k'); await page.waitForSelector('.ask-box'); await settle(600)
const busy = await ed(() => ({ kind: document.querySelector('.ask-status').dataset.kind, send: document.querySelector('.ask-send').getAttribute('aria-label'), ghost: !!document.querySelector('.ask-ghost'), text: document.querySelector('.ask-box').textContent }))
check('while a turn runs: Working, Stop, no suggestion, and no reply text in the box', busy.kind === 'working' && busy.send === 'Stop' && !busy.ghost && !/retry policy lives|Still writing/.test(busy.text), JSON.stringify(busy))
check('busy: nothing spills out of the box', (await spills('.ask-box')).length === 0, JSON.stringify(await spills('.ask-box')))
await shot('b6-box-working-light')
await theme('dark'); await shot('b6-box-working-dark'); await theme('light')
await page.keyboard.press('Escape')

// a subagent's log: long title, failed, no output
if (!(await page.$('.ap-overview .ap-agent:has(.ap-run[data-status="failed"])'))) await page.click('.ap-more')
await page.click('.ap-overview .ap-agent:has(.ap-run[data-status="failed"])')
await page.waitForFunction(() => document.querySelector('.agent-panel').dataset.view === 'log')
const lg = await ed(() => ({ title: document.querySelector('.ap-bar .ap-agent-title').textContent, status: document.querySelector('.ap-bar .ap-run').textContent, empty: document.querySelector('.ap-log .ap-empty-line')?.textContent }))
check('a failed subagent with no output: Failed and its time, and an empty line', /^Failed · /.test(lg.status) && lg.empty === 'This subagent wrote nothing.', JSON.stringify(lg))
check('log: nothing spills out', (await spills('.agent-panel')).length === 0, JSON.stringify(await spills('.agent-panel')))
await shot('b7-log-failed-light')
await page.click('.ap-back')
await page.click('.ap-overview .ap-agent >> nth=0')
await page.waitForFunction(() => document.querySelector('.agent-panel').dataset.view === 'log')
await shot('b8-log-long-title-running-light')

// a narrow window: the panel still fits
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 700))
await settle(500)
const narrow = await ed(() => { const r = document.querySelector('.agent-panel').getBoundingClientRect(); return { left: r.left, right: r.right, w: innerWidth } })
check('a 760 px window: the panel stays inside it', narrow.left >= 0 && narrow.right <= narrow.w, JSON.stringify(narrow))
await shot('b9-narrow-light')

check('no page errors', errors.length === 0, errors.join(' | '))
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed' + (failed.length ? '; failed: ' + failed.map((f) => f.name).join('; ') : ''))
process.exit(failed.length ? 1 : 0)
