"""Offline experiment: verify linked MusicXML notes against outlined PDF noteheads.

Run with the benchmark environment (including PyMuPDF), without an OMR engine.
The SVG oracle supplies calibration, evaluation labels and idealized OMR boxes,
not the candidates or staff lines detected on the test PDF.
"""
import argparse
from collections import defaultdict
import json
from math import dist
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

import pymupdf
from PIL import Image

from import_score_test import ATTR, note
from omr_reference_probe import importer, render

STEPS = 'CDEFGAB'


def outline(path):
    rect = path['rect']
    if path['type'] not in ('f', 'fs') or not rect.width or not rect.height:
        return None
    items = path['items']
    if not 4 <= len(items) <= 24 or any(item[0] not in ('l', 'c') for item in items):
        return None
    return (round(rect.width / rect.height, 2),
            tuple((cmd, *((round((p.x - rect.x0) / rect.width, 2),
                           round((p.y - rect.y0) / rect.height, 2)) for p in points))
                  for cmd, *points in items))


def centre(rect):
    return ((rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2)


def extract(page, templates):
    paths = page.get_drawings()
    horizontal = [p['rect'] for p in paths if p['type'] == 's' and len(p['items']) == 1
                  and p['items'][0][0] == 'l' and p['rect'].height < .05]
    groups = defaultdict(set)
    for r in horizontal:
        if r.width >= 35:
            groups[round(r.x0, 1), round(r.x1, 1)].add(round(r.y0, 2))
    staves = []
    for (left, right), lines in groups.items():
        lines = sorted(lines)
        for i in range(len(lines) - 4):
            top, bottom = lines[i], lines[i + 4]
            space = (bottom - top) / 4
            if 2 <= space <= 20 and all(abs(lines[i + j] - top - j * space) < .08 for j in (1, 2, 3)):
                staves.append((left, right, top, bottom, space))
    candidates = []
    for p in paths:
        if outline(p) not in templates:
            continue
        r = p['rect']
        x, y = centre(r)
        if any(left <= x <= right and top - 3 * space <= y <= bottom + 3 * space
               and .6 <= r.height / space <= 1.3 for left, right, top, bottom, space in staves):
            candidates.append((x, y))
    return {
        'kind': ('outlines' if candidates else 'other-vector' if paths else 'raster' if page.get_images()
                 else 'text-glyphs' if page.get_text('text').strip() else 'unknown'),
        'heads': sorted(set(candidates)), 'staves': staves, 'lines': horizontal,
    }


def written_pitch(point, geometry, staff):
    x, y = point
    staves = sorted((s for s in geometry['staves'] if s[0] <= x <= s[1]), key=lambda s: s[2])
    nearby = [(a, b) for a, b in zip(staves[::2], staves[1::2])
              if a[2] - 3 * a[4] <= y <= b[3] + 3 * b[4]]
    if len(staves) % 2 or len(nearby) != 1 or staff not in (1, 2):
        return None
    _, _, _, bottom, space = nearby[0][staff - 1]
    offset = (bottom - y) * 2 / space
    slot = round(offset)
    if abs(offset - slot) > .16 or not -6 <= slot <= 14:
        return None
    ledger_slots = range(-2, slot - 1, -2) if slot < -1 else range(10, slot + 1, 2)
    for line in ledger_slots:
        if not any(r.x0 < x < r.x1 and .8 * space <= r.width <= 4 * space
                   and abs(r.y0 - (bottom - line * space / 2)) <= .12 * space for r in geometry['lines']):
            return None
    return (30 if staff == 1 else 18) + slot


def fixture(path, calibration=False):
    def beam(mark):
        return f'<beam number="1">{mark}</beam>'

    first = (note('F4', 4, 'quarter') + note('A4', 4, 'quarter') if calibration else
             note('C4', 4, 'quarter') + note('E4', 4, 'quarter').replace('<note>', '<note><chord/>') +
             note('A5', 4, 'quarter', other='<notations><articulations><staccato/></articulations></notations>'))
    bars = [
        ATTR + first + '<backup><duration>8</duration></backup>' + note('C3', 8, 'half', 2, 2),
        note('G3', 2, 'eighth', 2, other=beam('begin')) + note('C4', 2, 'eighth', 2, other=beam('end')) +
        note('E4', 2, 'eighth', 1, other=beam('begin')) + note('B4', 2, 'eighth', 1, other=beam('end')),
        note('F5', 4, 'quarter') + '<note><rest/><duration>4</duration><type>quarter</type><staff>1</staff></note>' +
        '<backup><duration>8</duration></backup>' + note('E2', 4, 'quarter', 2, 2) + note('D4', 4, 'quarter', 2, 2) +
        '<barline location="right"><repeat direction="backward"/></barline>',
    ]
    if calibration:
        bars = bars[:1]
    path.write_text('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name>'
                    '</score-part></part-list><part id="P1">' +
                    ''.join(f'<measure number="{i}">{bar}</measure>' for i, bar in enumerate(bars, 1)) +
                    '</part></score-partwise>', encoding='utf-8')


def engraving(folder, name, font, calibration=False):
    xml, pdf = folder / f'{name}.musicxml', folder / f'{name}.pdf'
    fixture(xml, calibration)
    heads = []
    if render(xml, pdf, {'font': font}, heads) != 1:
        raise ValueError('Fixture must fit one page')
    notes = [n for n in importer.read_score(xml).iter('note') if n.find('pitch') is not None]
    if len(notes) != len(heads):
        raise ValueError('Engraving oracle does not have one box per written note')
    return pdf, [(point, int(n.findtext('staff')), int(n.findtext('pitch/octave')) * 7 +
                  STEPS.index(n.findtext('pitch/step'))) for point, n in zip(heads, notes)]


def coordinates(page, oracle):
    return [((x * page.rect.width, y * page.rect.height), staff, pitch) for (x, y), staff, pitch in oracle]


def unique_links(boxes, heads):
    links = {i: [j for j, point in enumerate(heads) if dist(point, box) <= 1] for i, box in boxes.items()}
    counts = defaultdict(int)
    for matches in links.values():
        for j in matches:
            counts[j] += 1
    return {i: matches[0] for i, matches in links.items() if len(matches) == 1 and counts[matches[0]] == 1}


def score(page, oracle, templates, degraded=False):
    started = perf_counter()
    geometry = extract(page, templates)
    heads = geometry['heads']
    truth = coordinates(page, oracle)
    # Include an omitted chord tone, an omitted cross-staff note, an octave shift and a one-step shift.
    errors = {1: 'omission', 4: 'omission', 7: 'octave', 2: 'step', 10: 'octave'}
    edits = [i for i in range(len(truth)) if errors.get(i) != 'omission']

    def bindings(indices):
        # Ambiguous associations abstain; real recognizer boxes may be missing or less accurate.
        boxes = {i: truth[i][0] for i in indices if not (degraded and i == 0)}
        if degraded:
            x, y = boxes[7]
            boxes[7] = (x + 2, y)
        return unique_links(boxes, heads)

    clean = bindings(range(len(truth)))
    linked = bindings(edits)
    # On incomplete alignment, an unmatched outline can be an already exported note.
    extras = (set(range(len(heads))) - set(linked.values())) if linked and len(linked) == len(edits) else set()
    true_omissions = {j for j in extras if any(errors.get(i) == 'omission' and dist(point, heads[j]) <= 1
                                             for i, (point, _, _) in enumerate(truth))}
    clean_pitches = {i: written_pitch(heads[j], geometry, truth[i][1]) for i, j in clean.items()}
    wrong_clean = sum(pitch is not None and pitch != truth[i][2] for i, pitch in clean_pitches.items())
    decisions = {i: written_pitch(heads[j], geometry, truth[i][1]) for i, j in linked.items()}
    result = {}
    for kind in ('omission', 'octave', 'step'):
        expected = sum(error == kind for error in errors.values())
        detected = (len(true_omissions) if kind == 'omission' else
                    sum(errors.get(i) == kind and pitch is not None and
                        pitch != truth[i][2] + (7 if kind == 'octave' else 1) for i, pitch in decisions.items()))
        result[kind] = {'detected': detected, 'expected': expected}
    return {
        'kind': geometry['kind'], 'heads': len(heads), 'linked_clean': len(clean), 'written_notes': len(truth),
        'pitch_abstentions_clean': len(truth) - sum(pitch is not None for pitch in clean_pitches.values()),
        'false_positive_clean': wrong_clean + (len(heads) - len(clean) if len(clean) == len(truth) else 0),
        'false_positive_corrupted': sum(i not in errors and pitch is not None and pitch != truth[i][2]
                                        for i, pitch in decisions.items()) + len(extras - true_omissions),
        'correct_pitch_proposals': sum(i in errors and decisions.get(i) == truth[i][2] for i in edits),
        'incorrect_pitch_proposals': sum(pitch is not None and pitch != truth[i][2] and
                                         pitch != truth[i][2] + {'octave': 7, 'step': 1}.get(errors.get(i), 0)
                                         for i, pitch in decisions.items()),
        'errors': result, 'verification_seconds': round(perf_counter() - started, 4),
    }


def calibrate(folder):
    calibration, oracle = engraving(folder, 'calibration', 'Bravura', calibration=True)
    with pymupdf.open(calibration) as doc:
        page = doc[0]
        paths = page.get_drawings()
        templates = set()
        for point, _, _ in coordinates(page, oracle):
            matches = [key for p in paths if dist(centre(p['rect']), point) <= 1 and (key := outline(p))]
            if len(matches) != 1:
                raise ValueError('Ambiguous calibration outline')
            templates.add(matches[0])
    return templates


def assess_linked_export(pdf, reference_heads, report, templates):
    """Assess the one-page C-major control using actual OMR boxes, without rerunning OMR."""
    with pymupdf.open(pdf) as doc:
        page = doc[0]
        geometry = extract(page, templates)
        width, height = page.rect.width, page.rect.height
    heads = geometry['heads']
    verified = unique_links({i: (x * width, y * height) for i, (x, y) in enumerate(reference_heads)}, heads)
    measures = report['measures']
    source_boxes = report['source_note_boxes'][report['preview_part']]
    export = {(i, n['index']): n for i, bar in enumerate(measures) for n in bar['notes']
              if n.get('step') and n['step'] in STEPS}
    boxes = {}
    for i, ordinal in export:
        box = source_boxes[i].get(str(ordinal)) if i < len(source_boxes) else None
        if not box or box['page'] != 1:
            continue
        left, top, w, h = box['box']
        dx, dy, dw, dh = box['highlight']
        boxes[i, ordinal] = ((left + (dx + dw / 2) * w) * width, (top + (dy + dh / 2) * h) * height)

    def inspect(remaining, altered=None):
        linked = unique_links({k: point for k, point in boxes.items() if k in remaining}, heads)
        findings = []
        abstentions = len(remaining) - len(linked)
        for key, j in linked.items():
            n = export[key]
            pitch = written_pitch(heads[j], geometry, int(n['staff']))
            exported = int(n['octave']) * 7 + STEPS.index(n['step']) + (7 if key == altered else 0)
            if pitch is None or float(n.get('alter') or 0):
                abstentions += 1
            elif pitch != exported:
                findings.append(key)
        extras = set(range(len(heads))) - set(linked.values()) if linked and len(linked) == len(remaining) else set()
        return {'linked': len(linked), 'pitch_abstentions': abstentions, 'pitch_alerts': findings,
                'omission_alerts': len(extras)}, linked, extras

    baseline, linked, _ = inspect(export)
    target = next((key for key, j in linked.items() if j in verified.values()
                   and written_pitch(heads[j], geometry, int(export[key]['staff'])) ==
                   int(export[key]['octave']) * 7 + STEPS.index(export[key]['step'])), None)
    injected = None
    if target is not None:
        pitch, _, _ = inspect(export, target)
        omission, _, extras = inspect(export.keys() - {target})
        injected = {'octave_detected': target in pitch['pitch_alerts'],
                    'omission_detected': linked[target] in extras,
                    'other_pitch_alerts': len(pitch['pitch_alerts']) - (target in pitch['pitch_alerts']),
                    'other_omission_alerts': omission['omission_alerts'] - (linked[target] in extras)}
    return {'written_heads': len(reference_heads), 'verified_vector_heads': len(verified), 'exported_notes': len(export),
            'notes_with_boxes': len(boxes), 'baseline': baseline, 'injected': injected}


def run(folder):
    templates = calibrate(folder)
    results = {}
    for font in ('Bravura', 'Leipzig'):
        pdf, oracle = engraving(folder, font, font)
        with pymupdf.open(pdf) as doc:
            results[font] = score(doc[0], oracle, templates)
            if font == 'Bravura':
                results['Bravura-degraded-boxes'] = score(doc[0], oracle, templates, degraded=True)
                glyphs = folder / 'glyphs.pdf'
                with pymupdf.open() as text:
                    text.new_page(width=doc[0].rect.width, height=doc[0].rect.height).insert_text(
                        (50, 60), 'glyph-only control: o o o')
                    text.save(glyphs)
                with pymupdf.open(glyphs) as text:
                    results['glyph-control'] = score(text[0], oracle, templates)
                pixmap = doc[0].get_pixmap()
                scan = folder / 'scan.pdf'
                Image.frombytes('RGB', (pixmap.width, pixmap.height), pixmap.samples).save(scan)
                with pymupdf.open(scan) as raster:
                    results['scan'] = score(raster[0], oracle, templates)
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, help='Optional new directory for generated public fixtures')
    args = parser.parse_args()
    if args.output:
        args.output.mkdir()
        report = run(args.output)
    else:
        with TemporaryDirectory() as directory:
            report = run(Path(directory))
    print(json.dumps(report, indent=2))
