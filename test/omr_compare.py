"""Benchmark Oído's three offline comparison adapters on a matched PDF/MusicXML pair."""
import argparse
from collections import defaultdict
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

from omr_reference_probe import align_bars, compare, importer, render
from import_score_test import ATTR, note

spec = importlib.util.spec_from_file_location('score_compare', Path(importer.__file__).with_name('score-compare.py'))
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


def assess_pitch_verifier(reference, recognized, report):
    """Score only unique, rhythmically matched positions; do not guess chord correspondence."""
    def slots(root):
        parts = root.findall('part')
        if len(parts) != 1:
            return []
        divisions, bars = 1, []
        for measure in parts[0].findall('measure'):
            grouped = defaultdict(list)
            for note in importer.measure_preview(measure, divisions)['notes']:
                if note['step'] and not note['grace'] and note['duration'] > 0:
                    key = (round(note['onset'], 8), round(note['duration'], 8), note['staff'])
                    grouped[key].append(note)
            for element in measure.findall('attributes/divisions'):
                if element.text and element.text.isdecimal() and int(element.text) > 0:
                    divisions = int(element.text)
            bars.append(grouped)
        return bars

    def pitch(note):
        return (note['step'], int(note['octave']), float(note['alter'] or 0))

    written, output = slots(reference), slots(recognized)
    _, original_bars = importer.musical_structure(reference)
    _, detected_bars = importer.musical_structure(recognized)
    alignment = align_bars(original_bars, detected_bars) if written and output else []
    findings = {(f['index'], f['event']): f for f in report.get('pitch_suspicions', [])}
    boxes = report.get('source_note_boxes', {}).get(report.get('preview_part'), [])
    counts = dict(paired=0, with_geometry=0, errors=0, detected_errors=0, false_positives=0,
                  in_range_errors=0, detected_in_range_errors=0, correct_proposals=0,
                  incorrect_proposals=0, unscored_findings=len(findings))
    semitones = dict(zip('CDEFGAB', (0, 2, 4, 5, 7, 9, 11)))
    for i, j in alignment:
        for key, expected in written[i].items():
            actual = output[j].get(key, [])
            if len(expected) != 1 or len(actual) != 1:
                continue
            expected, actual = expected[0], actual[0]
            event = actual['index']
            counts['paired'] += 1
            counts['with_geometry'] += bool(j < len(boxes) and boxes[j].get(str(event), {}).get('geometry'))
            wrong = pitch(expected) != pitch(actual)
            counts['errors'] += wrong
            step, octave, accidental = pitch(actual)
            silent = wrong and 21 <= (octave + 1) * 12 + semitones[step] + accidental <= 108
            counts['in_range_errors'] += silent
            finding = findings.get((j, event))
            if not finding:
                continue
            counts['unscored_findings'] -= 1
            counts['detected_errors' if wrong else 'false_positives'] += 1
            counts['detected_in_range_errors'] += silent
            proposal = finding.get('proposal')
            if proposal:
                counts['correct_proposals' if wrong and pitch(proposal) == pitch(expected) else 'incorrect_proposals'] += 1
    return counts


def cross_staff_reference(path):
    pattern = [('G3', 2), ('C4', 2), ('E4', 1), ('G4', 1), ('A5', 1), ('G4', 1), ('D4', 2), ('B2', 2)]
    figures = ''.join(note(pitch, 2, 'eighth', staff=staff,
                           other=f'<beam number="1">{("begin", "continue", "continue", "end")[i % 4]}</beam>')
                      for i, (pitch, staff) in enumerate(pattern))
    bars = ''.join(f'<measure number="{i}">{ATTR.replace("<beats>2", "<beats>4") if i == 1 else ""}{figures}</measure>'
                   for i in range(1, 9))
    path.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                    f'</score-part></part-list><part id="P1">{bars}</part></score-partwise>', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pdf', type=Path, nargs='?')
    parser.add_argument('reference', type=Path, nargs='?')
    parser.add_argument('output', type=Path, nargs='?')
    parser.add_argument('--cross-staff', type=Path, metavar='OUTPUT', help='Engrave and measure the synthetic cross-staff control')
    parser.add_argument('--engine', choices=adapter.ENGINES, help='Run a single engine instead of the matched comparison')
    args = parser.parse_args()
    if args.cross_staff:
        if any((args.pdf, args.reference, args.output)):
            parser.error('Use either PDF REFERENCE OUTPUT or --cross-staff OUTPUT.')
        args.output = args.cross_staff
        args.reference, args.pdf = args.output / 'cross.musicxml', args.output / 'cross.pdf'
    elif not all((args.pdf, args.reference, args.output)):
        parser.error('Supply PDF REFERENCE OUTPUT or --cross-staff OUTPUT.')
    engines = (args.engine,) if args.engine else adapter.ENGINES
    capabilities = adapter.capabilities(importer)
    missing = [name for name in engines if not capabilities[name]]
    if missing:
        parser.error(f"Missing offline engines: {', '.join(missing)}")
    args.output.mkdir()
    if args.cross_staff:
        cross_staff_reference(args.reference)
        render(args.reference, args.pdf)
    reference = importer.read_score(args.reference)
    results = {}
    for engine in engines:
        folder = args.output / engine
        folder.mkdir()
        options = SimpleNamespace(compare_engine=engine, pages=None, title=None, part=None, level=2,
                                  meter=None, key=None, pickup=None, tempo=None, review_source=True,
                                  override_header=True, compare_recognize=lambda *a: adapter.recognize(importer, *a))
        try:
            importer.make_draft(args.pdf.resolve(), options, folder.resolve())
        except (importer.ImportError, ValueError):
            pass  # The failed conversion and reason are recorded by make_draft.
        report = json.loads((folder / 'revision.json').read_text(encoding='utf-8'))
        result = {key: report.get(key) for key in ('image_sha256', 'recognition_seconds', 'pages',
                  'draft_valid', 'error', 'homr_header_candidates')}
        if report.get('musicxml'):
            recognized = importer.read_score(folder / report['musicxml'])
            result['musicxml'] = compare(reference, recognized)
            if engine == 'copisteria':
                result['pitch_verifier'] = assess_pitch_verifier(reference, recognized, report)
        results[engine] = result
    hashes = [tuple(result['image_sha256'] or ()) for result in results.values()]
    if not hashes[0] or len(set(hashes)) != 1:
        raise ValueError('The three engines did not receive identical images.')
    (args.output / 'results.json').write_text(json.dumps(results, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
