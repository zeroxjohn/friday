// Geometry facts for one mark against the shapes of a board.
// Shared by the Node bench (exp2/*.mjs) and the browser page (public/exp2/).

export const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function bboxOf(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function pathLength(stroke) {
  let L = 0;
  for (let i = 1; i < stroke.length; i++) L += Math.hypot(stroke[i][0] - stroke[i - 1][0], stroke[i][1] - stroke[i - 1][1]);
  return L;
}

function resample(stroke, step) {
  const out = [stroke[0]];
  let acc = 0;
  for (let i = 1; i < stroke.length; i++) {
    const d = Math.hypot(stroke[i][0] - stroke[i - 1][0], stroke[i][1] - stroke[i - 1][1]);
    acc += d;
    if (acc >= step) { out.push(stroke[i]); acc = 0; }
  }
  if (out[out.length - 1] !== stroke[stroke.length - 1]) out.push(stroke[stroke.length - 1]);
  return out;
}

function turns(stroke) {
  const pts = resample(stroke, 10);
  const res = [];
  for (let i = 1; i < pts.length - 1; i++) {
    const a1 = Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0]);
    const a2 = Math.atan2(pts[i + 1][1] - pts[i][1], pts[i + 1][0] - pts[i][0]);
    let d = a2 - a1;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    res.push({ at: pts[i], turn: d, i, n: pts.length });
  }
  return res;
}

export function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segIntersect(p1, p2, p3, p4) {
  const d = (p2[0] - p1[0]) * (p4[1] - p3[1]) - (p2[1] - p1[1]) * (p4[0] - p3[0]);
  if (d === 0) return null;
  const t = ((p3[0] - p1[0]) * (p4[1] - p3[1]) - (p3[1] - p1[1]) * (p4[0] - p3[0])) / d;
  const u = ((p3[0] - p1[0]) * (p2[1] - p1[1]) - (p3[1] - p1[1]) * (p2[0] - p1[0])) / d;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])];
}

function strokeIntersections(a, b) {
  const A = resample(a, 6), B = resample(b, 6), hits = [];
  for (let i = 1; i < A.length; i++)
    for (let j = 1; j < B.length; j++) {
      const p = segIntersect(A[i - 1], A[i], B[j - 1], B[j]);
      if (p) hits.push(p);
    }
  return hits;
}

const inRect = (x, y, r, pad = 0) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;

export function distPointRect(x, y, r) {
  const dx = Math.max(r.x - x, 0, x - (r.x + r.w));
  const dy = Math.max(r.y - y, 0, y - (r.y + r.h));
  return Math.hypot(dx, dy);
}

function rectGap(a, b) {
  const dx = Math.max(b.x - (a.x + a.w), 0, a.x - (b.x + b.w));
  const dy = Math.max(b.y - (a.y + a.h), 0, a.y - (b.y + b.h));
  return Math.hypot(dx, dy);
}

function straightness(stroke) {
  const L = pathLength(stroke);
  if (!L) return 1;
  const a = stroke[0], b = stroke[stroke.length - 1];
  return Math.hypot(b[0] - a[0], b[1] - a[1]) / L;
}

// Classify the ink into a gesture. Pure geometry, no labels.
export function classifyInk(mark) {
  if (mark.note) return { gesture: 'note' };
  const strokes = mark.strokes;
  const lens = strokes.map(pathLength);
  if (strokes.length >= 2) {
    const order = lens.map((l, i) => [l, i]).sort((p, q) => q[0] - p[0]);
    const main = strokes[order[0][1]], second = strokes[order[1][1]];
    const L1 = order[0][0], L2 = order[1][0];
    const hits = strokeIntersections(main, second);
    if (L2 > 0.45 * L1 && straightness(main) > 0.8 && straightness(second) > 0.8 && hits.length) {
      return { gesture: 'cross', center: hits[0] };
    }
    const sb = bboxOf(second);
    const sc = [sb.x + sb.w / 2, sb.y + sb.h / 2];
    const s = main[0], e = main[main.length - 1];
    const ds = Math.hypot(sc[0] - s[0], sc[1] - s[1]), de = Math.hypot(sc[0] - e[0], sc[1] - e[1]);
    if (L2 < 0.6 * L1 || (L2 < 1.2 * L1 && straightness(second) < 0.8 && Math.min(ds, de) < 0.5 * L1)) {
      const head = de <= ds ? e : s, tail = de <= ds ? s : e;
      return { gesture: 'arrow', head, tail };
    }
    return { gesture: 'scribble' };
  }
  const st = strokes[0], L = lens[0];
  const t = turns(st);
  const total = t.reduce((s, x) => s + x.turn, 0) * 180 / Math.PI;
  const b = bboxOf(st);
  const diag = Math.hypot(b.w, b.h) || 1;
  const gap = Math.hypot(st[0][0] - st[st.length - 1][0], st[0][1] - st[st.length - 1][1]);
  // one-stroke arrow: a sharp reversal late in the stroke
  for (let i = 0; i < t.length; i++) {
    if (Math.abs(t[i].turn) > 2.0 && t[i].i / t[i].n > 0.55) {
      return { gesture: 'arrow', head: t[i].at, tail: st[0] };
    }
  }
  if (Math.abs(total) > 250 && gap < 0.35 * diag) return { gesture: 'loop', turning: Math.round(total), gapRatio: round(gap / diag) };
  if (Math.abs(total) > 200) return { gesture: 'open-loop', turning: Math.round(total), gapRatio: round(gap / diag) };
  if (straightness(st) > 0.9) return { gesture: 'line', angle: Math.round(Math.atan2(st[st.length - 1][1] - st[0][1], st[st.length - 1][0] - st[0][0]) * 180 / Math.PI) };
  const sharp = t.filter(x => Math.abs(x.turn) > 0.8);
  if (sharp.length >= 1 && sharp.length <= 3) {
    const corner = sharp.reduce((m, x) => Math.abs(x.turn) > Math.abs(m.turn) ? x : m).at;
    const first = Math.hypot(corner[0] - st[0][0], corner[1] - st[0][1]);
    const last = Math.hypot(corner[0] - st[st.length - 1][0], corner[1] - st[st.length - 1][1]);
    if (first < last) return { gesture: 'check', corner };
  }
  return { gesture: 'squiggle', turning: Math.round(total) };
}

// Facts per shape. Only shapes near the mark are listed.
export function analyzeMark(mark, shapes) {
  const cls = classifyInk(mark);
  const pts = mark.note
    ? [[mark.note.x, mark.note.y], [mark.note.x + mark.note.w, mark.note.y + mark.note.h], [mark.note.x + mark.note.w, mark.note.y], [mark.note.x, mark.note.y + mark.note.h]]
    : mark.strokes.flat();
  const mb = mark.note ? { x: mark.note.x, y: mark.note.y, w: mark.note.w, h: mark.note.h } : bboxOf(pts);
  const loop = cls.gesture === 'loop' || cls.gesture === 'open-loop' ? mark.strokes[0] : null;
  const facts = [];
  for (const s of shapes) {
    if (s.type === 'connector') continue;
    const f = { id: s.id };
    f.distance = Math.round(mark.note ? rectGap(mb, s) : Math.min(...pts.map(p => distPointRect(p[0], p[1], s))));
    if (!mark.note) f.inkInside = round(pts.filter(p => inRect(p[0], p[1], s)).length / pts.length);
    f.sizeRatio = round((mb.w * mb.h) / (s.w * s.h));
    if (loop) {
      let n = 0, inside = 0;
      for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) {
        n++;
        if (pointInPoly(s.x + (i + 0.5) * s.w / 10, s.y + (j + 0.5) * s.h / 10, loop)) inside++;
      }
      f.enclosed = round(inside / n);
    }
    if (cls.gesture === 'cross') f.crossCenterInside = inRect(cls.center[0], cls.center[1], s);
    if (cls.gesture === 'check') f.checkCornerInside = inRect(cls.corner[0], cls.corner[1], s);
    if (cls.gesture === 'arrow') {
      f.headDistance = Math.round(distPointRect(cls.head[0], cls.head[1], s));
      f.tailDistance = Math.round(distPointRect(cls.tail[0], cls.tail[1], s));
    }
    if (s.parent) f.parent = s.parent;
    const relevant = f.distance <= 120 || (f.enclosed ?? 0) > 0 || f.headDistance <= 120 || f.tailDistance <= 120;
    if (relevant) facts.push(f);
  }
  facts.sort((a, b) => a.distance - b.distance || (b.enclosed ?? 0) - (a.enclosed ?? 0));
  const ink = { gesture: cls.gesture };
  for (const k of ['turning', 'gapRatio', 'angle']) if (cls[k] !== undefined) ink[k] = cls[k];
  for (const k of ['center', 'head', 'tail', 'corner']) if (cls[k]) ink[k] = cls[k].slice(0, 2).map(Math.round);
  ink.bbox = { x: Math.round(mb.x), y: Math.round(mb.y), w: Math.round(mb.w), h: Math.round(mb.h) };
  if (!mark.note) ink.strokes = mark.strokes.length;
  return { ink, shapes: facts };
}

// A code-only reader: no model. Baseline for the LLM methods.
export function ruleRead(mark, shapes) {
  const { ink, shapes: f } = analyzeMark(mark, shapes);
  const byId = Object.fromEntries(shapes.map(s => [s.id, s]));
  const sizeFit = x => Math.abs(Math.log(Math.max(x.sizeRatio, 1e-3)));
  const g = ink.gesture;
  if (g === 'note') {
    const t = mark.note.text.toLowerCase();
    const near = [...f].sort((a, b) => a.distance - b.distance);
    let target = near[0]?.id;
    // a note that sits on a container belongs to the nearest child inside it
    if (near[0] && near[0].distance === 0) {
      const kids = near.filter(x => byId[x.id].parent === near[0].id && x.distance <= 40);
      if (kids.length) target = kids[0].id;
    }
    const named = shapes.filter(s => s.label && s.type !== 'connector' && t.includes(s.label.toLowerCase()));
    if (named.length) target = named[0].id;
    let intent = 'annotate';
    if (/\b(drop|kill|remove|delete|not this|no to|cut)\b/.test(t)) intent = 'reject';
    else if (/\b(ship|go with|keep|winner|pick|this one|yes)\b/.test(t)) intent = 'select';
    return { targets: target ? [target] : [], intent };
  }
  if (g === 'loop' || g === 'open-loop') {
    let c = f.filter(x => (x.enclosed ?? 0) >= 0.6);
    if (!c.length) c = [...f].sort((a, b) => (b.enclosed ?? 0) - (a.enclosed ?? 0)).slice(0, 1);
    const ids = new Set(c.map(x => x.id));
    c = c.filter(x => !(byId[x.id].parent && ids.has(byId[x.id].parent)));
    return { targets: c.map(x => x.id), intent: 'select' };
  }
  if (g === 'cross') {
    const score = x => x.inkInside - 0.3 * sizeFit(x);
    const c = f.filter(x => x.inkInside >= 0.3).sort((a, b) => score(b) - score(a));
    return { targets: c.length ? [c[0].id] : [f[0]?.id].filter(Boolean), intent: 'reject' };
  }
  if (g === 'check') {
    const c = f.filter(x => x.checkCornerInside).sort((a, b) => (byId[a.id].w * byId[a.id].h) - (byId[b.id].w * byId[b.id].h));
    return { targets: c.length ? [c[0].id] : [f[0]?.id].filter(Boolean), intent: 'select' };
  }
  if (g === 'arrow') {
    const pick = k => {
      const c = f.filter(x => x[k] <= 60).sort((a, b) => a[k] - b[k] || (byId[a.id].w * byId[a.id].h) - (byId[b.id].w * byId[b.id].h));
      return c[0]?.id;
    };
    const head = pick('headDistance'), tail = f.filter(x => x.tailDistance <= 30).sort((a, b) => a.tailDistance - b.tailDistance)[0]?.id;
    if (tail && head && tail !== head) return { targets: [tail, head], intent: 'connect' };
    return { targets: head ? [head] : [], intent: 'select' };
  }
  // line, squiggle, scribble: the smallest shape that holds most of the ink
  const area = x => byId[x.id].w * byId[x.id].h;
  let c = f.filter(x => x.inkInside >= 0.6).sort((a, b) => area(a) - area(b));
  if (!c.length) c = [...f].sort((a, b) => (b.inkInside ?? 0) - (a.inkInside ?? 0));
  return { targets: c.length ? [c[0].id] : [], intent: g === 'line' || g === 'scribble' ? 'reject' : 'select' };
}
