// Builds the exp2 dataset: 30 sample boards and about 100 freehand marks,
// each with ground truth (target shape ids and intent).
// Run: node exp2/generate.mjs [seed] [out]  ->  public/exp2/data/dataset.json
// The held-out set for the code-only reader: node exp2/generate.mjs 777 public/exp2/data/holdout.json
import { writeFileSync, mkdirSync } from 'node:fs';

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SEED = Number(process.argv[2] || 20261121);
const OUT = process.argv[3] || 'public/exp2/data/dataset.json';
const rnd = mulberry32(SEED);
const R = (a, b) => a + rnd() * (b - a);
const RI = (a, b) => Math.floor(R(a, b + 1));
const pick = arr => arr[Math.floor(rnd() * arr.length)];
const shuffle = arr => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const r1 = n => Math.round(n * 10) / 10;

const W = 1200, H = 800;

// ---------- freehand stroke synthesis ----------
// path(t) gives the ideal point for t in [0,1]. A human hand adds slow wobble,
// small jitter, uneven speed (uneven point spacing), and pressure that rises then falls.
function hand(path, { wobble = 3, jitter = 0.6, spacing = 7 } = {}) {
  let L = 0, prev = path(0);
  for (let i = 1; i <= 200; i++) { const p = path(i / 200); L += Math.hypot(p[0] - prev[0], p[1] - prev[1]); prev = p; }
  const n = Math.max(8, Math.round(L / spacing));
  const f1 = R(1, 3), f2 = R(3, 7), ph1 = R(0, 6.28), ph2 = R(0, 6.28), a2 = R(0.2, 0.5);
  const pts = [];
  let t = 0;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    t = u - 0.08 * Math.sin(u * Math.PI * 2) / (Math.PI * 2) * 2.5; // slow start and end
    t = Math.min(1, Math.max(0, t));
    const p = path(t), q = path(Math.min(1, t + 0.01)), q0 = path(Math.max(0, t - 0.01));
    let nx = -(q[1] - q0[1]), ny = q[0] - q0[0];
    const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const w = wobble * (Math.sin(u * f1 * 6.28 + ph1) + a2 * Math.sin(u * f2 * 6.28 + ph2));
    const pressure = 0.35 + 0.35 * Math.sin(Math.PI * Math.min(1, u * 1.15)) + R(-0.04, 0.04);
    pts.push([r1(p[0] + nx * w + R(-jitter, jitter)), r1(p[1] + ny * w + R(-jitter, jitter)), Math.round(pressure * 100) / 100]);
  }
  return pts;
}
const lerp = (a, b) => t => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

function ellipseStroke(cx, cy, rx, ry, { sweep = R(345, 400), wobble = 4 } = {}) {
  const a0 = R(0, 360) * Math.PI / 180, dir = rnd() < 0.7 ? -1 : 1, tilt = R(-0.15, 0.15);
  const sw = sweep * Math.PI / 180;
  return hand(t => {
    const a = a0 + dir * sw * t;
    const grow = 1 + 0.06 * (t - 0.5); // the loop spirals a bit
    const x = Math.cos(a) * rx * grow, y = Math.sin(a) * ry * grow;
    return [cx + x * Math.cos(tilt) - y * Math.sin(tilt), cy + x * Math.sin(tilt) + y * Math.cos(tilt)];
  }, { wobble });
}
function lineStroke(a, b, opts) { return hand(lerp(a, b), { wobble: 2, ...opts }); }
function curveStroke(a, c, b, opts) {
  return hand(t => [(1 - t) ** 2 * a[0] + 2 * (1 - t) * t * c[0] + t * t * b[0], (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * c[1] + t * t * b[1]], { wobble: 2.5, ...opts });
}
function arrowStrokes(a, b, { bend = R(-0.25, 0.25), oneStroke = rnd() < 0.35 } = {}) {
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, dx = b[0] - a[0], dy = b[1] - a[1];
  const c = [mx - dy * bend, my + dx * bend];
  const shaft = curveStroke(a, c, b);
  const ang = Math.atan2(b[1] - c[1], b[0] - c[0]);
  const hl = R(14, 22), spread = R(0.45, 0.65);
  const b1 = [b[0] - hl * Math.cos(ang - spread), b[1] - hl * Math.sin(ang - spread)];
  const b2 = [b[0] - hl * Math.cos(ang + spread), b[1] - hl * Math.sin(ang + spread)];
  if (oneStroke) {
    const tail = hand(t => (t < 0.5 ? lerp(b, b1)(t * 2) : lerp(b1, b)((t - 0.5) * 2)), { wobble: 0.6, spacing: 4 });
    const tail2 = hand(lerp(b, b2), { wobble: 0.6, spacing: 4 });
    return [[...shaft, ...tail.slice(1), ...tail2.slice(1)]];
  }
  return [shaft, [...hand(lerp(b1, b), { wobble: 0.6, spacing: 4 }), ...hand(lerp(b, b2), { wobble: 0.6, spacing: 4 }).slice(1)]];
}

// ---------- boards ----------
const ARCH = ['Web App', 'Mobile App', 'API Gateway', 'Auth Service', 'Orders Service', 'Billing Service', 'Search Service', 'Postgres', 'Redis Cache', 'Event Queue', 'Worker Pool', 'Object Store', 'CDN', 'Notifications', 'Analytics', 'Feature Flags'];
const FILES = [
  ['auth.ts', ['export async function login(u) {', '  const s = await db.user(u.id)', '  return sign(s, TTL)', '}']],
  ['retry.ts', ['for (let i = 0; i < 3; i++) {', '  try { return await fn() }', '  catch { await sleep(2 ** i) }', '}']],
  ['orders.sql', ['SELECT * FROM orders', 'WHERE user_id = $1', 'ORDER BY created_at DESC', 'LIMIT 50;']],
  ['cache.ts', ['const hit = await redis.get(k)', 'if (hit) return JSON.parse(hit)', 'const v = await load(k)', 'redis.set(k, v, "EX", 300)']],
  ['worker.py', ['while True:', '    job = queue.pop()', '    handle(job)', '    queue.ack(job)']],
  ['routes.ts', ["app.get('/orders', list)", "app.post('/orders', create)", "app.del('/orders/:id', drop)", 'app.use(auth)']],
  ['billing.go', ['func Charge(c Card) error {', '  if c.Expired() { return Err }', '  return stripe.Charge(c)', '}']],
];

let nextId;
const sid = () => 's' + nextId++;

function archBoard() {
  const labels = shuffle(ARCH).slice(0, RI(5, 7));
  const cols = labels.length > 6 ? 4 : 3, rows = Math.ceil(labels.length / cols);
  const cw = (W - 120) / cols, rh = Math.min(260, (H - 160) / rows);
  const shapes = labels.map((label, i) => {
    const w = RI(150, 190), h = RI(66, 90);
    const cx = 60 + cw * (i % cols) + cw / 2 + R(-25, 25), cy = 110 + rh * Math.floor(i / cols) + rh / 2 + R(-30, 30);
    return { id: sid(), type: 'box', label, x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w, h };
  });
  const conns = [];
  for (let i = 0; i + 1 < shapes.length; i++) if (rnd() < 0.6) conns.push(connector(shapes[i], shapes[i + 1]));
  return { kind: 'architecture', shapes: [...shapes, ...conns] };
}
function edgePoint(s, toward) {
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2, dx = toward[0] - cx, dy = toward[1] - cy;
  const k = Math.min(Math.abs((s.w / 2) / (dx || 1e-6)), Math.abs((s.h / 2) / (dy || 1e-6)));
  return [cx + dx * k, cy + dy * k];
}
const center = s => [s.x + s.w / 2, s.y + s.h / 2];
function connector(a, b) {
  return { id: sid(), type: 'connector', from: a.id, to: b.id, points: [edgePoint(a, center(b)).map(Math.round), edgePoint(b, center(a)).map(Math.round)] };
}

function uiBoard() {
  const n = RI(2, 3), fw = n === 3 ? RI(290, 320) : RI(330, 380), fh = RI(400, 460);
  const gap = (W - n * fw) / (n + 1);
  const shapes = [];
  const screen = pick(['Pricing page', 'Signup', 'Checkout', 'Dashboard', 'Onboarding']);
  for (let i = 0; i < n; i++) {
    const x = Math.round(gap + i * (fw + gap)), y = RI(90, 130);
    const f = { id: sid(), type: 'frame', label: screen + ' / Variant ' + 'ABC'[i], x, y, w: fw, h: fh };
    shapes.push(f);
    const hdr = { id: sid(), type: 'element', label: 'Header', parent: f.id, x: x + 14, y: y + 14, w: fw - 28, h: 44 };
    const imgH = RI(130, 170);
    const img = { id: sid(), type: 'image', label: 'Hero image', parent: f.id, x: x + 14, y: y + 72, w: fw - 28, h: imgH };
    const txt = { id: sid(), type: 'element', label: pick(['Plan list', 'Copy block', 'Form fields', 'Stats row']), parent: f.id, x: x + 14, y: y + 86 + imgH, w: fw - 28, h: RI(70, 100) };
    const bw = RI(110, 150);
    const btn = { id: sid(), type: 'button', label: pick(['Start free', 'Buy now', 'Continue', 'Get started']), parent: f.id, x: Math.round(x + (fw - bw) / 2), y: Math.min(y + fh - 60, txt.y + txt.h + 20), w: bw, h: 40 };
    shapes.push(hdr, img, txt, btn);
  }
  return { kind: 'ui-variants', shapes };
}

function codeBoard() {
  const files = shuffle(FILES).slice(0, RI(3, 4));
  const shapes = files.map(([label, code], i) => {
    const w = RI(290, 330), h = 128;
    const x = i % 2 === 0 ? RI(60, 140) : RI(640, 760), y = i < 2 ? RI(80, 160) : RI(430, 520);
    return { id: sid(), type: 'code', label, code, x, y, w, h };
  });
  const box = { id: sid(), type: 'box', label: pick(ARCH), x: RI(470, 540), y: RI(330, 380), w: 170, h: 70 };
  if (rnd() < 0.7) shapes.push(box);
  return { kind: 'code', shapes };
}

// ---------- marks ----------
const solid = b => b.shapes.filter(s => s.type !== 'connector');
const rectOf = s => ({ x: s.x, y: s.y, w: s.w, h: s.h });
const overlaps = (a, b, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
const gapBetween = (a, b) => Math.hypot(Math.max(b.x - (a.x + a.w), 0, a.x - (b.x + b.w)), Math.max(b.y - (a.y + a.h), 0, a.y - (b.y + b.h)));
const topLevel = b => solid(b).filter(s => !s.parent);
const children = b => solid(b).filter(s => s.parent);
function nearestOther(b, s, pool = topLevel(b)) {
  return pool.filter(o => o.id !== s.id).sort((p, q) => gapBetween(s, p) - gapBetween(s, q))[0];
}

const ADJ_NOTES = {
  box: ['make this async', 'needs retries + backoff', 'split reads from writes?', 'rate limit here', 'add tracing', 'can this be serverless?', 'should log less'],
  code: ['TTL should be configurable', 'use a prepared stmt', 'missing error handling', 'add jitter to the sleep', 'naming is off here', 'needs a test'],
  frame: ['bigger CTA, less copy', 'try a darker palette', 'move pricing above fold', 'more whitespace please', 'hero feels generic'],
  child: ['shorter label', 'make this 2 columns', 'use a real photo', 'too busy'],
};
const REJECT_NOTES = ['drop this one', 'not this', 'kill this option', 'remove this'];
const SELECT_NOTES = ['go with this one', 'ship this', 'this one wins', 'keep this'];

function placeNote(b, s, text, { avoid = [] } = {}) {
  const w = Math.max(120, Math.min(200, text.length * 9 + 20)), h = text.length * 9 + 20 > 200 ? 62 : 40;
  const g = RI(10, 28);
  const opts = shuffle([
    { x: s.x + s.w + g, y: s.y + R(-10, Math.max(0, s.h - h)) },
    { x: s.x - w - g, y: s.y + R(-10, Math.max(0, s.h - h)) },
    { x: s.x + R(-20, Math.max(0, s.w - w)), y: s.y + s.h + g },
    { x: s.x + R(-20, Math.max(0, s.w - w)), y: s.y - h - g - (s.type === 'frame' ? 24 : 0) },
  ]);
  for (const o of opts) {
    const n = { x: Math.round(o.x), y: Math.round(o.y), w, h, text };
    if (n.x < 5 || n.y < 5 || n.x + w > W - 5 || n.y + h > H - 5) continue;
    if (solid(b).some(o2 => o2.id !== s.id && o2.id !== s.parent && overlaps(n, o2, 4))) continue;
    if (s.parent === undefined && solid(b).some(o2 => o2.parent === s.id && overlaps(n, o2))) continue;
    const mine = gapBetween(n, s);
    if (solid(b).some(o2 => o2.id !== s.id && o2.id !== s.parent && o2.parent !== s.id && gapBetween(n, o2) <= mine + 15)) continue;
    return n;
  }
  return null;
}

const RECIPES = {
  'circle.clean': (b) => {
    const s = pick(topLevel(b));
    const pad = R(10, 30);
    return { strokes: [ellipseStroke(s.x + s.w / 2 + R(-6, 6), s.y + s.h / 2 + R(-6, 6), s.w / 2 * 1.18 + pad, s.h / 2 * 1.25 + pad)], truth: { targets: [s.id], intent: 'select' } };
  },
  'circle.sloppy': (b) => {
    const s = pick(topLevel(b)), o = nearestOther(b, s);
    const [cx, cy] = center(s), [ox, oy] = center(o);
    const k = R(0.12, 0.2);
    return { ambiguous: true, note: 'loop drifts toward ' + o.id, strokes: [ellipseStroke(cx + (ox - cx) * k, cy + (oy - cy) * k, s.w / 2 * 1.1 + 6, s.h / 2 * 1.15 + 6, { wobble: 6 })], truth: { targets: [s.id], intent: 'select' } };
  },
  'circle.multi': (b) => {
    const s = pick(topLevel(b)), o = nearestOther(b, s);
    const x0 = Math.min(s.x, o.x), y0 = Math.min(s.y, o.y), x1 = Math.max(s.x + s.w, o.x + o.w), y1 = Math.max(s.y + s.h, o.y + o.h);
    const inner = solid(b).filter(z => z.id !== s.id && z.id !== o.id && !z.parent && z.x > x0 - 20 && z.x + z.w < x1 + 20 && z.y > y0 - 20 && z.y + z.h < y1 + 20);
    if (inner.length) return null;
    return { ambiguous: true, note: 'one loop around two shapes', strokes: [ellipseStroke((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2 * 1.25 + 12, (y1 - y0) / 2 * 1.3 + 12, { wobble: 6 })], truth: { targets: [s.id, o.id].sort(), intent: 'select' } };
  },
  'circle.child': (b) => {
    const c = children(b);
    if (!c.length) return null;
    const s = pick(c.filter(x => x.type === 'button' || x.type === 'image' || x.type === 'element'));
    return { ambiguous: true, note: 'loop around a child inside a frame', strokes: [ellipseStroke(s.x + s.w / 2, s.y + s.h / 2, s.w / 2 * 1.08 + 8, s.h / 2 * 1.2 + 8, { wobble: 3 })], truth: { targets: [s.id], intent: 'select' } };
  },
  'circle.open': (b) => {
    const s = pick(topLevel(b));
    return { ambiguous: true, note: 'open C-shaped loop', strokes: [ellipseStroke(s.x + s.w / 2, s.y + s.h / 2, s.w / 2 * 1.2 + 14, s.h / 2 * 1.3 + 14, { sweep: R(255, 300) })], truth: { targets: [s.id], intent: 'select' } };
  },
  'cross.clean': (b) => {
    const s = pick(topLevel(b));
    const fx = R(0.6, 0.9) * s.w / 2, fy = R(0.6, 0.9) * s.h / 2, [cx, cy] = center(s);
    const ox = R(-0.1, 0.1) * s.w, oy = R(-0.1, 0.1) * s.h;
    return { strokes: [lineStroke([cx + ox - fx, cy + oy - fy], [cx + ox + fx + R(-6, 6), cy + oy + fy]), lineStroke([cx + ox + fx, cy + oy - fy + R(-6, 6)], [cx + ox - fx, cy + oy + fy])], truth: { targets: [s.id], intent: 'reject' } };
  },
  'cross.child': (b) => {
    const c = children(b);
    if (!c.length) return null;
    const s = pick(c.filter(x => x.type !== 'element' || rnd() < 0.5));
    const [cx, cy] = center(s), fx = s.w / 2 * R(0.7, 1.0), fy = s.h / 2 * R(0.8, 1.15);
    return { ambiguous: true, note: 'cross on a child inside a frame', strokes: [lineStroke([cx - fx, cy - fy], [cx + fx, cy + fy]), lineStroke([cx + fx, cy - fy], [cx - fx, cy + fy])], truth: { targets: [s.id], intent: 'reject' } };
  },
  'cross.offset': (b) => {
    const s = pick(topLevel(b)), o = nearestOther(b, s);
    let [cx, cy] = center(s); const [ox, oy] = center(o);
    cx += (ox - cx) * R(0.15, 0.25); cy += (oy - cy) * R(0.15, 0.25);
    const fx = s.w / 2 * R(0.55, 0.8), fy = s.h / 2 * R(0.6, 0.9);
    return { ambiguous: true, note: 'cross drifts toward ' + o.id, strokes: [lineStroke([cx - fx, cy - fy], [cx + fx, cy + fy]), lineStroke([cx + fx, cy - fy], [cx - fx, cy + fy])], truth: { targets: [s.id], intent: 'reject' } };
  },
  'check.clean': (b) => {
    const s = pick(solid(b).filter(x => x.type !== 'frame'));
    const [cx, cy] = center(s), sz = Math.min(s.w, s.h) * R(0.35, 0.55);
    const a = [cx - sz * 0.6, cy - sz * 0.05], m = [cx - sz * 0.2, cy + sz * 0.4], e = [cx + sz * 0.7, cy - sz * 0.6];
    return { strokes: [[...lineStroke(a, m, { spacing: 4, wobble: 1 }), ...lineStroke(m, e, { spacing: 5, wobble: 1.5 }).slice(1)]], truth: { targets: [s.id], intent: 'select' } };
  },
  'check.corner': (b) => {
    const s = pick(topLevel(b));
    const sz = R(28, 40), cx = s.x + s.w - R(-4, 10), cy = s.y + R(-6, 8);
    const a = [cx - sz * 0.6, cy - sz * 0.05], m = [cx - sz * 0.2, cy + sz * 0.4], e = [cx + sz * 0.7, cy - sz * 0.7];
    return { ambiguous: true, note: 'small check on the top-right corner', strokes: [[...lineStroke(a, m, { spacing: 4, wobble: 1 }), ...lineStroke(m, e, { spacing: 5, wobble: 1.5 }).slice(1)]], truth: { targets: [s.id], intent: 'select' } };
  },
  'strike.clean': (b) => {
    const s = pick(solid(b).filter(x => x.type !== 'frame' && x.type !== 'image'));
    const y = s.y + s.h * R(0.4, 0.6), tilt = R(-0.12, 0.12) * s.w;
    return { strokes: [lineStroke([s.x - R(0, 15), y - tilt / 2], [s.x + s.w + R(0, 15), y + tilt / 2])], truth: { targets: [s.id], intent: 'reject' } };
  },
  'strike.diagonal': (b) => {
    const s = pick(topLevel(b));
    const up = rnd() < 0.5;
    return { ambiguous: true, note: 'one diagonal slash corner to corner', strokes: [lineStroke([s.x + R(-8, 8), up ? s.y + s.h + R(-5, 10) : s.y + R(-10, 5)], [s.x + s.w + R(-8, 8), up ? s.y + R(-10, 5) : s.y + s.h + R(-5, 10)])], truth: { targets: [s.id], intent: 'reject' } };
  },
  'arrow.connect': (b) => {
    const t = topLevel(b);
    const s = pick(t), o = pick(t.filter(x => x.id !== s.id));
    const a = edgePoint(s, center(o)), e = edgePoint(o, center(s));
    const inward = s.type === 'frame' ? R(-0.02, 0.02) : R(0, 0.25);
    const inA = [a[0] + (center(s)[0] - a[0]) * inward, a[1] + (center(s)[1] - a[1]) * inward];
    const back = R(2, 12), L = Math.hypot(e[0] - inA[0], e[1] - inA[1]);
    const end = [e[0] - (e[0] - inA[0]) / L * back, e[1] - (e[1] - inA[1]) / L * back];
    return { strokes: arrowStrokes(inA, end), truth: { targets: [s.id, o.id].sort(), intent: 'connect' } };
  },
  'arrow.short': (b) => {
    const t = topLevel(b);
    const s = pick(t), o = nearestOther(b, s, t);
    const a = edgePoint(s, center(o)), e = edgePoint(o, center(s));
    const L = Math.hypot(e[0] - a[0], e[1] - a[1]);
    if (L < 90) return null;
    const short = R(22, 38);
    const end = [e[0] - (e[0] - a[0]) / L * short, e[1] - (e[1] - a[1]) / L * short];
    const start = [a[0] + (e[0] - a[0]) / L * R(4, 14), a[1] + (e[1] - a[1]) / L * R(4, 14)];
    return { ambiguous: true, note: 'arrow stops short of both shapes', strokes: arrowStrokes(start, end, { bend: R(-0.1, 0.1) }), truth: { targets: [s.id, o.id].sort(), intent: 'connect' } };
  },
  'arrow.point': (b) => {
    const s = pick(solid(b).filter(x => x.type !== 'element'));
    for (let k = 0; k < 20; k++) {
      const ang = R(0, 6.28), d = R(110, 180);
      const [cx, cy] = center(s);
      const e0 = edgePoint(s, [cx + Math.cos(ang) * 1000, cy + Math.sin(ang) * 1000]);
      const st = [e0[0] + Math.cos(ang) * d, e0[1] + Math.sin(ang) * d];
      if (st[0] < 20 || st[1] < 20 || st[0] > W - 20 || st[1] > H - 20) continue;
      if (solid(b).some(o => o.id !== s.id && overlaps({ x: st[0] - 40, y: st[1] - 40, w: 80, h: 80 }, o))) continue;
      const end = [e0[0] + Math.cos(ang) * R(4, 12), e0[1] + Math.sin(ang) * R(4, 12)];
      return { ambiguous: true, note: 'arrow from empty canvas pointing at one shape', strokes: arrowStrokes(st, end, { bend: R(-0.15, 0.15) }), truth: { targets: [s.id], intent: 'select' } };
    }
    return null;
  },
  'note.adjacent': (b) => {
    for (let k = 0; k < 12; k++) {
      const s = pick(solid(b).filter(x => x.type !== 'element' || rnd() < 0.3));
      const pool = s.type === 'code' ? ADJ_NOTES.code : s.type === 'frame' ? ADJ_NOTES.frame : s.parent ? ADJ_NOTES.child : ADJ_NOTES.box;
      const n = placeNote(b, s, pick(pool));
      if (n) return { note: n, truth: { targets: [s.id], intent: 'annotate' } };
    }
    return null;
  },
  'note.directive': (b) => {
    for (let k = 0; k < 12; k++) {
      const s = pick(topLevel(b));
      const rej = rnd() < 0.5;
      const n = placeNote(b, s, pick(rej ? REJECT_NOTES : SELECT_NOTES));
      if (n) return { note: n, truth: { targets: [s.id], intent: rej ? 'reject' : 'select' } };
    }
    return null;
  },
  'note.between': (b) => {
    const t = topLevel(b).filter(x => x.type !== 'frame');
    if (t.length < 2) return null;
    for (let k = 0; k < 20; k++) {
      const s = pick(t), o = nearestOther(b, s, t);
      const [ax, ay] = center(s), [bx, by] = center(o);
      const text = s.label + ': ' + pick(s.type === 'code' ? ['add a test', 'handle errors', 'too clever'] : ['add a TTL', 'needs 2 replicas', 'move to its own VPC', 'cut timeout to 2s']);
      const w = Math.min(210, text.length * 8 + 20), h = text.length * 8 + 20 > 210 ? 62 : 40;
      const tt = R(0.45, 0.6);
      const n = { x: Math.round(ax + (bx - ax) * tt - w / 2), y: Math.round(ay + (by - ay) * tt - h / 2), w, h, text };
      if (solid(b).some(z => overlaps(n, z, 2))) continue;
      if (gapBetween(n, s) < gapBetween(n, o) - 25) continue;
      return { ambiguous: true, note: 'note sits between ' + s.id + ' and ' + o.id + ' (equal or closer to ' + o.id + '); text names the target', note_: true, noteObj: n, truth: { targets: [s.id], intent: 'annotate' } };
    }
    return null;
  },
};

const PLAN = {
  architecture: ['circle.clean', 'circle.clean', 'circle.sloppy', 'circle.multi', 'circle.open', 'cross.clean', 'cross.clean', 'cross.offset', 'check.clean', 'check.corner', 'strike.clean', 'strike.diagonal', 'arrow.connect', 'arrow.connect', 'arrow.short', 'arrow.point', 'note.adjacent', 'note.adjacent', 'note.directive', 'note.between'],
  'ui-variants': ['circle.clean', 'circle.child', 'circle.child', 'circle.multi', 'cross.clean', 'cross.clean', 'cross.child', 'cross.child', 'check.clean', 'strike.clean', 'arrow.connect', 'arrow.point', 'note.adjacent', 'note.adjacent', 'note.directive', 'note.directive'],
  code: ['circle.clean', 'circle.sloppy', 'cross.clean', 'cross.offset', 'check.clean', 'strike.clean', 'strike.clean', 'arrow.connect', 'arrow.short', 'note.adjacent', 'note.adjacent', 'note.between', 'note.directive'],
};

const kinds = [...Array(12).fill('architecture'), ...Array(11).fill('ui-variants'), ...Array(7).fill('code')];
const boards = [], marks = [];
kinds.forEach((kind, bi) => {
  nextId = 1;
  const base = kind === 'architecture' ? archBoard() : kind === 'ui-variants' ? uiBoard() : codeBoard();
  const board = { id: 'b' + String(bi + 1).padStart(2, '0'), kind, w: W, h: H, shapes: base.shapes };
  boards.push(board);
  const want = bi % 3 === 0 ? 4 : 3;
  const recipes = shuffle(PLAN[kind]);
  let made = 0;
  for (const name of recipes) {
    if (made >= want) break;
    if (marks.some(m => m.board === board.id && m.recipe === name)) continue;
    const m = RECIPES[name](board);
    if (!m) continue;
    made++;
    const mark = { id: board.id + '-m' + made, board: board.id, recipe: name, type: name.split('.')[0], ambiguous: !!m.ambiguous };
    if (m.noteObj) mark.note = m.noteObj; else if (m.note && typeof m.note === 'object') mark.note = m.note; else mark.strokes = m.strokes;
    if (typeof m.note === 'string') mark.why = m.note;
    mark.truth = m.truth;
    marks.push(mark);
  }
});

mkdirSync('public/exp2/data', { recursive: true });
writeFileSync(OUT, JSON.stringify({ version: 1, seed: SEED, generated: 'exp2/generate.mjs', boards, marks }));
const count = {};
for (const m of marks) count[m.type] = (count[m.type] || 0) + 1;
console.log(boards.length, 'boards', marks.length, 'marks', JSON.stringify(count), 'ambiguous', marks.filter(m => m.ambiguous).length);
