# Web embeds

A link pasted on the board stays a link. An **Embed** button next to a selected link turns it into a live YouTube
video or web page, in place. A web element's header has **Show as link** to turn it back. Each switch is one undo step
and keeps the id, top-left, z-order, group and arrows.

## Using one

- **A press on the page or video** gives it the pointer and replays that press there, so one click plays a video or
  follows a link. Scroll, click and type as in a browser.
- **Esc** in the page, or **a press on the board**, gives the board back (the same pattern as graphs). ↩ on a selected
  web element focuses it.
- **⌘+, ⌘- and ⌘0**, and a pinch or ⌘-wheel, zoom the focused page or video itself, never the board. The header shows
  the zoom % for a moment, with Reset. Each element keeps its own zoom (`pageZoom`, saved with the board). Main sees
  the keys first (`before-input-event` on the guest) and a listener in an isolated world reports the pinches the page
  leaves alone; guests use Chromium's isolated zoom mode, so two pages from one site do not share a zoom.
- **⌘E** in the page opens the ask box about it, as on the board: main forwards the key, and the board takes the keys
  back with the element still selected.
- **The header** moves it; the standard handles resize it. A page's header has back, forward, reload, the address,
  Show as link and Open in browser. A video's has its title, Show as link and Open on YouTube (at the saved time).
- **Shift- or Option-press** on the body is a board press (select, duplicate-drag).

## How it is built

```mermaid
flowchart LR
  canvas["static canvas (z 0)<br/>draws the card"] --> layer["live layer (z 1)<br/>&lt;webview&gt; per web element"] --> overlay["selection overlay (z 2)"]
  layer -. focused: z 3 .-> overlay
```

- **`<webview>`** in the live layer (`renderer/embeds/WebView.tsx`), the layer graphs use. It is a DOM element, so it
  pans and zooms with the board. The page is laid out at the element's size in board units and CSS-scaled, so zooming
  never reflows it. An iframe would be refused by most sites (X-Frame-Options, CSP frame-ancestors). A WebContentsView
  is a native view over the whole window: it cannot pan or zoom with the board or sit under the selection and toolbars.
- **Security** (`main/web/guest.ts`): guests may attach only on the `persist:friday-web` partition, apart from the app's
  session, with an http(s) src. Each is sandboxed, with context isolation, no Node, no preload and no devtools in a
  packaged app. Popups and downloads open in the system browser; non-http(s) navigation is blocked. Every permission
  except fullscreen and clipboard write is refused, and every device permission. The user agent is Chrome's, without
  Electron or friday.
- **YouTube** plays in `youtube-nocookie.com/embed/<id>` with its full controls. watch, youtu.be, shorts, live and embed
  links are read, with `t=`/`start=` (`shared/webEmbed.ts`). The player needs a Referer (error 153 without one), so the
  session sends `https://friday.app/` on the player page only.
- **Saved** in friday.db as a `web` element: `kind`, `url` (the page the person browsed to last), `title`, and for a
  video `videoTime`, read every 10 s and when the board takes the pointer back. A relaunch starts the video there.
  Browsing is saved outside the undo history.
- **Still mode**: while the board pans faster than 24 px a frame (and for 220 ms after), or while a page is under 240 px
  wide on screen, the layer shows the page's last snapshot (a JPEG made in main, taken every 5 s once the board has been
  still for 400 ms, at an idle moment) and hides the guest, holding its scale so a zoom does not redraw it. The guest keeps
  running, so a video's sound goes on, also off screen. A zoom never counts as a fast pan, the page is live again only
  past 280 px (so a zoom at the line does not flicker), and while it zooms toward the line its snapshot is refreshed.
- **Fullscreen** (a video's own button) fills the board, not a macOS fullscreen space: the guest stays in place in the
  page, unscaled and without the header (`data-fullscreen`). Esc in the page leaves fullscreen first (main/web/guest.ts),
  and only a second Esc gives the board back; the player's own button leaves it too.
- **Shapes over a live page**: they draw under it. The board's shapes are one canvas, under the live layer, so a page
  covers anything drawn where it is. Arrows and notes next to it, and arrows bound to it, work as with any shape. To
  draw over it, the canvas would need a second layer above the live one for the shapes in front of each embed.
- **Agents**: board_read lists a web element with `web: { kind, url, title, videoTime? }` and its title as the label.
  An agent reads the page with WebFetch on that url. board_apply_patch can add or move one (http(s) urls only).
  An ask about a selected element sends its title and url, and for a video where the player is at that moment, read
  from the player: "at 12:34 of 45:10, playing" (else the saved time). The transcript is not sent: YouTube's caption
  files (timedtext) now come back empty without a player-issued token, so a fetch of them is not reliable.

## Tests

- `test/web-embed.test.ts`: link parsing, the player address, board_read and agent patches.
- `test/web-embeds-fixes-e2e.mjs`: the pressed Embed button stays under the pointer, fullscreen in and out (Esc and
  the player's button), and a pinch zoom switches to the snapshot once each way.
- `test/web-embeds-e2e.mjs`: paste, Embed, undo, one-click play, Esc, header drag, still mode, Show as link, page
  navigation, relaunch. Needs the network.
- `test/web-page-zoom-e2e.mjs`: ⌘+, ⌘-, ⌘0 and a ctrl-wheel zoom the focused page and not the board or a second page
  from the same site, the pill and its Reset, ⌘+ zooms the board again after Esc, and a relaunch restores the zoom.
- `test/ask-embed-e2e.mjs`: ⌘E in a playing YouTube page opens the ask box about it, and the prompt has the live time.
