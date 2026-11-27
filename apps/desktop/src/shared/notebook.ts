// The notebook's shared shapes (docs: captain drive handoffs/notebook-spec.md). Main and the page both import this file.
// Cells and outputs follow nbformat 4.5, so a NotebookDoc is the .ipynb's content with friday's ids beside it.

/**
 * The board zoom at and above which a notebook card's cells are live editors; below NOTEBOOK_ZOOM_STATIC they are static
 * text laid out the same, so the switch shows no change. The gap between the two keeps a zoom that rests near the
 * threshold from flipping back and forth.
 */
export const NOTEBOOK_ZOOM_LIVE = 0.5
export const NOTEBOOK_ZOOM_STATIC = 0.45

/**
 * The scale a corner drag gives a notebook card's content, its text included, as an answer card's: from 0.75 (code still
 * readable) to 6. Past 6 the box keeps growing and the cells reflow at the largest size. The board's zoom multiplies it.
 */
export const NOTEBOOK_MIN_SCALE = 0.75
export const NOTEBOOK_MAX_SCALE = 6
/** The smallest a resize leaves a card at scale 1, in board units: its header and a cell. A card never flips. */
export const NOTEBOOK_MIN_W = 240
export const NOTEBOOK_MIN_H = 160

export type MimeBundle = Record<string, string | string[] | unknown>

export type NbOutput =
  | { output_type: 'stream'; name: 'stdout' | 'stderr'; text: string }
  | { output_type: 'execute_result'; execution_count: number | null; data: MimeBundle; metadata: Record<string, unknown> }
  | { output_type: 'display_data'; data: MimeBundle; metadata: Record<string, unknown> }
  | { output_type: 'error'; ename: string; evalue: string; traceback: string[] }

export type CellType = 'code' | 'markdown'

export interface NbCell {
  /** nbformat 4.5 cell id: stable across edits, runs and relaunches. */
  id: string
  cell_type: CellType
  source: string
  /** Code cells only. */
  execution_count?: number | null
  outputs?: NbOutput[]
  metadata: Record<string, unknown>
}

export interface NotebookDoc {
  notebookId: string
  /** The board the notebook was made on: its kernel. */
  boardId: string
  title: string
  /** Absolute path of the .ipynb (a project folder, or userData/attachments/notebooks). */
  path: string
  cells: NbCell[]
  /** Bumped on every change main accepts; the page drops events older than the doc it holds. */
  rev: number
}

/** One edit to a notebook's cells. Main applies it, saves the file (debounced) and returns the new doc. */
export type CellPatch =
  | { op: 'add'; cell: { id?: string; cell_type: CellType; source: string }; after: string | null }
  | { op: 'edit'; cellId: string; source: string }
  | { op: 'type'; cellId: string; cell_type: CellType }
  | { op: 'delete'; cellId: string }
  | { op: 'move'; cellId: string; after: string | null }
  | { op: 'clear'; cellId: string | null }
  | { op: 'title'; title: string }

export type KernelState = 'off' | 'preparing' | 'starting' | 'idle' | 'busy' | 'restarting' | 'dead'

export interface KernelStatus { boardId: string; state: KernelState; detail: string | null }

export interface EnvInfo {
  boardId: string
  /** project: a project's .venv; default: the shared scratch env; own: this scratch board's own env. */
  kind: 'project' | 'default' | 'own'
  dir: string
  python: string | null
  packages: { name: string; version: string }[]
  /** The file installs are written to: pyproject.toml or requirements.txt. */
  manifest: string
  ready: boolean
}

export type NotebookEvent =
  | { type: 'kernel'; status: KernelStatus }
  /** An output a running cell produced, in order. clear: a clear_output came first (wait semantics handled by main). */
  | { type: 'output'; notebookId: string; cellId: string; output: NbOutput; clear?: boolean }
  /** A cell started (running true, outputs cleared) or finished (execution_count set). */
  | { type: 'cell'; notebookId: string; cellId: string; running: boolean; queued?: boolean; executionCount: number | null; ok?: boolean }
  /**
   * uv's output while an env is prepared or a package is installed: text is its raw terminal bytes (progress bars, colours;
   * shared/streamText.ts plays them), line a whole line friday adds (the result). done: the install or preparation ended.
   */
  | { type: 'install'; boardId: string; line: string; text?: string; done?: boolean; ok?: boolean }
  /** The doc changed outside this page's own patch (an agent edit, a run's outputs saved). */
  | { type: 'doc'; doc: NotebookDoc }
  /** The notebook's file: saving, saved, changed on disk, or a save that failed (error says why). */
  | { type: 'save'; notebookId: string; state: SaveState; error?: string }

/**
 * Where a notebook's file stands. saving: a change waits for its save (debounced); saved: the file has every change;
 * changed: another program changed the file while friday held unsaved changes, so nothing is written until the person
 * picks Reload or Keep mine; error: the last save failed, or the file is gone.
 */
export type SaveState = 'saving' | 'saved' | 'changed' | 'error'

/**
 * What the person picked in a notebook card when they asked friday about it (⌘E, or the Ask button by the selection):
 * text in one cell's code, in its output, or across several cells. Main reads the cells themselves from the notebook, so
 * only the ids, the text and its place travel. lines: the first and last selected line of the cell's code, 1-based;
 * null for an output, a rendered text cell, several cells, or a cell with nothing selected (the whole cell).
 */
export interface NotebookAskScope {
  notebookId: string
  /** The cells the selection touches, top to bottom. */
  cellIds: string[]
  part: 'source' | 'output'
  text: string
  lines: [number, number] | null
}

export interface CompleteReply { matches: string[]; start: number; end: number }
/** The kernel's inspect_reply as text/plain (ANSI included), or null when it found nothing. */
export interface InspectReply { text: string | null }

/** The PyPI name for an import name that differs from it (ModuleNotFoundError → Install button). A dotted key wins over its top-level package (google.genai is not google). */
const PYPI: Record<string, string> = {
  sklearn: 'scikit-learn', cv2: 'opencv-python', PIL: 'pillow', yaml: 'pyyaml', bs4: 'beautifulsoup4',
  skimage: 'scikit-image', dateutil: 'python-dateutil', dotenv: 'python-dotenv', Crypto: 'pycryptodome',
  serial: 'pyserial', usb: 'pyusb', OpenGL: 'PyOpenGL', attr: 'attrs', jwt: 'PyJWT', git: 'GitPython',
  docx: 'python-docx', pptx: 'python-pptx', magic: 'python-magic', zmq: 'pyzmq', mpl_toolkits: 'matplotlib',
  google: 'google-api-python-client', torchvision: 'torchvision', sentencepiece: 'sentencepiece', faiss: 'faiss-cpu',
  'google.genai': 'google-genai', 'google.generativeai': 'google-generativeai', 'google.protobuf': 'protobuf',
  'google.cloud.storage': 'google-cloud-storage', 'google.cloud.bigquery': 'google-cloud-bigquery',
  fitz: 'pymupdf', Bio: 'biopython', osgeo: 'GDAL', cairo: 'pycairo', nacl: 'PyNaCl', OpenSSL: 'pyOpenSSL',
  websocket: 'websocket-client', multipart: 'python-multipart', grpc: 'grpcio', ffmpeg: 'ffmpeg-python',
  speech_recognition: 'SpeechRecognition', whisper: 'openai-whisper', umap: 'umap-learn', llama_cpp: 'llama-cpp-python',
  psycopg2: 'psycopg2-binary', MySQLdb: 'mysqlclient', kafka: 'kafka-python', pkg_resources: 'setuptools',
  slugify: 'python-slugify', jose: 'python-jose', telegram: 'python-telegram-bot', gi: 'PyGObject', wx: 'wxPython',
  snowflake: 'snowflake-connector-python', ruamel: 'ruamel.yaml', tensorflow_datasets: 'tensorflow-datasets',
  IPython: 'ipython', Levenshtein: 'levenshtein',
}
export function pypiName(importName: string): string {
  const parts = importName.split('.')
  for (let n = parts.length; n > 1; n--) {
    const hit = PYPI[parts.slice(0, n).join('.')]
    if (hit) return hit
  }
  return PYPI[parts[0]] ?? parts[0].replace(/_/g, '-')
}
/** The module a ModuleNotFoundError names, or null. */
export function missingModule(o: NbOutput): string | null {
  // plotly's fig.show() needs nbformat, and says so in a ValueError
  if (o.output_type === 'error' && o.ename === 'ValueError' && /requires nbformat/.test(o.evalue)) return 'nbformat'
  if (o.output_type !== 'error' || o.ename !== 'ModuleNotFoundError') return null
  return /No module named '([^']+)'/.exec(o.evalue)?.[1] ?? null
}
