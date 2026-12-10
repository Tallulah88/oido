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

    def test_a_tampered_step_is_rejected(self):
        first = score(TWO_STAVES)
        measures = first.find('part').findall('measure')
        bad = {'kind': 'adopt-secondary-staff', 'version': 1, 'staff': 1,
               'events': [{'at': '1', 'dur': '4', 'notes': [['C', 0, 5]]}]}
        with self.assertRaises(ValueError):
            document.apply_source_measure_edits(measures, {'0': {'target': {'id': 'm1'}, 'operation': bad}})


if __name__ == '__main__':
    unittest.main()
