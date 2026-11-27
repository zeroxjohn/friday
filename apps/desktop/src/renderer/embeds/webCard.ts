// A web element as a still picture on the canvas (docs/embeds.md): the card, its header with the site, and the body
// with the title, or a play glyph for a video. It is what the board's thumbnail, the minimap and board_snapshot show,
// and what sits under the live page while it loads. Light tokens (tokens.css); the canvas inverts itself in dark mode.
import type { WebElement } from '../canvas/types'
import { hostOf, WEB_HEADER } from '../../shared/webEmbed'

const SURFACE = '#FFFFFF', SUNKEN = '#EFEDEB', MUTED = '#6B6B68', INK = '#000000', LINE = 'rgba(0, 0, 0, 0.10)'

export function drawWebCard(ctx: CanvasRenderingContext2D, el: WebElement) {
  const w = el.width, h = el.height, head = Math.min(WEB_HEADER, h)
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, Math.min(14, w / 4, h / 4))
  ctx.fillStyle = SURFACE
  ctx.fill()
  ctx.clip()
  ctx.fillStyle = SUNKEN
  ctx.fillRect(0, head, w, h - head)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = MUTED
  ctx.font = '13px "Inter Variable", sans-serif'
  ctx.fillText(hostOf(el.url), 14, head / 2, w - 28)
  const body = h - head
  if (el.kind === 'youtube') {
    const r = Math.min(28, w / 8, body / 4)
    const cx = w / 2, cy = head + body / 2
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.fillStyle = INK
    ctx.globalAlpha = 0.75
    ctx.fill()
    ctx.globalAlpha = 1
    ctx.beginPath()
    ctx.moveTo(cx - r * 0.3, cy - r * 0.42)
    ctx.lineTo(cx + r * 0.5, cy)
    ctx.lineTo(cx - r * 0.3, cy + r * 0.42)
    ctx.closePath()
    ctx.fillStyle = SURFACE
    ctx.fill()
  }
  if (el.title && body > 48) {
    ctx.fillStyle = INK
    ctx.font = '500 15px "Inter Variable", sans-serif'
    ctx.fillText(el.title, 16, el.kind === 'youtube' ? h - 24 : head + 28, w - 32)
  }
  ctx.restore()
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, Math.min(14, w / 4, h / 4))
  ctx.strokeStyle = LINE
  ctx.lineWidth = 1
  ctx.stroke()
}
