import type { Editor, UIState } from '../canvas/editor'
import type { Arrowhead, FillStyle, FontFamily, StrokeStyle, Style, VerticalAlign } from '../canvas/types'
import { DashIcon, EdgeIcon, FillIcon, Icons, RoughIcon, StrokeIcon } from './icons'

const STROKES = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00']
const BACKGROUNDS = ['transparent', '#ffc9c9', '#b2f2bb', '#a5d8ff', '#ffec99']
const FONT_SIZES = [{ v: 16, l: 'S' }, { v: 20, l: 'M' }, { v: 28, l: 'L' }, { v: 36, l: 'XL' }]
const HEADS: { v: Arrowhead; l: string }[] = [{ v: null, l: 'None' }, { v: 'arrow', l: 'Arrow' }, { v: 'triangle', l: 'Triangle' }, { v: 'bar', l: 'Bar' }, { v: 'dot', l: 'Dot' }]

let colorCtx: CanvasRenderingContext2D | null = null
/** Any CSS colour as #rrggbb, so the native colour picker opens on the real value. */
function toHex(c: string | null) {
  if (!c || c === 'transparent') return '#000000'
  colorCtx ??= document.createElement('canvas').getContext('2d')!
  colorCtx.fillStyle = '#000000'
  colorCtx.fillStyle = c
  const v = String(colorCtx.fillStyle)
  return v.startsWith('#') && v.length === 7 ? v : '#000000'
}

type Opt<T> = { v: T; label: string; icon: React.ReactNode }

function Segmented<T>({ label, value, options, onChange }: { label: string; value: T | null; options: Opt<T>[]; onChange: (v: T) => void }) {
  return (
    <fieldset className="prop">
      <legend>{label}{value === null ? <output>Mixed</output> : !options.some((o) => o.v === value) && <output>{String(value)}</output>}</legend>
      <div className="seg">
        {options.map((o) => (
          <button key={String(o.v)} className="seg-btn" aria-pressed={o.v === value} aria-label={o.label} title={o.label} onClick={() => onChange(o.v)}>
            {o.icon}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

function Swatches({ label, value, colors, onChange }: { label: string; value: string | null; colors: string[]; onChange: (c: string) => void }) {
  const custom = value !== null && !colors.includes(value)
  return (
    <fieldset className="prop">
      <legend>{label}{value === null && <output>Mixed</output>}</legend>
      <div className="swatches">
        {colors.map((c) => (
          <button
            key={c}
            className="swatch"
            data-transparent={c === 'transparent' || undefined}
            aria-pressed={c === value}
            aria-label={c === 'transparent' ? 'No fill' : c}
            title={c === 'transparent' ? 'No fill' : c}
            style={{ '--c': c } as React.CSSProperties}
            onClick={() => onChange(c)}
          ><span className="swatch-fill" /></button>
        ))}
        <span className="swatch-sep" aria-hidden="true" />
        <label className="swatch swatch-custom" aria-pressed={custom} title={custom ? 'Custom colour ' + value : 'Custom colour'} style={{ '--c': custom ? value : 'transparent' } as React.CSSProperties}>
          <span className="swatch-fill" />
          <input type="color" aria-label={label + ': custom colour'} value={toHex(value)} onChange={(e) => onChange(e.target.value)} />
        </label>
      </div>
    </fieldset>
  )
}

export function Properties({ editor, ui, onClose }: { editor: Editor; ui: UIState; onClose: () => void }) {
  const drawing = !['selection', 'hand', 'eraser'].includes(ui.tool)
  if (!drawing && !ui.selectionCount) return null
  const types = new Set(drawing ? [ui.tool] : ui.selectionTypes)
  const s = ui.style
  const set = (p: Partial<Style>) => editor.applyStyle(p)
  const has = (...t: string[]) => t.some((x) => types.has(x))
  const shapes = has('rectangle', 'diamond', 'ellipse', 'line')
  const opacity = s.opacity ?? 100
  const strokes = has('rectangle', 'diamond', 'ellipse', 'line', 'arrow', 'freedraw')
  const sel = ui.selectionCount > 0
  // an image or a graph has no stroke of its own: alone they get opacity, layers and actions
  const onlyImages = [...types].every((t) => t === 'image' || t === 'file' || t === 'graph' || t === 'matrix' || t === 'notebook' || t === 'notebook-output', 'web')

  return (
    <aside className="panel properties" aria-label="Style">
      <div className="properties-head">
        <h2 className="mono-label"><span className="sq" />Style</h2>
        <button className="properties-close" aria-label="Close style panel" onClick={onClose}>{Icons.close}</button>
      </div>
      <div className="properties-scroll">
      {!onlyImages && <Swatches label="Stroke" value={s.strokeColor} colors={STROKES} onChange={(c) => set({ strokeColor: c })} />}
      {shapes && <Swatches label="Background" value={s.backgroundColor} colors={BACKGROUNDS} onChange={(c) => set({ backgroundColor: c })} />}
      {shapes && s.backgroundColor !== 'transparent' && s.backgroundColor !== null && (
        <Segmented<FillStyle> label="Fill" value={s.fillStyle} onChange={(v) => set({ fillStyle: v })} options={[
          { v: 'hachure', label: 'Hatch', icon: <FillIcon kind="hachure" /> },
          { v: 'cross-hatch', label: 'Cross-hatch', icon: <FillIcon kind="cross-hatch" /> },
          { v: 'solid', label: 'Solid', icon: <FillIcon kind="solid" /> },
        ]} />
      )}
      {strokes && (
        <Segmented label="Stroke width" value={s.strokeWidth} onChange={(v) => set({ strokeWidth: v })} options={[
          { v: 1, label: 'Thin', icon: <StrokeIcon w={1} /> },
          { v: 2, label: 'Bold', icon: <StrokeIcon w={2.5} /> },
          { v: 4, label: 'Extra bold', icon: <StrokeIcon w={4} /> },
        ]} />
      )}
      {strokes && !has('freedraw') && (
        <Segmented<StrokeStyle> label="Stroke style" value={s.strokeStyle} onChange={(v) => set({ strokeStyle: v })} options={[
          { v: 'solid', label: 'Solid', icon: <DashIcon dash="" /> },
          { v: 'dashed', label: 'Dashed', icon: <DashIcon dash="5 4" /> },
          { v: 'dotted', label: 'Dotted', icon: <DashIcon dash="0.5 4" /> },
        ]} />
      )}
      {strokes && !has('freedraw') && (
        <Segmented label="Sloppiness" value={s.roughness} onChange={(v) => set({ roughness: v })} options={[
          { v: 0, label: 'Architect', icon: <RoughIcon level={0} /> },
          { v: 1, label: 'Artist', icon: <RoughIcon level={1} /> },
          { v: 2, label: 'Cartoonist', icon: <RoughIcon level={2} /> },
        ]} />
      )}
      {has('rectangle', 'diamond', 'line', 'arrow') && (
        <Segmented label="Edges" value={s.rounded} onChange={(v) => set({ rounded: v })} options={[
          { v: false, label: 'Sharp', icon: <EdgeIcon round={false} /> },
          { v: true, label: 'Round', icon: <EdgeIcon round /> },
        ]} />
      )}
      {has('arrow') && (
        <fieldset className="prop">
          <legend>Arrowheads</legend>
          <div className="row">
            <select aria-label="Start arrowhead" value={s.startArrowhead === null ? 'null' : String(s.startArrowhead)} onChange={(e) => set({ startArrowhead: (e.target.value === 'null' ? null : e.target.value) as Arrowhead })}>
              {HEADS.map((h) => <option key={String(h.v)} value={String(h.v)}>{h.l}</option>)}
            </select>
            <select aria-label="End arrowhead" value={String(s.endArrowhead)} onChange={(e) => set({ endArrowhead: (e.target.value === 'null' ? null : e.target.value) as Arrowhead })}>
              {HEADS.map((h) => <option key={String(h.v)} value={String(h.v)}>{h.l}</option>)}
            </select>
          </div>
        </fieldset>
      )}
      {has('text') && (
        <>
          <Segmented label="Font size" value={s.fontSize} onChange={(v) => set({ fontSize: v })} options={FONT_SIZES.map((f) => ({ v: f.v, label: f.l, icon: <span className="seg-text">{f.l}</span> }))} />
          <Segmented<FontFamily> label="Font" value={s.fontFamily} onChange={(v) => set({ fontFamily: v })} options={[
            { v: 'hand', label: 'Hand-drawn', icon: <span className="seg-text font-hand">Aa</span> },
            { v: 'normal', label: 'Normal', icon: <span className="seg-text">Aa</span> },
            { v: 'code', label: 'Code', icon: <span className="seg-text font-code">{'{}'}</span> },
          ]} />
          <Segmented label="Align" value={s.textAlign} onChange={(v) => set({ textAlign: v })} options={(['left', 'center', 'right'] as const).map((a) => ({
            v: a, label: a[0].toUpperCase() + a.slice(1),
            icon: <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><path d="M4 6h14" /><path d={a === 'left' ? 'M4 11h9' : a === 'center' ? 'M7 11h8' : 'M9 11h9'} /><path d="M4 16h14" /></svg>,
          }))} />
          {ui.boundText && (
            <Segmented<VerticalAlign> label="Position" value={s.verticalAlign} onChange={(v) => set({ verticalAlign: v })} options={(['top', 'middle', 'bottom'] as const).map((a) => ({
              v: a, label: a[0].toUpperCase() + a.slice(1),
              icon: <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" fill="none"><rect x="3.5" y="3.5" width="15" height="15" rx="3" strokeOpacity={0.45} /><path d={a === 'top' ? 'M7 7.5h8' : a === 'middle' ? 'M7 11h8' : 'M7 14.5h8'} /></svg>,
            }))} />
          )}
        </>
      )}
      <fieldset className="prop">
        <legend>Opacity <output>{s.opacity === null ? 'Mixed' : s.opacity}</output></legend>
        <input className="range" type="range" min={0} max={100} step={10} value={opacity} aria-label="Opacity" onChange={(e) => set({ opacity: Number(e.target.value) })} />
      </fieldset>
      {sel && (
        <fieldset className="prop">
          <legend>Layers</legend>
          <div className="seg">
            <button className="seg-btn" aria-label="Send to back" title="Send to back  ⌘⇧[" onClick={() => editor.reorder('back')}>{Icons.toBack}</button>
            <button className="seg-btn" aria-label="Send backward" title="Send backward  ⌘[" onClick={() => editor.reorder('backward')}>{Icons.backward}</button>
            <button className="seg-btn" aria-label="Bring forward" title="Bring forward  ⌘]" onClick={() => editor.reorder('forward')}>{Icons.forward}</button>
            <button className="seg-btn" aria-label="Bring to front" title="Bring to front  ⌘⇧]" onClick={() => editor.reorder('front')}>{Icons.toFront}</button>
          </div>
        </fieldset>
      )}
      {sel && (
        <fieldset className="prop">
          <legend>Actions</legend>
          <div className="seg">
            <button className="seg-btn" aria-label="Duplicate" title="Duplicate  ⌘D" onClick={() => editor.duplicateSelection(10, true)}>{Icons.duplicate}</button>
            {ui.canBindText && <button className="seg-btn" aria-label="Bind text" title="Bind text to the shape" onClick={() => editor.bindText()}>{Icons.bindText}</button>}
            {ui.boundText && !ui.editingText && <button className="seg-btn" aria-label="Unbind text" title="Unbind text" onClick={() => editor.unbindText()}>{Icons.unbindText}</button>}
            {ui.selectionCount > 1 && <button className="seg-btn" aria-label="Group" title="Group  ⌘G" onClick={() => editor.group()}>{Icons.group}</button>}
            <button className="seg-btn" aria-label="Lock" title="Lock  ⌘⇧L" onClick={() => editor.toggleLock()}>{Icons.lock}</button>
            <button className="seg-btn danger" aria-label="Delete" title="Delete  ⌫" onClick={() => editor.deleteSelection()}>{Icons.trash}</button>
          </div>
        </fieldset>
      )}
      </div>
    </aside>
  )
}
