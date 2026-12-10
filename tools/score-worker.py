"""Private subprocess protocol for the Oído import panel."""
import argparse
import contextlib
import hashlib
import importlib.util
import json
import math
from pathlib import Path
from fractions import Fraction
import re
import sys

spec = importlib.util.spec_from_file_location('import_score', Path(__file__).with_name('import-score.py'))
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)


def comparison_module():
    spec = importlib.util.spec_from_file_location('score_compare', Path(__file__).with_name('score-compare.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def scanned_header_tempo(images, directory):
    """Windows OCR on the upper 35 % of the page at two resamplings; conflicting readings are ambiguous.

    Enlarging only helps the OCR segment small text; it adds no detail to the scan."""
    import subprocess
    import tempfile
    from PIL import Image

    script = Path(__file__).with_name('windows-ocr.ps1')
    readings = []
    with tempfile.TemporaryDirectory(dir=directory) as scratch:
        for i, (image, enlarge) in enumerate(images):
            band = image.crop((0, 0, image.width, round(image.height * .35)))
            if enlarge:
                band = band.resize((band.width * 2, band.height * 2), Image.LANCZOS)
            png = Path(scratch) / f'header-{i}.png'
            band.save(png)
            try:
                done = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                                       '-File', str(script), str(png)], capture_output=True, text=True, encoding='utf-8',
                                      errors='replace', timeout=60,
                                      creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                reading = json.loads(done.stdout) if done.returncode == 0 and done.stdout else None
            except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
                reading = None
            if reading and reading.get('available'):
                readings.append(importer.ocr_header_tempo(reading.get('lines') or [], band.width, band.height / .35))
    if not readings:
        return None
    rates = {r['rate'] for r in readings if r['status'] == 'ocr'}
    word = next((r['word'] for r in readings if r.get('word')), None)
    if any(r['status'] == 'ambiguous' for r in readings) or len(rates) > 1:
        result = {'status': 'ambiguous'}
    elif rates:
        found = [r for r in readings if r['status'] == 'ocr']
        result = {**found[0], 'dotted_hint': any(r['dotted_hint'] for r in found)}
    else:
        result = {'status': 'missing'}
    return {**result, **({'word': word} if word else {})}


def run(action, directory, value):
    if action == 'engines':
        return comparison_module().capabilities(importer)
    if action == 'legacy-pitches':
        return legacy_pitches(directory, Path(value))
    if action in ('corrected-document', 'engrave-document'):
        state = (json.loads(sys.stdin.buffer.read()) if action == 'engrave-document'
                 else json.loads((directory.parent / 'state.json').read_text(encoding='utf-8')))
        report = json.loads((directory / 'revision.json').read_text(encoding='utf-8'))
        if directory.name != state['folder']:
            raise ValueError('La revisión activa ha cambiado.')
        name = report.get('musicxml')
        if not isinstance(name, str) or Path(name).name != name or Path(name).suffix.lower() not in ('.xml', '.mxl', '.musicxml'):
            raise ValueError('No se encontró la exportación MusicXML de la revisión.')
        export = directory / name
        with export.open('rb') as stream:
            digest = hashlib.sha256()
            for chunk in iter(lambda: stream.read(64 * 1024), b''):
                digest.update(chunk)
        expected = report.get('musicxml_sha256') or (report.get('review_document') or {}).get('sha256')
        if expected and digest.hexdigest() != expected:
            raise ValueError('La exportación MusicXML no coincide con la revisión guardada.')
        options = state['options']
        root = importer.read_score(export)
        part = report.get('preview_part') or options.get('part')
        root = importer.select_parts(root, part)
        parts = root.findall('part')
        if not part and len(parts) == 1:
            part = parts[0].get('id')
        if not part:
            raise ValueError('Selecciona la parte musical para mostrar el documento.')
        identity = {'sha256': digest.hexdigest(), 'part': part}
        corrected, ids, deferred, applied_edits = importer.document.materialize_document(root,
            identity, repairs=options.get('repairs'), edits=options.get('note_edits'),
            bound_source=options.get('note_edit_source'), projection_edits=state.get('projectionEdits', ()))
        xml_root = corrected
        corrected_part = next(p for p in corrected.findall('part') if p.get('id') == part)
        header = {}
        if options.get('meter'):
            header['meter'] = importer.meter_override(options['meter'])
        if options.get('key'):
            names = {name: (fifths, 'major') for fifths, name in importer.MAJOR.items()}
            names.update({name: (fifths, 'minor') for fifths, name in importer.MINOR.items()})
            header['key'] = names.get(options['key'])
        if options.get('tempo'):
            header['tempo'] = options['tempo']
        unwritten = importer.document.apply_header_overrides(corrected_part.findall('measure'), header)
        unwritten |= {name for name, value in header.items() if value is None}
        xml = importer.ET.tostring(xml_root, encoding='unicode')
        scope = {'source': identity,
                 'unmaterializedMeasures': sorted(set(deferred) | {int(bar) for bar in options.get('partials', {})}),
                 'hasProjectionEdits': bool(len(state.get('figureEdits') or ()) > applied_edits
                                            or state.get('pendingFigures') or state.get('pendingRepair')
                                            or options.get('omit_unpitched_rhythm') or unwritten
                                            or state.get('hasUnmaterializedOverrides',
                                                         bool(set(state.get('edits') or {}) - {'title', 'composer', 'arranger', 'level'})))}
        if action == 'engrave-document':
            return {**scope, **engrave_document(xml, ids, int(value))}
        return {**scope, 'xml': xml, 'noteIds': ids}
    if action == 'legacy-preview':
        report = json.loads((directory.parent / 'revision.json').read_text(encoding='utf-8'))
        selected = report.get('preview_part') or value
        parts = importer.select_parts(importer.read_score(directory), selected).findall('part')
        if selected:
            parts = [part for part in parts if part.get('id') == selected]
        if len(parts) != 1:
            return {'measures': []}
        measures = parts[0].findall('measure')
        pages = importer.measure_pages(measures, report.get('pages'), report.get('page_measure_counts'))
        try:
            shifts = importer.document.octave_spans(measures)
        except (ValueError, TypeError, ZeroDivisionError):
            shifts = None
        transposed = any(m.find('attributes/transpose') is not None for m in measures)
        rhythm = importer.rhythmic_figures(measures)
        recorded = report.get('measures') or []
        previews, divisions = [], 1
        for i, measure in enumerate(measures):
            prior = recorded[i] if i < len(recorded) else {'source': measure.get('number', str(i + 1)), 'oido': None}
            preview, divisions = importer.measure_preview(measure, divisions, i, shifts, transposed, rhythm)
            if prior.get('notes') and len(prior['notes']) == len(preview['notes']):
                preview['notes'] = [
                    {**fresh, **older, **{key: fresh[key] for key in ('id', 'onset', 'duration', 'attack_exact', 'duration_exact')},
                     **({'written_pitch': None, 'sounding_midi': None}
                        if any(key in older and older[key] != fresh[key] for key in ('step', 'alter', 'octave')) else {})}
                    for older, fresh in zip(prior['notes'], preview['notes'])]
            previews.append({
                **prior, 'index': i, **preview,
                **({'page': pages[i]} if i in pages else {})})
        return {'measures': previews}
    source = next(p for p in directory.iterdir()
                  if p.stem == 'source' and p.suffix in ('.pdf', '.xml', '.musicxml', '.mxl', '.mid', '.midi'))
    if action == 'inspect-midi':
        return importer.score_midi.inspect_midi(source)
    if action in ('inspect', 'page', 'header-tempo'):
        if source.suffix != '.pdf':
            importer.read_score(source)
            return {'pages': 0}
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(source) as pdf:
            if action == 'inspect':
                return {'pages': len(pdf)}
            number = int(value)
            if not 1 <= number <= len(pdf):
                raise ValueError('Página fuera del documento.')
            with contextlib.closing(pdf[number - 1]) as page:
                if action == 'header-tempo':
                    left, bottom, right, top = page.get_bbox()
                    if page.get_rotation():
                        return {'status': 'unsupported'}
                    with contextlib.closing(page.get_textpage()) as text:
                        header = text.get_text_bounded(left, top - .35 * (top - bottom), right, top)
                        result = importer.header_tempo(header[:4000])
                    if result['status'] != 'missing':
                        return result
                    images = []
                    for scale, enlarge in ((200 / 72, True), (400 / 72, False)):
                        with contextlib.closing(page.render(scale=scale, grayscale=True)) as bitmap:
                            images.append((bitmap.to_pil().convert('L'), enlarge))
                    return scanned_header_tempo(images, directory) or result
                with contextlib.closing(page.render(scale=min(3, 2000 / max(page.get_size())))) as bitmap:
                    bitmap.to_pil().save(directory / f'page-{number}-review.png')
            return {}
    job = json.loads((Path(value) / 'job.json').read_text(encoding='utf-8'))
    workspace = Path(value)
    if job.get('cached_xml'):
        job['cached_xml'] = workspace.parent / job['cached_xml']
    if job.get('cached_second'):
        job['cached_second'] = workspace.parent / job['cached_second']
    if job.get('midi_file'):
        midi_name = job['midi_file']
        if not isinstance(midi_name, str) or Path(midi_name).name != midi_name or Path(midi_name).suffix.lower() not in ('.mid', '.midi'):
            raise ValueError('Nombre de archivo MIDI no válido.')
        job['midi_file'] = workspace / midi_name
    pickup = job.pop('pickup', None)
    options = argparse.Namespace(**job, audiveris=importer.find_audiveris(),
                                 pickup=Fraction(pickup) if pickup is not None else None,
                                 review_source=True, override_header=True)
    if job.get('compare_engine') and not job.get('explicit_reanalysis'):
        comparison = comparison_module()
        options.compare_recognize = lambda *arguments: comparison.recognize(importer, *arguments)
    importer.make_draft(source, options, workspace)
    return {}


def engrave_document(xml, note_ids, measure):
    try:
        import verovio
    except ModuleNotFoundError as exc:
        if exc.name != 'verovio':
            raise
        raise ValueError('Falta Verovio en el entorno local de importación.') from exc
    toolkit = verovio.toolkit()
    toolkit.setOptions({'breaks': 'auto', 'scale': 45, 'pageWidth': 1800, 'adjustPageHeight': True,
                        'svgBoundingBoxes': True})
    if not toolkit.loadData(xml):
        raise ValueError('Verovio no pudo interpretar este MusicXML.')
    prefix = importer.document.measure_id(measure) + ':'
    pages = {toolkit.getPageWithElement(xml_id) for key, xml_id in note_ids.items() if key.startswith(prefix)} - {0}
    located = len(pages) == 1
    page = pages.pop() if located else 1
    svg = toolkit.renderToSVG(page)
    if not svg:
        raise ValueError('No se pudo grabar la página del documento.')
    return {'svg': svg, 'page': page, 'located': located, 'warnings': bool(toolkit.getLog().strip()),
            'hitboxes': note_hitboxes(svg, {key: value for key, value in note_ids.items() if key.startswith(prefix)})
            if located else []}


def note_hitboxes(svg, note_ids):
    root = importer.ET.fromstring(svg)
    ns = '{http://www.w3.org/2000/svg}'
    canvas = root.find(f"{ns}svg[@class='definition-scale']")
    if canvas is None:
        return []
    margin = canvas.find(f"{ns}g[@class='page-margin']")
    if margin is None:
        return []
    offset = re.fullmatch(r'translate\((-?\d+),\s*(-?\d+)\)', margin.get('transform', ''))
    viewport = canvas.get('viewBox', '').split()
    if not offset or len(viewport) != 4:
        return []
    dx, dy = map(int, offset.groups())
    x0, y0, width, height = map(float, viewport)
    if width <= 0 or height <= 0:
        return []
    parents = {node: parent for parent in margin.iter() for node in parent}
    by_id = {node.get('id'): node for node in margin.iter() if node.get('id')}
    hits = []
    for key, identity in note_ids.items():
        node = by_id.get(identity)
        box = by_id.get('bbox-' + identity)
        if node is None or box is None or parents.get(box) is not node:
            continue
        rect = box.find(f'{ns}rect')
        if rect is None or box.get('transform') or rect.get('transform'):
            continue
        while node is not margin and not node.get('transform'):
            node = parents[node]
        if node is not margin:
            continue
        x, y, w, h = (float(rect.get(attr, 'nan')) for attr in ('x', 'y', 'width', 'height'))
        if not all(math.isfinite(n) for n in (x, y, w, h)) or w <= 0 or h <= 0:
            continue
        left, top = (x + dx - x0) / width, (y + dy - y0) / height
        w, h = w / width, h / height
        if 0 <= left < left + w <= 1 and 0 <= top < top + h <= 1:
            hits.append({'id': key, 'box': [left, top, w, h]})
    return hits


def legacy_pitches(directory, source_folder):
    from copisteria.vision.page.staves import find_staves
    import pypdfium2

    report = json.loads((directory / 'revision.json').read_text(encoding='utf-8'))
    spec = importlib.util.spec_from_file_location('score_verification', Path(__file__).with_name('score-verification.py'))
    verification = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verification)
    part_id = report.get('preview_part')
    parts = importer.select_parts(importer.read_score(directory / report['musicxml']), part_id).findall('part')
    if part_id:
        parts = [part for part in parts if part.get('id') == part_id]
    if len(parts) != 1:
        return {'findings': []}
    measures = parts[0].findall('measure')
    boxes = report['source_note_boxes'].get(parts[0].get('id'), [])
    if len(boxes) != len(measures):
        return {'findings': []}
    with pypdfium2.PdfDocument(source_folder / 'source.pdf') as pdf:
        recovered = verification.recover_staff_geometry(pdf, report['pages'], report['image_sha256'], boxes, find_staves)
    return {'findings': list(verification.geometric_pitches(measures, recovered).values())}


try:
    action, folder, *extra = sys.argv[1:]
    print(json.dumps(run(action, Path(folder), extra[0] if extra else None), ensure_ascii=True))
except Exception as exc:
    print(json.dumps({'error': str(exc)}, ensure_ascii=True))
    sys.exit(1)
