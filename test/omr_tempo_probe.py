"""Scanned-header tempo probe: synthetic positives and authorized negatives through the real worker path.

Builds image-only PDFs at 200 DPI, so the PDF has no text layer, and records what Oído proposes.
No private score is opened."""
import argparse
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

import pymupdf
from PIL import Image

from import_score_test import ATTR, note
from omr_raster_probe import degraded_image, page_image
from omr_reference_probe import render

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / 'tools' / 'score-worker.py'

CASES = {'quarter-96': ('quarter', 0, 96, ''), 'half-60': ('half', 0, 60, ''), 'dotted-80': ('quarter', 1, 80, ''),
         'eighth-132': ('eighth', 0, 132, ''), 'words-allegro': (None, 0, None, 'Allegro'),
         'moderato-quarter-108': ('quarter', 0, 108, 'Moderato')}


def synthetic(folder):
    for name, (unit, dots, rate, words) in CASES.items():
        direction = '<direction placement="above"><direction-type>'
        if words:
            direction += f'<words>{words}</words>'
        if unit:
            direction += (f'</direction-type><direction-type><metronome><beat-unit>{unit}</beat-unit>'
                          + '<beat-unit-dot/>' * dots + f'<per-minute>{rate}</per-minute></metronome>')
        direction += '</direction-type></direction>'
        bars = ''.join(f'<measure number="{k + 1}">' + (ATTR + direction if not k else '') + note('C4', 8, 'half')
                       + '</measure>' for k in range(8))
        xml = folder / f'{name}.musicxml'
        xml.write_text('<score-partwise version="4.0"><work><work-title>Synthetic Study</work-title></work>'
                       '<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>'
                       f'<part id="P1">{bars}</part></score-partwise>', encoding='utf-8')
        render(xml, folder / f'{name}.pdf')
        image = page_image(folder / f'{name}.pdf', 200)
        yield f'{name}/clean', image, rate, words
        yield f'{name}/degraded', degraded_image(image), rate, words


def propose(image, scratch):
    folder = Path(scratch)
    with pymupdf.open() as pdf:
        page = pdf.new_page(width=image.width * 72 / 200, height=image.height * 72 / 200)
        png = folder / 'page.png'
        image.save(png)
        page.insert_image(page.rect, filename=str(png))
        pdf.save(folder / 'source.pdf')
    started = perf_counter()
    done = subprocess.run([os.environ.get('OIDO_IMPORT_PYTHON') or
                           str(Path(os.environ['LOCALAPPDATA']) / 'Oido/import-env/Scripts/python.exe'),
                           str(WORKER), 'header-tempo', str(folder), '1'],
                          capture_output=True, text=True, encoding='utf-8')
    result = json.loads(done.stdout or '{}') if done.stdout.strip().startswith('{') else {}
    if done.returncode or 'error' in result:
        result = {'status': 'error', 'error': result.get('error') or done.stderr[-300:]}
    return result, perf_counter() - started


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--negatives', type=Path, nargs='*', default=[],
                        help='Authorized 200-DPI page images whose headers contain no metronome mark')
    parser.add_argument('--positive', action='append', default=[], metavar='PNG=RATE',
                        help='Authorized page image with a known metronome rate')
    args = parser.parse_args()
    rows = []
    with TemporaryDirectory(prefix='oido-tempo-') as tmp:
        work = Path(tmp)
        samples = list(synthetic(work))
        samples += [(str(p), Image.open(p).convert('RGB'), None, '') for p in args.negatives]
        for item in args.positive:
            path, rate = item.rsplit('=', 1)
            samples.append((path, Image.open(path).convert('RGB'), int(rate), ''))
        for i, (name, image, rate, words) in enumerate(samples):
            scratch = work / f'run-{i}'
            scratch.mkdir()
            result, seconds = propose(image, scratch)
            found = result.get('rate') if result['status'] == 'ocr' else None
            rows.append({'sample': name, 'expected_rate': rate, 'status': result['status'], 'rate': found,
                         'word': result.get('word'), 'seconds': round(seconds, 2), 'error': result.get('error'),
                         'outcome': 'error' if result['status'] == 'error'
                         else ('hit' if found == rate else 'wrong') if rate and found
                         else 'miss' if rate else 'false_alert' if found else 'clean'})
    summary = {key: sum(r['outcome'] == key for r in rows)
               for key in ('hit', 'miss', 'wrong', 'false_alert', 'clean', 'error')}
    print(json.dumps({'summary': summary, 'rows': rows}, indent=1, ensure_ascii=False))
