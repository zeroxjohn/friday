import { describe, expect, it } from 'vitest'
import { missingModule, pypiName, type NbOutput } from '../src/shared/notebook'
import { ansiClass, appendOutput, applyCarriageReturns, fromCodePoints, latexBody, parseAnsi, sanitizeHtml, stripAnsi, toCodePoints, outputView } from '../src/renderer/notebook/card/outputView'

const E = '\x1b'
const err = (ename: string, evalue: string, traceback: string[] = []): NbOutput => ({ output_type: 'error', ename, evalue, traceback })
const display = (data: Record<string, unknown>): NbOutput => ({ output_type: 'display_data', data, metadata: {} })

describe('parseAnsi', () => {
  it('reads SGR colours and weights into spans and resets on 0', () => {
    const spans = parseAnsi(E + '[0;31mValueError' + E + '[0m: bad ' + E + '[1;32mok' + E + '[39m!')
    expect(spans.map((s) => [s.text, s.fg, s.bold])).toEqual([['ValueError', 'red', false], [': bad ', null, false], ['ok', 'green', true], ['!', null, true]])
  })
  it('maps bright and 256-colour codes to the base hues and drops cursor escapes', () => {
    const spans = parseAnsi(E + '[92mbright' + E + '[38;5;4mlow' + E + '[38;2;1;2;3mrgb' + E + '[2K' + E + '[1Aend')
    expect(spans.map((s) => [s.text, s.fg])).toEqual([['bright', 'green'], ['low', 'blue'], ['rgbend', null]])
  })
  it('gives each style its class', () => {
    expect(ansiClass(parseAnsi(E + '[1;4;35;41mx')[0])).toBe('nb-fg-magenta nb-bg-red nb-b nb-u')
    expect(ansiClass(parseAnsi('plain')[0])).toBe('')
  })
  it('strips every escape from plain text', () => {
    expect(stripAnsi(E + '[0;36mIn ' + E + '[1m[3]' + E + '[0m' + E + ']0;title\x07 done')).toBe('In [3] done')
  })
})

describe('stream text', () => {
  it('keeps what a progress bar wrote last on each line', () => {
    expect(applyCarriageReturns('10%\r50%\r100%\nnext\r\nend')).toBe('100%\nnext\nend')
  })
  it('joins consecutive stream chunks of the same name, as Jupyter does', () => {
    const a: NbOutput = { output_type: 'stream', name: 'stdout', text: 'a' }
    const out = appendOutput(appendOutput(appendOutput([a], { output_type: 'stream', name: 'stdout', text: 'b' }), { output_type: 'stream', name: 'stderr', text: 'w' }), { output_type: 'stream', name: 'stdout', text: 'c' })
    expect(out).toEqual([{ output_type: 'stream', name: 'stdout', text: 'ab' }, { output_type: 'stream', name: 'stderr', text: 'w' }, { output_type: 'stream', name: 'stdout', text: 'c' }])
    expect(a.text).toBe('a')
  })
})

describe('long streams', () => {
  it('shows the tail of a long stream and counts the lines before it', () => {
    const text = Array.from({ length: 2500 }, (_, i) => 'line ' + i).join('\n') + '\n'
    const v = outputView({ output_type: 'stream', name: 'stdout', text })
    expect(v).toMatchObject({ kind: 'stream', hidden: 500, lines: 2500 })
    expect(v.kind === 'stream' && v.spans[0].text.startsWith('line 500\n')).toBe(true)
    expect(outputView({ output_type: 'stream', name: 'stdout', text }, true)).toMatchObject({ hidden: 0, lines: 2500 })
  })
  it('keeps a joined stream compact: a progress bar is one line, not one per frame', () => {
    let out: NbOutput[] = []
    for (let i = 0; i <= 100; i++) out = appendOutput(out, { output_type: 'stream', name: 'stderr', text: '\r' + i + '%|' + '█'.repeat(i / 10) })
    expect(out).toHaveLength(1)
    expect(outputView(out[0])).toMatchObject({ kind: 'stream', lines: 1, spans: [{ text: '100%|██████████' }] })
  })
})

describe('outputView', () => {
  it('shows streams as a terminal does, with their colours, and text/plain without ANSI', () => {
    const v = outputView({ output_type: 'stream', name: 'stderr', text: E + '[31mwarn' + E + '[0m\n 10%\r100%\n' })
    expect(v).toMatchObject({ kind: 'stream', stderr: true, lines: 2, hidden: 0 })
    expect(v.kind === 'stream' && v.spans.map((s) => [s.text, s.fg])).toEqual([['warn', 'red'], ['\n100%', null]])
    expect(outputView({ output_type: 'execute_result', execution_count: 1, data: { 'text/plain': ['[0 1 ', '2]'] }, metadata: {} })).toEqual({ kind: 'text', text: '[0 1 2]', stderr: false })
  })
  it('prefers HTML, then PNG or JPEG, then LaTeX, then plain text', () => {
    expect(outputView(display({ 'text/plain': 'df', 'text/html': '<table><tr><td>1</td></tr></table>' }))).toEqual({ kind: 'html', html: '<table><tr><td>1</td></tr></table>' })
    expect(outputView(display({ 'text/plain': '<Figure>', 'image/png': 'iVBO\nRw==\n' }))).toEqual({ kind: 'image', src: 'data:image/png;base64,iVBORw==', width: null, height: null })
    expect(outputView(display({ 'image/jpeg': '/9j/' }))).toEqual({ kind: 'image', src: 'data:image/jpeg;base64,/9j/', width: null, height: null })
    expect(outputView(display({ 'text/plain': 'x**2', 'text/latex': '$\\displaystyle x^{2}$' }))).toEqual({ kind: 'latex', tex: '\\displaystyle x^{2}' })
    expect(outputView(display({ 'application/json': {} }))).toEqual({ kind: 'empty' })
  })
  it('falls back to text when the HTML sanitizes to nothing', () => {
    expect(outputView(display({ 'text/plain': 'widget', 'text/html': '<script>x()</script>' }))).toEqual({ kind: 'text', text: 'widget', stderr: false })
  })
  it('shows a traceback as spans and offers the PyPI package a ModuleNotFoundError names', () => {
    const v = outputView(err('ModuleNotFoundError', "No module named 'sklearn'", [E + '[0;31mModuleNotFoundError' + E + "[0m: No module named 'sklearn'"]))
    expect(v).toMatchObject({ kind: 'error', install: 'scikit-learn' })
    if (v.kind === 'error') expect(v.traceback.map((s) => s.fg)).toEqual(['red', null])
    expect(outputView(err('ValueError', 'bad'))).toMatchObject({ kind: 'error', install: null, traceback: [{ text: 'ValueError: bad' }] })
  })
  it('strips LaTeX delimiters', () => {
    expect(latexBody('$$a$$')).toBe('a')
    expect(latexBody('\\[ b \\]')).toBe('b')
    expect(latexBody('\\(c\\)')).toBe('c')
    expect(latexBody('d')).toBe('d')
  })
})

describe('plots and rich HTML', () => {
  const meta = (data: Record<string, unknown>, metadata: Record<string, unknown>): NbOutput => ({ output_type: 'display_data', data, metadata })
  it('shows a retina PNG at the size its metadata gives, not twice as big', () => {
    expect(outputView(meta({ 'image/png': 'iVBO' }, { 'image/png': { width: 557, height: 413 } }))).toEqual({ kind: 'image', src: 'data:image/png;base64,iVBO', width: 557, height: 413 })
  })
  it('shows an SVG as an image, which runs no script', () => {
    const v = outputView(display({ 'text/plain': '<Figure>', 'image/svg+xml': '<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>' }))
    expect(v.kind).toBe('image')
    expect(v.kind === 'image' && v.src.startsWith('data:image/svg+xml;charset=utf-8,%3Csvg')).toBe(true)
  })
  it('puts plotly figures, animations, styled tables and videos in a frame, and keeps a plain DataFrame inline', () => {
    const plot = outputView(display({ 'application/vnd.plotly.v1+json': { data: [{ y: [1, 2] }], layout: { title: '</script>' } } }))
    expect(plot.kind).toBe('frame')
    expect(plot.kind === 'frame' && plot.html).toContain('Plotly.newPlot')
    expect(plot.kind === 'frame' && plot.html).not.toContain('</script>"')
    expect(outputView(display({ 'text/html': '<div id="a"></div><script>anim()</script>' })).kind).toBe('frame')
    expect(outputView(display({ 'text/html': '<style type="text/css">#T_1 td { color: red }</style><table id="T_1"><tr><td>1</td></tr></table>' })).kind).toBe('frame')
    expect(outputView(display({ 'text/plain': 'HTML', 'text/html': '<video controls><source src="data:video/mp4;base64,AA"></video>' })).kind).toBe('frame')
    expect(outputView(display({ 'text/html': '<div><style scoped>.dataframe th { x: 1 }</style><table class="dataframe"><tr><td>1</td></tr></table></div>' })).kind).toBe('html')
  })
})

describe('sanitizeHtml', () => {
  it("keeps a pandas table's structure and drops its style block and inline styles", () => {
    const df = '<div>\n<style scoped>\n .dataframe tbody tr th { vertical-align: top; }\n</style>\n<table border="1" class="dataframe">\n  <thead>\n    <tr style="text-align: right;">\n      <th></th>\n      <th>a</th>\n    </tr>\n  </thead>\n  <tbody>\n    <tr>\n      <th>0</th>\n      <td>1.5</td>\n    </tr>\n  </tbody>\n</table>\n<p>1 rows &times; 1 columns</p>\n</div>'
    const out = sanitizeHtml(df)
    expect(out).not.toMatch(/style|class|border|vertical-align/)
    expect(out).toContain('<table>')
    expect(out).toContain('<th>a</th>')
    expect(out).toContain('<td>1.5</td>')
    expect(out).toContain('1 rows &times; 1 columns')
  })
  it('removes scripts, frames and embedded documents with their content', () => {
    expect(sanitizeHtml('a<script>alert(1)</script>b<SCRIPT src=x></SCRIPT>c')).toBe('abc')
    expect(sanitizeHtml('<iframe src="https://x"></iframe><object data=x>o</object><svg><script>1</script></svg>ok')).toBe('ok')
    expect(sanitizeHtml('<scr<script>x</script>ipt>alert(1)</script>')).not.toMatch(/<script|<scr/i)
  })
  it('drops event handlers, links and javascript: URLs, and escapes attribute breakouts', () => {
    expect(sanitizeHtml('<div onclick="steal()" title="t" ONMOUSEOVER=x>d</div>')).toBe('<div title="t">d</div>')
    expect(sanitizeHtml('<a href="javascript:alert(1)">x</a>')).toBe('x')
    expect(sanitizeHtml('<div title=\'a" onmouseover="x\'>y</div>')).toBe('<div title="a&quot; onmouseover=&quot;x">y</div>')
    expect(sanitizeHtml('<td colspan=2 rowspan="3">z</td>')).toBe('<td colspan="2" rowspan="3">z</td>')
  })
  it('loads images only from data:image URLs', () => {
    expect(sanitizeHtml('<img src="data:image/png;base64,iVBORw==" alt="p" onerror="x">')).toBe('<img src="data:image/png;base64,iVBORw==" alt="p">')
    expect(sanitizeHtml('<img src="https://tracker/x.png"><img src="data:image/svg+xml;base64,PHN2Zz4=">')).toBe('<img><img>')
  })
  it('escapes stray angle brackets and drops comments and doctypes', () => {
    expect(sanitizeHtml('<!DOCTYPE html><!-- <script>x</script> -->1 < 2 > 0 <3')).toBe('1 &lt; 2 &gt; 0 &lt;3')
    expect(sanitizeHtml('<div =x title=ok>u')).toBe('<div title="ok">u')
  })
})

describe('pypiName and missingModule', () => {
  it('offers nbformat when plotly says its figures need it', () => {
    expect(missingModule(err('ValueError', 'Mime type rendering requires nbformat>=4.2.0 but it is not installed'))).toBe('nbformat')
    expect(missingModule(err('ValueError', 'bad'))).toBeNull()
  })
  it('names the PyPI package for an import name', () => {
    expect(pypiName('sklearn')).toBe('scikit-learn')
    expect(pypiName('sklearn.linear_model')).toBe('scikit-learn')
    expect(pypiName('cv2')).toBe('opencv-python')
    expect(pypiName('google.generativeai')).toBe('google-generativeai')
    expect(pypiName('google.cloud.storage.blob')).toBe('google-cloud-storage')
    expect(pypiName('google.auth')).toBe('google-api-python-client')
    expect(pypiName('fitz')).toBe('pymupdf')
    expect(pypiName('my_pkg')).toBe('my-pkg')
    expect(pypiName('polars')).toBe('polars')
  })
  it('reads the module a ModuleNotFoundError names, and nothing else', () => {
    expect(missingModule(err('ModuleNotFoundError', "No module named 'sklearn.svm'"))).toBe('sklearn.svm')
    expect(missingModule(err('ImportError', "cannot import name 'x'"))).toBeNull()
    expect(missingModule({ output_type: 'stream', name: 'stdout', text: "No module named 'x'" })).toBeNull()
  })
})

describe('cursor offsets', () => {
  it("converts between the editor's UTF-16 offsets and Jupyter's code points", () => {
    const s = 'π = "😀"; np.'
    expect(toCodePoints(s, s.length)).toBe(s.length - 1)
    expect(fromCodePoints(s, toCodePoints(s, s.length))).toBe(s.length)
    expect(fromCodePoints(s, 6)).toBe(7)
  })
})
