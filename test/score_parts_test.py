"""Combination of independent MusicXML parts into one piano part."""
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


parts = load('score_parts', 'score-parts.py')
importer = load('import_score', 'import-score.py')


def note(step, octave, duration, voice=1, extra='', staff=None, chord=False):
    return (f'<note>{"<chord/>" if chord else ""}<pitch><step>{step}</step><octave>{octave}</octave></pitch>'
            f'<duration>{duration}</duration><voice>{voice}</voice>' + (f'<staff>{staff}</staff>' if staff else '')
            + extra + '</note>')


def part(pid, bars, clef='G2', divisions=2, key=0, extra_attrs=''):
    sign, line = clef[0], clef[1]
    out = ''
    for i, bar in enumerate(bars):
        attrs = (f'<attributes><divisions>{divisions}</divisions><key><fifths>{key}</fifths></key>'
                 f'<time><beats>4</beats><beat-type>4</beat-type></time>'
                 f'<clef><sign>{sign}</sign><line>{line}</line></clef>{extra_attrs}</attributes>') if i == 0 else ''
        out += f'<measure number="{i + 1}">{attrs}{bar}</measure>'
    return f'<part id="{pid}">{out}</part>'


def score(*pieces, names=None):
    names = names or {}
    listing = ''.join(f'<score-part id="{p.split(chr(34))[1]}"><part-name>{names.get(p.split(chr(34))[1], "")}</part-name></score-part>'
                      for p in pieces)
    xml = f'<score-partwise version="3.1"><part-list>{listing}</part-list>{"".join(pieces)}</score-partwise>'
    root = ET.fromstring(xml)
    for node in root.iter():
        node.tag = node.tag.split('}')[-1]
    return root


RIGHT = [note('E', 5, 8, extra='<notations><slur type="start" number="1"/></notations>'),
         note('G', 5, 2) + note('C', 5, 2) + '<direction placement="below"><direction-type><dynamics><p/></dynamics></direction-type></direction>'
         + note('D', 5, 4)]
LEFT = [note('C', 3, 2) + note('G', 3, 2, extra='<notations><slur type="start" number="1"/></notations>'),
        '<direction><direction-type><pedal type="start"/></direction-type></direction>' + note('F', 2, 4)]


class PartsTests(unittest.TestCase):
    def test_two_hands_become_one_two_staff_part_with_all_content(self):
        root = score(part('P1', RIGHT, 'G2', divisions=2), part('P2', LEFT, 'F4', divisions=1))
        proposal = parts.propose(root)
        self.assertEqual((proposal['decision'], proposal['parts']), ('combine', ['P1', 'P2']))
        merged, info = parts.merge(root, proposal['parts'])
        self.assertEqual([p.get('id') for p in merged.findall('part')], ['P1+P2'])
        self.assertEqual([s.get('id') for s in merged.findall('part-list/score-part')], ['P1+P2'])
        measure = merged.find('part').findall('measure')[0]
        self.assertEqual(measure.findtext('attributes/staves'), '2')
        self.assertEqual([(c.get('number'), c.findtext('sign')) for c in measure.findall('attributes/clef')],
                         [('1', 'G'), ('2', 'F')])
        notes = measure.findall('note')
        self.assertEqual([(n.findtext('staff', '1'), n.findtext('voice')) for n in notes], [('1', '1'), ('2', '2'), ('2', '2')])
        # Durations of the second part (divisions 1) scale to the common divisions 2.
        self.assertEqual([n.findtext('duration') for n in notes], ['8', '4', '4'])
        self.assertEqual(measure.find('backup').findtext('duration'), '8')
        second = merged.find('part').findall('measure')[1]
        self.assertEqual(second.find('direction/staff').text if second.find('direction/staff') is not None else None, '2')
        self.assertEqual({s.get('number') for s in merged.iter('slur')}, {'1', '2'})
        self.assertEqual(len(list(merged.iter('dynamics'))), 1)
        self.assertEqual(len(list(merged.iter('pedal'))), 1)

    def test_merge_is_deterministic_and_leaves_source_untouched(self):
        root = score(part('P1', RIGHT), part('P2', LEFT, 'F4'))
        before = ET.tostring(root)
        first = ET.tostring(parts.merge(root, ['P1', 'P2'])[0])
        self.assertEqual(before, ET.tostring(root))
        self.assertEqual(first, ET.tostring(parts.merge(root, ['P1', 'P2'])[0]))

    def test_merged_part_converts_and_keeps_both_hands_at_the_right_time(self):
        right = [note('E', 5, 4) + note('G', 5, 4), note('C', 5, 8)]
        left = [note('C', 3, 8), note('F', 2, 4) + note('G', 2, 4)]
        root = score(part('P1', right), part('P2', left, 'F4'))
        merged, _ = parts.merge(root, ['P1', 'P2'])
        class Args:
            part, title, level = 'P1+P2', 'x', 1
            def __getattr__(self, name):
                return None
        args = Args()
        report = {'warnings': [], 'measures': [], 'issues': []}
        song = importer.convert(merged, args, report)
        self.assertEqual((song['rh'], song['lh']), ('E5h G5h | C5w', 'C3w | F2h G2h'))

    def test_independent_instruments_and_mismatched_parts_are_not_combined(self):
        violin = score(part('P1', RIGHT), part('P2', LEFT, 'F4'), names={'P1': 'Violin', 'P2': 'Piano'})
        self.assertEqual(parts.propose(violin)['decision'], 'independent')
        short = score(part('P1', RIGHT), part('P2', LEFT[:1], 'F4'))
        self.assertEqual(parts.propose(short)['decision'], 'independent')
        with self.assertRaises(parts.PartError):
            parts.merge(short, ['P1', 'P2'])
        same_register = score(part('P1', RIGHT), part('P2', RIGHT))
        self.assertEqual(parts.propose(same_register)['decision'], 'ambiguous')
        three = score(part('P1', RIGHT), part('P2', LEFT), part('P3', LEFT))
        self.assertEqual(parts.propose(three)['decision'], 'ambiguous')

    def test_a_single_part_is_left_alone_and_double_staff_pairs_are_refused(self):
        self.assertEqual(parts.propose(score(part('P1', RIGHT)))['decision'], 'single')
        two = part('P1', RIGHT, extra_attrs='<staves>2</staves>')
        with self.assertRaises(parts.PartError):
            parts.merge(score(two, part('P2', LEFT, 'F4', extra_attrs='<staves>1</staves>')), ['P1', 'P2'])

    def test_boxes_follow_the_note_order_of_the_merged_part(self):
        root = score(part('P1', RIGHT), part('P2', LEFT, 'F4'))
        boxes = {'P1': [{0: 'a0'}, {0: 'a1', 2: 'a2'}], 'P2': [{0: 'b0', 1: 'b1'}, {0: 'b2'}]}
        merged = parts.merge_boxes(root, boxes, ['P1', 'P2'])
        self.assertEqual(merged[0], {'0': 'a0', '1': 'b0', '2': 'b1'})
        self.assertEqual(merged[1], {'0': 'a1', '2': 'a2', '3': 'b2'})

    def test_repeats_and_barlines_are_united_without_duplicates(self):
        bar = '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>'
        root = score(part('P1', [RIGHT[0] + bar, RIGHT[1]]), part('P2', [LEFT[0] + bar, LEFT[1]], 'F4'))
        merged, _ = parts.merge(root, ['P1', 'P2'])
        measure = merged.find('part').findall('measure')[0]
        self.assertEqual(len(measure.findall('barline')), 1)
        self.assertEqual(list(measure)[-1].tag, 'barline')
    def test_draft_combines_hands_automatically_and_checks_a_multitrack_midi(self):
        import json, struct, tempfile
        right = [note('E', 5, 4) + note('G', 5, 4), note('C', 5, 8)]
        left = [note('C', 3, 8), note('F', 2, 4) + note('G', 2, 4)]
        root = score(part('P1', right), part('P2', left, 'F4'))
        listing = ET.tostring(root, encoding='unicode')

        def track(pitches):
            body = bytearray()
            previous = 0
            for tick, pitch, length in pitches:
                for at, status in ((tick, 0x90), (tick + length, 0x80)):
                    body += _vlq(at - previous) + bytes((status, pitch, 80))
                    previous = at
            body += b'\x00\xff\x2f\x00'
            return b'MTrk' + struct.pack('>I', len(body)) + bytes(body)

        def _vlq(value):
            out = [value & 0x7f]
            value >>= 7
            while value:
                out.insert(0, (value & 0x7f) | 0x80)
                value >>= 7
            return bytes(out)

        # Divisions are 2 per quarter in the score; 480 ticks per quarter in the MIDI. The left hand is a few ticks late.
        midi = (b'MThd' + struct.pack('>IHHH', 6, 1, 3, 480) + track([(0, 76, 900), (960, 79, 900), (1920, 72, 1800)])
                + track([(7, 48, 1800), (1920 + 9, 41, 900), (2880 + 5, 43, 900)]) + b'')
        # The first track doubles as the tempo track in real files; here it is simply a third empty track.
        midi += b'MTrk' + struct.pack('>I', 4) + b'\x00\xff\x2f\x00'
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            source = folder / 'hands.musicxml'
            source.write_text(listing, encoding='utf-8')
            (folder / 'hands.mid').write_bytes(midi)
            work = folder / 'work'
            work.mkdir()

            class Args:
                part, title, level, midi_file = None, 'Manos', 1, str(folder / 'hands.mid')
                def __getattr__(self, name):
                    return None

            report = importer.make_draft(source, Args(), work)
            self.assertEqual(report['part_selection']['parts'], ['P1', 'P2'])
            self.assertEqual(report['part_selection']['mode'], 'auto')
            self.assertEqual([p['id'] for p in report['source_parts']], ['P1', 'P2'])
            draft = json.loads((work / 'borrador.json').read_text(encoding='utf-8'))
            self.assertEqual((draft['rh'], draft['lh']), ('E5h G5h | C5w', 'C3w | F2h G2h'))
            self.assertEqual(report['midi_verification']['status'], 'aligned')
            self.assertEqual(report['midi_verification']['units'], [])


if __name__ == '__main__':
    unittest.main()





