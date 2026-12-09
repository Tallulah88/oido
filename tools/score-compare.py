"""Offline OMR adapters for independent, same-image comparison runs."""
import hashlib
import json
import math
import os
from contextlib import closing
from pathlib import Path
import shutil
import subprocess
import time

import pypdfium2


ENGINES = ('audiveris', 'copisteria', 'homr')


def lab_root():
    return Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'Oido' / 'omr-lab'


def capabilities(importer):
    lab = lab_root()
    return {
        'audiveris': bool(shutil.which(importer.find_audiveris())),
        'copisteria': (lab / 'env/Scripts/python.exe').is_file() and (lab / 'copisteria/src').is_dir(),
        'homr': (lab / 'homr-env/Scripts/homr.exe').is_file(),
    }


def invoke(argv, cwd, log, cancel, deadline, env=None):
    with log.open('wb') as output, subprocess.Popen(argv, cwd=cwd, env=env, stdout=output,
                                                   stderr=subprocess.STDOUT) as child:
        while child.poll() is None:
            if cancel.exists() or time.monotonic() >= deadline:
                if os.name == 'nt':
                    subprocess.run(['taskkill', '/PID', str(child.pid), '/T', '/F'],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
                else:
                    child.kill()
                child.wait()
                raise ValueError('Reconocimiento cancelado.' if cancel.exists() else 'Se agotó el tiempo de reconocimiento.')
            time.sleep(.2)
        if child.returncode:
            raise ValueError(f'El motor terminó con código {child.returncode}. Consulta {log.name}.')


def merge_pages(importer, outputs, report=None):
    roots = [importer.read_score(output) for output in outputs]
    if len(roots) == 1:
        return roots[0]
    target = roots[0]
    parts = [root.findall('part') for root in roots]
    if any(len(page) != 1 or not page[0].findall('measure') for page in parts):
        raise ValueError('No se unieron las páginas: hay exportaciones vacías o con varias partes.')
    if report is not None:
        report['page_measure_counts'] = [len(page[0].findall('measure')) for page in parts]
    for page in parts[1:]:
        measures = page[0].findall('measure')
        marker = measures[0].find('print')
        if marker is None:
            marker = importer.ET.Element('print')
            measures[0].insert(0, marker)
        marker.set('new-page', 'yes')
        parts[0][0].extend(measures)
    return target


def copisteria_regions(images, pages):
    from PIL import Image

    regions = []
    for image, page in zip(images, pages):
        with Image.open(image) as bitmap:
            width, height = bitmap.size
        filename = image.with_suffix('.reading.json')
        if not filename.is_file():
            continue
        report = json.loads(filename.read_text(encoding='utf-8'))
        for change in report['changes'][:40]:
            box = change.get('box')
            if not isinstance(box, list) or len(box) != 4 or not all(
                    isinstance(v, (int, float)) and math.isfinite(v) for v in box):
                continue
            x1, y1, x2, y2 = box
            if not 0 <= x1 < x2 <= width or not 0 <= y1 < y2 <= height:
                continue
            px, py = width * .08, height * .045
            left, top = max(0, x1 - px), max(0, y1 - py)
            right, bottom = min(width, x2 + px), min(height, y2 + py)
            regions.append({'page': page, 'box': [left / width, top / height,
                                                  (right - left) / width, (bottom - top) / height],
                            'highlight': [(x1 - left) / (right - left), (y1 - top) / (bottom - top),
                                          (x2 - x1) / (right - left), (y2 - y1) / (bottom - top)],
                            'kind': str(change.get('cls', ''))[:50]})
    return regions


def recognize(importer, source, args, workspace, report):
    engine = args.compare_engine
    if not capabilities(importer).get(engine):
        raise ValueError('El motor experimental no está instalado en este equipo.')
    cancel = workspace / 'cancel'
    lab = lab_root()
    report.update(engine=engine, raster_dpi=300, stage='preparation')
    images = []
    with pypdfium2.PdfDocument(source) as pdf:
        pages = importer.parse_pages(args.pages, len(pdf)) if args.pages else list(range(1, len(pdf) + 1))
        if not 1 <= len(pages) <= 50:
            raise ValueError('Selecciona entre 1 y 50 páginas.')
        report['pages'] = pages
        for number in pages:
            if cancel.exists():
                raise ValueError('Reconocimiento cancelado.')
            image = workspace / f'page-{number:03}.png'
            with closing(pdf[number - 1]) as page, closing(page.render(scale=300 / 72)) as bitmap:
                bitmap.to_pil().convert('RGB').save(image)
            images.append(image)
    report['image_sha256'] = [hashlib.sha256(image.read_bytes()).hexdigest() for image in images]
    report['stage'] = 'recognition'
    started = time.monotonic()
    deadline = started + min(1800, 180 * len(images))
    outputs = []
    env = {**os.environ, 'PYTHONUTF8': '1', 'HF_HUB_OFFLINE': '1'}
    try:
        if engine == 'copisteria':
            checkout = lab / 'copisteria'
            invoke([str(lab / 'env/Scripts/python.exe'), '-m', 'copisteria.pipeline', *map(str, images),
                    '--out', str(workspace), '--device', 'cpu'], checkout, workspace / 'copisteria.log', cancel,
                   deadline, {**env, 'PYTHONPATH': str(checkout / 'src')})
            outputs = [image.with_suffix('.musicxml') for image in images]
        else:
            for image in images:
                log = workspace / f'{image.stem}-{engine}.log'
                if engine == 'homr':
                    offline = ('from homr import main; '
                               'main.download_utils.download_file = lambda *_: '
                               '(_ for _ in ()).throw(RuntimeError("Faltan pesos locales de HOMR")); main.main()')
                    invoke([str(lab / 'homr-env/Scripts/python.exe'), '-c', offline, '--no-title',
                            '--write-staff-positions', str(image)], workspace, log, cancel, deadline, env)
                    outputs.append(image.with_suffix('.musicxml'))
                else:
                    dest = workspace / image.stem
                    dest.mkdir()
                    invoke([importer.find_audiveris(), '-batch', '-export', '-output', str(dest), '--', str(image)],
                           workspace, log, cancel, deadline)
                    exported = sorted(p for p in dest.iterdir() if p.suffix.lower() in ('.xml', '.mxl', '.musicxml'))
                    if len(exported) != 1:
                        raise ValueError(f'{image.stem}: Audiveris produjo {len(exported)} exportaciones; no se unieron.')
                    outputs.append(exported[0])
    finally:
        report['recognition_seconds'] = round(time.monotonic() - started, 3)
        report['page_exports'] = [{'page': number, 'file': output.relative_to(workspace).as_posix()}
                                  for number, output in zip(pages, outputs) if output.is_file()]
    if any(not output.is_file() for output in outputs):
        raise ValueError('El motor no exportó MusicXML para todas las páginas.')
    if engine == 'copisteria':
        report['source_regions'] = copisteria_regions(images, pages)
    merged = workspace / 'original.musicxml'
    importer.ET.ElementTree(merge_pages(importer, outputs, report)).write(merged, encoding='utf-8', xml_declaration=True)
    if len(pages) > 1:
        report['warnings'].append({'message': 'Lectura independiente por página. Coteja la continuidad de compases, voces y ligaduras entre páginas.'})
    return merged
