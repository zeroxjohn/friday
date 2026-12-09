import { z } from 'zod'

/**
 * A pair [a, b] for a tool schema: `z.array(item).length(2)`, not `z.tuple([item, item])`.
 * A tuple becomes `"items": [{…}, {…}]` in the JSON Schema of tools/list, and Antigravity (`agy acp`, Gemini's schema
 * converter) drops every tool whose schema has an array-form `items`: the tool shows with `"parameters": null` and
 * a call fails with "tool X is not enabled for server friday-board". A length-2 array becomes
 * `{ "type": "array", "items": {…}, "minItems": 2, "maxItems": 2 }`, which every client reads. It parses the same
 * inputs, and it is typed as the tuple, so callers keep `[number, number]`.
 */
export const pair = <T extends z.ZodType>(item: T) =>
  z.array(item).length(2) as unknown as z.ZodType<[z.output<T>, z.output<T>], [z.input<T>, z.input<T>]>
