"""Compare OMR exports on a public one-page score and controlled two-page scans."""

import argparse
import contextlib
import runpy
import tempfile
from collections import Counter
from pathlib import Path

import pypdfium2 as pdfium
from PIL import Image

IMPORTER = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'tools' / 'import-score.py'))


def prepare(source, work):
    with pdfium.PdfDocument(source) as doc, contextlib.closing(doc[0]) as page:
        if len(doc) != 1:
            raise ValueError('Use a single-page public-domain score with several systems.')
        with contextlib.closing(page.render(scale=300 / 72, grayscale=True)) as bitmap:
            image = bitmap.to_pil().copy()
    width, height = image.size
    middle = min(
        (y for y in range(height * 2 // 5, height * 3 // 5)
         if image.crop((0, y - 14, width, y + 14)).getextrema() == (255, 255)),
        key=lambda y: abs(y - height / 2), default=None)
    if middle is None:
        raise ValueError('No verified empty horizontal band near the center; use a different score.')
    top = Image.new('L', image.size, 255)
    top.paste(image.crop((0, 0, width, middle)), (0, 0))
    bottom = Image.new('L', image.size, 255)
    bottom.paste(image.crop((0, middle, width, height)), (0, 240))
    weak = bottom.point(lambda shade: 242 + shade * 12 // 255)
    for name, image in [('split', bottom), ('weak', weak)]:
        top.save(work / f'{name}.pdf', resolution=300, quality=98, save_all=True, append_images=[image])


def recognize(name, source, work, contrast=None):
    attempt = work / name
    attempt.mkdir()
    report = {'warnings': []}
    try:
        export, pages = IMPORTER['run_audiveris'](source, None, IMPORTER['find_audiveris'](), attempt,
                                                  report=report, contrast=contrast)
    except IMPORTER['ImportError'] as exc:
        log = (attempt / 'audiveris.log').read_text(encoding='utf-8', errors='replace')
        print(f'{name}: {exc} Páginas identificadas: {report.get("failed_pages", [])}.', flush=True)
        for line in log.splitlines():
            if any(key in line for key in ('No system', 'Too low', 'Too few', 'Exception', 'Ignoring sheet')):
                print(line)
        return []
    root = IMPORTER['read_score'](export)
    measures = root.findall('./part/measure')
    fields = ('pitch/step', 'pitch/alter', 'pitch/octave', 'duration', 'voice', 'staff', 'type',
              'time-modification/actual-notes', 'time-modification/normal-notes')
    records = [tuple((event.tag, *(event.findtext(f) for f in fields), event.find('chord') is not None,
                      event.find('rest') is not None, len(event.findall('dot')))
                     for event in measure if event.tag in ('note', 'backup', 'forward'))
               for measure in measures]
    marks = Counter(mark.tag for m in measures for mark in m.findall('direction/direction-type/*') + m.findall('note/notations/*'))
    page_breaks = sum(p.get('new-page') == 'yes' for m in measures for p in m.findall('print'))
    print(f'{name}: selected pages={pages}, page breaks={page_breaks}, measures={len(records)}, '
          f'events={sum(map(len, records))}, markings={dict(marks)}', flush=True)
    return records


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pdf', type=Path, help='One-page public score, e.g. Mutopia Petzold minuet (A4)')
    with tempfile.TemporaryDirectory(prefix='oido-omr-probe-') as directory:
        work = Path(directory)
        pdf = parser.parse_args().pdf
        prepare(pdf, work)
        reference = recognize('vector', pdf, work)
        split = recognize('split', work / 'split.pdf', work)
        recognize('weak', work / 'weak.pdf', work)
        contrast = recognize('contrast', work / 'weak.pdf', work, contrast=[2])
        for name, left, right in [('vector vs split', reference, split), ('split vs contrast', split, contrast)]:
            if left and right:
                count = sum(a == b for a, b in zip(left, right))
                print(f'{name}: {count}/{max(len(left), len(right))} measures with identical pitches, rhythm, voices and staff')
