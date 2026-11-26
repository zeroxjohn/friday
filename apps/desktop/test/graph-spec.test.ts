import { describe, expect, it } from 'vitest'
import { compileExpr, gradient, slope } from '../src/shared/mathExpr'
import { graphSize, parseGraphSpec } from '../src/shared/graphSpec'
import { matrixScale, parseMatrixSpec, scaleAt } from '../src/shared/matrixSpec'

describe('safe expressions', () => {
  const ok = (s: string, scope: Record<string, number> = {}, vars = ['x', 'a']) => {
    const r = compileExpr(s, vars)
    if (!r.ok) throw new Error(r.error)
    return r.fn(scope)
  }
  const refused = (s: string, vars = ['x']) => {
    const r = compileExpr(s, vars)
    return r.ok ? null : r.error
  }

  it('evaluates maths with variables, constants and the ML functions', () => {
    expect(ok('e^x', { x: 1 })).toBeCloseTo(Math.E)
    expect(ok('1 / (1 + e^-x)', { x: 0 })).toBe(0.5)
    expect(ok('sigmoid(x) + relu(-x) + tanh(0)', { x: 0 })).toBe(0.5)
    expect(ok('a*x^2 + 2x', { x: 3, a: 2 })).toBe(24)
    expect(ok('x > 0 ? x : 0.1x', { x: -2 })).toBeCloseTo(-0.2)
    expect(ok('max(0, x) + softplus(0)', { x: -1 })).toBeCloseTo(Math.LN2)
  })

  it('gives NaN, not a complex number or an exception, outside the real domain', () => {
    expect(ok('sqrt(x)', { x: -1 })).toBeNaN()
    expect(ok('log(x)', { x: -1 })).toBeNaN()
  })

  it.each([
    ['import({x: 1})', 'the function "import" is not allowed'],
    ['evaluate("1+1")', 'the function "evaluate" is not allowed'],
    ['parse("x")', 'the function "parse" is not allowed'],
    ['createUnit("foo")', 'the function "createUnit" is not allowed'],
    ['cos.constructor("return process")', 'only named functions can be called'],
    ['x.constructor', 'not allowed in an expression: accessor'],
    ['f(x) = x', 'functionassignment'],
    ['a = 1', 'assignment'],
    ['x; 2', 'block'],
    ['"process"', 'only numbers'],
    ['[1, 2]', 'array'],
    ['{a: 1}', 'object'],
    ['2 cm', 'unknown name "cm"'],
    ['y + 1', 'unknown name "y"'],
    ['x[1]', 'not allowed'],
    ['x\'', 'not allowed'],
  ])('refuses %s', (expr, why) => {
    const err = refused(expr)
    expect(err).not.toBeNull()
    expect(err).toContain(why)
  })

  it('refuses text that does not parse, empty text and very long text', () => {
    expect(refused('x +')).toContain('cannot read')
    expect(refused('   ')).toContain('empty')
    expect(refused('x+'.repeat(200) + 'x')).toContain('longer than')
  })

  it('differentiates any allowed function numerically', () => {
    const f = (x: number) => Math.exp(x)
    expect(slope(f, 1)).toBeCloseTo(Math.E, 5)
    expect(slope((x) => Math.max(0, x), 2)).toBeCloseTo(1, 6)
    const g = gradient((x, y) => x * x + 3 * y * y, 1, 1)
    expect(g[0]).toBeCloseTo(2, 5)
    expect(g[1]).toBeCloseTo(6, 5)
  })
})

describe('graph spec', () => {
  const exp = {
    title: 'The exponential $y = e^x$', x: [-3, 3], y: [-1, 6],
    plots: [{ kind: 'function', id: 'exp', y: 'e^x', label: 'e^x', derivative: true, tangentAt: 'p' }],
    points: [{ id: 'a', x: 0, on: 'exp', label: '(0, 1)' }, { id: 'p', x: 1, on: 'exp', label: '(1, e)', draggable: true }],
    lines: [{ y: 0, style: 'dashed' }],
  }
  const errors = (spec: unknown) => { const r = parseGraphSpec(spec); return r.ok ? [] : r.errors }

  it('accepts John\'s e^x example and a gradient-descent graph', () => {
    expect(errors(exp)).toEqual([])
    expect(errors({
      x: [-3, 3], y: [-3, 3],
      params: [{ name: 'lr', label: '\\eta', min: 0.01, max: 1, value: 0.1 }],
      fields: [{ gradient: 'x^2 + 3y^2', descent: true, contours: true }],
      points: [{ id: 'w', x: 2.5, y: 2, draggable: true }],
      descents: [{ f: 'x^2 + 3y^2', from: 'w', rate: 'lr', steps: 30 }],
    })).toEqual([])
  })

  it('says where each problem is and what to do', () => {
    expect(errors({ ...exp, x: [3, -3] })).toContain('x: the first number must be less than the second')
    expect(errors({ ...exp, plots: [{ kind: 'function', y: 'eval("1")' }] })[0]).toMatch(/^plots\.0\.y: .*"eval" is not allowed/)
    expect(errors({ ...exp, plots: [{ kind: 'function', id: 'f', y: 'a*x' }] })[0]).toContain('unknown name "a"')
    expect(errors({ ...exp, points: [{ id: 'p', x: 0, on: 'nope' }] })[0]).toContain('on must name a function plot')
    expect(errors({ ...exp, points: [{ x: 'a', y: 1, draggable: true }], params: [{ name: 'a', min: 0, max: 1, value: 0 }] }).join()).toContain('needs numbers')
    expect(errors({ ...exp, params: [{ name: 'x', min: 0, max: 1, value: 0 }] })[0]).toContain('slider name')
    expect(errors({ ...exp, params: [{ name: 'a', min: 0, max: 1, value: 2 }] })[0]).toContain('between min and max')
    expect(errors({ ...exp, lines: [{ x: 1, y: 1 }] })[0]).toContain('exactly one of')
    expect(errors({ ...exp, plots: [{ kind: 'series', y: [1, 2, 3], x: [0, 1] }] })[0]).toContain('one value per y')
    expect(errors({ ...exp, fields: [{ dx: 'y' }] })[0]).toContain('gradient, or both dx and dy')
    expect(errors({ ...exp, plots: [{ kind: 'pie' }] }).length).toBeGreaterThan(0)
    expect(errors({ x: [0, 1], y: [0, 1], vectors: [{}], descents: [{}], lines: [{ through: 1 }] }).length).toBeGreaterThan(0)
    expect(errors(null).length).toBeGreaterThan(0)
  })

  it('lets sliders be used in every expression', () => {
    expect(errors({ x: [-1, 1], y: [-1, 1], params: [{ name: 'k', min: 1, max: 5, value: 2 }], plots: [{ kind: 'function', y: 'sin(k x)' }], vectors: [{ to: ['k', 1] }] })).toEqual([])
  })

  it('sizes a card for its title and sliders', () => {
    const r = parseGraphSpec({ ...exp, params: [{ name: 'k', min: 0, max: 1, value: 0 }] })
    expect(r.ok && graphSize(r.spec)).toEqual({ width: 480, height: 432 })
  })
})

describe('matrix spec', () => {
  const errors = (spec: unknown) => { const r = parseMatrixSpec(spec); return r.ok ? [] : r.errors }
  const attn = { rows: ['the', 'cat'], cols: ['the', 'cat'], values: [[0.8, 0.2], [0.3, 0.7]] }

  it('accepts an attention grid and a confusion matrix', () => {
    expect(errors(attn)).toEqual([])
    expect(errors({ title: 'Confusion', rowTitle: 'true', colTitle: 'predicted', values: [[50, 2, 1], [3, 45, 5], [0, 4, 48]], decimals: 0 })).toEqual([])
  })

  it('says which row or label list is the wrong length', () => {
    expect(errors({ values: [[1, 2], [3]] })[0]).toBe('values.1: every row needs 2 values (the first row has 2)')
    expect(errors({ ...attn, rows: ['a'] })[0]).toBe('rows: one row label per row: 2')
    expect(errors({ ...attn, cols: ['a', 'b', 'c'] })[0]).toBe('cols: one column label per column: 2')
    expect(errors({ values: [] }).length).toBeGreaterThan(0)
    expect(errors({ values: [[1, Infinity]] }).length).toBeGreaterThan(0)
  })

  it('picks a diverging scale for weights with both signs, sequential otherwise', () => {
    const w = parseMatrixSpec({ values: [[-2, 1], [0.5, 1]] })
    expect(w.ok && matrixScale(w.spec)).toEqual({ kind: 'diverging', lo: -2, hi: 2 })
    const a = parseMatrixSpec(attn)
    const sc = a.ok ? matrixScale(a.spec) : null
    expect(sc).toEqual({ kind: 'sequential', lo: 0, hi: 0.8 })
    expect(scaleAt(sc!, 0.8)).toBe(1)
    expect(scaleAt({ kind: 'diverging', lo: -2, hi: 2 }, -1)).toBe(-0.5)
  })
})
