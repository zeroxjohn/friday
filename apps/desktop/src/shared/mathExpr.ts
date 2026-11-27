// Safe math expressions for board graphs: "e^x", "1 / (1 + e^-x)", "a*x^2 + b". math.js parses the text into a tree;
// this walks the tree and allows only numbers, the named variables, a short list of maths functions and arithmetic. No
// accessor, assignment, function definition, string, matrix, object or unit ever reaches evaluation, and nothing is
// passed to eval or Function. The check runs before compile, so a refused expression is never compiled.
import { create, all, type MathNode } from 'mathjs'

// Built on first use: create(all) costs milliseconds that no one should wait for while the app loads.
let math: ReturnType<typeof create> | undefined

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))
/** ML functions the maths list lacks, as plain number functions. */
const EXTRA: Record<string, (...a: number[]) => number> = {
  sigmoid,
  relu: (x) => Math.max(0, x),
  softplus: (x) => (x > 30 ? x : Math.log1p(Math.exp(x))),
  gelu: (x) => 0.5 * x * (1 + Math.tanh(Math.sqrt(2 / Math.PI) * (x + 0.044715 * x ** 3))),
  step: (x) => (x >= 0 ? 1 : 0),
  clamp: (x, a, b) => Math.min(Math.max(x, a), b),
}
/** The functions an expression may call. */
export const FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh', 'exp', 'log', 'log2', 'log10', 'log1p',
  'sqrt', 'cbrt', 'abs', 'sign', 'floor', 'ceil', 'round', 'min', 'max', 'pow', 'mod', 'hypot',
  ...Object.keys(EXTRA),
])
/** Names every expression may use besides its variables. */
export const CONSTANTS = new Set(['e', 'pi'])
const OPERATORS = new Set(['add', 'subtract', 'multiply', 'divide', 'pow', 'unaryMinus', 'unaryPlus', 'mod', 'larger', 'smaller', 'largerEq', 'smallerEq', 'equal', 'unequal'])
/** A name a person can give a slider: a letter, then letters, digits or _, and not a constant or a function. */
export const isParamName = (s: string) => /^[A-Za-z][A-Za-z0-9_]{0,15}$/.test(s) && !CONSTANTS.has(s) && !FUNCTIONS.has(s) && !['x', 'y', 't', 'i'].includes(s)

export const MAX_LENGTH = 300
const MAX_NODES = 200

export type Compiled = (scope: Record<string, number>) => number

/**
 * Check an expression and compile it. vars: the names it may use (x, t, the sliders' names). Returns the function, or
 * the reason it was refused, in words a person or a model can act on.
 */
export function compileExpr(text: string, vars: readonly string[]): { ok: true; fn: Compiled } | { ok: false; error: string } {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'the expression is empty' }
  if (text.length > MAX_LENGTH) return { ok: false, error: 'the expression is longer than ' + MAX_LENGTH + ' characters' }
  if (!math) {
    math = create(all, { predictable: true })
    math.import(EXTRA, { override: true })
  }
  let root: MathNode
  try {
    root = math.parse(text)
  } catch (e) {
    return { ok: false, error: 'cannot read "' + text + '": ' + String((e as Error).message) }
  }
  const allowed = new Set(vars)
  let count = 0
  let problem: string | null = null
  const visit = (n: MathNode, parent: MathNode | null) => {
    if (problem) return
    if (++count > MAX_NODES) { problem = 'the expression is too long'; return }
    switch (n.type) {
      case 'ConstantNode': {
        const v = (n as unknown as { value: unknown }).value
        if (typeof v !== 'number' || !Number.isFinite(v)) problem = 'only numbers are allowed as constants, not ' + JSON.stringify(v)
        return
      }
      case 'SymbolNode': {
        const name = (n as unknown as { name: string }).name
        const isCallee = parent?.type === 'FunctionNode' && (parent as unknown as { fn: MathNode }).fn === n
        if (isCallee) return
        if (!allowed.has(name) && !CONSTANTS.has(name)) problem = 'unknown name "' + name + '"; use ' + [...vars, 'e', 'pi'].join(', ')
        return
      }
      case 'FunctionNode': {
        const fn = (n as unknown as { fn: MathNode }).fn
        const name = fn.type === 'SymbolNode' ? (fn as unknown as { name: string }).name : ''
        if (!FUNCTIONS.has(name)) problem = name ? 'the function "' + name + '" is not allowed' : 'only named functions can be called'
        break
      }
      case 'OperatorNode': {
        const name = (n as unknown as { fn: string }).fn
        if (!OPERATORS.has(name)) problem = 'the operator "' + (n as unknown as { op: string }).op + '" is not allowed'
        break
      }
      case 'ParenthesisNode':
      case 'ConditionalNode':
        break
      default:
        problem = 'not allowed in an expression: ' + n.type.replace(/Node$/, '').toLowerCase()
        return
    }
    n.forEach((child) => visit(child, n))
  }
  visit(root, null)
  if (problem) return { ok: false, error: '"' + text + '": ' + problem }
  const code = root.compile()
  const fn: Compiled = (scope) => {
    try {
      const v = code.evaluate({ ...scope })
      return typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : NaN
    } catch {
      return NaN
    }
  }
  return { ok: true, fn }
}

/** compileExpr, or throw with its reason. */
export function mustCompile(text: string, vars: readonly string[]): Compiled {
  const r = compileExpr(text, vars)
  if (!r.ok) throw new Error(r.error)
  return r.fn
}

/** The slope of f at x: a central difference, so it works for every allowed function, relu and max included. */
export function slope(f: (x: number) => number, x: number) {
  const h = 1e-4 * Math.max(1, Math.abs(x))
  return (f(x + h) - f(x - h)) / (2 * h)
}

/** The gradient of f at (x, y), by central differences. */
export function gradient(f: (x: number, y: number) => number, x: number, y: number): [number, number] {
  const h = 1e-4
  return [(f(x + h, y) - f(x - h, y)) / (2 * h), (f(x, y + h) - f(x, y - h)) / (2 * h)]
}
