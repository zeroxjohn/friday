import { env } from 'cloudflare:workers'
import { FilesCheckResponse, FileStored, LIMITS, PROTOCOL, PROTOCOL_HEADER, SyncError } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from '../src/index'
import { devPutObject, objectUrl, presign, s3Of } from '../src/sync/s3'
import { accounts, cloudBoard, shape } from './share-helpers'
import { BASE, bearer, browserSignIn, call, desktopSignIn } from './sign-in'

afterEach(() => vi.restoreAllMocks())

const PROTO = { [PROTOCOL_HEADER]: String(PROTOCOL) }
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const sha256 = async (b: Bytes) => hex(await crypto.subtle.digest('SHA-256', b))
type Bytes = Uint8Array<ArrayBuffer>
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const text = (s: string) => new TextEncoder().encode(s)
/** An original named by the sha256 of its bytes, as the desktop app names it. */
async function original(bytes: Bytes, ext = 'png') {
  return { name: `${await sha256(bytes)}.${ext}`, bytes }
}

/** A body that counts how often it is read; a refusal before reading the body leaves it at 0. */
function watched(bytes: Bytes) {
  const seen = { pulls: 0 }
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      seen.pulls++
      c.enqueue(bytes)
      c.close()
    },
  }, { highWaterMark: 0 })
  return { body, seen }
}

/** One signed-in device, talking to the file routes the way the desktop engine will. */
function client(token: string) {
  const headers = (extra: Record<string, string> = {}) => ({ ...bearer(token), ...PROTO, ...extra })
  return {
    checkRaw: (body: string) => call('/v1/files/check', { method: 'POST', headers: headers({ 'content-type': 'application/json' }), body }),
    putRaw: (name: string, body: BodyInit | null, extra: Record<string, string> = {}) => call(`/v1/files/${name}`, { method: 'PUT', headers: headers(extra), body }),
    getRaw: (name: string) => call(`/v1/files/${name}`, { headers: headers() }),
    async check(names: string[]) {
      const r = await this.checkRaw(JSON.stringify({ names }))
      expect(r.status).toBe(200)
      expect(r.headers.get('cache-control')).toBe('no-store')
      return FilesCheckResponse.parse(await r.json())
    },
    async put(name: string, bytes: Bytes) {
      const r = await this.putRaw(name, bytes, { 'content-length': String(bytes.byteLength) })
      expect(r.status, await r.clone().text()).toBe(200)
      expect(r.headers.get('cache-control')).toBe('no-store')
      return FileStored.parse(await r.json())
    },
    async get(name: string) {
      const r = await this.getRaw(name)
      expect(r.status).toBe(200)
      expect(r.headers.get('cache-control')).toBe('no-store')
      return { bytes: new Uint8Array(await r.arrayBuffer()), type: r.headers.get('content-type'), length: r.headers.get('content-length') }
    },
  }
}

async function account(name: string) {
  const t = await desktopSignIn(await browserSignIn(`${name}-${crypto.randomUUID()}@example.com`))
  return { userId: t.user.id, token: t.accessToken, d: client(t.accessToken) }
}

async function expectError(r: Response, status: number, code: SyncError['error']['code']) {
  expect(r.status).toBe(status)
  expect(r.headers.get('cache-control')).toBe('no-store')
  const body = SyncError.parse(await r.json())
  expect(body.error.code).toBe(code)
  return body.error.message
}

/** Small limits for one test, so a quota test needs kilobytes, not gigabytes. The routes read LIMITS on each request. */
async function withLimits(limits: { fileBytes: number; quotaBytes: number }, fn: () => Promise<void>) {
  const mutable = LIMITS as { fileBytes: number; quotaBytes: number }
  const before = { fileBytes: LIMITS.fileBytes, quotaBytes: LIMITS.quotaBytes }
  Object.assign(mutable, limits)
  try {
    await fn()
  } finally {
    Object.assign(mutable, before)
  }
}

describe('upload, check and download', () => {
  it('gives back an original and each derived kind byte for byte, with its type and length', async () => {
    const { d } = await account('round-trip')
    const png = await original(random(3000))
    const pdf = await original(random(5000), 'pdf')
    const h = pdf.name.slice(0, 64)
    const files = [
      { ...png, type: 'image/png' },
      { ...pdf, type: 'application/pdf' },
      { name: `${png.name.slice(0, 64)}-render.webp`, bytes: random(700), type: 'image/webp' },
      { name: `${h}-p1.png`, bytes: random(900), type: 'image/png' },
      { name: `${h}-p12.png`, bytes: random(901), type: 'image/png' },
      { name: `${h}-pages.json`, bytes: text('{"pages":12,"rendered":12}'), type: 'application/json' },
    ]
    expect((await d.check(files.map((f) => f.name))).missing.map((m) => m.name)).toEqual(files.map((f) => f.name))
    for (const f of files) expect(await d.put(f.name, f.bytes)).toEqual({ name: f.name, size: f.bytes.byteLength })
    for (const f of files) {
      const got = await d.get(f.name)
      expect(got.bytes).toEqual(f.bytes)
      expect(got.type).toBe(f.type)
      expect(got.length).toBe(String(f.bytes.byteLength))
    }
    expect(await d.check(files.map((f) => f.name))).toEqual({
      missing: [],
      usedBytes: files.reduce((n, f) => n + f.bytes.byteLength, 0),
      quotaBytes: LIMITS.quotaBytes,
    })
  })

  it('keeps a notebook version as an original: its type back, and only bytes that hash to its name', async () => {
    const { d } = await account('notebook')
    const nb = await original(text('{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}\n'), 'ipynb')
    expect((await d.check([nb.name])).missing.map((m) => m.name)).toEqual([nb.name])
    expect(await d.put(nb.name, nb.bytes)).toEqual({ name: nb.name, size: nb.bytes.byteLength })
    const got = await d.get(nb.name)
    expect(got.bytes).toEqual(nb.bytes)
    expect(got.type).toBe('application/x-ipynb+json')
    const other = text('{"cells":[{"cell_type":"markdown","source":[]}]}\n')
    const wrong = `${'0'.repeat(64)}.ipynb`
    await expectError(await d.putRaw(wrong, other, { 'content-length': String(other.byteLength) }), 400, 'bad-request')
    await expectError(await d.getRaw(wrong), 404, 'not-found')
  })

  it('lists exactly the missing names, each once and in order, with a PUT to this Worker that works', async () => {
    const { d, token } = await account('check')
    const [a, b, c, e] = await Promise.all([1, 2, 3, 4].map((n) => original(random(100 * n))))
    expect(await d.check([])).toEqual({ missing: [], usedBytes: 0, quotaBytes: LIMITS.quotaBytes })
    await d.put(a.name, a.bytes)
    await d.put(b.name, b.bytes)
    const answer = await d.check([c.name, a.name, e.name, c.name, b.name])
    expect(answer).toEqual({
      missing: [c, e].map((f) => ({ name: f.name, url: `${BASE}/v1/files/${f.name}`, method: 'PUT' })),
      usedBytes: 300,
      quotaBytes: LIMITS.quotaBytes,
    })
    for (const [m, f] of [[answer.missing[0], c], [answer.missing[1], e]] as const) {
      const r = await call(new URL(m.url).pathname, { method: m.method, headers: { ...bearer(token), ...PROTO, 'content-length': String(f.bytes.byteLength) }, body: f.bytes })
      expect(r.status).toBe(200)
    }
    expect(await d.check([a.name, b.name, c.name, e.name])).toEqual({ missing: [], usedBytes: 1000, quotaBytes: LIMITS.quotaBytes })
  })

  it('counts the same upload twice once, and takes it again even when the account is full', async () => {
    const { d } = await account('twice')
    const f = await original(random(400))
    await withLimits({ fileBytes: 600, quotaBytes: 400 }, async () => {
      expect(await d.put(f.name, f.bytes)).toEqual({ name: f.name, size: 400 })
      expect(await d.put(f.name, f.bytes)).toEqual({ name: f.name, size: 400 })
      expect(await d.check([f.name])).toEqual({ missing: [], usedBytes: 400, quotaBytes: 400 })
      const again = watched(f.bytes)
      expect((await d.putRaw(f.name, again.body, { 'content-length': '400' })).status).toBe(200)
      expect(again.seen.pulls).toBe(0)
    })
  })

  it('converges when R2 has the object but D1 has no row (a crash between the two writes)', async () => {
    const { userId, d } = await account('crash')
    const f = await original(random(500))
    await env.FILES.put(`u/${userId}/f/${f.name}`, f.bytes)
    expect(await d.check([f.name])).toMatchObject({ missing: [{ name: f.name }], usedBytes: 0 })
    await expectError(await d.getRaw(f.name), 404, 'not-found')
    expect(await d.put(f.name, f.bytes)).toEqual({ name: f.name, size: 500 })
    expect(await d.check([f.name])).toMatchObject({ missing: [], usedBytes: 500 })
    expect((await d.get(f.name)).bytes).toEqual(f.bytes)
  })
})

describe('what an upload refuses', () => {
  it('refuses an original whose bytes do not hash to the sha256 in its name, and stores nothing', async () => {
    const { d } = await account('hash')
    const f = await original(random(800))
    const lie = random(800)
    expect(await expectError(await d.putRaw(f.name, lie, { 'content-length': '800' }), 400, 'bad-request')).toMatch(/sha256/)
    const flipped = f.bytes.slice()
    flipped[799] ^= 1
    await expectError(await d.putRaw(f.name, flipped, { 'content-length': '800' }), 400, 'bad-request')
    expect(await d.check([f.name])).toMatchObject({ missing: [{ name: f.name }], usedBytes: 0 })
    await expectError(await d.getRaw(f.name), 404, 'not-found')
    await d.put(f.name, f.bytes)
    expect((await d.get(f.name)).bytes).toEqual(f.bytes)
  })

  it('refuses a file over the per-file cap and an upload over the quota, before it reads the body', async () => {
    const { d } = await account('limits')
    await withLimits({ fileBytes: 600, quotaBytes: 1000 }, async () => {
      const big = await original(random(601))
      const tooBig = watched(big.bytes)
      expect(await expectError(await d.putRaw(big.name, tooBig.body, { 'content-length': '601' }), 413, 'too-large')).toMatch(/600 bytes.*100 MB/)
      expect(tooBig.seen.pulls).toBe(0)

      const [a, b, c, e] = await Promise.all([400, 500, 200, 100].map((n) => original(random(n))))
      await d.put(a.name, a.bytes)
      await d.put(b.name, b.bytes)
      const over = watched(c.bytes)
      expect(await expectError(await d.putRaw(c.name, over.body, { 'content-length': '200' }), 413, 'quota')).toMatch(/900 of 1000/)
      expect(over.seen.pulls).toBe(0)
      expect(await d.check([c.name])).toMatchObject({ missing: [{ name: c.name }], usedBytes: 900, quotaBytes: 1000 })
      await d.put(e.name, e.bytes)
      expect(await d.check([a.name, b.name, e.name])).toMatchObject({ missing: [], usedBytes: 1000 })
    })
  })

  it('needs a content-length, refuses an empty file, and stores nothing when the body ends early', async () => {
    const { d } = await account('length')
    const f = await original(random(1000))
    const chunked = watched(f.bytes)
    await expectError(await d.putRaw(f.name, chunked.body), 411, 'bad-request')
    expect(chunked.seen.pulls).toBe(0)
    await expectError(await d.putRaw(f.name, f.bytes, { 'content-length': 'many' }), 411, 'bad-request')
    const empty = await original(new Uint8Array(0))
    await expectError(await d.putRaw(empty.name, null, { 'content-length': '0' }), 400, 'bad-request')

    const cut = watched(f.bytes.slice(0, 500))
    await expectError(await d.putRaw(f.name, cut.body, { 'content-length': '1000' }), 400, 'bad-request')
    const render = `${f.name.slice(0, 64)}-render.webp`
    const long = watched(random(1001))
    await expectError(await d.putRaw(render, long.body, { 'content-length': '1000' }), 400, 'bad-request')
    expect(await d.check([f.name, render])).toMatchObject({ missing: [{ name: f.name }, { name: render }], usedBytes: 0 })
    await expectError(await d.getRaw(f.name), 404, 'not-found')
    await expectError(await d.getRaw(render), 404, 'not-found')
  })
})

describe('the boundary', () => {
  it('refuses a bad name in the path and in a check with 400', async () => {
    const { d } = await account('names')
    const f = await original(text('a real file'))
    const h = f.name.slice(0, 64)
    await d.put(f.name, f.bytes)
    const bad = [
      `..%2F${f.name}`, `%2e%2e%2f${f.name}`, `..%2F..%2Fu%2Fsomeone%2Ff%2F${f.name}`, `${h.toUpperCase()}.png`, `${h.slice(1)}.png`, `${h}0.png`,
      `${h}.exe`, `${h}-text.txt`, `${h}-p0.png`, `${h}.png%00`, 'check',
    ]
    for (const name of bad) {
      await expectError(await d.getRaw(name), 400, 'bad-request')
      await expectError(await d.putRaw(name, f.bytes, { 'content-length': String(f.bytes.byteLength) }), 400, 'bad-request')
    }
    for (const name of [`../${f.name}`, `${h.toUpperCase()}.png`, `${h}.png/x`, `${h}-text.txt`]) {
      await expectError(await d.checkRaw(JSON.stringify({ names: [f.name, name] })), 400, 'bad-request')
    }
    await expectError(await d.checkRaw(JSON.stringify({ names: Array(LIMITS.checkNames + 1).fill(f.name) })), 400, 'bad-request')
    await expectError(await d.checkRaw('{"names":'), 400, 'bad-request')
    await expectError(await d.checkRaw(JSON.stringify({ names: [' '.repeat(LIMITS.checkNames * 160)] })), 413, 'too-large')
    expect(await d.check([f.name])).toMatchObject({ missing: [], usedBytes: f.bytes.byteLength })
  })

  it('answers unauthorized and protocol errors like the other routes', async () => {
    const { token } = await account('auth')
    const f = await original(random(10))
    const requests = [
      (h: Record<string, string>) => call('/v1/files/check', { method: 'POST', headers: h, body: JSON.stringify({ names: [f.name] }) }),
      (h: Record<string, string>) => call(`/v1/files/${f.name}`, { method: 'PUT', headers: { ...h, 'content-length': '10' }, body: f.bytes }),
      (h: Record<string, string>) => call(`/v1/files/${f.name}`, { headers: h }),
    ]
    for (const send of requests) {
      await expectError(await send(PROTO), 401, 'unauthorized')
      await expectError(await send({ ...PROTO, ...bearer('not.a.jwt') }), 401, 'unauthorized')
      await expectError(await send(bearer(token)), 426, 'upgrade-required')
      await expectError(await send({ ...bearer(token), [PROTOCOL_HEADER]: String(PROTOCOL - 1) }), 426, 'upgrade-required')
      await expectError(await send({ ...bearer(token), [PROTOCOL_HEADER]: String(PROTOCOL + 1) }), 400, 'bad-request')
      await expectError(await send({ ...bearer(token), [PROTOCOL_HEADER]: 'one' }), 400, 'bad-request')
    }
    expect(await client(token).check([f.name])).toMatchObject({ missing: [{ name: f.name }], usedBytes: 0 })
  })
})

describe('accounts', () => {
  it('keeps two users apart: B cannot get, see or pay for A\'s file, and both can hold the same file', async () => {
    const ada = await account('ada')
    const bob = await account('bob')
    const f = await original(random(1200))
    const render = `${f.name.slice(0, 64)}-render.webp`
    const adaRender = text('the render Ada made')
    const bobRender = text('the render Bob made, longer')
    await ada.d.put(f.name, f.bytes)
    await ada.d.put(render, adaRender)

    await expectError(await bob.d.getRaw(f.name), 404, 'not-found')
    await expectError(await bob.d.getRaw(render), 404, 'not-found')
    expect(await bob.d.check([f.name, render])).toMatchObject({ missing: [{ name: f.name }, { name: render }], usedBytes: 0 })

    await bob.d.put(f.name, f.bytes)
    await bob.d.put(render, bobRender)
    expect((await bob.d.get(f.name)).bytes).toEqual(f.bytes)
    expect((await bob.d.get(render)).bytes).toEqual(bobRender)
    expect((await ada.d.get(render)).bytes).toEqual(adaRender)
    expect(await ada.d.check([f.name, render])).toMatchObject({ missing: [], usedBytes: 1200 + adaRender.byteLength })
    expect(await bob.d.check([f.name, render])).toMatchObject({ missing: [], usedBytes: 1200 + bobRender.byteLength })
  })
})

describe('presigned uploads (the dev Worker stands in for R2 on /__r2)', () => {
  const s3 = s3Of(env)!
  /** A check in the files form, then a PUT of each body to its presigned url with exactly the headers it names, and no token. */
  async function presigned(d: ReturnType<typeof client>, files: { name: string; bytes: Bytes }[]) {
    const r = await d.checkRaw(JSON.stringify({ files: files.map((f) => ({ name: f.name, size: f.bytes.byteLength })) }))
    expect(r.status).toBe(200)
    return FilesCheckResponse.parse(await r.json())
  }
  const send = (url: string, headers: Record<string, string> | undefined, body: BodyInit) => worker.fetch(new Request(url, { method: 'PUT', headers, body }), env)
  const commit = (token: string, name: string) => call(`/v1/files/${name}`, { method: 'POST', headers: { ...bearer(token), ...PROTO } })

  it('signs like AWS: the presigned GET example of the SigV4 docs gives its signature', async () => {
    const url = await presign({ endpoint: '', bucket: '', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
      'GET', new URL('https://examplebucket.s3.amazonaws.com/test.txt'), {}, new Date('2013-05-24T00:00:00Z'), 86400, 'us-east-1')
    expect(url.searchParams.get('X-Amz-Signature')).toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
  })

  it('answers a signed url per missing file, takes the bytes there, and records the file only on commit', async () => {
    const { token, userId, d } = await account('presign')
    const png = await original(random(4000))
    const render = { name: `${png.name.slice(0, 64)}-render.webp`, bytes: random(900) }
    const checked = await presigned(d, [render, png])
    expect(checked.missing.map((m) => m.name)).toEqual([render.name, png.name])
    const [tr, tp] = checked.missing
    expect(new URL(tp.url).pathname).toBe(`/__r2/${s3.bucket}/u/${userId}/f/${png.name}`)
    expect(tp.headers).toEqual({ 'content-length': '4000', 'x-amz-checksum-sha256': btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', png.bytes)))) })
    expect(tr.headers).toEqual({ 'content-length': '900' })
    expect(new URL(tp.url).searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host;x-amz-checksum-sha256')

    expect((await send(tr.url, tr.headers, render.bytes)).status).toBe(200)
    expect((await send(tp.url, tp.headers, png.bytes)).status).toBe(200)
    // in R2 but not yet the user's: check still lists it, get still says 404
    expect((await d.check([png.name])).missing.map((m) => m.name)).toEqual([png.name])
    await expectError(await d.getRaw(png.name), 404, 'not-found')

    for (const f of [render, png]) {
      const r = await commit(token, f.name)
      expect(r.status).toBe(200)
      expect(FileStored.parse(await r.json())).toEqual({ name: f.name, size: f.bytes.byteLength })
      expect((await d.get(f.name)).bytes).toEqual(f.bytes)
    }
    expect(await presigned(d, [render, png])).toMatchObject({ missing: [], usedBytes: 4900 })
    // a second commit changes nothing
    expect(FileStored.parse(await (await commit(token, png.name)).json())).toEqual({ name: png.name, size: 4000 })
  })

  it('refuses at the url: other bytes, another length, a changed signature, an expired url, a token in place of a signature', async () => {
    const { token, userId, d } = await account('presign-refuse')
    const png = await original(random(500))
    const [t] = (await presigned(d, [png])).missing
    const other = random(500)
    expect((await send(t.url, t.headers, other)).status).toBe(400)
    expect((await send(t.url, { ...t.headers, 'content-length': '499' }, png.bytes.slice(0, 499))).status).toBe(403)
    const forged = new URL(t.url)
    forged.pathname = forged.pathname.replace(userId, 'someone-else')
    expect((await send(forged.href, t.headers, png.bytes)).status).toBe(403)
    const old = await presign(s3, 'PUT', objectUrl(s3, `u/${userId}/f/${png.name}`), t.headers!, new Date(Date.now() - 901_000), 900)
    expect((await send(old.href, t.headers, png.bytes)).status).toBe(403)
    const bare = new URL(t.url)
    bare.search = ''
    expect((await send(bare.href, { ...t.headers, ...bearer(token) }, png.bytes)).status).toBe(403)
    // nothing reached the bucket, so there is nothing to commit
    await expectError(await commit(token, png.name), 404, 'not-found')
    expect(await env.FILES.head(`u/${userId}/f/${png.name}`)).toBeNull()
  })

  it('checks an object with no checksum by hashing it, and deletes what fails a check', async () => {
    const { token, userId, d } = await account('commit')
    const good = await original(random(800))
    const bad = await original(random(800))
    await env.FILES.put(`u/${userId}/f/${good.name}`, good.bytes)
    await env.FILES.put(`u/${userId}/f/${bad.name}`, random(800))
    expect((await commit(token, good.name)).status).toBe(200)
    await expectError(await commit(token, bad.name), 400, 'bad-request')
    expect(await env.FILES.head(`u/${userId}/f/${bad.name}`)).toBeNull()
    await expectError(await commit(token, 'not-a-name'), 400, 'bad-request')
    expect(await d.check([good.name, bad.name])).toMatchObject({ missing: [{ name: bad.name }], usedBytes: 800 })
  })

  it('holds a committed object to the file size and the quota', async () => {
    const { token, userId, d } = await account('commit-limits')
    const big = await original(random(700))
    const fits = await original(random(300))
    const over = await original(random(300))
    await withLimits({ fileBytes: 600, quotaBytes: 500 }, async () => {
      await expectError(await d.checkRaw(JSON.stringify({ files: [{ name: big.name, size: 700 }] })), 400, 'bad-request')
      for (const f of [big, fits, over]) await env.FILES.put(`u/${userId}/f/${f.name}`, f.bytes, { sha256: f.name.slice(0, 64) })
      await expectError(await commit(token, big.name), 413, 'too-large')
      expect(await env.FILES.head(`u/${userId}/f/${big.name}`)).toBeNull()
      expect((await commit(token, fits.name)).status).toBe(200)
      await expectError(await commit(token, over.name), 413, 'quota')
    })
    expect(await d.check([fits.name, over.name])).toMatchObject({ missing: [{ name: over.name }], usedBytes: 300 })
  })

  it('answers the Worker url to the names form, and when the Worker has no R2 key; production has no /__r2', async () => {
    const { d } = await account('presign-old')
    const f = await original(random(10))
    expect((await d.check([f.name])).missing).toEqual([{ name: f.name, url: `${BASE}/v1/files/${f.name}`, method: 'PUT' }])
    expect(s3Of({ ...env, R2_SECRET_ACCESS_KEY: undefined })).toBeNull()
    const [t] = (await presigned(d, [f])).missing
    const path = new URL(t.url).pathname
    expect((await devPutObject(new Request(t.url, { method: 'PUT', headers: t.headers, body: f.bytes }), { ...env, ENVIRONMENT: 'production' }, path)).status).toBe(404)
    await expectError(await d.checkRaw(JSON.stringify({ names: [f.name], files: [{ name: f.name, size: 10 }] })), 400, 'bad-request')
  })
})

describe('the files of a shared board', () => {
  it('serves a member\'s file to the owner through the board, never through /v1/files/, and nothing to a stranger', async () => {
    const [john, maya, zoe] = await accounts('john', 'maya', 'zoe')
    const b = await cloudBoard(john)
    await john.people('PUT', b, maya.email)
    await maya.library()
    const name = await maya.upload('maya drew this')
    expect((await maya.push(b, [shape('pic', { type: 'image', fileId: name.slice(0, 64) })])).status).toBe(200)
    const r = await john.send('GET', '/v1/boards/' + b + '/files/' + name)
    expect(r.status).toBe(200)
    expect(await r.text()).toBe('maya drew this')
    expect((await john.send('GET', '/v1/files/' + name)).status).toBe(404)
    expect((await zoe.send('GET', '/v1/boards/' + b + '/files/' + name)).status).toBe(404)
    expect((await zoe.send('POST', '/v1/boards/' + b + '/files/check', { names: [name] })).status).toBe(404)
    expect((await john.send('GET', '/v1/boards/' + b + '/files/not-a-name')).status).toBe(400)
  })

  it('checks a board\'s names: missing only when nobody on the board has it, with uploads to the caller\'s own space', async () => {
    const [john, maya, zoe] = await accounts('john', 'maya', 'zoe')
    const b = await cloudBoard(john)
    await john.people('PUT', b, maya.email)
    await maya.library()
    const [johns, mayas, zoes] = [await john.upload('john has it'), await maya.upload('maya has it'), await zoe.upload('zoe has it')]
    const r = await maya.send('POST', '/v1/boards/' + b + '/files/check', { files: [johns, mayas, zoes].map((name) => ({ name, size: 11 })) })
    expect(r.status).toBe(200)
    const check = FilesCheckResponse.parse(await r.json())
    expect(check.missing.map((m) => m.name), 'only Zoe, who is not on the board, has it').toEqual([zoes])
    expect(check.missing[0].url).toContain(maya.userId)
  })
})
