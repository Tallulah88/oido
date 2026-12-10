"""Compare local Audiveris strategies against the MusicXML used to engrave a PDF.

Requires the importer dependencies plus Playwright, Edge and Verovio in the test environment.
Pass a public-domain piano .mxl and a new output directory; all material stays local.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
from types import SimpleNamespace

from playwright.sync_api import sync_playwright
import verovio

from import_score_test import importer


def render(reference, pdf, options=None, first_page_noteheads=None, first_page_identified_heads=None):
    toolkit = verovio.toolkit()
    toolkit.setOptions({'pageWidth': 2100, 'pageHeight': 2970, 'scale': 42, **(options or {})})
    xml = importer.ET.tostring(importer.read_score(reference), encoding='unicode')
    if not toolkit.loadData(xml) or not toolkit.getPageCount():
        raise ValueError('Verovio could not typeset the reference')
    sheets = ''.join(f'<section>{toolkit.renderToSVG(n)}</section>' for n in range(1, toolkit.getPageCount() + 1))
    with sync_playwright() as playwright, playwright.chromium.launch(channel='msedge') as browser:
        page = browser.new_page()
        page.set_content('<style>@page{size:A4;margin:0}body{margin:0}section{break-after:page;height:296mm}'
                         'svg{display:block;width:210mm;height:296mm}</style>' + sheets)
        if first_page_noteheads is not None or first_page_identified_heads is not None:
            heads = page.locator('section').first.evaluate('''section => {
              const page = section.querySelector('svg').getBoundingClientRect();
              return [...section.querySelectorAll('g.note .notehead')].map(head => {
                const box = head.getBoundingClientRect();
                return [head.closest('g.note').id,
                  (box.x + box.width / 2 - page.x) / page.width, (box.y + box.height / 2 - page.y) / page.height * 296 / 297];
              });
            }''')
            if first_page_noteheads is not None:
                first_page_noteheads.extend([x, y] for _, x, y in heads)
            if first_page_identified_heads is not None:
                first_page_identified_heads.extend(heads)
        page.pdf(path=str(pdf), prefer_css_page_size=True)
    return toolkit.getPageCount()


def align_bars(written, recognized):
    # Prefer an exact or similar measure over positional alignment across insertions/deletions.
    a, b = list(map(Counter, written)), list(map(Counter, recognized))
    m, n = len(a), len(b)
    costs = [[0.0] * (n + 1) for _ in range(m + 1)]
    move = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(1, m + 1):
        costs[i][0], move[i][0] = i, 1
    for j in range(1, n + 1):
        costs[0][j], move[0][j] = j, 2
    for i in range(1, m + 1):
        for j in range(1, n + 1):
            overlap = (a[i - 1] & b[j - 1]).total()
            similarity = 2 * overlap / max(1, len(written[i - 1]) + len(recognized[j - 1]))
            options = (costs[i - 1][j - 1] + 1 - similarity, costs[i - 1][j] + 1, costs[i][j - 1] + 1)
            move[i][j] = min(range(3), key=options.__getitem__)
            costs[i][j] = options[move[i][j]]
    pairs = []
    while m or n:
        direction = move[m][n]
        if direction == 0:
            m, n = m - 1, n - 1
            pairs.append((m, n))
        elif direction == 1:
            m -= 1
        else:
            n -= 1
    return list(reversed(pairs))


def compare(reference, result):
    def normalized(root):
        out = []
        offset = 0
        for part in root.findall('part'):
            _, bars = importer.musical_structure(root, part.get('id'))
            staff_count = max(
                [int(measure.findtext('attributes/staves') or 1) for measure in part.findall('measure')]
                + [int(note.findtext('staff') or 1) for note in part.findall('measure/note')]
                + [1]
            )
            while len(out) < len(bars):
                out.append([])
            for index, bar in enumerate(bars):
                ids = {staff: sorted({e[3] for e in bar if e[2] == staff}) for staff in {e[2] for e in bar}}
                out[index].extend((*e[:2], offset + int(e[2]), ids[e[2]].index(e[3]), *e[4:]) for e in bar)
            offset += staff_count
        return [tuple(sorted(bar)) for bar in out]

    written, recognized = normalized(reference), normalized(result)
    alignment = align_bars(written, recognized)
    report = {'bars': [len(written), len(recognized)],
              'exact_bars': sum(written[i] == recognized[j] for i, j in alignment)}
    fields = {'notes': (lambda e: e[4] != 'rest', (0, 1, 2, 4, 5, 6)),
              'pitches': (lambda e: e[4] != 'rest', (0, 2, 4, 5, 6)),
              'durations': (lambda e: True, (0, 1, 2)),
              'rests': (lambda e: e[4] == 'rest', (0, 1, 2)),
              'voices': (lambda e: True, (0, 1, 2, 3, 4, 5, 6))}
    for name, (include, indices) in fields.items():
        def counts(bar):
            return Counter(tuple(e[i] for i in indices) for e in bar if include(e))
        correct = sum((counts(written[i]) & counts(recognized[j])).total() for i, j in alignment)
        report[name] = [correct, sum(counts(b).total() for b in written), sum(counts(b).total() for b in recognized)]
    for name, xpath in [('keys', './/attributes/key'), ('meter', './/attributes/time'), ('clefs', './/attributes/clef'),
                        ('tempo', './/direction/sound[@tempo]'), ('slurs', './/notations/slur'),
                        ('dynamics', './/direction-type/dynamics'), ('wedges', './/direction-type/wedge'),
                        ('repeats', './/barline/repeat'), ('endings', './/barline/ending'),
                        ('articulations', './/notations/articulations'), ('ornaments', './/notations/ornaments'),
                        ('tuplets', './/time-modification'), ('lyrics', './/lyric/text'),
                        ('harmony', './/harmony/root/root-step'), ('fingering', './/technical/fingering')]:
        items = lambda root: Counter(((e.text or '').strip(),
                                      (e.get('tempo') if name == 'tempo' else e.get('type') or e.get('direction')),
                                      tuple((child.tag, (child.text or '').strip()) for child in e))
                                     for e in root.findall(xpath))
        a, b = items(reference), items(result)
        report[name] = [sum((a & b).values()), a.total(), b.total()]
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('musicxml', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.mkdir()
    pdf = args.output / 'reference.pdf'
    pages = render(args.musicxml, pdf)
    options = SimpleNamespace(title=None, part=None, level=3, meter=None, key=None, pickup=None, tempo=None,
                              pages=f'1-{pages}' if pages > 1 else '1', adaptive=True, exhaustive=True,
                              audiveris=importer.find_audiveris(), review_source=True)
    try:
        importer.make_draft(pdf, options, args.output)
    except importer.ImportError as exc:
        print(f'Oído: {exc}')
    report = json.loads((args.output / 'revision.json').read_text(encoding='utf-8'))
    print(f'Pages: {pages}; selected: {report.get("selected_strategy")}; draft valid: {report["draft_valid"]}', flush=True)
    actual = importer.read_score(args.musicxml)
    for item in report.get('strategies', []):
        folder = args.output / f'omr-{item["mode"]}'
        trial = json.loads((folder / 'revision.json').read_text(encoding='utf-8'))
        print(item['mode'], json.dumps(compare(actual, importer.read_score(folder / trial['musicxml']))
                                      if trial.get('musicxml') else item['error']))
