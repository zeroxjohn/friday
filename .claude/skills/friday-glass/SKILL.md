---
name: friday-glass
description: Use when you add, change or review translucent "glass" (Liquid Glass, frost, backdrop-filter, blur, the Glisse library) on Friday's board chrome, the toolbar, the zoom and undo pills or the Style panel, or when you decide if another surface may take glass. Holds the locked defaults, the Glisse limits, the bundle and licence constraints and the accessibility fallbacks. Not for board content, the sidebar, modals or menus.
---

# Friday glass

Glass in Friday is for board chrome only, and the chrome must recede behind the board. Three surfaces take glass. Every value below is locked by the final mockup. Do not tune a value without a new design decision.

Reason: people open Friday to look at the board. The drawing must stay the loudest thing on screen.

## 1. Where glass goes

| Surface | Code today | Glass |
|---|---|---|
| Top toolbar (`.fd-mt-bar`) | `components/MorphTooltip.css:11-55` | Yes: control glass |
| Zoom and undo/redo pills (`.pill-group` x 2) | `styles/app.css:81-110` | Yes: control glass |
| Style panel (`.properties`) | `styles/app.css:149-234` | Yes: panel glass |
| Everything else | | No |

Paths are relative to `apps/desktop/src/renderer/`.

Do not put glass on these surfaces:
- Sidebar. It sits beside the board, so nothing is behind it.
- Minimap. Its canvas paints an opaque fill (`canvas/minimap.ts:63`).
- Modals, Help, Settings and the reader. The scrim already dims the board.
- Menus, the Agent card, the Share card, answer cards and the ask box. They hold body text and forms.
- The tooltip and the toast. They stay solid `--fd-inverse`.

If you want glass on a surface that is not in the table, stop and ask John first. Each new glass surface adds GPU cost (see section 4.3).

## 2. Locked defaults

### 2.1 Control glass: toolbar and pills

| Property | Light | Dark |
|---|---|---|
| Tint | `rgba(255,255,255,.42)` (Airy) | `rgba(8,8,8,.78)` (Dense, near-black) |
| Frost | `blur(3px)` | `blur(3px)` |
| Bend | Chromium bend (Glisse SVG backdrop filter) | same |
| Saturate | `1.5` | `1.5` |
| Rim | 1.22px, shine `.3` | 1.22px, shine `.13` |
| Edge | 0.5px `rgb(0 0 0 / .08)` | 0.5px `rgb(255 255 255 / .08)` |
| Shadow | `0 1px 3px rgb(0 0 0 / .06), 0 6px 20px rgb(25 25 35 / .06)` | `0 6px 20px rgb(0 0 0 / .3)` |

- Keep the current shape. Toolbar: radius 20px, padding 6px, tools 44x40 at radius 14px. Pills: radius 999px, buttons 32x32.
- Toolbar idle icons: `#4A4A47` light, `#B9B9B5` dark. This is one step darker (light) or lighter (dark) than `--fd-muted`, so 1.75px strokes stay legible on a see-through fill.
- Pill icons and the zoom value keep `--fd-ink-2`.
- Hover highlight inside glass: `--lg-within-active` (`rgb(0 0 0 / .11)` light, `rgb(255 255 255 / .17)` dark). Do not stack a second glass pane.

### 2.2 Active tool

- The active tool is an opaque chip: `background: #004BFF` (`--fd-blue`), icon `--fd-on-blue` (white).
- Never make the chip translucent. Reason: the tool state must read at a glance over any drawing.

### 2.3 Panel glass: Style panel

| Property | Light | Dark |
|---|---|---|
| Width | 220px (unchanged) | 220px |
| Tint | `rgba(255,255,255,.54)` | `rgba(8,8,8,.88)` |
| Frost | `blur(16px)` | `blur(16px)` |
| Bend | None. Frost and rim only. | None |
| Rim | 1.22px, shine `.3` | 1.22px, shine `.13` |
| Shadow | `inset 0 0 0 .5px var(--lg-edge), 0 12px 40px rgb(25 25 35 / .12)` | same, `rgb(0 0 0 / .38)` |

- The panel tint is the control tint plus `.12` alpha, capped at `.88`.
- The panel has no bend because its area is over Glisse's 80,000 px² limit (section 3.2). At 220px wide, any height over 364px is over the limit, and the panel is normally taller.
- Set `data-glisse-refraction="off"` on the panel. Reason: a short panel (few controls) is under the limit, and Glisse would then bend it. The look must not change when the panel content changes height.
- Segment buttons inside the panel: `--lg-within` idle, `--lg-within-active` on hover, `--fd-blue` when pressed.
- Swatches: give each swatch a solid backing (`background: var(--fd-surface)` on `.swatch`). Reason: a blurred tint behind a swatch changes the colour the user picks.
- Legends: `color-mix(in srgb, var(--fd-muted), var(--fd-ink-2) 45%)`, for contrast on the see-through fill.

The exact CSS from the mockup is in [reference.md](reference.md).

## 3. Glisse rules

Glisse is the React Liquid Glass library (`glisse` on npm, MIT, by Kelvin Zhang, https://github.com/0kzh/glisse). Facts below come from its source at commit `91ea5e9` (npm 1.0.2).

### 3.1 Bend works only in Chromium

- Bend over the live page uses an SVG filter inside `backdrop-filter`. Only Chromium supports this. Glisse turns it on when the user agent matches `Chrom(e|ium)/` (Chrome, Edge, Electron).
- Friday desktop runs in Electron, so the toolbar and pills bend there.
- In Safari and Firefox, the same glass shows frost, tint and rim only. Design every glass surface so it still looks correct without the bend.

### 3.2 The VAST limit: 80,000 px²

- `VAST = 80_000` CSS px² (`src/internal/refraction.ts:816`). In Chromium, glass with `offsetWidth * offsetHeight` over 80,000 does not bend. It keeps frost and rim.
- Toolbar: about 584x52 = 30,368 px². It bends.
- Pills: about 130x38 and 72x38. They bend.
- Style panel: 220px by up to the window height minus 128px. It is over the limit. It does not bend (section 2.3).
- If a control surface grows past 80,000 px², it silently stops bending. Check the area when you change a size.

### 3.3 `data-glisse-backdrop` is only for media

- Put `data-glisse-backdrop` only on an `img` or a `video` that is a picture behind glass. Do not put it on the board canvases, on `.stage`, or on any `div`.
- On a `div`, Glisse runs an SVG filter over the content, which is slow in WebKit. On a `canvas`, the WebGL path uploads the canvas again on every frame it is on screen.
- Inference, not tested: dark mode inverts the board with a CSS `filter` on `.canvas-static` (`styles/app.css:27`). The WebGL path reads the raw canvas pixels, not the filtered result. So marked glass over the board would show the light-mode drawing in dark mode.
- Unmarked glass in Chromium reads the composited page, so it sees the inverted drawing. That is the correct path for Friday chrome.

### 3.4 How to apply Glisse values

- Do not set `background`, `backdrop-filter`, `border` or `box-shadow` on a Glisse `Glass` element. Glisse draws them.
- Set the tint with `--lg-glass` and the frost with `--lg-blur`. Do not use the `tint` prop: it mixes the colour at 86% and is for coloured glass.
- To stop the bend but keep frost and rim, use `data-glisse-refraction="off"`. Do not use `--lg-glass-bend: 0`. Reason: the filter still runs and still costs GPU time.
- Glisse follows `data-theme` on any ancestor. Friday sets `data-theme` on the root, so the light and dark values switch together.

## 4. Constraints

### 4.1 Entry JS budget: load Glisse with `import()`

- Budget: `entryJs` = 171,000 B Brotli (`apps/desktop/budgets.json`). The check is `node scripts/budgets.mjs size` (`apps/desktop/scripts/budgets.mjs:57`).
- Measured on a fresh build of v0.21.5: 170.7 kB. Headroom is about 0.3 kB.
- `docs/budgets.md:26-28` says headroom under about 100 B is inside the measurement noise.
- Glisse 1.0.2 `dist/index.js` is 361,631 B raw and 89,818 B gzip. It does not fit in the entry.

Procedure:
1. Load Glisse with a dynamic `import('glisse')` after the first frame. A chunk loaded with `import()` is not counted in cold-entry JS (`docs/budgets.md:19-20`).
2. Render the current opaque chrome until the chunk loads. Glass is an enhancement, never a dependency of first paint.
3. Do not import `glisse/styles.css` statically. It is 24,344 B gzip, and the whole `entryCss` budget is 20,000 B. Glisse injects its own styles when the module loads.
4. Run `node scripts/budgets.mjs size` from `apps/desktop`. Check `entryJs`, `entryCss` and `rendererJs` (886,700 B, all chunks).

### 4.2 Install: `minimumReleaseAge` is 1 day

- `bunfig.toml` sets `minimumReleaseAge = 86400` (seconds, 1 day). Bun resolves only versions that have been public for at least 1 day.
- `glisse` 1.0.2 was published 2026-12-01, so it resolves now. A newer release does not resolve until 1 day after it is published.
- Pin an exact version in `package.json`.
- Do not add `glisse` to `minimumReleaseAgeExcludes`. Only `elkjs` is excluded.

### 4.3 Performance: Glisse issue #7

- Issue: https://github.com/0kzh/glisse/issues/7, open, filed 2026-11-25 against glisse 0.6.0 on Chrome 158.
- Report: 3 glass bars with the bend drop the page to 13 fps at 1440p and 9 fps at 4K, with nothing animating. The same page with the SVG filter removed and the blur kept runs at 58 fps.
- Cause, as reported: Chromium runs the backdrop SVG filter on every frame over the full area of every bent glass element.
- Friday risk: the toolbar and the two pills bend. That is 3 bent surfaces, the same count as the report. Pan and zoom redraw the board under them on every frame.
- Before you merge glass, run the zoom and pan benchmark: `node scripts/budgets.mjs zoom` (local only, needs Electron). Budgets: `zoomP95` 12 ms, `panP95` 12 ms, `panMax` 25 ms, `zoomMax` 50 ms.
- If the benchmark goes over budget, set `data-glisse-refraction="off"` on the chrome. Frost and rim stay. Record the numbers in the PR.

### 4.4 Licence risk

- `glisse` is MIT (copyright 2026 Kelvin Zhang).
- Its source says the bend follows "Apple's own shader" and that the colours split "as the system's foreground pass splits them" (`src/internal/optics.ts:6-10`, `:35`). The rim is "as iOS 26.1 draws it" (`src/internal/refraction.ts:47`).
- There is a reported risk that these shaders are decompiled from Apple code. The Glisse source does not say "decompiled". The origin is not confirmed.
- John accepted the licence risk on 2026-12-06 (not sold software). If the shader code is derived from Apple binaries, the MIT licence may not cover it; review this again if Friday is ever sold.

## 5. Fallbacks

### 5.1 `prefers-reduced-transparency: reduce` and `prefers-contrast: more`

Every glass surface becomes the current solid chrome:

```css
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
  [glass surface] {
    background-color: var(--fd-surface);
    background-image: none;
    backdrop-filter: none;
    box-shadow: var(--fd-shadow-1);
  }
}
```

- Glisse does the same for its own components. Friday's own CSS must also do it, because the chrome renders before Glisse loads.
- Keep the existing `prefers-contrast: more` token rules (`styles/tokens.css:261-265`) and the sidebar rule (`styles/sidebar.css:272-274`).

### 5.2 `prefers-reduced-motion: reduce`

- Set glass transitions (tint, shadow, opacity) to 0 ms.
- Glisse springs settle at once and stop drawing ahead of time. Do not add more motion to glass on top of that.
- Keep the press feedback `scale(0.97)` only where the current chrome already has it.

## 6. Verify a glass change

1. Check light and dark mode over a busy board region (pictures, pastel fills, text) and over empty board.
2. Check that the active tool chip is opaque `#004BFF` and the swatch colours match the canvas.
3. Turn on Reduce transparency (macOS: System Settings, Accessibility, Display). Check that all three surfaces are solid.
4. Turn on Increase contrast. Check the same.
5. Run `node scripts/budgets.mjs size` and `node scripts/budgets.mjs zoom` from `apps/desktop`. Put the numbers in the PR.
6. Confirm that first paint shows the opaque chrome and that glass arrives after the `import()` chunk loads.
