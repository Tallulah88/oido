"""Double-reading cross-check and the reversible adoption of the second reading."""
import importlib.util
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / 'tools' / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


crosscheck = load('score_crosscheck', 'score-crosscheck.py')
document = load('score_document', 'score-document.py')


def pitch(text):
    return f'<pitch><step>{text[0]}</step><octave>{text[1]}</octave></pitch>'


def event(spec, duration, staff=1, hidden=False):
    body = '<rest/>' if spec is None else pitch(spec)
    hide = ' print-object="no"' if hidden else ''
    return f'<note{hide}>{body}<duration>{duration}</duration><voice>{staff}</voice><staff>{staff}</staff></note>'


def score(*bars, staves=2):
    measures = ''.join(
        f'<measure number="{i + 1}">'
        + ('<attributes><divisions>1</divisions><staves>%d</staves></attributes>' % staves if i == 0 else '') + bar
        + '</measure>' for i, bar in enumerate(bars))
    return ET.fromstring(f'<score-partwise><part id="P1">{measures}</part></score-partwise>')


TWO_STAVES = event('C5', 2) + event('D5', 2) + '<backup><duration>4</duration></backup>' + event('C3', 4, 2)


class CrosscheckTests(unittest.TestCase):
    def test_short_visible_rests_are_compared_exactly(self):
        bar = event('C5', 24) + event(None, 1) + event(None, 2) + event(None, 4) + event(None, 1) + event('D5', 32)
        first = score(bar, staves=1)
        first.find('part/measure/attributes/divisions').text = '16'
        second = ET.fromstring(ET.tostring(first))
        self.assertEqual(crosscheck.crosscheck(first, second)['summary']['agree'], 1)
        # Swapping 64th and 32nd rests keeps the bar length, but must not be reported as agreement.
        rests = second.findall('part/measure/note')[1:3]
        rests[0].find('duration').text, rests[1].find('duration').text = '2', '1'
        self.assertEqual(crosscheck.crosscheck(first, second)['summary']['flagged'], 1)

    def test_agreement_is_only_provisional_and_hidden_rests_are_ignored(self):
        first = score(TWO_STAVES)
        second = score(event('C5', 2) + event('D5', 2) + event(None, 4, 1, hidden=True)
                       + '<backup><duration>8</duration></backup>' + event('C3', 4, 2))
        report = crosscheck.crosscheck(first, second)
        self.assertEqual(report['summary'], {'units': 2, 'agree': 2, 'flagged': 0, 'kinds': {}})

    def test_pitch_rhythm_and_unpaired_bars_are_located_by_staff(self):
        first = score(TWO_STAVES, TWO_STAVES, event('G4', 4))
        wrong_pitch = event('C5', 2) + event('E5', 2) + '<backup><duration>4</duration></backup>' + event('C3', 4, 2)
        wrong_rhythm = event('C5', 2) + event('D5', 1) + event(None, 1) + '<backup><duration>4</duration></backup>' + event('C3', 4, 2)
        report = crosscheck.crosscheck(first, score(wrong_pitch, wrong_rhythm))
        flagged = {(u['bar'], u['staff']): u for u in report['units'] if u['status'] != 'agree'}
        self.assertEqual(flagged[0, 1]['kind'], 'pitch')
        self.assertEqual(flagged[1, 1]['kind'], 'timing')
        self.assertNotIn((0, 2), flagged)
        self.assertEqual(flagged[2, 1]['kind'], 'unpaired-bar')
        self.assertEqual(flagged[0, 1]['differences'], [[1], [1]])

    def test_local_pitch_suggestion_is_only_for_an_unambiguous_natural_attack(self):
        first = score(TWO_STAVES)
        second = score(event('C5', 2) + event('E5', 2) + '<backup><duration>4</duration></backup>' + event('C3', 4, 2))
        unit = next(u for u in crosscheck.crosscheck(first, second)['units'] if u['status'] == 'differ')
        self.assertEqual(unit['patches'], [{'ordinal': 1, 'from': 'D5', 'to': 'E5', 'step': 'E', 'alter': 0, 'octave': 5}])
        accidental = score('<attributes><key><fifths>1</fifths></key></attributes>' + TWO_STAVES)
        self.assertEqual(crosscheck.localized_pitch_patches(
            crosscheck.extract(accidental)[0], crosscheck.extract(second)[0]), [])

    def test_only_a_gapless_single_voice_can_replace_a_staff(self):
        gap = score(event('C5', 2) + '<forward><duration>2</duration></forward>' + event('D5', 1))
        self.assertIsNone(crosscheck.adoptable(crosscheck.extract(gap)[0]))
        chord = score(event('C5', 4) + event('E5', 4).replace('<note>', '<note><chord/>'))
        adopt = crosscheck.adoptable(crosscheck.extract(chord)[0])
        self.assertEqual(adopt['events'], [{'at': '0', 'dur': '4', 'notes': [['C', 0, 5], ['E', 0, 5]]}])
        overlap = score(event('C5', 4) + '<backup><duration>4</duration></backup>' + event('E5', 2))
        self.assertIsNone(crosscheck.adoptable(crosscheck.extract(overlap)[0]))

    def test_adopting_the_second_reading_changes_only_the_chosen_staff(self):
        first = score(TWO_STAVES)
        second = score(event('C5', 2) + event('E5', 2) + '<backup><duration>4</duration></backup>' + event('C3', 4, 2))
        unit = next(u for u in crosscheck.crosscheck(first, second)['units'] if u['status'] == 'differ')
        step = {'kind': 'adopt-secondary-staff', 'version': 1, 'source': 'homr', **unit['adopt']}
        measures = first.find('part').findall('measure')
        suppressed, changed = document.apply_source_measure_edits(
            measures, {'0': {'target': {'id': 'm1'}, 'operation': step}})
        self.assertEqual(changed, {0})
        visible = [n for n in measures[0].findall('note') if n not in suppressed]
        staff_one = [(n.findtext('pitch/step'), n.findtext('duration')) for n in visible if n.findtext('staff') == '1']
        self.assertEqual(staff_one, [('C', '2'), ('E', '2')])
        self.assertEqual([n.findtext('pitch/step') for n in visible if n.findtext('staff') == '2'], ['C'])

    def test_local_pitch_patch_preserves_all_other_note_notation(self):
        tied = event('G5', 1).replace('</note>',
            '<tie type="start"/><notations><tied type="start"/></notations></note>')
        ornamented = score(event('C5', 2) + event('D5', 2).replace(
            '</note>', '<notations><articulations><staccato/></articulations><ornaments><trill-mark/></ornaments>'
            '</notations><notations><technical><fingering>2</fingering></technical></notations></note>') + tied +
            '<backup><duration>5</duration></backup>' + event('C3', 5, 2))
        alternative = score(event('C5', 2) + event('E5', 2) + tied +
                            '<backup><duration>5</duration></backup>' + event('C3', 5, 2))
        unit = next(u for u in crosscheck.crosscheck(ornamented, alternative)['units'] if u['status'] == 'differ')
        self.assertEqual(len(unit['patches']), 1)
        measures = ornamented.find('part').findall('measure')
        target = measures[0].findall('note')[1]
        tied_note = measures[0].findall('note')[2]
        tied_before = ET.tostring(tied_note)
        before = [(child.tag, ET.tostring(child)) for child in target if child.tag != 'pitch']
        op = {'kind': 'patch-secondary-pitches', 'version': 1, 'source': 'homr', 'staff': 1,
              'patches': unit['patches']}
        suppressed, changed = document.apply_source_measure_edits(
            measures, {'0': {'target': {'id': 'm1'}, 'operation': op}})
        self.assertFalse(suppressed)
        self.assertEqual(changed, {0})
        self.assertEqual(target.findtext('pitch/step'), 'E')
        self.assertEqual(ET.tostring(tied_note), tied_before)
        self.assertEqual(before, [(child.tag, ET.tostring(child)) for child in target if child.tag != 'pitch'])
        self.assertIsNotNone(target.find('notations/articulations/staccato'))
        self.assertIsNotNone(target.find('notations/ornaments/trill-mark'))
        self.assertIsNotNone(target.find('notations/technical/fingering'))

    def test_local_pitch_patch_rejects_an_inherited_key_signature(self):
        first = score(TWO_STAVES, TWO_STAVES)
        key = ET.SubElement(first.find('part').find('measure').find('attributes'), 'key')
        ET.SubElement(key, 'fifths').text = '1'
        measures = first.find('part').findall('measure')
        operation = {'kind': 'patch-secondary-pitches', 'version': 1, 'source': 'homr', 'staff': 1,
                     'patches': [{'ordinal': 0, 'from': 'C5', 'to': 'D5', 'step': 'D', 'alter': 0, 'octave': 5}]}
        with self.assertRaises(ValueError):
            document.apply_source_measure_edits(
                measures, {'1': {'target': {'id': 'm2'}, 'operation': operation}})

    def test_a_tampered_step_is_rejected(self):
        first = score(TWO_STAVES)
        measures = first.find('part').findall('measure')
        bad = {'kind': 'adopt-secondary-staff', 'version': 1, 'staff': 1,
               'events': [{'at': '1', 'dur': '4', 'notes': [['C', 0, 5]]}]}
        with self.assertRaises(ValueError):
            document.apply_source_measure_edits(measures, {'0': {'target': {'id': 'm1'}, 'operation': bad}})

    def test_staves_serialised_as_separate_systems_are_regrouped_not_reported_missing(self):
        high = [event('C5', 4, 1), event('D5', 4, 1), event('E5', 4, 1), event('F5', 4, 1)]
        low = [event('C3', 4, 1), event('D3', 4, 1), event('E3', 4, 1), event('F3', 4, 1)]
        first = score(*[h + '<backup><duration>4</duration></backup>' + event(l.split('<step>')[1][0] + '3', 4, 2)
                        for h, l in zip(high, low)])
        flat = score(*(high + low), staves=1)
        for index, measure in enumerate(flat.findall('part/measure')):
            if index in (0, 4):
                measure.insert(0, ET.fromstring('<print new-system="yes"/>'))
        report = crosscheck.crosscheck(first, flat)
        self.assertEqual(report['layout'], {'regrouped_systems': 1, 'secondary_bars': 8})
        self.assertEqual(report['summary']['flagged'], 0)
        self.assertEqual(report['coverage'], [])

    def test_a_second_reader_without_a_staff_is_one_coverage_zone(self):
        first = score(*[TWO_STAVES] * 4)
        second = score(*[event('C5', 2) + event('D5', 2)] * 4, staves=1)
        report = crosscheck.crosscheck(first, second)
        self.assertEqual(report['coverage'], [{'staff': 2, 'bars': [0, 1, 2, 3], 'reason': 'no-events'}])
        self.assertEqual(report['summary']['flagged'], 0)

    def test_events_beyond_the_bar_are_never_adoptable(self):
        first = score(event('C5', 4, 1) + '<backup><duration>4</duration></backup>' + event('C3', 4, 2))
        second = score(event('C5', 4, 1) + event('E2', 2, 1) + '<backup><duration>6</duration></backup>' + event('C3', 4, 2))
        unit = next(u for u in crosscheck.crosscheck(first, second)['units'] if u['status'] == 'differ')
        self.assertNotIn('adopt', unit)
        self.assertEqual(unit['secondary_invalid'], 'overflow')


if __name__ == '__main__':
    unittest.main()
