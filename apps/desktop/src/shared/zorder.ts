// Fractional z-order keys. Each element has a string key, and the board draws elements in key order.
// A move or an insert changes only the keys of the elements that moved, so two writers (the person and,
// later, an agent or a Durable Object replica) can merge per element. Same idea as Excalidraw's `index` and
// rocicorp/fractional-indexing; keys use the base-62 digits below, which sort the same as plain strings.
// Invariant: no key ends with '0', so there is always room for a key between two keys.
const D = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0
    while ((a[n] ?? '0') === b[n]) n++
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n))
  }
  const da = a ? D.indexOf(a[0]) : 0
  const db = b !== null ? D.indexOf(b[0]) : D.length
  if (db - da > 1) return D[Math.round((da + db) / 2)]
  if (b !== null && b.length > 1) return b[0]
  return D[da] + midpoint(a.slice(1), null)
}

/** The next key after `a` with the same length when there is room, so appends do not make keys longer. */
function increment(a: string): string {
  const digits = [...a].map((c) => D.indexOf(c))
  for (let i = digits.length - 1; i >= 0; i--) {
    if (digits[i] < D.length - 1) {
      digits[i]++
      const k = digits.map((d, j) => (j > i ? '0' : D[d])).join('')
      return k.endsWith('0') ? increment(k) : k
    }
  }
  return a + 'V'
}

/** A key strictly between a and b. null means the start or the end of the board. */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) throw new Error(`keyBetween: ${a} >= ${b}`)
  if (a === null && b === null) return 'V'
  if (b === null) return increment(a!)
  return midpoint(a ?? '', b)
}

/** n keys in order, strictly between a and b, spread so later inserts stay short. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return []
  if (b === null) {
    const out: string[] = []
    let k = a === null ? '0'.repeat(Math.ceil(Math.log(n + 1) / Math.log(62)) + 1) : a
    for (let i = 0; i < n; i++) out.push((k = increment(k)))
    return out
  }
  const mid = keyBetween(a, b)
  const left = keysBetween(a, mid, Math.floor((n - 1) / 2))
  return [...left, mid, ...keysBetween(mid, b, n - 1 - left.length)]
}

/**
 * Keys for a list in its new order. Elements that kept their relative order keep their keys (the longest
 * increasing run of existing keys); the others get new keys between their neighbours. Returns only the keys
 * that changed or are new.
 */
export function reorderKeys(ids: readonly string[], known: ReadonlyMap<string, string>): Map<string, string> {
  const n = ids.length
  const keys = ids.map((id) => known.get(id))
  // longest strictly increasing subsequence of the existing keys, O(n log n)
  const tails: number[] = []
  const prev = new Array<number>(n).fill(-1)
  for (let i = 0; i < n; i++) {
    const k = keys[i]
    if (k === undefined) continue
    let lo = 0, hi = tails.length
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (keys[tails[m]]! < k) lo = m + 1
      else hi = m
    }
    if (lo > 0) prev[i] = tails[lo - 1]
    tails[lo] = i
  }
  const keep = new Set<number>()
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i)
  const out = new Map<string, string>()
  let i = 0
  while (i < n) {
    if (keep.has(i)) { i++; continue }
    let j = i
    while (j < n && !keep.has(j)) j++
    const lo = i > 0 ? (out.get(ids[i - 1]) ?? keys[i - 1]!) : null
    const hi = j < n ? keys[j]! : null
    const fresh = keysBetween(lo, hi, j - i)
    for (let k = i; k < j; k++) out.set(ids[k], fresh[k - i])
    i = j
  }
  return out
}
