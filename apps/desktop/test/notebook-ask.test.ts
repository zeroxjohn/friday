// Asking friday about part of a notebook: the context main builds for the agent (coordinator/boardTools notebookAskText),
// the line-range edit notebook_edit makes, the ask box's label and quick actions (renderer/notebook/card/askScope), and
// the diff an agent's change shows in its cell (renderer/notebook/card/diff).
import { describe, expect, it } from 'vitest'
import { editLines, notebookAskText } from '../src/main/coordinator/boardTools'
import { linesOf, quickActions, scopeLabel } from '../src/renderer/notebook/card/askScope'
import { lineDiff } from '../src/renderer/notebook/card/diff'
import type { NotebookAskScope, NotebookDoc } from '../src/shared/notebook'

const DOC: NotebookDoc = {
  notebookId: 'nb1', boardId: 'b1', title: 'Gradient descent', path: '/tmp/nb1.ipynb', rev: 3,
  cells: [
    { id: 'md', cell_type: 'markdown', source: '# Steps', metadata: {} },
    { id: 'c2', cell_type: 'code', source: 'import numpy as np\nw = 0.0\nw = w - lr * grad\nprint(w)', execution_count: 4, metadata: {},
      outputs: [{ output_type: 'error', ename: 'NameError', evalue: "name 'lr' is not defined", traceback: ['\x1b[0;31mNameError\x1b[0m: name \'lr\' is not defined'] }] },
    { id: 'c3', cell_type: 'code', source: 'print(1)', execution_count: 5, metadata: {}, outputs: [{ output_type: 'stream', name: 'stdout', text: '1\n' }] },
  ],
}
const scope = (s: Partial<NotebookAskScope>): NotebookAskScope => ({ notebookId: 'nb1', cellIds: ['c2'], part: 'source', text: '', lines: null, ...s })

describe('the context a notebook ask sends', () => {
  it('names the notebook and the cell, shows the selected line with its number, the whole cell and its error', () => {
    const t = notebookAskText(DOC, scope({ text: 'w = w - lr * grad', lines: [3, 3] }))
    expect(t).toContain('notebook "Gradient descent", notebookId nb1')
    expect(t).toContain('Cell 2 of 3, cellId c2, code. Selected lines 3 of its code:\n  3 | w = w - lr * grad')
    expect(t).toContain('Its full code:\n  1 | import numpy as np\n  2 | w = 0.0\n  3 | w = w - lr * grad\n  4 | print(w)')
    expect(t).toContain("Its latest output (an error):\nNameError: name 'lr' is not defined")
    expect(t).toContain('startLine 3 and endLine 3')
  })
  it('quotes selected output text, and lists every cell of a multi-cell selection', () => {
    expect(notebookAskText(DOC, scope({ cellIds: ['c3'], part: 'output', text: '1' }))).toContain('Cell 3 of 3, cellId c3, code. Selected in its output:\n1')
    const many = notebookAskText(DOC, scope({ cellIds: ['md', 'c2', 'c3'], text: '# Steps …' }))
    expect(many).toContain('Cell 1 of 3, cellId md, markdown.')
    expect(many).toContain('Cell 3 of 3, cellId c3, code.')
    expect(many).not.toContain('startLine')
  })
  it('is empty for cells that are gone', () => {
    expect(notebookAskText(DOC, scope({ cellIds: ['gone'] }))).toBe('')
  })
})

describe('notebook_edit on a line range', () => {
  it('replaces only the lines asked for', () => {
    expect(editLines('a\nb\nc', 'B', 2, 2)).toEqual({ source: 'a\nB\nc' })
    expect(editLines('a\nb\nc', 'B1\nB2\n', 2, 3)).toEqual({ source: 'a\nB1\nB2' })
    expect(editLines('a\nb', 'x', 3, undefined)).toEqual({ source: 'a\nb\nx' })
    expect(editLines('a\nb', 'x', 1, 0)).toEqual({ source: 'x\na\nb' })
    expect(editLines('a\nb', 'whole', undefined, undefined)).toEqual({ source: 'whole' })
  })
  it('refuses lines that are not in the cell', () => {
    expect(editLines('a\nb', 'x', 4, 4)).toHaveProperty('error')
    expect(editLines('a\nb', 'x', 2, 5)).toHaveProperty('error')
  })
})

describe('the ask box for a notebook selection', () => {
  it('finds a selection\'s lines in the cell', () => {
    expect(linesOf('a\nbb\ncc\nd', 'bb\ncc')).toEqual([2, 3])
    expect(linesOf('a\nbb', 'bb\n')).toEqual([2, 2])
    expect(linesOf('a', 'zz')).toBeNull()
  })
  it('labels the scope', () => {
    expect(scopeLabel(scope({ lines: [3, 3] }), DOC)).toBe('Cell 2, line 3')
    expect(scopeLabel(scope({ lines: [1, 4] }), DOC)).toBe('Cell 2, lines 1–4')
    expect(scopeLabel(scope({ cellIds: ['c3'], part: 'output' }), DOC)).toBe('Cell 3 output')
    expect(scopeLabel(scope({ cellIds: ['md', 'c3'] }), DOC)).toBe('Cells 1–3')
  })
  it('offers Fix this error only on an error, and Optimize only on code', () => {
    expect(quickActions(scope({ lines: [3, 3] }), DOC).map((a) => a.label)).toEqual(['Explain', 'Fix this error', 'Optimize'])
    expect(quickActions(scope({ cellIds: ['c3'], part: 'output', text: '1' }), DOC).map((a) => a.label)).toEqual(['Explain'])
  })
})

describe('the diff of an agent\'s change', () => {
  it('shows removed and added lines with the lines around them, and folds long unchanged runs', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].join('\n'), after = ['a', 'b', 'c', 'D', 'e', 'f', 'g'].join('\n')
    expect(lineDiff(before, after, 1)).toEqual([
      { kind: 'skip', count: 2 }, { kind: 'same', text: 'c' }, { kind: 'del', text: 'd' }, { kind: 'add', text: 'D' }, { kind: 'same', text: 'e' }, { kind: 'skip', count: 2 },
    ])
  })
  it('handles an empty cell on either side', () => {
    expect(lineDiff('', 'x').filter((r) => r.kind !== 'same')).toEqual([{ kind: 'del', text: '' }, { kind: 'add', text: 'x' }])
  })
})
