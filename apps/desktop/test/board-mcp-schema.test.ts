// The JSON Schema every friday-board tool sends in tools/list must be one Antigravity (`agy acp`, Gemini's schema
// converter) keeps. It drops a tool whose schema has an array-form `items` (a Zod tuple): the tool then has
// `"parameters": null` and a call fails with "tool X is not enabled for server friday-board". Verified live with
// agy 1.5.26: anyOf, oneOf, const, $ref/$defs, additionalProperties {} and type arrays all pass; only the tuple fails.
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'
import { startBoardMcp, type BoardMcp } from '../src/main/mcp/server'
import { BOARD_TOOL_NAMES } from '../src/main/mcp/tools'
import { pair } from '../src/shared/pair'

/** Keywords that mean a tuple. Each is valid JSON Schema, and Gemini's converter drops the tool for the first. */
const BANNED = ['prefixItems', 'additionalItems']

/** Every place a schema has a tuple: a banned keyword, or `items` as an array. Returns "path: reason". */
function tupleProblems(node: unknown, path = '$'): string[] {
  if (Array.isArray(node)) return node.flatMap((n, i) => tupleProblems(n, `${path}[${i}]`))
  if (!node || typeof node !== 'object') return []
  const out: string[] = []
  for (const [k, v] of Object.entries(node)) {
    if (BANNED.includes(k)) out.push(`${path}.${k}: ${k} is a tuple`)
    if (k === 'items' && Array.isArray(v)) out.push(`${path}.items: items is an array (a tuple)`)
    out.push(...tupleProblems(v, `${path}.${k}`))
  }
  return out
}

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f()
})

async function listTools(sessionId?: string) {
  const mcp: BoardMcp = await startBoardMcp({ dispatch: async () => ({ text: 'ok' }), discoveryFile: null })
  cleanup.push(() => mcp.close())
  const client = new Client({ name: 'board-mcp-schema-test', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: mcp.headers(sessionId) } }))
  cleanup.push(() => client.close())
  return (await client.listTools()).tools
}

describe('tools/list schemas', () => {
  it('has no tuple, for an outside agent and for a friday session', async () => {
    const outside = await listTools()
    const session = await listTools('session-1')
    expect(new Set([...outside, ...session].map((t) => t.name))).toEqual(new Set(BOARD_TOOL_NAMES))
    const problems = [...outside, ...session].flatMap((t) => tupleProblems(t.inputSchema).map((p) => `${t.name} ${p}`))
    expect(problems).toEqual([])
  })

  it('sends every tool an object schema with its properties', async () => {
    for (const t of await listTools('session-1')) {
      expect(t.inputSchema.type, t.name).toBe('object')
    }
    const patch = (await listTools()).find((t) => t.name === 'board_apply_patch')!
    const points = (patch.inputSchema.properties as any).put.items.properties.points
    expect(points.items).toEqual({ type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 })
  })

  it('catches a tuple', () => {
    const tuple = z.toJSONSchema(z.object({ p: z.tuple([z.number(), z.number()]) }), { target: 'draft-7' })
    expect(tupleProblems(tuple).length).toBeGreaterThan(0)
    expect(tupleProblems({ items: { prefixItems: [{}] } })).toEqual(['$.items.prefixItems: prefixItems is a tuple'])
    expect(tupleProblems(z.toJSONSchema(z.object({ p: pair(z.number()) }), { target: 'draft-7' }))).toEqual([])
  })
})

describe('pair', () => {
  const p = pair(z.number())
  it('parses what a tuple parsed', () => {
    expect(p.parse([1, 2])).toEqual([1, 2])
    for (const bad of [[1], [1, 2, 3], [], 'ab', [1, 'a'], [1, null]]) expect(p.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
  })
  it('keeps refinements and optional', () => {
    const range = pair(z.number()).refine(([a, b]) => a < b, 'ascending')
    expect(range.safeParse([1, 2]).success).toBe(true)
    expect(range.safeParse([2, 1]).success).toBe(false)
    expect(z.object({ r: range.optional() }).safeParse({}).success).toBe(true)
  })
})
