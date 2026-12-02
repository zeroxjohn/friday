import { describe, expect, it } from 'vitest'
import { embedSrc, hostOf, isWebUrl, looksLikeWebAddress, parseLink, parseYouTubeTime } from '../src/shared/webEmbed'

describe('looksLikeWebAddress', () => {
  it.each([
    ['https://example.com', true],
    ['http://15', true],
    ['HTTPS://docs.google.com/x', true],
    ['example.com', true],
    ['docs.google.com/x', true],
    ['github.io', true],
    ['user.github.io:8080/a?b=1#c', true],
    ['example.co.uk', true],
    ['  example.com  ', true],
    ['localhost', true],
    ['localhost:5173', true],
    ['localhost:5173/app', true],
    ['127.0.0.1', true],
    ['192.168.1.10:3000/x', true],
    ['https://notes.txt', true],
    ['15', false],
    ['3.14', false],
    ['1.2.3', false],
    ['1.2.3.4.5', false],
    ['256.1.1.1', false],
    ['12:30', false],
    ['12:30:45', false],
    ['john@example.com', false],
    ['notes.txt', false],
    ['main.py', false],
    ['README.md', false],
    ['photo.jpeg', false],
    ['example.c0m', false],
    ['example.c', false],
    ['visit example.com today', false],
    ['two words.com', false],
    ['hello', false],
    ['.com', false],
    ['example..com', false],
    ['-a.com', false],
    ['https://', false],
    ['', false],
  ])('%j → %s', (text, expected) => {
    expect(looksLikeWebAddress(text)).toBe(expected)
  })
})

describe('parseLink', () => {
  it('reads YouTube watch, youtu.be, shorts, live and embed links, with the start time', () => {
    expect(parseLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toMatchObject({ kind: 'youtube', videoId: 'dQw4w9WgXcQ' })
    expect(parseLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90')).toMatchObject({ videoId: 'dQw4w9WgXcQ', start: 90 })
    expect(parseLink('https://youtu.be/dQw4w9WgXcQ?t=1m30s')).toMatchObject({ kind: 'youtube', videoId: 'dQw4w9WgXcQ', start: 90 })
    expect(parseLink('youtube.com/shorts/dQw4w9WgXcQ')).toMatchObject({ kind: 'youtube', videoId: 'dQw4w9WgXcQ' })
    expect(parseLink('https://m.youtube.com/live/dQw4w9WgXcQ?si=x')).toMatchObject({ kind: 'youtube', videoId: 'dQw4w9WgXcQ' })
    expect(parseLink('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=12')).toMatchObject({ videoId: 'dQw4w9WgXcQ', start: 12 })
  })

  it('treats a YouTube page that is not a video as a page', () => {
    expect(parseLink('https://www.youtube.com/@mkbhd')).toMatchObject({ kind: 'page' })
    expect(parseLink('https://www.youtube.com/watch?v=short')).toMatchObject({ kind: 'page' })
  })

  it('reads other http(s) links as pages and adds https to a bare domain', () => {
    expect(parseLink('https://en.wikipedia.org/wiki/Transformer')).toEqual({ kind: 'page', url: 'https://en.wikipedia.org/wiki/Transformer' })
    expect(parseLink('  example.com/a?b=1 ')).toEqual({ kind: 'page', url: 'https://example.com/a?b=1' })
    expect(parseLink('http://localhost:5173/')).toMatchObject({ kind: 'page' })
  })

  it('leaves anything else as text', () => {
    for (const t of ['hello', 'two words.com', 'https://a.com\nhttps://b.com', 'file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.com', 'https://user:pw@a.com', 'notes.txt but more', '', '15', '3.14', '1.2.3', 'main.py']) expect(parseLink(t)).toBeNull()
  })
})

describe('embedSrc', () => {
  it('plays YouTube in the nocookie player, from the saved time or the link time', () => {
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90'
    expect(embedSrc('youtube', url)).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1&start=90')
    expect(embedSrc('youtube', url, 125.7)).toContain('start=125')
    expect(embedSrc('youtube', 'https://youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1')
  })
  it('loads a page as it is', () => {
    expect(embedSrc('page', 'https://example.com/')).toBe('https://example.com/')
  })
})

describe('helpers', () => {
  it('parses YouTube times', () => {
    expect(parseYouTubeTime('1h2m3s')).toBe(3723)
    expect(parseYouTubeTime('45s')).toBe(45)
    expect(parseYouTubeTime('x')).toBeUndefined()
  })
  it('allows only http and https', () => {
    expect(isWebUrl('https://a.com')).toBe(true)
    expect(isWebUrl('file:///a')).toBe(false)
    expect(isWebUrl('friday-file://x')).toBe(false)
  })
  it('names the host without www', () => expect(hostOf('https://www.example.com/x')).toBe('example.com'))
})

describe('web elements and agents', async () => {
  const { normalizeElement } = await import('../src/main/coordinator/elements')
  const { compactScene } = await import('../src/main/coordinator/scene')
  const page = { id: 'w1', type: 'web', x: 0, y: 0, width: 800, height: 640, angle: 0, kind: 'page', url: 'https://en.wikipedia.org/wiki/Attention', title: 'Attention - Wikipedia' }

  it('board_read lists a web element with its url, kind and title', () => {
    const video = { ...page, id: 'w2', kind: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ', title: 'A video', videoTime: 42 }
    const els = compactScene(1, [page, video]).elements
    expect(els[0]).toMatchObject({ id: 'w1', type: 'web', label: 'Attention - Wikipedia', web: { kind: 'page', url: page.url, title: 'Attention - Wikipedia' } })
    expect(els.find((e) => e.id === 'w2')).toMatchObject({ web: { kind: 'youtube', videoTime: 42 } })
  })

  it('an agent can add a web element, its kind read from the url, and move one without losing its address', () => {
    expect(normalizeElement({ type: 'web', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, null)).toMatchObject({ type: 'web', kind: 'youtube', title: null })
    const moved = normalizeElement({ id: 'w1', x: 40, url: 'javascript:alert(1)' }, page)
    expect(moved).toMatchObject({ x: 40, url: page.url, kind: 'page', title: 'Attention - Wikipedia' })
  })
})
