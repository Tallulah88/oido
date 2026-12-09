"""Compare local Audiveris strategies against the MusicXML used to engrave a PDF.

Requires the importer dependencies plus Playwright, Edge and Verovio in the test environment.
Pass a public-domain piano .mxl and a new output directory; all material stays local.
"""
import argparse
from collections import Counter
from difflib import SequenceMatcher
import json
from pathlib import Path
from types import SimpleNamespace

from playwright.sync_api import sync_playwright
import verovio

from import_score_test import importer


def render(reference, pdf):
    toolkit = verovio.toolkit()
    toolkit.setOptions({'pageWidth': 2100, 'pageHeight': 2970, 'scale': 42})
    xml = importer.ET.tostring(importer.read_score(reference), encoding='unicode')
    if not toolkit.loadData(xml) or not toolkit.getPageCount():
        raise ValueError('Verovio could not typeset the reference')
    sheets = ''.join(f'<section>{toolkit.renderToSVG(n)}</section>' for n in range(1, toolkit.getPageCount() + 1))
    with sync_playwright() as playwright, playwright.chromium.launch(channel='msedge') as browser:
        page = browser.new_page()
        page.set_content('<style>@page{size:A4;margin:0}body{margin:0}section{break-after:page;height:296mm}'
                         'svg{display:block;width:210mm;height:296mm}</style>' + sheets)
        page.pdf(path=str(pdf), prefer_css_page_size=True)
    return toolkit.getPageCount()


def compare(reference, result):
    def normalized(root):
        _, bars = importer.musical_structure(root)
        out = []
        for bar in bars:
            ids = {staff: sorted({e[3] for e in bar if e[2] == staff}) for staff in {e[2] for e in bar}}
            out.append(tuple(sorted((*e[:3], ids[e[2]].index(e[3]), *e[4:]) for e in bar)))
        return out
    written, recognized = normalized(reference), normalized(result)
    alignment = SequenceMatcher(None, written, recognized, autojunk=False).get_opcodes()
    report = {'bars': [len(written), len(recognized)],
              'exact_bars': sum(j - i for tag, i, j, _, _ in alignment if tag == 'equal')}
    fields = {'notes': (lambda e: e[4] != 'rest', (0, 1, 2, 4, 5, 6)),
              'pitches': (lambda e: e[4] != 'rest', (4, 5, 6)),
              'durations': (lambda e: True, (1,)),
              'rests': (lambda e: e[4] == 'rest', (0, 1, 2)),
              'voices': (lambda e: True, (0, 1, 2, 3, 4, 5, 6))}
    for name, (include, indices) in fields.items():
        def counts(bar):
            return Counter(tuple(e[i] for i in indices) for e in bar if include(e))
        correct = sum(sum((counts(a) & counts(b)).values()) for tag, i, j, k, l in alignment
                      if tag in ('equal', 'replace') for a, b in zip(written[i:j], recognized[k:l]))
        report[name] = [correct, sum(sum(counts(b).values()) for b in written), sum(sum(counts(b).values()) for b in recognized)]
    for name, xpath in [('keys', './/attributes/key/fifths'), ('meter', './/attributes/time/beats'),
                        ('tempo', './/direction/sound[@tempo]'), ('slurs', './/notations/slur'),
                        ('dynamics', './/direction-type/dynamics'), ('repeats', './/barline/repeat')]:
        items = lambda root: Counter(((e.text or '').strip(),
                                      (e.get('tempo') if name == 'tempo' else e.get('type') or e.get('direction')),
                                      tuple(child.tag for child in e))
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
                              pages=f'1-{pages}' if pages > 1 else '1', adaptive=True, compare=True,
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
