// A link pasted on the board, read as what it embeds (docs/embeds.md): a YouTube video, played in the youtube-nocookie
// player, or any other web page, shown live. Shared by the page (paste, the live view) and main (agent patches).

export type WebKind = 'youtube' | 'page'

/** Where a YouTube player is, read from it when the person asks (renderer/embeds/WebView): seconds, and null when not known. */
export interface VideoNow { time: number; duration: number | null; playing: boolean }

export const isVideoNow = (v: unknown): v is VideoNow => {
  const o = v as VideoNow | null
  const secs = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 1e7
  return !!o && typeof o === 'object' && secs(o.time) && (o.duration === null || secs(o.duration)) && typeof o.playing === 'boolean'
}

/** A video time as a player shows it: 754 is "12:34", 3723 is "1:02:03". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0')
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + r : m + ':' + r
}

export interface ParsedLink {
  kind: WebKind
  /** The address as the person gave it, made absolute (https:// added when it had no scheme). */
  url: string
  /** YouTube only: the 11-character video id and the second to start at. */
  videoId?: string
  start?: number
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'])

/** A YouTube time: 90, 90s, 1m30s, 1h2m3s. */
export function parseYouTubeTime(t: string | null): number | undefined {
  if (!t) return undefined
  if (/^\d+$/.test(t)) return Number(t)
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t)
  if (!m || !(m[1] || m[2] || m[3])) return undefined
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
}

/** The video in a YouTube address, or null: watch?v=, youtu.be/, shorts/, live/, embed/, with t= or start= as the start. */
export function parseYouTube(url: URL): { videoId: string; start?: number } | null {
  const host = url.hostname.toLowerCase()
  let id: string | null = null
  if (host === 'youtu.be') id = url.pathname.split('/')[1] ?? null
  else if (YT_HOSTS.has(host)) {
    const [, first, second] = url.pathname.split('/')
    if (first === 'watch') id = url.searchParams.get('v')
    else if (first === 'shorts' || first === 'live' || first === 'embed' || first === 'v') id = second ?? null
  }
  if (!id || !VIDEO_ID.test(id)) return null
  const start = parseYouTubeTime(url.searchParams.get('t') ?? url.searchParams.get('start')) ?? parseYouTubeTime(url.hash.match(/t=([^&]+)/)?.[1] ?? null)
  return start ? { videoId: id, start } : { videoId: id }
}

const FILE_EXTENSIONS = new Set(('txt md markdown py js mjs cjs ts tsx jsx json pdf png jpg jpeg gif webp svg heic csv tsv html htm css scss ' +
  'doc docx xls xlsx ppt pptx key pages numbers zip tar gz tgz rar 7z mp3 mp4 mov wav m4a webm mkv exe dmg pkg app sh bash zsh rb go rs java ' +
  'kt swift c h cpp hpp cs php pl lua sql db sqlite yml yaml toml xml log ini cfg conf env lock bak tmp psd fig sketch').split(' '))
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/

/**
 * Whether trimmed text reads as a web address as a whole: an explicit http(s):// URL, a host with a dot and a letters-only
 * TLD (example.com, docs.google.com/x, a.github.io:8080/?q), localhost or an IPv4, each with an optional port. "15", 3.14,
 * 1.2.3, 12:30, a@b.com, notes.txt and sentences do not.
 */
export function looksLikeWebAddress(text: string): boolean {
  const t = text.trim()
  if (!t || /\s/.test(t)) return false
  if (/^https?:\/\/[^/?#]/i.test(t)) return true
  const m = /^([^/?#:@]+)(?::(\d{1,5}))?(?:[/?#].*)?$/.exec(t)
  if (!m) return false
  const host = m[1].toLowerCase()
  if (host === 'localhost' || IPV4.test(host)) return true
  const labels = host.split('.')
  const tld = labels[labels.length - 1]
  return labels.length >= 2 && labels.every((l) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l)) && /^[a-z]{2,}$/.test(tld) && !FILE_EXTENSIONS.has(tld)
}

/**
 * The link in pasted text, or null when the text is not one bare http(s) address. Text with spaces or more than one
 * line stays text. "example.com/path" counts (https is added); a bare word without a dot does not.
 */
export function parseLink(text: string): ParsedLink | null {
  const t = text.trim()
  if (t.length > 2048 || !looksLikeWebAddress(t)) return null
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : 'https://' + t)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password) return null
  const yt = parseYouTube(url)
  if (yt) return { kind: 'youtube', url: url.href, ...yt }
  return { kind: 'page', url: url.href }
}

/** The address the live view loads: the youtube-nocookie player with its controls, or the page itself. */
export function embedSrc(kind: WebKind, url: string, at?: number): string {
  if (kind !== 'youtube') return url
  const yt = parseYouTube(new URL(url))
  if (!yt) return url
  const start = Math.floor(at ?? yt.start ?? 0)
  const q = new URLSearchParams({ rel: '0', playsinline: '1', ...(start > 0 ? { start: String(start) } : {}) })
  return 'https://www.youtube-nocookie.com/embed/' + yt.videoId + '?' + q
}

/** An address a web element may load or a person may open in their browser: http or https only. */
export const isWebUrl = (u: unknown): u is string => {
  if (typeof u !== 'string' || u.length > 4096) return false
  try { const p = new URL(u).protocol; return p === 'https:' || p === 'http:' } catch { return false }
}

/** The default size of a new embed, in board units: 16:9 for a video (player plus the header), 4:3 for a page. */
export const WEB_HEADER = 44
export function webSize(kind: WebKind): { w: number; h: number } {
  return kind === 'youtube' ? { w: 640, h: 360 + WEB_HEADER } : { w: 800, h: 600 + WEB_HEADER }
}

/** The host a card shows for an address: example.com, without www. */
export function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
}
