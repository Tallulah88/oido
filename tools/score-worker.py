"""Private subprocess protocol for the Oído import panel."""
import argparse
import contextlib
import importlib.util
import json
from pathlib import Path
from fractions import Fraction
import sys

spec = importlib.util.spec_from_file_location('import_score', Path(__file__).with_name('import-score.py'))
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)


def comparison_module():
    spec = importlib.util.spec_from_file_location('score_compare', Path(__file__).with_name('score-compare.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(action, directory, value):
    if action == 'engines':
        return comparison_module().capabilities(importer)
    if action == 'legacy-pitches':
        return legacy_pitches(directory, Path(value))
    if action == 'legacy-preview':
        report = json.loads((directory.parent / 'revision.json').read_text(encoding='utf-8'))
        parts = importer.read_score(directory).findall('part')
        if value:
            parts = [part for part in parts if part.get('id') == value]
        if len(parts) != 1:
            return {'measures': []}
        measures = parts[0].findall('measure')
        pages = importer.measure_pages(measures, report.get('pages'), report.get('page_measure_counts'))
        try:
            shifts = importer.document.octave_spans(measures)
        except (ValueError, TypeError, ZeroDivisionError):
            shifts = None
        transposed = any(m.find('attributes/transpose') is not None for m in measures)
        recorded = report['measures']
        previews, divisions = [], 1
        for i, measure in enumerate(measures):
            prior = recorded[i] if i < len(recorded) else {'source': measure.get('number', str(i + 1)), 'oido': None}
            preview = importer.measure_preview(measure, divisions, i, shifts, transposed)
            if prior.get('notes') and len(prior['notes']) == len(preview['notes']):
                preview['notes'] = [
                    {**fresh, **older, **{key: fresh[key] for key in ('id', 'onset', 'duration', 'attack_exact', 'duration_exact')},
                     **({'written_pitch': None, 'sounding_midi': None}
                        if any(key in older and older[key] != fresh[key] for key in ('step', 'alter', 'octave')) else {})}
                    for older, fresh in zip(prior['notes'], preview['notes'])]
            previews.append({
                **prior, 'index': i, **preview,
                **({'page': pages[i]} if i in pages else {})})
            for text in (item.text for item in measure.findall('attributes/divisions')):
                if text and text.isdecimal() and int(text) > 0:
                    divisions = int(text)
        return {'measures': previews}
    source = next(p for p in directory.iterdir()
                  if p.stem == 'source' and p.suffix in ('.pdf', '.xml', '.musicxml', '.mxl'))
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
                        return importer.header_tempo(header[:4000])
                with contextlib.closing(page.render(scale=min(3, 2000 / max(page.get_size())))) as bitmap:
                    bitmap.to_pil().save(directory / f'page-{number}-review.png')
            return {}
    job = json.loads((Path(value) / 'job.json').read_text(encoding='utf-8'))
    workspace = Path(value)
    if job.get('cached_xml'):
        job['cached_xml'] = workspace.parent / job['cached_xml']
    pickup = job.pop('pickup', None)
    options = argparse.Namespace(**job, audiveris=importer.find_audiveris(),
                                 pickup=Fraction(pickup) if pickup is not None else None,
                                 review_source=True, override_header=True)
    if job.get('compare_engine') and not job.get('explicit_reanalysis'):
        comparison = comparison_module()
        options.compare_recognize = lambda *arguments: comparison.recognize(importer, *arguments)
    importer.make_draft(source, options, workspace)
    return {}


def legacy_pitches(directory, source_folder):
    from copisteria.vision.page.staves import find_staves
    import pypdfium2

    report = json.loads((directory / 'revision.json').read_text(encoding='utf-8'))
    spec = importlib.util.spec_from_file_location('score_verification', Path(__file__).with_name('score-verification.py'))
    verification = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verification)
    parts = importer.read_score(directory / report['musicxml']).findall('part')
    if part_id := report.get('preview_part'):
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
