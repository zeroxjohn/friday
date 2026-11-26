# Files on the board

Short version: drop, paste or insert a Word, PowerPoint, Excel or PDF file, and it becomes a file card: a type icon, the name and the size. The original is stored once, by its sha256, beside the images in `userData/attachments`. A double-click opens it in its default app. Agents see it in `board_read` and read its text with `board_file`.

## Example

John drops `Launch plan.docx` (37 KB) on a board.

1. The page reads the bytes and tells the type from them: a zip with `word/document.xml` in it is a Word file.
2. The main process hashes the bytes and writes `attachments/<sha256>.docx`. The same bytes again write nothing.
3. The board gets `{ type: 'file', fileId: '<sha256>', kind: 'docx', name: 'Launch plan.docx', mimeType, sizeBytes, width: 280, height: 64 }`.
4. In the background, main reads the text (mammoth) and caches it as `attachments/<sha256>-text.txt`.
5. An agent's `board_read` lists `file: { fileId, name: 'Launch plan.docx', kind: 'docx', sizeBytes }`; `board_file { fileId }` returns the text, 20,000 characters at a time.
6. A double-click copies the file to `$TMPDIR/friday-open/<sha256 prefix>/Launch plan.docx` and opens that copy with `shell.openPath`.

```mermaid
flowchart LR
  in["drop · paste · 9 / toolbar · File ▸ Insert Image or File… (⌘⇧I)"] --> page["page: sniffDoc, else sniffImage"]
  page -- files.putDoc --> main["main: sha256"]
  main --> disk["userData/attachments/sha256.docx"]
  disk -- "extract.ts" --> text["sha256-text.txt"] -- "board_file" --> agent["Claude"]
  disk -- "double-click: files.open" --> copy["TMPDIR/friday-open/…/Launch plan.docx"] --> app["Word, Pages, Preview…"]
```

## Reference

| Topic | Rule | Where |
|---|---|---|
| Types | .docx, .pptx, .xlsx and .pdf, told from the bytes, never from the name | `src/shared/docs.ts` sniffDoc |
| Refused | Empty, over 200 MB, old binary Office files (.doc, .ppt, .xls: "Save it as .docx…"), and anything else ("Use an image, or a Word, PowerPoint, Excel or PDF file"), each in a toast | `readAnyFile`, `FileStore.putDoc` |
| Card | 280 × 64 units: a white tile with a line glyph per type, the name (14, semibold) and "Word document · 37 KB" (12, muted), cut with an ellipsis to fit; light token colours, inverted with the canvas in dark mode | `src/renderer/canvas/fileCard.ts` |
| Shape | Moves, resizes (free ratio), rotates, groups, binds arrows and undoes like a rectangle. One import is one undo step | `Editor.insertFiles` |
| Open | A double-click opens a copy under the file's own name. The stored file is named by its hash and must never change, so an edit in Word stays in the copy | `FileStore.openCopy`, `files.open` |
| Text | docx: mammoth raw text. pptx: slides in presentation order (presentation.xml, not file names), "## Slide N: title", the text, tables, then "Notes:". xlsx: "## Sheet: name", tab-separated rows, at most 2,000 per sheet. pdf: "## Page N" via PDFKit (macOS; empty elsewhere). Read once at add time, cached as `<sha256>-text.txt` | `src/main/files/extract.ts`, `FileStore.docText` |
| board_file | `{ fileId, offset?, limit? }`: a header ("PowerPoint presentation, characters 0–20000 of 54321. More: call board_file with offset 20000.") and the text, cut at a line end. Default 20,000 characters, at most 50,000 | `boardFileTool` |
| board_read | Lists `file: { fileId, name, kind, sizeBytes }`, with the name as the label | `src/main/coordinator/scene.ts` |
| Agent patches | An agent can move, resize or delete a card, never point it at other bytes | `src/main/coordinator/elements.ts` |
| Export | A `.friday` export does not embed documents yet; the card comes back without its file on another Mac | |
