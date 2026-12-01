import type { GraphSpec, GraphState } from '../../shared/graphSpec'
import type { MatrixSpec } from '../../shared/matrixSpec'
import type { DocKind } from '../../shared/docs'
import type { WebKind } from '../../shared/webEmbed'

export type Point = [number, number]

export type ShapeType = 'rectangle' | 'ellipse' | 'diamond'
type LinearType = 'arrow' | 'line'
type ElementType = ShapeType | LinearType | 'freedraw' | 'text' | 'image' | 'file' | 'graph' | 'matrix' | 'notebook' | 'notebook-output' | 'web'

export type FillStyle = 'hachure' | 'cross-hatch' | 'solid'
export type StrokeStyle = 'solid' | 'dashed' | 'dotted'
export type FontFamily = 'hand' | 'normal' | 'code'
export type TextAlign = 'left' | 'center' | 'right'
export type VerticalAlign = 'top' | 'middle' | 'bottom'
export type Arrowhead = 'arrow' | 'triangle' | 'bar' | 'dot' | null

export interface Style {
  strokeColor: string
  backgroundColor: string
  fillStyle: FillStyle
  strokeWidth: number
  strokeStyle: StrokeStyle
  roughness: number
  opacity: number
  rounded: boolean
  fontSize: number
  fontFamily: FontFamily
  textAlign: TextAlign
  verticalAlign: VerticalAlign
  startArrowhead: Arrowhead
  endArrowhead: Arrowhead
}

interface Base {
  id: string
  type: ElementType
  x: number
  y: number
  width: number
  height: number
  angle: number
  seed: number
  version: number
  strokeColor: string
  backgroundColor: string
  fillStyle: FillStyle
  strokeWidth: number
  strokeStyle: StrokeStyle
  roughness: number
  opacity: number
  rounded: boolean
  groupIds: string[]
  locked: boolean
}

interface ShapeElement extends Base {
  type: ShapeType
}

/**
 * An arrow end bound to a shape, Excalidraw's model. fixedPoint is the focus point as a fraction of the shape's
 * unrotated box. 'orbit' ends sit on the outline plus a gap, on the line toward the other end; 'inside' ends sit on
 * the focus point.
 */
export interface Binding {
  elementId: string
  fixedPoint: Point
  mode: 'orbit' | 'inside'
}

export interface LinearElement extends Base {
  type: LinearType
  points: Point[]
  startArrowhead: Arrowhead
  endArrowhead: Arrowhead
  startBinding?: Binding | null
  endBinding?: Binding | null
}

export interface FreedrawElement extends Base {
  type: 'freedraw'
  points: Point[]
  pressures: number[]
}

export interface TextElement extends Base {
  type: 'text'
  text: string
  fontSize: number
  fontFamily: FontFamily
  textAlign: TextAlign
  lineHeight: number
  /**
   * The shape this text is the label of, Excalidraw's model (containerId). A bound text wraps to the shape's inner
   * width, sits inside it by textAlign and verticalAlign, and moves, rotates, copies and deletes with it. text is what
   * was typed, unwrapped; width is the shape's inner width and height the wrapped text's height. Missing or null on a
   * free text and on every element saved before bound text existed.
   */
  containerId?: string | null
  /** Where a bound text sits in its shape. Missing means middle. Free text ignores it. */
  verticalAlign?: VerticalAlign
}

/**
 * A picture from a file, Excalidraw's image element. The bytes are not in the element: fileId names a file in friday's
 * content-addressed store (main/files/store.ts), so a copy, a duplicate or an undo is only a new element.
 */
export interface ImageElement extends Base {
  type: 'image'
  /** The sha256 of the stored file. Null while the file is still being read in. */
  fileId: string | null
  /** pending: being read in, drawn as a placeholder. saved: stored. error: could not be stored or read. */
  status: 'pending' | 'saved' | 'error'
  /** 1, or -1 on an axis the image is mirrored on (a flip, or a resize past the opposite edge). */
  scale: [number, number]
  /** The file's record, as t3's ChatImageAttachment keeps it: the name it was imported with, its type and its size. */
  name: string
  mimeType: string
  sizeBytes: number
}

/**
 * A document on the board (docs/files.md): a card with the type, the name and the size. Like an image, the bytes are in
 * the file store under fileId, and the record (name, type, size) is on the element.
 */
export interface FileElement extends Base {
  type: 'file'
  /** The sha256 of the stored file. */
  fileId: string
  kind: DocKind
  name: string
  mimeType: string
  sizeBytes: number
  /** The page or slide count, when known (docs/files.md). Missing on a card made before previews. */
  pages?: number | null
  /** How many pages have an image (friday-file://<id>/p<N>). 0 or missing: the card shows no preview. */
  rendered?: number
  /** The page the card shows, from 1 (missing: 1). Set from the page strip, PageUp/PageDown, or where the reader closed. */
  page?: number
  /** Where the pages came from (DocPreview.via): converted is an Office document shown as LibreOffice's PDF. */
  via?: 'pdf' | 'converted' | 'quicklook'
}

/**
 * An interactive maths graph (shared/graphSpec.ts): a declarative spec, drawn with Mafs in a DOM layer over the canvas
 * (renderer/embeds). state holds what the person changed (slider values, dragged points), so a reload and an undo keep it.
 */
export interface GraphElement extends Base {
  type: 'graph'
  spec: GraphSpec
  state?: GraphState
}

/** A matrix drawn as a heatmap (shared/matrixSpec.ts): weights, attention scores, a confusion matrix. */
export interface MatrixElement extends Base {
  type: 'matrix'
  spec: MatrixSpec
}

/**
 * A notebook card (captain drive handoffs/notebook-spec.md): cells in a real .ipynb that main owns. The element holds only
 * where the file is, so cell edits never enter the board's scene or its undo. The page draws it live in the embed layer
 * when it is on screen at a readable zoom, and as a static card otherwise.
 */
export interface NotebookElement extends Base {
  type: 'notebook'
  notebookId: string
  /** Absolute path of the .ipynb. */
  path: string
  title: string
  /** A board opened from an offline link: the owner's notebook was in a project folder, so the copy has no file for it. */
  notInCopy?: true
  /** The content's scale from a corner drag (NOTEBOOK_MIN_SCALE to NOTEBOOK_MAX_SCALE); missing is 1. */
  scale?: number
}

/** One cell's outputs dragged out of a notebook: it shows that cell's latest outputs and updates on every run. */
export interface NotebookOutputElement extends Base {
  type: 'notebook-output'
  notebookId: string
  cellId: string
}


/**
 * A live web page on the board (docs/embeds.md): a YouTube video in the youtube-nocookie player, or any page. It is a
 * <webview> in the live layer (renderer/embeds/WebView.tsx); the canvas draws its card under it and in thumbnails.
 */
export interface WebElement extends Base {
  type: 'web'
  kind: WebKind
  /** The address that was pasted, or the page the person browsed to last. */
  url: string
  /** The page's title once it has loaded; null before. */
  title: string | null
  /** YouTube only: where the video was, in seconds, the last time friday looked (saved when control goes back to the board). */
  videoTime?: number
  /** The page's own zoom (1 is 100%), set with ⌘+ and ⌘- while the page has control; never the board's zoom. */
  pageZoom?: number
}


export type Element = ShapeElement | LinearElement | FreedrawElement | TextElement | ImageElement | FileElement | GraphElement | MatrixElement | NotebookElement | NotebookOutputElement | WebElement

export interface Viewport {
  scrollX: number
  scrollY: number
  zoom: number
}

export interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** A file embedded in an exported board, Excalidraw's BinaryFileData: the original bytes as a data: URL. */
export interface EmbeddedFile {
  id: string
  mimeType: string
  dataURL: string
}

export interface FridayFile {
  type: 'friday'
  version: 1
  source: string
  elements: Element[]
  viewport?: Viewport
  /** The image files the elements use, by file id. Only in an exported .friday file; the library keeps files apart. */
  files?: Record<string, EmbeddedFile>
}

export const isImage = (el: Element): el is ImageElement => el.type === 'image'
/** An element the page draws as a live DOM view over the canvas (renderer/embeds): a graph, a matrix, a notebook or a web page. */
export const isEmbed = (el: Element): el is GraphElement | MatrixElement | NotebookElement | NotebookOutputElement | WebElement =>
  el.type === 'graph' || el.type === 'matrix' || el.type === 'notebook' || el.type === 'notebook-output' || el.type === 'web'
export const isNotebook = (el: Element): el is NotebookElement => el.type === 'notebook'
export const isLinear = (el: Element): el is LinearElement => el.type === 'arrow' || el.type === 'line'
export const isBindable = (el: Element) => el.type === 'rectangle' || el.type === 'diamond' || el.type === 'ellipse' || el.type === 'text' || el.type === 'image' || el.type === 'file' || el.type === 'graph' || el.type === 'matrix' || el.type === 'notebook' || el.type === 'notebook-output' || el.type === 'web'
/** A shape that can hold a bound text (Excalidraw isTextBindableContainer, without arrow labels). */
export const isTextContainer = (el: Element) => el.type === 'rectangle' || el.type === 'diamond' || el.type === 'ellipse'
export const isBoundText = (el: Element): el is TextElement => el.type === 'text' && !!el.containerId
export const hasPoints = (el: Element): el is LinearElement | FreedrawElement =>
  el.type === 'arrow' || el.type === 'line' || el.type === 'freedraw'
