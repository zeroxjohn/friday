# Files on the board

Short version: drop, paste or insert a Word, PowerPoint, Excel, OpenDocument, RTF or PDF file, and it becomes a file card: page 1, a type icon, the name and the size. With LibreOffice installed, an Office file is converted to a PDF in the background and shows every page; without it, the card shows Quick Look's page 1 and offers Open preview. Select it to see its pages in a strip under it; click a page (or press PageUp/PageDown) to show it on the card, and press Enter or Read to read every page in a full-window reader. The original is stored once, by its sha256, beside the images in `userData/attachments`. A double-click opens it in its default app. Agents see it in `board_read` and read its text with `board_file`.

## Example

John drops `Launch plan.docx` (37 KB) on a board.

1. The page reads the bytes and tells the type from them: a zip with `word/document.xml` in it is a Word file.
2. The main process hashes the bytes and writes `attachments/<sha256>.docx`. The same bytes again write nothing.
3. The board gets `{ type: 'file', fileId: '<sha256>', kind: 'docx', name: 'Launch plan.docx', mimeType, sizeBytes, width: 280, height: 64 }`.
4. Quick Look renders page 1 (`attachments/<sha256>-p1.png`, 1024 px); the card is 280 units wide with the page above the name. A PDF gets every page, through PDFKit.
5. In the background, main reads the text (mammoth) and caches it as `attachments/<sha256>-text.txt`.
6. An agent's `board_read` lists `file: { fileId, name: 'Launch plan.docx', kind: 'docx', sizeBytes }`; `board_file { fileId }` returns the text, 20,000 characters at a time.
7. A double-click copies the file to `$TMPDIR/friday-open/<sha256 prefix>/Launch plan.docx` and opens that copy with `shell.openPath`.

```mermaid
flowchart LR
  in["drop · paste · 9 / toolbar · File ▸ Insert Image or File… (⌘⇧I)"] --> page["page: sniffDoc, else sniffImage"]
  page -- files.putDoc --> main["main: sha256"]
  main --> disk["userData/attachments/sha256.docx"]
  disk -- "preview.ts: Quick Look, PDFKit" --> pages["sha256-p1.png … p24"] --> canvas["card, page strip, board_file pages"]
  disk -- "extract.ts" --> text["sha256-text.txt"] -- "board_file" --> agent["Claude"]
  disk -- "double-click: files.open" --> copy["TMPDIR/friday-open/…/Launch plan.docx"] --> app["Word, Pages, Preview…"]
```

## Reference

| Topic | Rule | Where |
|---|---|---|
| Types | .docx, .doc, .odt, .rtf, .pptx, .ppt, .odp, .xlsx, .xls, .ods and .pdf, told from the bytes, never from the name: OOXML by its zip entries, old Office (OLE2) by the stream its app writes (WordDocument, PowerPoint Document, Workbook), OpenDocument by its first entry, the uncompressed `mimetype`, RTF by `{\rtf` | `src/shared/docs.ts` sniffDoc |
| Refused | Empty, over 200 MB, and anything else, an OLE2 file of no Office kind included ("Use an image, or a Word, PowerPoint, Excel, OpenDocument, RTF or PDF file"), each in a toast | `readAnyFile`, `FileStore.putDoc` |
| Card | 280 × 64 units: a white tile with a line glyph per type, the name (14, semibold) and "Word document · 37 KB" (12, muted), cut with an ellipsis to fit; light token colours, inverted with the canvas in dark mode | `src/renderer/canvas/fileCard.ts` |
| Shape | Moves, resizes (free ratio), rotates, groups, binds arrows and undoes like a rectangle. One import is one undo step | `Editor.insertFiles` |
| Open | A double-click opens a copy under the file's own name. The stored file is named by its hash and must never change, so an edit in Word stays in the copy | `FileStore.openCopy`, `files.open` |
| Text | docx: mammoth raw text. pptx: slides in presentation order (presentation.xml, not file names), "## Slide N: title", the text, tables, then "Notes:". xlsx: "## Sheet: name", tab-separated rows, at most 2,000 per sheet. pdf: "## Page N" via PDFKit (macOS; empty elsewhere). Read once at add time, cached as `<sha256>-text.txt` | `src/main/files/extract.ts`, `FileStore.docText` |
| board_file | `{ fileId, offset?, limit? }`: a header ("PowerPoint presentation, characters 0–20000 of 54321. More: call board_file with offset 20000.") and the text, cut at a line end. Default 20,000 characters, at most 50,000 | `boardFileTool` |
| board_read | Lists `file: { fileId, name, kind, sizeBytes }`, with the name as the label | `src/main/coordinator/scene.ts` |
| Previews | Page 1 of every kind: Quick Look (`qlmanage -t`), the renderer Finder uses: on every Mac, about 0.3 s, no install. Every page of a PDF: PDFKit through JXA. Every page of an Office file: its converted PDF (Conversion), then PDFKit. At most 24 pages, 1024 px long, kept as `<sha256>-p<N>.png` with `<sha256>-pages.json` (page count, pages with an image, page 1's size, and `via`: pdf, converted or quicklook) | `src/main/files/preview.ts`, `FileStore.docPreview` |
| Slide count | A deck's count comes from Quick Look's HTML preview (one `div.slide` per slide), so the strip can say "1 of 12 slides shown" while Quick Look is all there is | `slideCount` |
| Quick Look limits | One `qlmanage` at a time, 15 s each. On macOS 27 it hangs on python-pptx decks with speaker notes; such a card waits 8 s, then lands without page 1 | `ql`, `PREVIEW_WAIT_MS` |
| Card size | 280 wide; with page 1, its height follows the page (the page area 100 to 360 units) plus the 64-unit row | `fileCardSize` |
| Page strip | When one card with page images is selected: every page in a row under it (88 px high, scrolls), the page shown on the card marked and scrolled into view when the strip opens, "Page 3 of 9", and Read. A PDF (or a converted Office file) has a slot for every page, and only the slots near the view hold a thumbnail: 300 pages cost about 20 images, and a thumbnail past the 24 made at import is rendered when it scrolls into view. A click on a page, PageUp/PageDown on the card, or ←/→ in the strip sets the card's `page` | `src/renderer/ui/FileStrip.tsx` |
| Card page | `page` on the element (from 1, missing is 1), saved and synced like any element field, outside undo (`editor.setFilePage`). A card on another page has a "3 / 9" pill. Page images other than page 1 are kept decoded for at most 8 pages, least recently drawn dropped first | `cardPage`, `fileThumb`, `PAGE_CACHE` |
| Reader | Enter or Read: every page in one column over the window, Esc to close; the card then shows the page the reader was on. Only the page in view and 3 either side hold an image, so 300 pages cost what 7 do. A lazy chunk, outside the cold entry | `src/renderer/ui/FileReader.tsx` |
| Later pages | A PDF page past the 24 made at import is rendered when first asked for (the reader, the strip's thumbnails), 8 at a time, by the same PDFKit path, and kept as `<sha256>-p<N>.png`. Not in `-pages.json` and not synced: each device with the PDF makes them | `FileStore.laterPage`, `renderPdfPages` |
| board_file pages | `{ fileId, pages: [1, 3] }`: 1 to 3 page images (PNG, at most 1024 px) instead of text, and which pages have none | `boardFileTool` |
| Agent patches | An agent can move, resize or delete a card, never point it at other bytes | `src/main/coordinator/elements.ts` |
| board_add_files | An agent adds files from this Mac by path. Main checks each one (a readable regular file, at most 200 MB), reads it and stages the bytes under a one-time token; the page reads them in with `readAnyFile` and `importedCard`, as for a drop, so types, refusals, conversion and previews are the same. Main places the row in free space (`place.ts`) and adds every card in one patch: one undo step, synced like any change | `BoardTools.addFiles`, `src/main/files/localFile.ts`, `src/renderer/boards/agentImport.ts` |
| Conversion | When soffice is found (/Applications or ~/Applications LibreOffice.app, /opt/homebrew/bin, /usr/local/bin, PATH; `FRIDAY_SOFFICE` names one, `none` hides it), each Office file is converted once: `soffice --headless --norestore --convert-to pdf` in a temp profile (`-env:UserInstallation`), one at a time, killed after 3 minutes, never on the page's thread. The PDF is `<sha256>-converted.pdf`: keyed by the original's bytes, so changed bytes are a new file and a new PDF. Its pages, the reader's later pages, and the text of kinds friday cannot read itself (doc, ppt, xls, odt, odp, ods, rtf) come from it. A Quick Look page list is made again once a PDF can be had (LibreOffice installed, or the PDF arrived by sync); a failed conversion is tried again at the next launch. friday installs nothing | `FileStore.convertedPdf`, `preview.ts convertToPdf` |
| Converting card | With LibreOffice, a new Office card lands after at most 1.2 s, at a page-sized placeholder (16:9 slide, portrait page, landscape sheet) that says "Converting…"; its strip says "Converting to PDF…". The pages fill in when the PDF is made, on every card of that file, outside undo. A card made elsewhere (an agent, sync, an older build) asks once per session on its first draw | `src/renderer/canvas/filePreviews.ts`, `Editor.applyFilePreview` |
| Office actions | The strip of an Office card has Open original (a copy under its name, in its default app). With only Quick Look's page 1 it also has Open preview (the copy in the macOS Quick Look panel, `win.previewFile`) and "Install LibreOffice for page previews", a link to libreoffice.org's download page | `src/renderer/ui/FileStrip.tsx`, `files.quickLook` |
| Sync | An Office file travels with `<sha256>-converted.pdf`, its page images and its page list, so the other Mac shows every page without LibreOffice. A file whose pages are still being made waits for the next pass; sync never waits for LibreOffice | `src/main/sync/files.ts` |
| Export | A `.friday` export does not embed documents yet; the card comes back without its file on another Mac | |
