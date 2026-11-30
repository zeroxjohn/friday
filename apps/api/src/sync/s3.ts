import type { Env } from '../env'

// Presigned R2 uploads (docs/sync.md 2.6). R2's S3 endpoint takes a PUT whose url carries an AWS Signature V4 made with
// an R2 API key, so a device sends a file straight to R2 and the Worker's request body limit never applies. The url is
// signed for one key, one size and, for an original, one sha256: R2 refuses any other body. In wrangler dev the Worker
// itself stands in for the S3 endpoint (route), with a dev-only key, so no real key sits on a dev machine.

/** How long a presigned url is good for. S3 checks it when the request starts, so a slow upload still finishes. */
export const PRESIGN_SECONDS = 900
const REGION = 'auto'

interface S3 { endpoint: string; bucket: string; accessKeyId: string; secret: string }

/** The R2 S3 settings, or null when this Worker has no key: then every upload goes through the Worker. */
export function s3Of(env: Env): S3 | null {
  const { R2_S3_ENDPOINT: endpoint, R2_BUCKET: bucket, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secret } = env
  return endpoint && bucket && accessKeyId && secret ? { endpoint: endpoint.replace(/\/$/, ''), bucket, accessKeyId, secret } : null
}

const encoder = new TextEncoder()
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const sha256Hex = async (s: string) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(s)))
async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', k, encoder.encode(data))
}
/** SigV4's URI encoding: every byte but A-Z a-z 0-9 - _ . ~ is %XX, and / stays in a path. */
const uri = (s: string, path = false) => {
  const e = encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return path ? e.replace(/%2F/g, '/') : e
}
const amzDate = (now: Date) => now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

/** The url of one object, path style: <endpoint>/<bucket>/<key>. */
export const objectUrl = (s3: S3, key: string) => new URL(s3.endpoint + '/' + uri(s3.bucket) + '/' + uri(key, true))

/**
 * The SigV4 signature of a presigned request: url without X-Amz-Signature, the headers it signs (lowercase names, host
 * included). Exported for the AWS test vector in test/s3.test.ts.
 */
export async function signature(secret: string, method: string, url: URL, headers: Record<string, string>, region = REGION) {
  const q = [...url.searchParams].map(([k, v]) => [uri(k), uri(v)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const names = Object.keys(headers).sort()
  const canonical = [
    method,
    url.pathname,
    q.map(([k, v]) => k + '=' + v).join('&'),
    names.map((n) => n + ':' + headers[n].trim() + '\n').join(''),
    names.join(';'),
    'UNSIGNED-PAYLOAD',
  ].join('\n')
  const date = url.searchParams.get('X-Amz-Date')!
  const scope = date.slice(0, 8) + '/' + region + '/s3/aws4_request'
  const toSign = ['AWS4-HMAC-SHA256', date, scope, await sha256Hex(canonical)].join('\n')
  let key: ArrayBuffer = await hmac(encoder.encode('AWS4' + secret), date.slice(0, 8))
  for (const part of [region, 's3', 'aws4_request']) key = await hmac(key, part)
  return hex(await hmac(key, toSign))
}

/** A presigned url for one request. headers: lowercase names; host is added from the url. */
export async function presign(s3: S3, method: string, url: URL, headers: Record<string, string>, now: Date, seconds: number, region = REGION) {
  const signed = { ...headers, host: url.host }
  const date = amzDate(now)
  url.searchParams.set('X-Amz-Algorithm', 'AWS4-HMAC-SHA256')
  url.searchParams.set('X-Amz-Credential', s3.accessKeyId + '/' + date.slice(0, 8) + '/' + region + '/s3/aws4_request')
  url.searchParams.set('X-Amz-Date', date)
  url.searchParams.set('X-Amz-Expires', String(seconds))
  url.searchParams.set('X-Amz-SignedHeaders', Object.keys(signed).sort().join(';'))
  url.searchParams.set('X-Amz-Signature', await signature(s3.secret, method, url, signed, region))
  return url
}

/** Is this request one the presign above made, unexpired, with the same signed headers? (The dev stand-in for R2.) */
async function verify(s3: S3, req: Request, now: Date) {
  const url = new URL(req.url)
  const endpoint = new URL(s3.endpoint)
  const given = url.searchParams.get('X-Amz-Signature')
  const date = url.searchParams.get('X-Amz-Date') ?? ''
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(date)
  if (!given || !m || !url.searchParams.get('X-Amz-Credential')?.startsWith(s3.accessKeyId + '/')) return false
  const start = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
  if (now.getTime() > start + Number(url.searchParams.get('X-Amz-Expires')) * 1000) return false
  url.searchParams.delete('X-Amz-Signature')
  // a proxy may change the Host header on the way (sync-e2e's proxies do), so host is the endpoint's, as R2 knows its own
  url.protocol = endpoint.protocol
  url.host = endpoint.host
  const headers: Record<string, string> = {}
  for (const n of (url.searchParams.get('X-Amz-SignedHeaders') ?? '').split(';')) headers[n] = n === 'host' ? endpoint.host : req.headers.get(n) ?? ''
  return given === (await signature(s3.secret, req.method, url, headers))
}

const s3Error = (status: number, code: string) => new Response('<Error><Code>' + code + '</Code></Error>', { status, headers: { 'content-type': 'application/xml' } })

/**
 * wrangler dev only: R2's S3 PutObject on <BASE_URL>/__r2/<bucket>/<key>, into the local bucket, so the presigned path
 * runs end to end on one machine. It checks what R2 checks for these urls: the signature, the expiry, the
 * content-length and an x-amz-checksum-sha256. Production answers 404 here.
 */
export async function devPutObject(req: Request, env: Env, path: string): Promise<Response> {
  const s3 = s3Of(env)
  if (env.ENVIRONMENT === 'production' || !s3 || new URL(s3.endpoint).pathname !== '/__r2') return Response.json({ error: 'not found' }, { status: 404 })
  const prefix = '/__r2/' + s3.bucket + '/'
  if (req.method !== 'PUT' || !path.startsWith(prefix)) return s3Error(405, 'MethodNotAllowed')
  if (!(await verify(s3, req, new Date()))) return s3Error(403, 'SignatureDoesNotMatch')
  const size = Number(req.headers.get('content-length'))
  if (!req.body || !Number.isSafeInteger(size) || size < 1) return s3Error(411, 'MissingContentLength')
  const sum = req.headers.get('x-amz-checksum-sha256')
  const sha256 = sum ? hex(Uint8Array.from(atob(sum), (c) => c.charCodeAt(0)).buffer) : undefined
  try {
    await env.FILES.put(decodeURIComponent(path.slice(prefix.length)), req.body.pipeThrough(new FixedLengthStream(size)), sha256 ? { sha256 } : {})
  } catch (e) {
    if (String(e).includes('(10037)')) return s3Error(400, 'BadDigest')
    if (e instanceof TypeError) return s3Error(400, 'IncompleteBody')
    throw e
  }
  return new Response(null, { status: 200 })
}
