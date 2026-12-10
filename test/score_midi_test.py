"""Conservative local MIDI import and score comparison tests."""
import importlib.util
import struct
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('score_midi', ROOT / 'tools' / 'score-midi.py')
midi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(midi)


def vlq(value):
    result = [value & 0x7f]
    value >>= 7
    while value:
        result.insert(0, (value & 0x7f) | 0x80)
        value >>= 7
    return bytes(result)


def make_midi(attacks, ppq=480, tempo=500000):
    events = [(0, b'\xff\x51\x03' + tempo.to_bytes(3, 'big'))]
    for tick, pitch, duration in attacks:
        events.extend(((tick, bytes((0x90, pitch, 90))),
                       (tick + duration, bytes((0x80, pitch, 0)))))
    events.sort(key=lambda item: (item[0], item[1][0] == 0x80))
    body = bytearray()
    previous = 0
    for tick, event in events:
        body.extend(vlq(tick - previous))
        body.extend(event)
        previous = tick
    body.extend(b'\x00\xff\x2f\x00')
    return b'MThd' + struct.pack('>IHHH', 6, 0, 1, ppq) + b'MTrk' + struct.pack('>I', len(body)) + body


def event(step, octave, duration=1, staff=1, chord=False, extra=''):
    return (f'<note>{"<chord/>" if chord else ""}<pitch><step>{step}</step><octave>{octave}</octave></pitch>'
            f'<duration>{duration}</duration><voice>{staff}</voice><staff>{staff}</staff>{extra}</note>')


def score(*bars):
    measures = ''.join(f'<measure number="{i + 1}">' +
                       ('<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>'
                        '<clef><sign>G</sign><line>2</line></clef></attributes>' if i == 0 else '') +
                       bar + '</measure>' for i, bar in enumerate(bars))
    return ET.fromstring(f'<score-partwise><part id="P1">{measures}</part></score-partwise>')


class ScoreMidiTests(unittest.TestCase):
    def test_128th_attacks_are_not_merged_by_the_multitrack_chord_tolerance(self):
        root = score(''.join(event(step, 5, 1, extra='<type>128th</type>') for step in 'CDEFGAB'))
        root.find('part/measure/attributes/divisions').text = '32'
        parsed = midi.parse_midi(make_midi([(15 * i, pitch, 10) for i, pitch in enumerate([72, 74, 76, 77, 79, 81, 83])]))
        result = midi.verify(root, parsed, 'P1')
        self.assertEqual(result['status'], 'aligned')
        self.assertEqual(result['matched_groups'], 7)
        self.assertEqual(result['units'], [])

    def test_short_written_rests_do_not_shift_the_midi_alignment(self):
        bar = (event('C', 5, 24, extra='<type>quarter</type><dot/>')
               + ''.join(f'<note><rest/><duration>{d}</duration><type>{t}</type><voice>1</voice></note>'
                         for d, t in [(1, '64th'), (2, '32nd'), (4, '16th'), (1, '64th')])
               + event('D', 5, 32, extra='<type>half</type>'))
        root = score(bar, bar.replace('<step>C</step>', '<step>E</step>'))
        root.find('part/measure/attributes/divisions').text = '16'
        parsed = midi.parse_midi(make_midi([(0, 72, 600), (960, 74, 900), (1920, 76, 600), (2880, 74, 900)]))
        result = midi.verify(root, parsed, 'P1')
        self.assertEqual(result['status'], 'aligned')
        self.assertEqual(result['matched_groups'], 4)
        self.assertEqual(result['units'], [])

    def test_parser_reads_chords_tempo_and_tempo_scaled_file(self):
        parsed = midi.parse_midi(make_midi([(0, 60, 120), (0, 64, 120), (480, 67, 120)], tempo=400000))
        self.assertEqual(parsed['ppq'], 480)
        self.assertEqual(parsed['tempi'], [(0, 400000)])
        self.assertEqual([(n['tick'], n['pitch']) for n in parsed['notes']], [(0, 60), (0, 64), (480, 67)])

    def test_rejects_smpte_and_truncated_files(self):
        with self.assertRaisesRegex(ValueError, 'SMPTE'):
            midi.parse_midi(make_midi([(0, 60, 120)])[:12] + struct.pack('>H', 0xe728) + make_midi([(0, 60, 120)])[14:])
        with self.assertRaisesRegex(ValueError, 'truncated'):
            midi.parse_midi(b'MThd\x00\x00\x00\x06\x00\x00\x00\x01\x01\xe0MTrk\x00\x00\x00\x08\x00')

    def test_matches_pitch_sequence_despite_global_tempo_difference(self):
        root = score(event('C', 4) + event('E', 4, chord=True) + event('G', 4, 1),
                     event('D', 4) + event('F', 4, 1))
        parsed = midi.parse_midi(make_midi([(0, 60, 400), (0, 64, 400), (480, 67, 400),
                                            (960, 62, 400), (1440, 65, 400)]))
        result = midi.verify(root, parsed, 'P1')
        self.assertEqual(result['status'], 'aligned')
        self.assertEqual(result['units'], [])

    def test_reports_omitted_and_added_pitches_without_guessing_durations(self):
        root = score(event('C', 4) + event('E', 4, chord=True) + event('G', 4, 1))
        parsed = midi.parse_midi(make_midi([(0, 60, 240), (480, 67, 240), (960, 72, 240)]))
        result = midi.verify(root, parsed, 'P1')
        self.assertEqual(result['status'], 'aligned')
        self.assertEqual(result['units'][0]['missing'], [64])
        self.assertEqual(result['units'][0]['extra'], [72])
        self.assertIn('note-off', result['notes'].lower())

    def test_proposes_only_single_natural_pitch_changes_in_unambiguous_context(self):
        root = score(event('C', 5) + event('D', 5) + event('E', 5) + event('F', 5))
        parsed = midi.parse_midi(make_midi([(0, 72, 240), (480, 67, 240),
                                            (960, 76, 240), (1440, 77, 240)]))
        result = midi.verify(root, parsed, 'P1')
        self.assertEqual(result['status'], 'aligned')
        patch = result['units'][0]['patches'][0]
        self.assertEqual((patch['step'], patch['alter'], patch['octave']), ('G', 0, 4))

    def test_tied_continuations_are_not_compared_as_new_midi_attacks(self):
        start = '<tie type="start"/><notations><tied type="start"/></notations>'
        stop = '<tie type="stop"/><notations><tied type="stop"/></notations>'
        root = score(event('C', 4, extra=start), event('C', 4, extra=stop) + event('D', 4))
        groups = midi._score_groups(root, 'P1')
        self.assertEqual([group['notes'][0]['pitch'] for group in groups], [60, 62])

    def test_key_signature_carries_across_measures_and_blocks_pitch_proposals(self):
        root = score('<attributes><key><fifths>1</fifths></key></attributes>' +
                     event('C', 4) + event('D', 4), event('E', 4) + event('F', 4))
        parsed = midi.parse_midi(make_midi([(0, 60, 120), (480, 62, 120),
                                            (960, 64, 120), (1440, 67, 120)]))
        result = midi.verify(root, parsed, 'P1')
        self.assertEqual(result['status'], 'aligned')
        self.assertEqual(result['units'][0]['bar'], 1)
        self.assertNotIn('patches', result['units'][0])

    def test_abstains_when_alignment_is_non_unique(self):
        root = score(event('C', 4), event('D', 4))
        parsed = midi.parse_midi(make_midi([(0, 60, 240), (480, 62, 240), (960, 60, 240), (1440, 62, 240)]))
        result = midi.verify(root, parsed, 'P1')
        self.assertEqual(result['status'], 'ambiguous')
        self.assertNotIn('units', result)

    def test_tempo_profile_separates_the_base_tempo_from_brief_slowdowns(self):
        notes = [{'tick': t} for t in range(0, 9000, 480)]
        mid = {'ppq': 480, 'notes': notes, 'tempi': [(0, 810813), (1000, 4054065), (1240, 810813), (6000, 1620000)]}
        profile = midi.tempo_profile(mid)
        self.assertEqual(profile['integer'], 74)
        self.assertEqual([s['tick'] for s in profile['slowdowns']], [1000])
        self.assertEqual([c['tick'] for c in profile['changes']], [6000])

    def test_a_unison_written_in_both_hands_is_not_a_missing_midi_note(self):
        unison = event('C', 5, 4) + '<backup><duration>4</duration></backup>' + event('C', 5, 4, staff=2)
        others = [event(step, 5, 4) for step in 'DEFGA']
        root = score(unison, *others)
        attacks = [(0, 72, 1800)] + [(1920 * (i + 1), pitch, 1800) for i, pitch in enumerate([74, 76, 77, 79, 81])]
        result = midi.verify(root, midi.parse_midi(make_midi(attacks)), 'P1')
        self.assertEqual(result['status'], 'aligned')
        self.assertEqual(result['units'], [])
    def test_midi_corroborates_only_pitches_never_written_durations(self):
        root = score(event('C', 5, 4), event('D', 5, 4))
        result = midi.verify(root, midi.parse_midi(make_midi([(0, 72, 900), (1920, 74, 900), (1920, 76, 900)])), 'P1')
        mine = {'pitch': 'D5', 'rest': False}
        cross = {'units': [
            {'status': 'differ', 'bar': 1, 'staff': 1, 'kind': 'count', 'primary': [mine],
             'secondary': [mine, {'pitch': 'E5', 'rest': False}]},
            {'status': 'differ', 'bar': 0, 'staff': 1, 'kind': 'timing', 'primary': [{'pitch': 'C5', 'rest': False}],
             'secondary': [{'pitch': 'C5', 'rest': False}]}]}
        midi.corroborate(cross, result)
        self.assertEqual(cross['units'][0]['midi_support']['verdict'], 'secondary')
        self.assertEqual(cross['units'][1]['midi_support']['verdict'], 'neutral')
        self.assertTrue(all(u.get('explained_by_crosscheck') for u in result['units'] if u['bar'] == 1))


if __name__ == '__main__':
    unittest.main()
