# Images on the board

Short version: drop, paste or insert an image, and it becomes an `image` element. The bytes are stored once, by their sha256, in `userData/attachments` (t3code's convention). Agents read the element with `board_read` and see the picture with `board_image`.

## Example

John drops `Screenshot 2026-11-25 at 9.12.03 AM.png` (6000 × 4000 px) on a board.

1. The page reads the first bytes: a PNG. It reads the header size (6000 × 4000, under 100 megapixels), decodes it, and makes a copy 2000 px on its long side (`render.webp`).
2. The main process hashes the bytes and writes `attachments/<sha256>.png` and `attachments/<sha256>-render.webp`. The same bytes again write nothing.
3. The board gets `{ type: 'image', fileId: '<sha256>', status: 'saved', scale: [1, 1], name, mimeType, sizeBytes, x, y, width: 640, height: 427 }`.
4. The canvas loads `friday-file://<sha256>/display` (the render copy) and draws it.

```mermaid
flowchart LR
  in["drop · paste · 9 / toolbar · File ▸ Insert Image… (⌘⇧I)"] --> page["page: sniff, header size, decode, render copy"]
  page -- files.put --> main["main: sha256, sanitize SVG"]
  page -- "files.convert (HEIC, TIFF)" --> sips["/usr/bin/sips → PNG"]
  main --> disk["userData/attachments/sha256.ext, sha256-render.webp"]
  disk -- "friday-file://sha256/display" --> canvas["canvas, minimap"]
  disk -- "board_image" --> agent["Claude"]
```

## Reference

| Topic | Rule | Where |
|---|---|---|
| Types | PNG, JPEG, GIF, WebP, AVIF, SVG, HEIC/HEIF, BMP, ICO, TIFF, told from the bytes, never from the name | `src/shared/images.ts` sniffImage |
| HEIC, TIFF | Converted to PNG with `/usr/bin/sips` for decoding; the original is stored as it is | `src/main/files/store.ts` convert |
| GIF | The first frame is drawn. Playing it would need a frame decoder (ImageDecoder) and a redraw loop per GIF; not built | |
| SVG | Sanitized on import (scripts, foreignObject, handlers, outside links, entities), stored sanitized, drawn as an image, never put in the DOM, served with `default-src 'none'` | `sanitizeSvg`, `src/main/files/ipc.ts` |
| Limits | Empty refused; over 200 MB refused; over 100 megapixels refused (from the header when there is one, before decoding); a header side over 100,000 px is damaged | `readImage` |
| Render copy | WebP, 2000 px long edge, when the image is larger or a model cannot take its type (not PNG/JPEG/GIF/WebP). An SVG is drawn from its own file | `readImage`, `FileStore.path` |
| Placement | One image: centred on the drop point or pointer; several: side by side, centred; long side fitted to 640 units | `Editor.insertImages` |
| Undo | One import is one undo step; placeholders show while files are read | `Editor.insertImages` |
| Resize | Aspect ratio locked; Shift frees it; past the opposite edge, and ⇧H / ⇧V, mirror it (`scale`) | `Editor.resizeTo`, `flip` |
| Dark mode | The board canvas is inverted by a CSS filter (`invert(93%) hue-rotate(180deg)`), which cannot give a photo its colours back (pure red and blue leave its range, and mid-tones come out lighter, so any pre-inverted copy is off by up to 160 of 255). A ready image is drawn on a canvas of its own with no filter, so it shows the file's colours exactly. The stacking order of the board is kept by layers: an element that overlaps an image and was drawn after it goes on a filtered canvas above it, up to 6 layers. Light mode, and a board with no image, use the one canvas. `layers.ts` is loaded on first use (a dark board with an image). The sidebar inverts a board thumbnail with the same filter, which would turn images wrong, so the thumbnail of a board with images is two squares side by side (the light picture, then the dark one with the images in their colours) and the dark sidebar shows the right one (`thumbPair`, `.board-thumb img[data-two]`) | `src/renderer/canvas/layers.ts`, `render.ts` |
| Copy, paste, duplicate | Only the element is copied; the file is shared. Works between boards | |
| Export | `.friday` export embeds the files as data URLs in `files` (Excalidraw's files map); import, and Excalidraw files with images, put them back | `embedFiles`, `restoreFiles` |
| Agents | `board_read` lists `image: { fileId, name, mimeType }` with the size; `board_image { fileId }` returns an MCP image block (the render copy, else the original) | `src/main/coordinator/scene.ts`, `boardImageTool` |
| Agent patches | An agent can move, resize, rotate or delete an image, never point it at other bytes | `src/main/coordinator/elements.ts` |
| Cleanup | `.part` writes older than 1 h are deleted at launch. Files no element points at are **not deleted yet** | `FileStore.sweepPartial` |

Why not a table in friday.db: t3 keeps attachment bytes as files and the metadata on the record that uses them; a 9 MB blob in SQLite would also grow the WAL and every backup. See the captain drive's handoffs/file-storage.md for t3 and Capy compared.
