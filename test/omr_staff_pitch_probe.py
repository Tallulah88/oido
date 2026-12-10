"""Offline staff/ledger geometry probe. OMR runs only on the opt-in synthetic control."""
import argparse
from collections import Counter
from importlib.util import module_from_spec, spec_from_file_location
from itertools import combinations
import json
from math import dist
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

import cv2
import numpy as np
from PIL import Image

from omr_raster_probe import adapter, degraded_image, detector, importer, page_image
from omr_vector_probe import STEPS, engraving
from omr_reference_probe import render


def raster_ink(image):
    gray = np.asarray(image.convert('L'))
    return cv2.adaptiveThreshold(gray, 1, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                 cv2.THRESH_BINARY_INV, 31, 4)


def staves(ink):
    width = ink.shape[1]
    opened = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((1, max(1, round(width * .045))), np.uint8))
    weights = opened.sum(axis=1)
    active = np.flatnonzero(weights > width * .15)
    rows = [float(np.average(group, weights=weights[group]))
            for group in np.split(active, np.flatnonzero(np.diff(active) > 1) + 1) if len(group)]
    options = []
    for i, top in enumerate(rows):
        for j in range(i + 4, min(len(rows), i + 10)):
            bottom = rows[j]
            space = (bottom - top) / 4
            if not 7 <= space <= 28:
                continue
            for middle in combinations(rows[i + 1:j], 3):
                residual = max(abs(y - top - space * k) for k, y in enumerate(middle, 1))
                if residual <= 1.35:
                    options.append((residual, top, bottom))
    groups = []
    for _, top, bottom in sorted(options):
        if not any(top <= stop and bottom >= start for start, stop in groups):
            groups.append((top, bottom))
    return sorted(groups)


def has_ledger(ink, x, y, space):
    """Require horizontal wings outside the head; do not count its own dark pixels."""
    left, inner_left = round(x - 1.12 * space), round(x - .63 * space)
    inner_right, right = round(x + .63 * space), round(x + 1.12 * space)
    middle, margin = round(y), max(1, round(.11 * space))
    if not (0 <= left < inner_left < inner_right < right <= ink.shape[1]) or not (
            0 <= middle - margin and middle + margin < ink.shape[0]):
        return False
    return any(ink[row, left:inner_left].mean() >= .45 and ink[row, inner_right:right].mean() >= .45
               for row in range(middle - margin, middle + margin + 1))


def candidates(ink, pair, point):
    """Two staff hypotheses, never using the export pitch or staff to select one."""
    x, y = point
    options = []
    for staff, (top, bottom) in enumerate(pair, 1):
        space = (bottom - top) / 4
        offset = (bottom - y) * 2 / space
        slot = round(offset)
        if not -6 <= slot <= 14 or abs(offset - slot) > .23:
            continue
        ledger_slots = range(-2, slot - 1, -2) if slot < -1 else range(10, slot + 1, 2)
        if all(has_ledger(ink, x, bottom - line * space / 2, space) for line in ledger_slots):
            options.append((staff, (30 if staff == 1 else 18) + slot))
    return options


def synthetic(folder):
    results = {}
    for font in ('Bravura', 'Leipzig'):
        pdf, oracle = engraving(folder, font, font)
        image = page_image(pdf, 200)
        for name, raster in (('clean', image), ('degraded', degraded_image(image))):
            started = perf_counter()
            binary = raster_ink(raster)
            pair = staves(binary)
            result = Counter(samples=len(oracle), exact=0, wrong=0, ambiguous=0, no_support=0)
            for (x, y), staff, pitch in oracle:
                options = candidates(binary, pair, (x * raster.width, y * raster.height)) if len(pair) == 2 else []
                if len(options) != 1:
                    result['ambiguous' if options else 'no_support'] += 1
                else:
                    result['exact' if options[0] == (staff, pitch) else 'wrong'] += 1
            results[f'{font}-{name}'] = dict(result, staff_groups=len(pair),
                                            seconds=round(perf_counter() - started, 4))
    return results


def reference_rasters(folder, scratch):
    reference = folder / 'public.musicxml'
    if not reference.is_file():
        reference = folder / 'reference.musicxml'
    root = importer.read_score(reference)
    part, = root.findall('part')
    expected_clefs = {'1': ('G', '2', '0'), '2': ('F', '4', '0')}
    measures = part.findall('measure')
    octave_spans = importer.document.octave_spans(measures)
    oracle, clefs = {}, {}
    for i, measure in enumerate(measures):
        j = 0
        for node in measure:
            for clef in node.findall('clef') if node.tag == 'attributes' else ():
                clefs[clef.get('number', '1')] = (clef.findtext('sign'), clef.findtext('line'),
                                                 clef.findtext('clef-octave-change', '0'))
            if node.tag != 'note':
                continue
            if node.find('pitch') is not None:
                identifier = importer.document.event_id(i, j)
                node.set('id', f'oido-{identifier.replace(":", "-")}')
                position, alter = written_pitch(node)
                oracle[node.get('id')] = (int(node.findtext('staff', '1')), position, alter,
                                          clefs == expected_clefs and (i, j) not in octave_spans)
            j += 1
    labelled = scratch / 'reference.musicxml'
    importer.ET.ElementTree(root).write(labelled, encoding='utf-8')
    pdf = labelled.with_suffix('.pdf')
    heads = []
    if render(labelled, pdf, {'font': 'Bravura'}, first_page_identified_heads=heads) != 1 or any(
            key not in oracle for key, _, _ in heads):
        raise ValueError('Cannot identify the reference noteheads on one rendered page')
    image = page_image(pdf, 200)
    truth = [((x * image.width, y * image.height), *oracle[key]) for key, x, y in heads]
    return {'render-200': image, 'degraded-200': degraded_image(image), 'public-plain-native': image}, truth


def written_pitch(note):
    step, octave, alter = importer.document.pitch_coordinates(note)
    return octave * 7 + STEPS.index(step), alter


def cached_accidentals(path, groups, heads, truth):
    """Check symbol-to-head assignment, not inherited accidentals or key signatures."""
    detection_files = list(path.parent.glob(f'{path.stem}.dets_*.json'))
    if len(detection_files) != 1:
        return {'abstention': 'Expected one raw detection cache for the page'}
    alterations = {'accid_flat': -1, 'accid_natural': 0, 'accid_sharp': 1}
    detections = [d for d in json.loads(detection_files[0].read_bytes()) if d['cls'].startswith('accid_')]
    signs_for_head = [[] for _ in heads]
    head_counts = Counter()
    for i, ((x, y), system, *_rest) in enumerate(heads):
        if not 1 <= system <= len(groups) // 2:
            continue
        pair = groups[2 * system - 2:2 * system]
        space = sum(bottom - top for top, bottom in pair) / 8
        for j, detection in enumerate(detections):
            _, top, right, bottom = detection['xyxy']
            if .35 * space <= x - right <= 2 * space and abs(y - (top + bottom) / 2) <= .55 * space:
                signs_for_head[i].append(j)
                head_counts[j] += 1
    matches = [[i for i, (point, *_) in enumerate(truth) if dist(point, centre) <= 6] for centre, *_ in heads]
    occurrences = Counter(i for choices in matches for i in choices)
    result = Counter(raw_signs=len(detections), labelled=0, alteration_only_errors=0,
                     exact_alerts=0, wrong_alerts=0, false_alerts=0, unlabelled_alerts=0,
                     error_no_nearby_sign=0, error_ambiguous_sign=0, error_unsupported_sign=0,
                     error_sign_agrees_with_export=0)
    for choices, signs, (_, _, (pitch, alter), _) in zip(matches, signs_for_head, heads, strict=True):
        candidate = None
        reason = 'no_nearby_sign' if not signs else 'ambiguous_sign'
        if len(signs) == 1 and head_counts[signs[0]] == 1:
            detection = detections[signs[0]]
            reason = 'unsupported_sign'
            if detection['conf'] >= .9:
                candidate = alterations.get(detection['cls'])
        alert = candidate is not None and candidate != alter
        if len(choices) != 1 or occurrences[choices[0]] != 1 or not truth[choices[0]][4]:
            result['unlabelled_alerts'] += alert
            continue
        _, _, expected_pitch, expected_alter, _ = truth[choices[0]]
        result['labelled'] += 1
        chromatic_error = pitch == expected_pitch and alter != expected_alter
        result['alteration_only_errors'] += chromatic_error
        exact = alert and chromatic_error and candidate == expected_alter
        if chromatic_error and not alert:
            result[f'error_{reason if candidate is None else "sign_agrees_with_export"}'] += 1
        if alert:
            result['exact_alerts' if exact else 'false_alerts' if alter == expected_alter else 'wrong_alerts'] += 1
    return dict(result)


def natural_pitch(ink, groups, heads, truth, baseline):
    result = Counter(linked=len(heads), labelled=0, unsupported_clef_or_octava=0,
                     natural_errors=0, exact_diatonic_proposals=0, false_alerts=0,
                     wrong_proposals_on_errors=0, errors_with_no_action=0, no_support=0, ambiguous=0,
                     baseline_detected_errors=0, baseline_false_alerts=0, baseline_proposals=0,
                     alteration_only_errors=0, alteration_only_with_geometry_alert=0,
                     alteration_only_with_baseline_alert=0, exact_if_exported_alter_retained=0,
                     proposed_with_wrong_retained_alter=0)
    by_position = {key: Counter(dict.fromkeys(result, 0)) for key in ('between', 'outside', 'unknown_system')}
    matches = [[i for i, (point, *_) in enumerate(truth) if dist(point, centre) <= 6] for centre, *_ in heads]
    occurrences = Counter(i for choices in matches for i in choices)
    for choices, (centre, exported_system, (exported_pitch, exported_alter), source_id) in zip(matches, heads, strict=True):
        system = exported_system - 1
        nearby = [pair for pair in zip(groups[::2], groups[1::2])
                  if pair[0][0] - (pair[0][1] - pair[0][0]) * .75 <= centre[1]
                  <= pair[1][1] + (pair[1][1] - pair[1][0]) * .75]
        pair = nearby[0] if len(nearby) == 1 and groups[2 * system:2 * system + 2] == list(nearby[0]) else None
        position = by_position['unknown_system' if pair is None else
                               'between' if pair[0][1] < centre[1] < pair[1][0] else 'outside']

        def count(key, amount=1):
            result[key] += amount
            position[key] += amount

        position['linked'] += 1
        if len(choices) != 1 or occurrences[choices[0]] != 1:
            continue
        expected_staff, expected_pitch, expected_alter, supported = truth[choices[0]][1:]
        count('labelled')
        if not supported:
            count('unsupported_clef_or_octava')
            continue
        error = expected_pitch != exported_pitch
        alteration_only = not error and expected_alter != exported_alter
        count('natural_errors', error)
        count('alteration_only_errors', alteration_only)
        if finding := baseline.get(source_id):
            count('baseline_detected_errors' if error else 'baseline_false_alerts')
            count('baseline_proposals', 'proposal' in finding)
            count('alteration_only_with_baseline_alert', alteration_only)
        options = candidates(ink, pair, centre) if pair is not None else []
        if len(options) != 1:
            count('ambiguous' if options else 'no_support')
            count('errors_with_no_action', error)
        elif options[0][1] == exported_pitch:
            count('errors_with_no_action', error)
        elif not error:
            count('false_alerts')
            count('alteration_only_with_geometry_alert', alteration_only)
        else:
            if options[0] == (expected_staff, expected_pitch):
                count('exact_diatonic_proposals')
                count('exact_if_exported_alter_retained' if exported_alter == expected_alter
                      else 'proposed_with_wrong_retained_alter')
            else:
                count('wrong_proposals_on_errors')
    return {**result, 'by_position': by_position}


def cached(folder, reference=None, check_accidentals=False):
    spec = spec_from_file_location('score_verification', Path(importer.__file__).with_name('score-verification.py'))
    verification = module_from_spec(spec)
    spec.loader.exec_module(verification)
    results = {}
    for path in sorted(folder.glob('*/page-001.png')):
        if reference and path.parent.name not in reference[0]:
            continue
        xml = path.with_suffix('.musicxml')
        root = importer.read_score(xml)
        part, = root.findall('part')
        measures = part.findall('measure')
        regions = adapter.copisteria_note_boxes(root, xml, path, 1)[part.get('id')]
        with Image.open(path) as image:
            _, baseline_groups = detector(image, [])
            ink = raster_ink(image)
            size = image.size
            reference_image = reference[0].get(path.parent.name) if reference else None
            comparable = (reference_image is not None and size == reference_image.size and
                          image.convert('RGB').tobytes() == reference_image.convert('RGB').tobytes())
        groups = staves(ink)
        # The cached run supplies a system index and linked head only. No clef/staff
        # labels are available independently here: report geometry coverage, not pitch accuracy.
        expected = max((hit['system'] for row in regions for hit in row.values()), default=0) * 2
        control = {tuple(edge) for row in regions for hit in row.values()
                   for edge in hit.get('geometry', {}).get('staves', [])}
        consistent = sum(any(abs(a - top) <= 2 and abs(b - bottom) <= 2 for a, b in groups)
                         for top, bottom in control)
        results[path.parent.name] = dict(expected_staff_count_from_export=expected,
                                         baseline_groups=len(baseline_groups), adaptive_groups=len(groups),
                                         agrees_with_cached_edges=[consistent, len(control)])
        if reference:
            if not comparable:
                results[path.parent.name]['natural'] = {'abstention': 'Rendered reference pixels differ'}
                continue
            heads = []
            for index, (measure, row) in enumerate(zip(measures, regions, strict=True)):
                for i, note in enumerate(measure.findall('note')):
                    if note.find('pitch') is None or not (hit := row.get(str(i))):
                        continue
                    left, top, w, h = hit['box']
                    dx, dy, dw, dh = hit['highlight']
                    heads.append((((left + (dx + dw / 2) * w) * size[0], (top + (dy + dh / 2) * h) * size[1]),
                                  hit['system'], written_pitch(note), (index, i)))
            baseline = verification.geometric_pitches(measures, regions)
            results[path.parent.name]['natural'] = natural_pitch(ink, groups, heads, reference[1], baseline)
            if check_accidentals:
                results[path.parent.name]['raw_accidentals'] = cached_accidentals(path, groups, heads, reference[1])
    if not results:
        raise ValueError('No cached 200-DPI reading found')
    return results


def cross_staff_control(scratch):
    from import_score_test import ATTR

    folder = scratch / 'cross-staff'
    folder.mkdir()
    bars = []
    patterns = ('B3 D4 C4 E4', 'A3 C4 D4 F4', 'E4 G3 C4 B3')
    for k in range(12):
        staves = (1, 2, 2, 1) if k % 2 else (2, 1, 1, 2)
        beams = ('begin', 'continue', 'continue', 'end')
        notes = []
        for pitch, staff, beam in zip(patterns[k % 3].split(), staves, beams, strict=True):
            stem = 'up' if staff == 2 else 'down'
            notes.append(f'<note><pitch><step>{pitch[0]}</step><octave>{pitch[1]}</octave></pitch>'
                         f'<duration>2</duration><voice>1</voice><type>eighth</type><stem>{stem}</stem>'
                         f'<staff>{staff}</staff><beam number="1">{beam}</beam></note>')
        bars.append(f'<measure number="{k + 1}">' + (ATTR if k == 0 else '') + ''.join(notes) + '</measure>')
    source = folder / 'public.musicxml'
    source.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                      '</score-part></part-list><part id="P1">' + ''.join(bars) + '</part></score-partwise>',
                      encoding='utf-8')
    return recognize_control(folder, scratch, ('render-200', 'degraded-200'))


def recognize_control(folder, scratch, variants):
    from omr_raster_probe import omr

    images, truth = reference_rasters(folder, scratch)
    source = folder / 'public.musicxml'
    reference = importer.read_score(source)
    timings = {}
    for name in variants:
        result, _ = omr(images[name], folder / name, reference)
        timings[name] = result['recognition_s']
    result = cached(folder, (images, truth))
    for name, seconds in timings.items():
        result[name]['recognition_s'] = seconds
    return result


def cross_staff_holdout(scratch):
    from import_score_test import ATTR, note

    # Separate layouts, plus simultaneous material in a second voice.
    pages = (
        (('G3 C#4 E4 D4', (2, 2, 1, 1)), ('F4 D4 B3 A3', (1, 1, 2, 2))),
        (('E3 B3 D4 F#4', (2, 1, 2, 1)), ('G4 E4 C4 A3', (1, 2, 1, 2))),
        (('Eb4 C4 G3 D4', (1, 1, 2, 1)), ('Bb3 F3 C4 E4', (2, 2, 1, 1))),
    )
    results = {}
    for page, pairs in enumerate(pages):
        folder = scratch / f'holdout-{page + 1}'
        folder.mkdir()
        bars = []
        for k in range(8):
            pitches, staves = pairs[k % 2]
            upper = []
            for name, staff, beam in zip(pitches.split(), staves, ('begin', 'continue', 'continue', 'end'), strict=True):
                alteration = {'#': ('1', 'sharp'), 'b': ('-1', 'flat')}.get(name[1:-1])
                figure = note(name[0] + name[-1], 2, 'eighth', staff=staff,
                              other=f'<beam number="1">{beam}</beam>')
                if alteration:
                    alter, accidental = alteration
                    figure = figure.replace('<octave>', f'<alter>{alter}</alter><octave>').replace(
                        '<staff>', f'<accidental>{accidental}</accidental><staff>')
                upper.append(figure)
            if k % 3 == 0:
                upper.insert(1, note('A4', 2, 'eighth', staff=staves[0]).replace('<note>', '<note><chord/>'))
            lower = note(('C3', 'E3', 'D3')[page], 8, 'half', staff=2, voice=2)
            bars.append(f'<measure number="{k + 1}">' + (ATTR if k == 0 else '') +
                        ''.join(upper) + '<backup><duration>8</duration></backup>' + lower + '</measure>')
        (folder / 'public.musicxml').write_text(
            '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
            '</score-part></part-list><part id="P1">' + ''.join(bars) + '</part></score-partwise>', encoding='utf-8')
        results[folder.name] = recognize_control(folder, scratch, ('degraded-200' if page == 1 else 'render-200',))
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cached', type=Path, nargs='+', help='Existing authorized exports with */page-001.png and MusicXML')
    parser.add_argument('--label-reference', action='store_true', help='Re-render the authorized reference and label only pixel-identical pages')
    parser.add_argument('--raw-accidentals', action='store_true', help='Cotejo experimental de detecciones guardadas y alturas exportadas')
    parser.add_argument('--cross-staff-control', action='store_true',
                        help='Run local Copisteria on two 200-DPI versions of one synthetic cross-staff page')
    parser.add_argument('--cross-staff-holdout', action='store_true',
                        help='Run local Copisteria on three new synthetic 200-DPI pages without tuning the verifier')
    args = parser.parse_args()
    if args.raw_accidentals and not (args.cached and args.label_reference):
        parser.error('--raw-accidentals requires --cached and --label-reference')
    with TemporaryDirectory(prefix='oido-staff-probe-') as tmp:
        scratch = Path(tmp)
        results = {'synthetic_ideal_notehead_centres_known_clefs': synthetic(scratch)}
        if args.cached:
            results['cached'] = {path.name: cached(path, reference_rasters(path, scratch) if args.label_reference else None,
                                                  check_accidentals=args.raw_accidentals)
                                 for path in args.cached}
        if args.cross_staff_control:
            results['cross_staff_control'] = cross_staff_control(scratch)
        if args.cross_staff_holdout:
            results['cross_staff_holdout'] = cross_staff_holdout(scratch)
    print(json.dumps(results, indent=2))
