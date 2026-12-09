// The "messy" scene of perf-embeds.mjs: a board after a long working session. 425 drawn elements (86 bound labels, 80 arrows,
// 70 freehand strokes, 6 photos), six answer cards from the fake agent (two with their Details open), two web pages from a
// local server, a graph, a matrix and two lines of maths, with the boards sidebar open. No network.
import { createServer } from 'node:http'
import { join } from 'node:path'
import { installFakes } from '../test/fake-cli.mjs'

const CENTER = [1500, 1000]
const ZOOM = 0.6

const article = (n) => '<!doctype html><meta charset=utf-8><title>Article ' + n + '</title><style>body{font:16px/1.5 system-ui;margin:32px;max-width:720px}pre{background:#f2f2f2;padding:12px}td{border:1px solid #ccc;padding:4px 10px}</style><h1>Retry design, part ' + n + '</h1>' +
  Array.from({ length: 40 }, (_, i) => '<h2>Section ' + i + '</h2><p>' + 'A queue consumer takes a job, calls the payment provider and retries on a network error with exponential backoff and jitter. '.repeat(4) + '</p>' + (i % 5 === 0 ? '<pre>for (let a = 0; a < 3; a++) await charge(job)</pre><table><tr><td>try</td><td>delay</td></tr><tr><td>1</td><td>1 s</td></tr></table>' : '')).join('')

/** The local pages and the fake agent CLI, set up under `root` before the app starts. */
export async function messyEnv(root) {
  const server = createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(article(q.url === '/b' ? 2 : 1)) })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const bin = join(root, 'bin')
  const state = join(root, 'state')
  installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'bench@example.com', usage: { five: 0, seven: 16 } } })
  return {
    env: { FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'cards', FRIDAY_AGENT_FAKE_DELAY_MS: '0' },
    base: 'http://127.0.0.1:' + server.address().port,
    close: () => server.close(),
  }
}

/** Fills the active (empty) board. `photos` are six base64 PNGs. Returns what the board holds, to check the scene. */
export async function seedMessyBoard(page, { base, photos, graph }) {
  const wait = (ms) => page.waitForTimeout(ms)
  const view = () => page.evaluate(({ CENTER, ZOOM }) => { const e = window.__friday; e.zoomAt(ZOOM); e.centerOn(...CENTER); e.setSelection([]) }, { CENTER, ZOOM })

  await view()
  await page.evaluate((files) => {
    const host = document.querySelector('.canvas-host'), r = host.getBoundingClientRect()
    files.forEach((b64, i) => {
      const b = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([b], 'photo-' + i + '.png'))
      const at = { clientX: r.x + 420 + (i % 3) * 330, clientY: r.y + 220 + Math.floor(i / 3) * 400, dataTransfer: dt, bubbles: true, cancelable: true }
      host.dispatchEvent(new DragEvent('dragover', at))
      host.dispatchEvent(new DragEvent('drop', at))
    })
  }, photos)
  await page.waitForFunction(() => window.__friday.importing === 0 && window.__friday.scene.elements.length === 6 && window.__friday.scene.elements.every((e) => e.status === 'saved' && window.__fridayImages.ready(e.fileId)), null, { timeout: 120000 })

  const anchors = await page.evaluate(({ base, CENTER, GRAPH }) => {
    const e = window.__friday
    const [cx, cy] = CENTER
    // images: a fixed place and size
    e.scene.elements.slice().forEach((im, i) => e.scene.set({ ...im, x: cx - 660 + (i % 3) * 560, y: cy - 380 + Math.floor(i / 3) * 560, width: 280, height: 175, version: im.version + 1 }))
    let s = 11
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
    let n = 0
    const mk = (type, x, y, w, h, extra) => ({ id: 's' + (n++), type, x, y, width: w, height: h, angle: 0, seed: 1 + Math.floor(rnd() * 1e9), version: 1, strokeColor: ['#1e1e1e', '#1971c2', '#e03131', '#2f9e44'][Math.floor(rnd() * 4)], backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: rnd() > 0.5, groupIds: [], locked: false, ...extra })
    const text = (x, y, t, fs = 18, extra = {}) => mk('text', x, y, t.length * fs * 0.55, fs * 1.25, { text: t, fontSize: fs, fontFamily: 'hand', textAlign: 'left', lineHeight: 1.25, ...extra })
    const pos = (i, cols, dx, dy) => [cx - 1650 + (i % cols) * dx + rnd() * 90, cy - 1100 + Math.floor(i / cols) * dy + rnd() * 80]
    const label = { textAlign: 'center', verticalAlign: 'middle' }
    const els = []
    const boxes = []
    // 110 shapes, 80 with a bound label
    for (let i = 0; i < 110; i++) {
      const [x, y] = pos(i, 11, 300, 220)
      const b = mk(['rectangle', 'ellipse', 'diamond', 'rectangle'][i % 4], x, y, 130 + rnd() * 80, 80 + rnd() * 50, i % 3 === 0 ? { backgroundColor: ['#a5d8ff', '#ffec99', '#b2f2bb'][Math.floor((i % 9) / 3)], fillStyle: ['hachure', 'cross-hatch', 'solid'][(i % 7) % 3] } : {})
      boxes.push(b)
      els.push(b)
      if (i < 80) els.push(text(x + 10, y + 20, 'Step ' + i + ' retry', 18, { containerId: b.id, ...label }))
    }
    // 80 arrows, half bound to two shapes
    for (let i = 0; i < 80; i++) {
      if (i % 2 === 0) {
        const a = boxes[i % boxes.length], b = boxes[(i % boxes.length) + 1] ?? boxes[0]
        const x = a.x + a.width, y = a.y + a.height / 2
        els.push(mk('arrow', x, y, Math.abs(b.x - x), Math.abs(b.y + b.height / 2 - y), { points: [[0, 0], [b.x - x, b.y + b.height / 2 - y]], startArrowhead: null, endArrowhead: 'arrow', startBinding: { elementId: a.id, fixedPoint: [0.5, 0.5], mode: 'orbit' }, endBinding: { elementId: b.id, fixedPoint: [0.5, 0.5], mode: 'orbit' } }))
      } else {
        const [x, y] = pos(i * 3 + 1, 12, 270, 80), w = 80 + rnd() * 160, h = 20 + rnd() * 90
        els.push(mk('arrow', x, y, w, h, { points: [[0, 0], [w * 0.5, 0], [w, h]], startArrowhead: null, endArrowhead: 'arrow' }))
      }
    }
    // 70 freehand strokes
    for (let i = 0; i < 70; i++) {
      const [x, y] = pos(i * 2, 10, 330, 150), len = 40 + Math.floor(rnd() * 90)
      const pts = Array.from({ length: len }, (_, j) => [j * 2.4, 22 * Math.sin(j / 6 + i) + 6 * rnd()])
      const minY = Math.min(...pts.map((p) => p[1]))
      const points = pts.map((p) => [p[0], p[1] - minY])
      els.push(mk('freedraw', x, y, (len - 1) * 2.4, Math.max(...points.map((p) => p[1])), { points, pressures: points.map(() => 0.5) }))
    }
    // 45 free texts
    for (let i = 0; i < 45; i++) {
      const [x, y] = pos(i * 5 + 2, 13, 250, 130)
      els.push(text(x, y, ['TODO: check the DLQ', 'why 3 tries?', 'owner: payments', 'latency p99 = 840 ms', 'ask about idempotency'][i % 5], 16 + (i % 3) * 6))
    }
    // 8 "frames": there is no frame element, so a large dashed box with a title
    for (let i = 0; i < 8; i++) {
      const x = cx - 1500 + (i % 4) * 780, y = cy - 1000 + Math.floor(i / 4) * 1050
      els.push(mk('rectangle', x, y, 720, 940, { strokeStyle: 'dashed', roughness: 0, strokeColor: '#868e96' }), text(x + 14, y - 30, 'Frame ' + (i + 1), 20))
    }
    // six labelled boxes the answer cards are asked about, spread over the view
    const anchors = [[-640, -420], [260, -420], [-640, -40], [260, -40], [-640, 340], [260, 340]].map(([dx, dy], i) => {
      const b = mk('rectangle', cx + dx, cy + dy, 170, 90, { id: 'anchor' + i, backgroundColor: '#ffc9c9' })
      els.push(b, text(b.x + 10, b.y + 30, 'Service ' + (i + 1), 20, { containerId: b.id, ...label }))
      return b.id
    })
    // embeds: two web pages, a graph, a matrix, two lines of maths
    els.push(mk('web', cx - 330, cy - 330, 520, 380, { kind: 'page', url: base + '/a', title: null }))
    els.push(mk('web', cx + 640, cy + 60, 520, 380, { kind: 'page', url: base + '/b', title: null }))
    els.push(mk('graph', cx - 300, cy + 140, 460, 400, { spec: GRAPH }))
    els.push(mk('matrix', cx + 640, cy - 520, 420, 420, { spec: { title: 'Attention', values: Array.from({ length: 8 }, (_, r) => Array.from({ length: 8 }, (_, c) => +Math.exp(-Math.abs(r - c) / 2).toFixed(2))) } }))
    els.push(text(cx - 300, cy - 420, '$E[x] = \\sum_{i=1}^{n} p_i x_i$', 28))
    els.push(text(cx - 300, cy + 570, '$\\nabla_\\theta L = \\frac{1}{n}\\sum_i (\\hat y_i - y_i) x_i$', 28))
    e.scene.add(...els)
    e.settleLabels()
    e.setSelection([])
    e.invalidate()
    e.commit()
    return anchors
  }, { base, CENTER, GRAPH: graph })

  await view()
  await wait(1500)
  const questions = ['why does this service retry?', 'what happens after the last try?', 'who owns this part?', 'how slow can this get?', 'what does it write?', 'is this idempotent?']
  for (let i = 0; i < questions.length; i++) {
    await page.evaluate((id) => window.__friday.setSelection([id]), anchors[i])
    await page.keyboard.press('Meta+KeyE')
    await page.waitForSelector('.ask-box textarea')
    await page.keyboard.type(questions[i])
    await page.keyboard.press('Enter')
    await page.waitForFunction((n) => document.querySelectorAll('.acard').length === n && !document.querySelector('.an-item[data-status="working"]'), i + 1, { timeout: 30000 })
    await wait(500)
  }
  await page.evaluate(() => [...document.querySelectorAll('.acard .an-more')].slice(0, 2).forEach((b) => b.click()))
  await wait(800)
  await view()
  await page.waitForFunction(() => document.querySelectorAll('webview').length === 2, null, { timeout: 20000 })
  await wait(5000)

  return page.evaluate(() => {
    const els = window.__friday.scene.elements
    const count = (f) => els.filter(f).length
    return {
      elements: els.length, boundLabels: count((x) => x.containerId), arrows: count((x) => x.type === 'arrow'), freedraw: count((x) => x.type === 'freedraw'), images: count((x) => x.type === 'image'),
      cards: document.querySelectorAll('.acard').length, webviews: document.querySelectorAll('webview').length, sidebar: document.querySelector('.app')?.dataset.sidebar ?? null,
    }
  })
}
