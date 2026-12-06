# Friday glass: exact values from the final mockup

Source: `friday-glass-mockup.html`, the final mockup (light default Airy, dark default Dense). It mocks Glisse in plain CSS and SVG. Use these values as the target look. In the app, Glisse draws the rim and the bend. Friday sets the tokens.

## Tokens

```css
:root {
  --lg-edge: rgb(0 0 0 / .08);
  --lg-drop: rgb(0 0 0 / .06);
  --lg-shadow: rgb(25 25 35 / .12);
  --lg-within: rgb(0 0 0 / .06);
  --lg-within-active: rgb(0 0 0 / .11);
  --glass-soft: rgb(25 25 35 / .06);
  --glass-icon: #4A4A47;
  --tint-ctl: rgb(255 255 255 / .42);   /* Airy */
  --tint-panel: rgb(255 255 255 / .54); /* Airy + .12 */
}
[data-theme="dark"] {
  --lg-edge: rgb(255 255 255 / .08);
  --lg-drop: transparent;
  --lg-shadow: rgb(0 0 0 / .38);
  --lg-within: rgb(255 255 255 / .09);
  --lg-within-active: rgb(255 255 255 / .17);
  --glass-soft: rgb(0 0 0 / .3);
  --glass-icon: #B9B9B5;
  --tint-ctl: rgb(8 8 8 / .78);         /* Dense */
  --tint-panel: rgb(8 8 8 / .88);       /* Dense + .12, capped at .88 */
}
```

The mockup also has two other tint presets. They are not the defaults. They are here so a reviewer can find them.

| Preset | Light | Dark |
|---|---|---|
| Airy | `rgb(255 255 255 / .42)` (default light) | `rgb(20 20 20 / .45)` |
| Glisse | `rgb(255 255 255 / .60)` | `rgb(40 40 40 / .62)` |
| Dense | `rgb(255 255 255 / .78)` | `rgb(8 8 8 / .78)` (default dark) |

## Surfaces

```css
/* toolbar and pills: control glass */
.fd-mt-bar, .pill-group {
  background-color: var(--tint-ctl);
  backdrop-filter: blur(3px) url(#bend) saturate(1.5); /* url() only in Chromium, area <= 80,000 px² */
  box-shadow: inset 0 0 0 .5px var(--lg-edge), 0 1px 3px var(--lg-drop), 0 6px 20px var(--glass-soft);
}
/* Style panel: panel glass, never bent */
.properties {
  background-color: var(--tint-panel);
  backdrop-filter: blur(16px) saturate(1.5);
  box-shadow: inset 0 0 0 .5px var(--lg-edge), 0 12px 40px var(--lg-shadow);
}
```

## Contents of the glass

```css
.fd-mt-tool:not([aria-pressed="true"]) { color: var(--glass-icon); }
.fd-mt-tool[aria-pressed="true"] { background: var(--fd-blue); color: var(--fd-on-blue); } /* opaque, unchanged */
.fd-mt-hl { background: var(--lg-within-active); }
.chip-btn:not(:disabled), .zoom-value { color: var(--fd-ink-2); }
.chip-btn:hover:not(:disabled), .zoom-value:hover { background: var(--lg-within-active); }
.properties .seg-btn:not([aria-pressed="true"]) { background: var(--lg-within); }
.properties .seg-btn:not([aria-pressed="true"]):hover { background: var(--lg-within-active); }
.properties .swatch { background: var(--fd-surface); }  /* solid backing */
.properties .prop legend { color: color-mix(in srgb, var(--fd-muted), var(--fd-ink-2) 45%); }
```

## Rim

Glisse paints the rim as a canvas PNG (`rimMap`, `src/internal/refraction.ts:47-117`):
- Width 1.22px. Brightest at the edge, gone by 1.22px in. Falloff `1 - (depth / 1.22)^1.5`.
- Light from the top left. The top-right and bottom-left corners are dark.
- White at shine `.3` on a light page and `.13` on a dark page.
- Under it, a 0.5px `--lg-edge` line.

## Bend (Chromium only)

For plain `Glass` (`GLASS` in `refraction.ts:31`): strength 2, depth 0.3 x the shorter side (max 36px), dispersion 0.6. Over the 52px toolbar, the bevel is 15.6px and the reach is 31.2px. Over a 38px pill, the bevel is 11.4px and the reach is 22.8px. These are arithmetic from the source values.

## Fallback

```css
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
  .fd-mt-bar, .pill-group, .properties {
    background-color: var(--fd-surface);
    background-image: none;
    backdrop-filter: none;
    box-shadow: var(--fd-shadow-1);
  }
}
@media (prefers-reduced-motion: reduce) {
  .fd-mt-bar, .pill-group, .properties { transition-duration: 0ms; }
}
```
