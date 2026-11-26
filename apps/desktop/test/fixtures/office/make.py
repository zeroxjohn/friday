"""Makes the small office fixtures for test/extract.test.ts, files.test.ts and files-e2e.mjs.
Run: ~/.capy/work/ofc/v/bin/python make.py   (needs python-docx, python-pptx, openpyxl)
"""
import pathlib
from docx import Document
from openpyxl import Workbook
from pptx import Presentation

here = pathlib.Path(__file__).parent

d = Document()
d.add_heading('Launch plan', level=1)
d.add_paragraph('Ship the file cards in December.')
d.add_paragraph('Owner: John & team')
t = d.add_table(rows=2, cols=2)
for i, v in enumerate(['Step', 'Date', 'Draft', 'Nov 30']):
    t.cell(i // 2, i % 2).text = v
d.add_paragraph('End of plan.')
d.save(here / 'plan.docx')

p = Presentation()
rows = [
    ('Intro', ['Hello board', 'Second point'], 'Say hi first'),
    ('Middle', ['Only bullet'], None),
    ('Wrap up', ['Thanks', 'Questions?'], 'Leave time for questions'),
]
for title, bullets, notes in rows:
    s = p.slides.add_slide(p.slide_layouts[1])
    s.shapes.title.text = title
    s.placeholders[1].text_frame.text = bullets[0]
    for b in bullets[1:]:
        s.placeholders[1].text_frame.add_paragraph().text = b
    if notes:
        s.notes_slide.notes_text_frame.text = notes
ids = p.slides._sldIdLst
last = ids[-1]
ids.remove(last)
ids.insert(0, last)
p.save(here / 'deck.pptx')

# a deck without notes, for the previews: on macOS 27, Quick Look's thumbnailer hangs on python-pptx decks with notes
q = Presentation()
for title in ['Roadmap', 'Risks', 'Asks']:
    s = q.slides.add_slide(q.slide_layouts[1])
    s.shapes.title.text = title
    s.placeholders[1].text_frame.text = title + ' for the board review'
q.save(here / 'slides.pptx')

w = Workbook()
a = w.active
a.title = 'Budget'
a.append(['Item', 'Cost', 'Paid'])
a.append(['Rent', 1200.5, True])
a.append([])
a.append(['Tea & cake', 8, False])
b = w.create_sheet('Notes')
b['B2'] = 'late'
w.save(here / 'book.xlsx')


def pdf(pages):
    objs = [b'<< /Type /Catalog /Pages 2 0 R >>']
    kids = ' '.join(f'{3 + 2 * i} 0 R' for i in range(len(pages)))
    objs.append(f'<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>'.encode())
    for i, text in enumerate(pages):
        n = 3 + 2 * i
        objs.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents {n + 1} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>'.encode())
        s = f'BT /F1 18 Tf 20 100 Td ({text}) Tj ET'.encode()
        objs.append(b'<< /Length %d >>\nstream\n' % len(s) + s + b'\nendstream')
    out = b'%PDF-1.4\n'
    offs = []
    for i, o in enumerate(objs):
        offs.append(len(out))
        out += b'%d 0 obj\n' % (i + 1) + o + b'\nendobj\n'
    x = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1)
    for o in offs:
        out += b'%010d 00000 n \n' % o
    out += b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objs) + 1, x)
    return out


(here / 'two-pages.pdf').write_bytes(pdf(['First page text', 'Second page text']))
