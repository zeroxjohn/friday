// MorphTooltip: friday's canvas toolbar with one tooltip that morphs between tools.
// Rebuilt from designbookmark.com/motion-src/morph-tooltip (tooltip.js + shared/motion.js).
// The spring values and the integrator are the same as the source (stiffness/damping, mass 1,
// semi-implicit Euler, 4 substeps per frame, frame dt capped at 1/30 s). The values come from
// friday's tokens.css (--fd-spring-*), with the source values as fallbacks.
// No dependencies other than React. Import tokens.css once in the app, and MorphTooltip.css next to this file.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import "./MorphTooltip.css";

export type MorphTool = {
  id: string;
  label: string;
  /** Shown as a key chip, e.g. "R". The app binds the key; this component only shows it. */
  shortcut?: string;
  icon: ReactNode;
  /** The button's accessible name when it needs more than the tooltip, e.g. "Re-check Claude Code". Default: label. */
  ariaLabel?: string;
  /** aria-disabled: the button keeps its focus and tooltip, and a click does nothing. */
  disabled?: boolean;
};

export type MorphTooltipProps = {
  tools: MorphTool[];
  /** The selected tool. Leave it out for action buttons: nothing is pressed, and every button is a tab stop. */
  value?: string;
  onValueChange: (id: string) => void;
  /** Where the tooltip sits relative to the toolbar. Use "top" for a bottom toolbar. */
  side?: "top" | "bottom";
  /** Delay before the first tooltip shows, in ms. Moving between tools after that is instant. Default: --fd-tooltip-delay. */
  openDelay?: number;
  /** 1 = real time, 0.25 = slow motion for review. */
  timeScale?: number;
  "aria-label"?: string;
  className?: string;
};

type Pair = readonly [stiffness: number, damping: number];
type Spring = { x: number; v: number; t: number; k: number; c: number; eps: number };

const FALLBACK = {
  lead: [620, 36],
  trail: [190, 19],
  tail: [300, 22],
  show: [420, 24],
  fade: [420, 32],
  pop: [520, 16],
} as const satisfies Record<string, Pair>;

const SUBSTEPS = 4;
const MAX_DT = 1 / 30;
const LABEL_SLIDE = 14;
const LABEL_BLUR = 3;
const MIN_TIP = 30;
const MIN_HL = 20;
const EDGE = 8;
const TIP_GAP = 12 + 34;

/**
 * The room a tip has, in the bar's own px (a bar inside a zoomed card is scaled): the window, narrowed by every ancestor
 * that clips (a card, a scrolling list), so a tip is never cut off. flip: the preferred side has no room and the other has.
 */
function room(root: HTMLElement, side: "top" | "bottom") {
  const r = root.getBoundingClientRect();
  const s = r.width / (root.offsetWidth || r.width) || 1;
  let lo = 0, hi = window.innerWidth, top = 0, bottom = window.innerHeight;
  for (let p = root.parentElement; p; p = p.parentElement) {
    const st = getComputedStyle(p);
    if (st.overflowX === "visible" && st.overflowY === "visible") continue;
    const b = p.getBoundingClientRect();
    lo = Math.max(lo, b.left); hi = Math.min(hi, b.right); top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom);
  }
  const need = TIP_GAP * s + EDGE;
  const above = r.top - need >= top, below = r.bottom + need <= bottom;
  const flip = side === "top" ? !above && below : !below && above;
  return { lo: (lo - r.left) / s + EDGE, hi: (hi - r.left) / s - EDGE, flip };
}

const spring = (x: number, [k, c]: Pair, eps: number): Spring => ({ x, v: 0, t: x, k, c, eps });
const tune = (s: Spring, [k, c]: Pair, reduce: boolean) => {
  s.k = k;
  s.c = reduce ? 2 * Math.sqrt(k) : c;
};
const step = (s: Spring, dt: number) => {
  const a = -s.k * (s.x - s.t) - s.c * s.v;
  s.v += a * dt;
  s.x += s.v * dt;
};
const resting = (s: Spring) => Math.abs(s.x - s.t) < s.eps && Math.abs(s.v) < s.eps * 10;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

function readPair(el: Element, name: string, fallback: Pair): Pair {
  const parts = getComputedStyle(el).getPropertyValue(name).trim().split(/\s+/).map(Number);
  return parts.length === 2 && parts.every(Number.isFinite) ? [parts[0], parts[1]] : fallback;
}
function readMs(el: Element, name: string, fallback: number): number {
  const n = parseFloat(getComputedStyle(el).getPropertyValue(name));
  return Number.isFinite(n) ? n : fallback;
}

type Engine = {
  springs: Record<keyof typeof FALLBACK, Pair>;
  reduce: boolean;
  TL: Spring; TR: Spring; TX: Spring; HL: Spring; HR: Spring; A: Spring;
  labels: { o: Spring; dir: number; w: number }[];
  pops: Spring[];
  cur: number;
  pending: number;
  centers: number[];
  toolW: number;
  barW: number;
  pad: number;
  lo: number;
  hi: number;
  flip: boolean;
  hideTimer: number;
  openTimer: number;
  raf: number;
  last: number;
};

export function MorphTooltip({
  tools,
  value,
  onValueChange,
  side = "top",
  openDelay,
  timeScale = 1,
  "aria-label": ariaLabel = "Tools",
  className,
}: MorphTooltipProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLElement>(null);
  const hlRef = useRef<HTMLElement>(null);
  const toolRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const iconRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const labelRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const engine = useRef<Engine | null>(null);
  const scale = useRef(timeScale);
  scale.current = timeScale;
  const delay = useRef(openDelay);
  delay.current = openDelay;
  const toolsKey = tools.map((t) => t.id + "\u0000" + t.label + "\u0000" + (t.shortcut ?? "")).join("\u0001");
  const sign = side === "top" ? 1 : -1;
  const fit = (e: Engine, root: HTMLElement) => {
    Object.assign(e, room(root, side));
    root.dataset.side = e.flip ? (side === "top" ? "bottom" : "top") : side;
  };

  const render = useCallback(() => {
    const e = engine.current;
    const tip = tipRef.current, tail = tailRef.current, hl = hlRef.current;
    if (!e || !tip || !tail || !hl) return;
    const a = clamp(e.A.x, 0, 1.15), op = clamp(e.A.x, 0, 1).toFixed(3);
    const rise = e.reduce ? 0 : 1 - a;
    const grow = e.reduce ? 1 : a;
    const l0 = Math.min(e.TL.x, e.TR.x - MIN_TIP), w = e.TR.x - l0;
    const minL = e.lo, maxL = e.hi - w;
    const sg = e.flip ? -sign : sign;
    const l = clamp(l0, minL, Math.max(minL, maxL));
    tip.style.width = w.toFixed(2) + "px";
    tip.style.opacity = op;
    tip.style.transform = "translate(" + l.toFixed(2) + "px," + (sg * rise * 6).toFixed(2) + "px) scale(" + (e.reduce ? 1 : 0.72 + 0.28 * a).toFixed(4) + ")";
    const tx = clamp(e.TX.x, l + 12, l + w - 12);
    tail.style.opacity = op;
    tail.style.transform = "translate(" + (tx - 6).toFixed(2) + "px," + (sg * rise * 8).toFixed(2) + "px) rotate(45deg) scale(" + grow.toFixed(3) + ")";
    hl.style.opacity = op;
    const hx = clamp(Math.min(e.HL.x, e.HR.x - MIN_HL), e.pad, e.barW - e.pad - MIN_HL);
    const hr = clamp(e.HR.x, hx + MIN_HL, e.barW - e.pad);
    hl.style.width = (hr - hx).toFixed(2) + "px";
    hl.style.transform = "translateX(" + hx.toFixed(2) + "px)";
    e.labels.forEach((lb, i) => {
      const el = labelRefs.current[i];
      if (!el) return;
      const o = clamp(lb.o.x, 0, 1);
      el.style.opacity = o.toFixed(3);
      el.style.transform = "translateX(calc(-50% + " + (e.reduce ? 0 : lb.dir * (1 - o) * LABEL_SLIDE).toFixed(2) + "px))";
      el.style.filter = !e.reduce && o > 0.02 && o < 0.98 ? "blur(" + ((1 - o) * LABEL_BLUR).toFixed(2) + "px)" : "none";
    });
    e.pops.forEach((p, i) => {
      const el = iconRefs.current[i];
      if (el) el.style.transform = p.x === 1 ? "" : "scale(" + p.x.toFixed(4) + ")";
    });
  }, [sign]);

  const kick = useCallback(() => {
    const e = engine.current;
    if (!e || e.raf) return;
    e.last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min((now - e.last) / 1000, MAX_DT) * scale.current;
      e.last = now;
      const all = [e.TL, e.TR, e.TX, e.HL, e.HR, e.A, ...e.labels.map((l) => l.o), ...e.pops];
      for (let k = 0; k < SUBSTEPS; k++) all.forEach((s) => step(s, dt / SUBSTEPS));
      const done = all.every(resting);
      if (done) all.forEach((s) => { s.x = s.t; s.v = 0; });
      render();
      e.raf = done ? 0 : requestAnimationFrame(frame);
    };
    e.raf = requestAnimationFrame(frame);
  }, [render]);

  const measure = useCallback(() => {
    const e = engine.current, bar = barRef.current, root = rootRef.current;
    if (!e || !bar || !root) return;
    const btns = toolRefs.current.slice(0, tools.length);
    e.centers = btns.map((b) => (b ? b.offsetLeft + b.offsetWidth / 2 : 0));
    e.toolW = btns[0]?.offsetWidth ?? 44;
    e.pad = btns[0]?.offsetLeft ?? 6;
    e.barW = bar.offsetWidth;
    fit(e, root);
    e.labels.forEach((l, i) => { l.w = labelRefs.current[i]?.offsetWidth || l.w; });
    const hl = hlRef.current;
    if (hl && btns[0]) { hl.style.top = btns[0].offsetTop + "px"; hl.style.height = btns[0].offsetHeight + "px"; }
    if (e.cur > -1) place(e.cur, false);
    render();
  }, [tools.length, render, side]);

  function place(i: number, snap: boolean) {
    const e = engine.current!;
    const c = e.centers[i] ?? 0, half = (e.labels[i]?.w ?? 96) / 2, hw = e.toolW / 2;
    const to: [Spring, number][] = [[e.TL, c - half], [e.TR, c + half], [e.TX, c], [e.HL, c - hw], [e.HR, c + hw]];
    to.forEach(([s, v]) => { s.t = v; if (snap) { s.x = v; s.v = 0; } });
  }

  function point(i: number) {
    const e = engine.current;
    if (!e) return;
    window.clearTimeout(e.hideTimer); e.hideTimer = 0;
    window.clearTimeout(e.openTimer); e.openTimer = 0; e.pending = -1;
    if (rootRef.current) fit(e, rootRef.current);
    if (i === e.cur) { e.A.t = 1; kick(); return; }
    const dir = e.cur < 0 ? 0 : Math.sign(i - e.cur);
    if (e.A.x < 0.3) {
      place(i, true);
      e.labels.forEach((l, k) => { l.o.x = l.o.t = k === i ? 1 : 0; l.o.v = 0; l.dir = 0; });
    } else {
      const right = dir >= 0;
      [e.TR, e.HR].forEach((s) => tune(s, right ? e.springs.lead : e.springs.trail, e.reduce));
      [e.TL, e.HL].forEach((s) => tune(s, right ? e.springs.trail : e.springs.lead, e.reduce));
      place(i, false);
      e.labels.forEach((l, k) => {
        if (k === i) { l.dir = dir; l.o.t = 1; }
        else if (l.o.t === 1) { l.dir = -dir; l.o.t = 0; }
      });
    }
    e.cur = i;
    e.A.t = 1;
    kick();
  }

  function hover(i: number) {
    const e = engine.current, root = rootRef.current;
    if (!e || !root) return;
    const shown = e.A.t === 1 || e.hideTimer !== 0;
    if (shown) return point(i);
    e.pending = i;
    if (e.openTimer) return;
    const ms = delay.current ?? readMs(root, "--fd-tooltip-delay", 300);
    e.openTimer = window.setTimeout(() => { e.openTimer = 0; if (e.pending > -1) point(e.pending); }, ms / scale.current);
  }

  function leave() {
    const e = engine.current, root = rootRef.current;
    if (!e || !root) return;
    window.clearTimeout(e.openTimer); e.openTimer = 0; e.pending = -1;
    window.clearTimeout(e.hideTimer);
    const ms = readMs(root, "--fd-tooltip-hide-delay", 140);
    e.hideTimer = window.setTimeout(hideNow, ms / scale.current);
  }

  function hideNow() {
    const e = engine.current;
    if (!e) return;
    window.clearTimeout(e.hideTimer); e.hideTimer = 0;
    window.clearTimeout(e.openTimer); e.openTimer = 0; e.pending = -1;
    e.A.t = 0;
    e.cur = -1;
    kick();
  }

  function select(i: number) {
    const e = engine.current;
    if (!e) return;
    onValueChange(tools[i].id);
    if (e.pops[i]) e.pops[i].x = 0.78;
    e.A.x = Math.min(e.A.x, 0.9);
    kick();
  }

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const springs = {
      lead: readPair(root, "--fd-spring-lead", FALLBACK.lead),
      trail: readPair(root, "--fd-spring-trail", FALLBACK.trail),
      tail: readPair(root, "--fd-spring-tooltip-tail", FALLBACK.tail),
      show: readPair(root, "--fd-spring-tooltip-show", FALLBACK.show),
      fade: readPair(root, "--fd-spring-fade", FALLBACK.fade),
      pop: readPair(root, "--fd-spring-pop", FALLBACK.pop),
    };
    const make = (x: number, p: Pair, eps: number) => { const s = spring(x, p, eps); tune(s, p, reduce); return s; };
    const prev = engine.current;
    engine.current = {
      springs, reduce,
      TL: make(0, springs.lead, 0.01), TR: make(0, springs.lead, 0.01), TX: make(0, springs.tail, 0.01),
      HL: make(0, springs.lead, 0.01), HR: make(0, springs.lead, 0.01), A: make(0, springs.show, 0.001),
      labels: tools.map(() => ({ o: make(0, springs.fade, 0.001), dir: 0, w: 96 })),
      pops: tools.map(() => make(1, springs.pop, 0.0005)),
      cur: -1, pending: -1, centers: [], toolW: 44, barW: 0, pad: 6, lo: EDGE, hi: window.innerWidth - EDGE, flip: false,
      hideTimer: 0, openTimer: 0, raf: 0, last: 0,
    };
    if (prev) { cancelAnimationFrame(prev.raf); clearTimeout(prev.hideTimer); clearTimeout(prev.openTimer); }
    measure();
    const ro = new ResizeObserver(measure);
    if (barRef.current) ro.observe(barRef.current);
    labelRefs.current.forEach((el) => el && ro.observe(el));
    document.fonts?.ready.then(measure);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      const e = engine.current;
      if (e) { cancelAnimationFrame(e.raf); clearTimeout(e.hideTimer); clearTimeout(e.openTimer); e.raf = 0; }
    };
  }, [toolsKey, measure]);

  useEffect(() => {
    const onKey = (ev: globalThis.KeyboardEvent) => { if (ev.key === "Escape") hideNow(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const selected = value === undefined ? -1 : Math.max(0, tools.findIndex((t) => t.id === value));

  function onToolbarKey(ev: KeyboardEvent<HTMLDivElement>) {
    const from = toolRefs.current.findIndex((b) => b === document.activeElement);
    if (from < 0) return;
    const last = tools.length - 1;
    const to = ev.key === "ArrowRight" || ev.key === "ArrowDown" ? (from === last ? 0 : from + 1)
      : ev.key === "ArrowLeft" || ev.key === "ArrowUp" ? (from === 0 ? last : from - 1)
      : ev.key === "Home" ? 0 : ev.key === "End" ? last : -1;
    if (to < 0) return;
    ev.preventDefault();
    toolRefs.current[to]?.focus();
  }

  return (
    <div ref={rootRef} className={"fd-mt" + (className ? " " + className : "")} data-side={side}>
      <i ref={tailRef} className="fd-mt-tail" aria-hidden="true" />
      <div ref={tipRef} className="fd-mt-tip" aria-hidden="true">
        {tools.map((t, i) => (
          <span key={t.id} ref={(el) => { labelRefs.current[i] = el; }} className="fd-mt-label">
            {t.label}
            {t.shortcut ? <kbd>{t.shortcut}</kbd> : null}
          </span>
        ))}
      </div>
      <div
        ref={barRef}
        className="fd-mt-bar"
        role="toolbar"
        aria-label={ariaLabel}
        onPointerLeave={leave}
        onKeyDown={onToolbarKey}
      >
        <i ref={hlRef} className="fd-mt-hl" aria-hidden="true" />
        {tools.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => { toolRefs.current[i] = el; }}
            type="button"
            className="fd-mt-tool"
            aria-label={t.ariaLabel ?? t.label}
            aria-keyshortcuts={t.shortcut}
            aria-pressed={value === undefined ? undefined : i === selected}
            aria-disabled={t.disabled || undefined}
            tabIndex={value === undefined || i === selected ? 0 : -1}
            onPointerEnter={(ev) => { if (ev.pointerType !== "touch") hover(i); }}
            onFocus={(ev) => { if (ev.currentTarget.matches(":focus-visible")) point(i); }}
            onBlur={leave}
            onClick={() => { point(i); if (!t.disabled) select(i); }}
          >
            <span ref={(el) => { iconRefs.current[i] = el; }} className="fd-mt-icon">{t.icon}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
