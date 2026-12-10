"""Run with: python -m unittest discover -s test -p import_score_test.py"""

import hashlib
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'tools' / 'import-score.py'
spec = importlib.util.spec_from_file_location('import_score', SCRIPT)
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)


def note(pitch, duration, figure, staff=1, voice=1, other=''):
    return (f'<note><pitch><step>{pitch[0]}</step><octave>{pitch[1]}</octave></pitch>'
            f'<duration>{duration}</duration><voice>{voice}</voice><type>{figure}</type><staff>{staff}</staff>{other}</note>')


ATTR = '''<attributes><divisions>4</divisions><key><fifths>0</fifths></key>
<time><beats>2</beats><beat-type>4</beat-type></time><staves>2</staves>
<clef number="1"><sign>G</sign><line>2</line></clef>
<clef number="2"><sign>F</sign><line>4</line></clef></attributes>'''
BACK = '<backup><duration>8</duration></backup>'
FIXTURE = f'''<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><work><work-title>Estudio sintético</work-title></work><part id="P1">
<measure number="10">{ATTR}
<direction><direction-type><words>Rubato</words></direction-type><sound tempo="96"/></direction>
{note('C5', 4, 'quarter', other='<notations><ornaments><mordent placement="above"/></ornaments><slur type="start" placement="above"/></notations>')}
<direction><direction-type><dynamics><pp/></dynamics></direction-type><sound tempo="100" dynamics="32"/></direction>
<direction><direction-type><wedge type="crescendo" number="2"/></direction-type><staff>1</staff></direction>
{note('D5', 4, 'quarter', other='<tie type="start"/>')}
{BACK}{note('G4', 8, 'half', voice=2, other='<notations><articulations><tenuto/></articulations></notations>')}
{BACK}{note('C3', 8, 'half', staff=2, voice=3)}
</measure>
<measure number="11">
{note('D5', 4, 'quarter', other='<tie type="stop"/><notations><slur type="stop"/></notations>')}
<note><rest/><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
<direction><direction-type><wedge type="stop" number="2"/></direction-type><staff>1</staff></direction>
{BACK}{note('E3', 8, 'half', staff=2, voice=3)}
<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>
</measure>
</part></score-partwise>'''


class ImportScoreTests(unittest.TestCase):
    def test_standard_short_notes_and_rests_have_exact_written_durations(self):
        for figure, token, length in [('64th', 'u', Fraction(1, 16)), ('128th', 'v', Fraction(1, 32)),
                                      ('256th', 'a', Fraction(1, 64)), ('512th', 'b', Fraction(1, 128)),
                                      ('1024th', 'c', Fraction(1, 256)), ('breve', 'd', Fraction(8)),
                                      ('long', 'l', Fraction(16)), ('maxima', 'm', Fraction(32))]:
            for rest in (False, True):
                for dotted in (False, True):
                    with self.subTest(figure=figure, rest=rest, dotted=dotted):
                        node = importer.ET.fromstring(f'<note>{"<rest/>" if rest else "<pitch><step>C</step><octave>4</octave></pitch>"}'
                                                      f'<type>{figure}</type>{"<dot/>" if dotted else ""}</note>')
                        duration = length * (Fraction(3, 2) if dotted else 1)
                        self.assertEqual(importer.time_token(node, duration), token + ('.' if dotted else ''))
                        self.assertIsNone(importer.time_token(node, duration + Fraction(1, 256)))

    def test_64th_rests_and_dotted_quarter_compile_without_padding(self):
        # Both staves fill 4/4 exactly; no implicit rest is necessary.
        rests = ''.join(f'<note><rest/><duration>{d}</duration><voice>1</voice><type>{t}</type><staff>1</staff></note>'
                        for d, t in [(1, '64th'), (2, '32nd'), (4, '16th'), (1, '64th')])
        header = ATTR.replace('<divisions>4</divisions>', '<divisions>16</divisions>').replace('<beats>2</beats>', '<beats>4</beats>')
        upper = note('C5', 24, 'quarter', other='<dot/>') + rests + note('D5', 32, 'half')
        lower = note('C3', 24, 'quarter', staff=2, other='<dot/>') + note('D3', 8, 'eighth', staff=2) + note('E3', 32, 'half', staff=2)
        root = importer.ET.fromstring(f'<score-partwise><part id="P1"><measure number="17">{header}{upper}'
                                     f'<backup><duration>64</duration></backup>{lower}</measure></part></score-partwise>')
        args = SimpleNamespace(part=None, title='Standard figures', level=1, **{name: None for name in
            ('composer', 'meter', 'key', 'tempo', 'bpm', 'pickup', 'repairs', 'partials', 'note_edits')})
        report = {'measures': [], 'warnings': []}
        song = importer.convert(root, args, report)
        self.assertEqual(song['rh'], 'C5q. ru rt rs ru D5h')
        self.assertEqual(song['lh'], 'C3q. D3e E3h')
        self.assertEqual(len(root.find('part/measure/note').findall('dot')), 1)

    def test_measure_replacement_keeps_fractional_48_tick_durations_exact(self):
        sequence = [{'at': i * 1.5, 'ticks': 1.5, 'value': 'v', 'dotted': False,
                     'triplet': False, 'notes': []} for i in range(128)]
        replacement = {'target': {'measure': '17'}, 'operation': {
            'kind': 'replace-measure', 'version': 1, 'ticksPerQuarter': 48,
            'sequences': [{'staff': '1', 'voice': '1', 'events': sequence}]}}
        figures, _ = importer.document.measure_replacement(replacement, {'1:1'}, Fraction(4))['1:1']
        self.assertEqual(figures[1]['start'], Fraction(1, 32))
        self.assertEqual(figures[-1]['duration'], Fraction(1, 32))
        self.assertEqual(sum(f['duration'] for f in figures), 4)

    def test_pdf_header_tempo_requires_one_explicit_metronome_mark(self):
        self.assertEqual(importer.header_tempo('Title 104\n♩ = 96')['bpm'], 96)
        self.assertEqual(importer.header_tempo('♪· = 120')['bpm'], 90)
        self.assertEqual(importer.header_tempo('quarter note = 96\n♩ = 96')['bpm'], 96)
        for text, expected in [('Op. 88, p. 92; Allegro', 'missing'), ('♩ = 90–100', 'missing'),
                               ('♩ = 90\n♪ = 120', 'ambiguous'), ('half note = 160', 'unsupported'),
                               ('♪ = 121', 'unsupported')]:
            with self.subTest(text=text):
                self.assertEqual(importer.header_tempo(text)['status'], expected)

    def test_scanned_header_tempo_needs_a_metronome_shape_and_never_guesses_the_unit(self):
        def line(*texts):
            return {'words': [{'text': t, 'box': [100 * i, 50, 80, 30]} for i, t in enumerate(texts)]}

        for words, rate, dotted in [(('J', '96'), 96, False), (('J.', '80'), 80, True), (('=', '108'), 108, False),
                                    (('-60',), 60, False), (('-e', '108'), 108, False)]:
            with self.subTest(words=words):
                result = importer.ocr_header_tempo([line('Synthetic', 'Study'), line(*words)], 2000, 2800)
                self.assertEqual((result['status'], result['rate'], result['dotted_hint']), ('ocr', rate, dotted))
                self.assertNotIn('bpm', result)
                self.assertTrue(all(0 <= v <= 1 for v in result['box']))
        for lines in ([line('L.', '75')], [line('49')], [line('BWV', '846')], [line('(1685', '-'), line('1750)')]):
            with self.subTest(lines=lines):
                self.assertEqual(importer.ocr_header_tempo(lines, 2000, 2800)['status'], 'missing')
        self.assertEqual(importer.ocr_header_tempo([line('=', '96'), line('J', '120')], 2000, 2800)['status'], 'ambiguous')
        result = importer.ocr_header_tempo([line('Andante', 'tres', 'expressif'), line('Allegro')], 2000, 2800)
        self.assertEqual((result['status'], result['word']), ('missing', 'Andante tres expressif'))
        self.assertNotIn('word', importer.ocr_header_tempo([line('Ped.', 'simile')], 2000, 2800))

    def test_copisteria_trace_does_not_annotate_or_guess_exported_notes(self):
        import hashlib
        from PIL import Image

        adapter_spec = importlib.util.spec_from_file_location('copisteria_locate', ROOT / 'tools' / 'copisteria-locate.py')
        adapter = importlib.util.module_from_spec(adapter_spec)
        adapter_spec.loader.exec_module(adapter)
        writer = SimpleNamespace(_sub=importer.ET.SubElement)
        writer._note = lambda measure, event: writer._sub(measure, 'note')

        def write(_reading):
            root = importer.ET.Element('score-partwise')
            part = writer._sub(root, 'part', id='P1')
            first = writer._sub(part, 'measure', number='8')
            writer._sub(first, 'note', print_object='no')
            writer._note(first, SimpleNamespace(si=0, copied=False))
            second = writer._sub(part, 'measure', number='8')
            writer._note(second, SimpleNamespace(si=0, copied=True))
            return importer.ET.tostring(root, encoding='unicode')

        writer.write = write
        layout = SimpleNamespace(width=300, height=400, systems=[None, None],
                                 syms=[SimpleNamespace(i=0, synthetic=False, staff=0, box=[30, 40, 45, 60])],
                                 staves=[SimpleNamespace(system=1)])
        reading = SimpleNamespace(layout=layout)
        raw = writer.write(reading)
        xml, trace = adapter.traced_write(writer, reading, {})
        self.assertEqual(xml, raw)
        self.assertEqual(trace['parts']['P1'], [
            {'number': '8', 'notes': {1: {'symbol': 0, 'system': 2, 'box': [30, 40, 45, 60]}}},
            {'number': '8', 'notes': {}},
        ])
        comparison_spec = importlib.util.spec_from_file_location('score_compare', ROOT / 'tools' / 'score-compare.py')
        comparison = importlib.util.module_from_spec(comparison_spec)
        comparison_spec.loader.exec_module(comparison)
        with tempfile.TemporaryDirectory() as folder:
            image = Path(folder) / 'page.png'
            Image.new('1', (300, 400)).save(image)
            output = image.with_suffix('.musicxml')
            output.write_text(raw, encoding='utf-8')
            trace['musicxml_sha256'] = hashlib.sha256(output.read_bytes()).hexdigest()
            output.with_suffix('.locations.json').write_text(json.dumps(trace), encoding='utf-8')
            root = importer.xml_root(raw.encode())
            linked = comparison.copisteria_note_boxes(root, output, image, 21)['P1']
            self.assertEqual(set(linked[0]), {'1'})
            self.assertEqual(linked[1], {})
            self.assertEqual((linked[0]['1']['page'], linked[0]['1']['system']), (21, 2))
            output.write_text(raw + ' ', encoding='utf-8')
            self.assertEqual(comparison.copisteria_note_boxes(root, output, image, 21)['P1'], [{}, {}])

    def test_valid_draft_links_chord_members_but_not_padding_in_rendered_voice_order(self):
        chord = note('F4', 4, 'quarter', voice=4).replace('<note>', '<note><chord/>')
        xml = (f'<score-partwise><part id="P1"><measure number="8">{ATTR}'
               f'{note("D4", 4, "quarter", voice=4)}{chord}{note("E4", 4, "quarter", voice=4)}'
               f'{BACK}<forward><duration>4</duration></forward>{note("A4", 4, "quarter", voice=2)}'
               '</measure></part></score-partwise>')
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None,
                               review_source=True)
        report = {'measures': [], 'warnings': [], 'source_note_boxes': {'P1': [{str(i): {'page': 1} for i in range(4)}]}}
        song = importer.convert(importer.xml_root(xml.encode()), args, report)
        self.assertEqual((song['rh'], song['rh2']), ('rq A4q', '[D4 F4]q E4q'))
        self.assertEqual(report['measures'][0]['figure_sources'], {'rh': [None, 3], 'rh2': [[0, 1], 2]})

    def test_geometry_controls_cover_octaves_ledger_lines_and_between_staves(self):
        control = [
            ('G5', 130, 1, True, 4),  # center of G4 on its own staff
            ('G4', 130, 1, False, None),
            ('C4', 150, 1, False, None),  # lower ledger line of treble (between staves)
            ('A7', 150, 1, True, None),
            ('E6', 80, 1, True, None),  # two ledger lines above treble
            ('C6', 80, 1, False, None),
            ('G2', 280, 2, False, None),
        ]
        xml = '<score-partwise><part id="P1">' + ''.join(
            f'<measure number="{i}">{ATTR if i == 1 else ""}{note(written, 8, "half", staff=staff)}</measure>'
            for i, (written, _, staff, _, _) in enumerate(control, 1)) + '</part></score-partwise>'
        boxes = [{'0': {'geometry': {'head': [40, y - 4, 52, y + 4], 'staves': [[100, 140], [240, 280]]}}}
                 for _, y, _, _, _ in control]
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None,
                               review_source=True)
        report = {'measures': [], 'warnings': [], 'source_note_boxes': {'P1': boxes}}
        importer.convert(importer.xml_root(xml.encode()), args, report)
        found = {item['index']: item for item in report['pitch_suspicions']}
        for i, (_, _, _, suspect, proposed) in enumerate(control):
            self.assertEqual(i in found, suspect, f'control {i}')
            self.assertEqual(found.get(i, {}).get('proposal', {}).get('octave'), proposed, f'control {i}')

    def test_duplicate_measure_numbers_do_not_alias_note_patches(self):
        head = '<score-partwise><part id="P1">'
        tail = '</part></score-partwise>'
        xml = (head + f'<measure number="8">{ATTR}{note("C4", 8, "half")}</measure>' +
               f'<measure number="8"><print new-page="yes"/>{note("C8", 8, "half").replace("<octave>", "<alter>1</alter><octave>")}</measure>'
               + tail).encode()
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        report = {'measures': [], 'warnings': [], 'pages': [20, 21]}
        importer.convert(importer.xml_root(xml), args, report)
        self.assertEqual([(m['page'], m['source'], m['index']) for m in report['measures']], [(20, '8', 0), (21, '8', 1)])
        self.assertEqual([(i['index'], i['event']) for i in report['issues']], [(1, 0)])
        args.note_edits = {'1:0': {'step': 'D', 'alter': 0, 'octave': 4}}
        report = {'measures': [], 'warnings': [], 'pages': [20, 21]}
        corrected = importer.convert(importer.xml_root(xml), args, report)
        self.assertEqual(corrected['rh'], 'C4h | D4h')
        self.assertEqual(report['issues'], [])
        args.note_edit_source = {'sha256': 'reading', 'part': 'P1'}
        args.note_edits = {'m2:n1': {'step': 'D', 'alter': 0, 'octave': 4}}
        report = {'musicxml_sha256': 'reading', 'measures': [], 'warnings': [], 'pages': [20, 21]}
        corrected = importer.convert(importer.xml_root(xml), args, report)
        self.assertEqual(corrected['rh'], 'C4h | D4h')
        for fingerprint, part in [('different', 'P1'), ('reading', 'P2')]:
            different = xml.replace(b'id="P1"', f'id="{part}"'.encode())
            with self.assertRaisesRegex(importer.ImportError, 'No se aplicaron'):
                importer.convert(importer.xml_root(different), args, {'musicxml_sha256': fingerprint})

    def test_pitch_edit_alias_conflict_does_not_partially_modify_the_document(self):
        root = importer.xml_root(f'<part><measure>{note("C4", 8, "half")}</measure></part>'.encode())
        source = {'sha256': 'reading', 'part': 'P1'}
        edit = {'step': 'D', 'alter': 0, 'octave': 4}
        with self.assertRaisesRegex(ValueError, 'misma nota'):
            importer.document.apply_pitch_edits(root.findall('measure'), {'0:0': edit, 'm1:n1': edit}, source, source)
        self.assertEqual(root.findtext('measure/note/pitch/step'), 'C')

    def test_octave_shift_only_suppresses_notes_in_its_staff_and_span(self):
        spec = importlib.util.spec_from_file_location('score_verification', ROOT / 'tools' / 'score-verification.py')
        verification = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(verification)

        def direction(kind, offset=0):
            return (f'<direction><direction-type><octave-shift type="{kind}"/></direction-type>'
                    f'<offset>{offset}</offset><staff>1</staff></direction>')

        one = note('G5', 4, 'quarter')
        bass = note('G3', 8, 'half', staff=2)
        bars = [ATTR + one + one, one + one + direction('up', -4) + BACK + bass,
                one + direction('stop') + one]
        measures = [importer.ET.fromstring(f'<measure>{bar}</measure>') for bar in bars]
        boxes = [{str(i): {'geometry': {'head': [40, y - 4, 52, y + 4], 'staves': [[100, 140], [240, 280]]}}
                  for i, y in enumerate(ys)} for ys in ((130, 130), (130, 130, 280), (130, 130))]
        self.assertEqual(set(verification.geometric_pitches(measures, boxes)),
                         {(0, 0), (0, 1), (1, 0), (1, 2), (2, 1)})

    def test_shorter_chord_tone_keeps_its_duration_and_original_voice_in_review(self):
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None,
                               review_source=True)
        chord = note('G4', 4, 'quarter').replace('<note>', '<note><chord/>')
        source = f'<score-partwise><part id="P1"><measure>{ATTR}{note("C4", 8, "half")}{chord}</measure></part></score-partwise>'
        report = {'measures': [], 'warnings': []}
        song = importer.convert(importer.ET.fromstring(source), args, report)
        self.assertEqual((song['rh'], song['rh2']), ('C4h', 'G4q rq%space'))
        notes = report['measures'][0]['notes']
        self.assertEqual([(n['onset'], n['duration']) for n in notes], [(0, 2), (0, 1)])
        self.assertEqual([n['voice_id'] for n in notes], ['1', '1'])

        additional_voice = '<backup><duration>8</duration></backup>' + note('D4', 8, 'half', voice=2)
        full = source.replace('</measure>', additional_voice + '</measure>')
        with self.assertRaisesRegex(importer.ImportError, 'no dispone de una voz gráfica libre'):
            importer.convert(importer.ET.fromstring(full), args, {'measures': [], 'warnings': []})

    def test_review_document_does_not_conflate_voice_staff_or_printed_and_sounding_pitch(self):
        xml = '<measure><attributes><divisions>3</divisions></attributes>' \
              '<direction><direction-type><octave-shift type="down"/></direction-type><staff>1</staff></direction>' \
              + note('A6', 1, 'eighth', voice=5) + note('F4', 2, 'eighth', staff=2, voice=5) + '</measure>'
        measure = importer.ET.fromstring(xml)
        shifts = importer.document.octave_spans([measure])
        preview, _ = importer.measure_preview(measure, octave_shifts=shifts)
        first, second = preview['notes']
        self.assertEqual((first['voice_id'], second['voice_id']), ('5', '5'))
        self.assertEqual((first['staff'], second['staff'], first['hand'], second['hand']), ('1', '2', None, None))
        self.assertEqual((first['written_pitch']['octave'], first['sounding_midi']), (5, [93, 1]))
        self.assertEqual((second['written_pitch']['octave'], second['attack_exact'], second['duration_exact']), (4, [1, 3], [2, 3]))
        self.assertNotEqual(first['id'], second['id'])

    def test_decimal_divisions_are_exact_in_review_and_practice_and_inherit_across_bars(self):
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None,
                               review_source=True)
        attrs = ATTR.replace('<divisions>4</divisions>', '<divisions>2.5</divisions>')
        dotted = note('D4', '3.75', 'quarter').replace('</type>', '</type><dot/>')
        root = importer.ET.fromstring(f'<score-partwise><part id="P1"><measure>{attrs}'
                                      f'{note("C4", "1.25", "eighth")}{dotted}</measure>'
                                      f'<measure>{note("E4", "5.0", "half")}</measure></part></score-partwise>')
        report = {'measures': [], 'warnings': []}
        song = importer.convert(root, args, report)
        self.assertEqual(song['rh'], 'C4e D4q. | E4h')
        self.assertEqual([[(n['attack_exact'], n['duration_exact']) for n in bar['notes']] for bar in report['measures']],
                         [[([0, 1], [1, 2]), ([1, 2], [3, 2])], [([0, 1], [2, 1])]])
        profile, bars = importer.musical_structure(root)
        self.assertEqual(profile['broken'], 0)
        self.assertEqual(bars[0][1][:2], (importer.F(1, 2), importer.F(3, 2)))

    def test_same_voice_ties_persist_across_system_and_page_markers(self):
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None,
                               review_source=True)
        figures = [(ATTR, '<tie type="start"/>'), ('<print new-system="yes"/>', '<tie type="stop"/><tie type="start"/>'),
                   ('<print new-page="yes"/>', '<tie type="stop"/>')]
        source = '<score-partwise><part id="P1">' + ''.join(
            f'<measure number="{index}">{prefix}{note("C4", 8, "half", voice=3, other=tie)}</measure>'
            for index, (prefix, tie) in enumerate(figures, 1)) + '</part></score-partwise>'
        song = importer.convert(importer.ET.fromstring(source), args, {'measures': [], 'warnings': [], 'pages': [12, 13]})
        self.assertEqual(song['rh'], 'C4h~ | C4h~ | C4h')

    def test_cross_staff_ties_link_exact_review_events_across_pages(self):
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None,
                               review_source=True)
        first = note('C4', 8, 'half', voice=5, other='<tie type="start"/>')
        second = note('C4', 8, 'half', staff=2, voice=5, other='<tie type="stop"/>')
        source = ('<score-partwise><part id="P1">'
                  f'<measure number="1">{ATTR}{first}</measure>'
                  f'<measure number="1"><print new-page="yes"/>{second}'
                  '</measure></part></score-partwise>')
        report = {'measures': [], 'warnings': [], 'pages': [20, 21]}
        song = importer.convert(importer.ET.fromstring(source), args, report)
        self.assertEqual((song['rh'], song['lh']), ('C4h | rh', 'rh | C4h'))
        self.assertEqual(song['crossStaffTies'], [{
            'pitch': 'C4', 'start': {'bar': 1, 'beat': 1, 'lane': 'rh'},
            'end': {'bar': 2, 'beat': 1, 'lane': 'lh'}}])
        start, stop = (measure['notes'][0] for measure in report['measures'])
        self.assertEqual(start['tie_next'], {'id': stop['id'], 'cross_staff': True})
        self.assertEqual(stop['tie_previous'], {'id': start['id'], 'cross_staff': True})
        self.assertEqual([measure['page'] for measure in report['measures']], [20, 21])

    def test_review_ties_abstain_on_unisons_wrong_voice_or_a_gap(self):
        start, stop = '<tie type="start"/>', '<tie type="stop"/>'
        first = f'<measure>{ATTR}{note("C4", 8, "half", voice=5, other=start)}</measure>'
        destination = note('C4', 4, 'quarter', staff=2, voice=5, other=stop)
        ambiguous = destination + '<backup><duration>4</duration></backup>' + destination.replace('<staff>2', '<staff>1')
        for second in (ambiguous, destination.replace('<voice>5', '<voice>6'), '<forward><duration>4</duration></forward>' + destination):
            with self.subTest(second=second):
                part = importer.ET.fromstring(f'<part>{first}<measure>{second}</measure></part>')
                self.assertFalse(importer.document.tie_links(part.findall('measure')))

    def test_page_join_remaps_part_ids_without_shifting_source_rows(self):
        spec = importlib.util.spec_from_file_location('score_compare', ROOT / 'tools' / 'score-compare.py')
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        pages = [importer.ET.fromstring(f'<score-partwise><part id="{id}"><measure number="1"/></part></score-partwise>')
                 for id in ('P1', 'P42', 'P1')]
        refs = [(None, 12), (None, 13), (None, 14)]
        report = {}
        with patch.object(importer, 'read_score', side_effect=pages), patch.object(adapter, 'copisteria_note_boxes',
                side_effect=[{'P1': [{'0': {'page': 12}}]}, {'P42': [{}]}, {'P1': [{'0': {'page': 14}}]}]):
            merged = adapter.merge_pages(importer, [None] * 3, report, refs)
        self.assertEqual(len(merged.findall('part/measure')), 3)
        self.assertEqual(report['page_measure_counts'], [1, 1, 1])
        self.assertEqual(report['source_note_boxes'], {'P1': [{'0': {'page': 12}}, {}, {'0': {'page': 14}}]})

    def test_first_and_second_endings_are_transferred(self):
        ending = lambda n, kind: f'<ending number="{n}" type="{kind}"/>'
        left = lambda xml: f'<barline location="left">{xml}</barline>'
        right = lambda xml: f'<barline location="right">{xml}</barline>'
        backward = '<repeat direction="backward"/>'
        xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}{note("C4", 8, "half")}</measure>'
               f'<measure number="2">{left(ending(1, "start"))}{note("D4", 8, "half")}'
               f'{right(ending(1, "stop") + backward)}</measure>'
               f'<measure number="3">{left(ending(2, "start"))}{note("E4", 8, "half")}'
               f'{right(ending(2, "stop"))}</measure></part></score-partwise>')
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None)
        for extra in ('', backward):
            with self.subTest(extra_repeat=bool(extra)):
                source = xml.replace(ending(2, 'stop'), ending(2, 'stop') + extra)
                report = {'measures': [], 'warnings': []}
                song = importer.convert(importer.xml_root(source.encode()), args, report)
                self.assertEqual(song['repeats'], [{'from': 1, 'to': 2, 'times': 2, 'explicitStart': False,
                                                    'firstEnding': 2, 'secondEndingEnd': 3}])
                self.assertEqual(any(w.get('index') == 2 and 'otra barra de vuelta' in w['message']
                                     for w in report['warnings']), bool(extra))

    def test_navigation_warning_identifies_written_measure_even_without_repeats(self):
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None)
        for mark in ('<sound dacapo="yes"/>',
                     '<direction><direction-type><segno/></direction-type><sound segno="A"/></direction>',
                     '<direction><direction-type><coda/></direction-type></direction>'):
            with self.subTest(mark=mark):
                xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}{note("C4", 8, "half")}</measure>'
                       f'<measure number="8">{mark}{note("D4", 8, "half")}</measure></part></score-partwise>')
                report = {'measures': [], 'warnings': []}
                song = importer.convert(importer.xml_root(xml.encode()), args, report)
                self.assertNotIn('repeats', song)
                warnings = [warning for warning in report['warnings'] if 'recorrido no reproducida' in warning['message']]
                self.assertEqual([(warning['index'], warning['measure']) for warning in warnings], [(1, '8')])

    def test_empty_measure_requires_a_confirmed_reconstruction(self):
        xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}{note("C4", 8, "half")}</measure>'
               '<measure number="2"/></part></score-partwise>').encode()
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        report = {'measures': [], 'warnings': []}
        with self.assertRaisesRegex(importer.ImportError, '0 negras'):
            importer.convert(importer.xml_root(xml), args, report)
        self.assertEqual(report['repair']['voices'], {'1:1': '', '2:1': ''})
        args.repairs = {'1': {**report['repair'], 'voices': {'1:1': 'D4h', '2:1': 'rh'}}}
        song = importer.convert(importer.xml_root(xml), args, {'measures': [], 'warnings': []})
        self.assertEqual(song['rh'], 'C4h | D4h')
        args.repairs['1']['target'] = {'sha256': 'reading', 'part': 'P1', 'id': 'm2'}
        report = {'measures': [], 'warnings': [], 'musicxml_sha256': 'reading'}
        self.assertEqual(importer.convert(importer.xml_root(xml), args, report)['rh'], 'C4h | D4h')
        self.assertEqual(report['measures'][1]['id'], 'm2')
        stale = {'measures': [], 'warnings': [], 'musicxml_sha256': 'new-reading'}
        with self.assertRaisesRegex(importer.ImportError, 'otro MusicXML'):
            importer.convert(importer.xml_root(xml), args, stale)
        self.assertEqual(len(stale['measures']), 2)

    def test_homr_header_is_only_moved_after_confirmation(self):
        root = importer.xml_root((f'<score-partwise><part id="P1"><measure number="1">{ATTR}</measure>'
                                  f'<measure number="2">{note("C4", 8, "half")}</measure>'
                                  '<measure number="3"><attributes/><direction/></measure>'
                                  f'<measure number="4">{note("D4", 8, "half")}</measure>'
                                  '</part></score-partwise>').encode())
        report = {'warnings': []}
        before = importer.ET.tostring(root)
        importer.homr_header_measures(root, report, False)
        self.assertEqual(report['homr_header_candidates'], 1)
        self.assertEqual(before, importer.ET.tostring(root))
        importer.homr_header_measures(root, report, True)
        measures = root.findall('part/measure')
        self.assertEqual([m.get('number') for m in measures], ['2', '3', '4'])
        self.assertEqual([n.tag for n in measures[0]], ['attributes', 'note'])
        self.assertEqual(len(root.findall('.//note')), 2)

    def test_coincident_attacks_merge_without_rewriting_xml_or_combining_independent_voices(self):
        xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}'
               f'{note("C4", 8, "half")}{BACK}{note("E4", 8, "half")}'
               f'<note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>8</duration>'
               f'<voice>1</voice><type>half</type><staff>1</staff></note>'
               f'{BACK}{note("D4", 8, "half", voice=2)}</measure></part></score-partwise>').encode()
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        root = importer.xml_root(xml)
        report = {'measures': [], 'warnings': []}
        before = importer.ET.tostring(root)
        song = importer.convert(root, args, report)
        self.assertEqual(song['rh'], '[C4 E4 G4]h')
        self.assertEqual(song['rh2'], 'D4h')
        self.assertEqual(report['measures'][0]['figure_sources']['rh'], [[0, 1, 2]])
        self.assertEqual(importer.ET.tostring(root), before)

    def test_document_and_practice_share_one_written_chord_for_coincident_same_voice_attacks(self):
        chord = lambda pitch: note(pitch, 16, 'whole', staff=2, voice=5).replace('<note>', '<note><chord/>')
        attrs = ATTR.replace('<beats>2</beats>', '<beats>4</beats>')
        bass = note('C3', 16, 'whole', staff=2, voice=5)
        whole = '<backup><duration>16</duration></backup>'

        def score(second):
            return importer.xml_root((f'<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name>'
                                      f'</score-part></part-list><part id="P1"><measure number="11">{attrs}'
                                      f'{note("E5", 16, "whole")}{whole}{bass}{whole}{second}'
                                      '</measure></part></score-partwise>').encode())

        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        identity = {'sha256': 'export', 'part': 'P1'}
        root = score(note('G3', 16, 'whole', staff=2, voice=5) + chord('C4') + chord('E4'))
        before = importer.ET.tostring(root)
        source_times, _ = importer.document.review_notes(root.find('part/measure'))
        document, ids, _, _ = importer.document.materialize_document(root, identity)
        self.assertEqual(importer.ET.tostring(root), before)
        written = document.find('part/measure')
        self.assertEqual(len(written.findall('backup')), 1)
        self.assertEqual([n.find('chord') is not None for n in written.findall('note')], [False, False, True, True, True])
        self.assertEqual(list(ids), [f'm1:n{i}' for i in range(1, 6)])
        document_times, _ = importer.document.review_notes(written)
        self.assertEqual([(a, d) for _, a, d in document_times], [(a, d) for _, a, d in source_times])
        report = {'measures': [], 'warnings': [], 'musicxml_sha256': 'export'}
        song = importer.convert(root, args, report)
        self.assertEqual(importer.ET.tostring(root), before)
        self.assertEqual(song['lh'], '[C3 G3 C4 E4]w')
        self.assertEqual(report['measures'][0]['figure_sources']['lh'], [[1, 2, 3, 4]])
        warning, = [w for w in report['warnings'] if 'se escriben como acorde' in w['message']]
        self.assertEqual((warning['index'], warning['event']), (0, 2))
        import verovio
        toolkit = verovio.toolkit()
        self.assertTrue(toolkit.loadData(importer.ET.tostring(document, encoding='unicode')))
        mei = importer.ET.fromstring(toolkit.getMEI())
        chords = [c for c in mei.iter() if c.tag.endswith('}chord')]
        self.assertEqual(sorted(len([n for n in c.iter() if n.tag.endswith('}note')]) for c in chords), [4])
        for second in (note('G3', 8, 'half', staff=2, voice=5),
                       note('C3', 16, 'whole', staff=2, voice=5),
                       note('G3', 16, 'whole', staff=2, voice=6),
                       note('G3', 16, 'whole', staff=2, voice=5, other='<tie type="start"/>')):
            with self.subTest(second=second):
                ambiguous = score(second)
                written, _, _, _ = importer.document.materialize_document(ambiguous, identity)
                self.assertEqual(len(written.findall('part/measure/backup')), 2)
                self.assertFalse(written.findall('part/measure/note/chord'))

    def test_overlap_requires_explicit_reconstruction_of_affected_voice(self):
        xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}{note("C4", 8, "half")}'
               '<backup><duration>4</duration></backup>'
               f'{note("E4", 4, "quarter")}{BACK}{note("C3", 8, "half", staff=2)}'
               '</measure></part></score-partwise>').encode()
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        report = {'measures': [], 'warnings': []}
        with self.assertRaisesRegex(importer.ImportError, 'se solapan'):
            importer.convert(importer.xml_root(xml), args, report)
        self.assertEqual(report['repair']['voices'], {'1:1': '', '2:1': 'C3h'})
        self.assertEqual(len(report['measures'][0]['notes']), 3)
        args.repairs = {'0': {**report['repair'], 'voices': {'1:1': 'C4q E4q', '2:1': 'C3h'}}}
        corrected = importer.convert(importer.xml_root(xml), args, {'measures': [], 'warnings': []})
        self.assertEqual(corrected['rh'], 'C4q E4q')

        def event(at, ticks, value, step, octave, **marks):
            return {'at': at, 'ticks': ticks, 'value': value, 'dotted': False, 'triplet': False,
                    'notes': [{'step': step, 'octave': octave, 'alter': 0}], **marks}
        upper = [event(0, 48, 'q', 'C', 4, articulation='accent'), {'at': 48, 'clef': 'bass'},
                 event(48, 48, 'q', 'E', 4)]
        lower = [event(0, 96, 'h', 'C', 3)]
        legacy = args.repairs['0']
        args.repairs['0'] = {k: legacy[k] for k in ('part', 'label', 'beats')}
        args.repairs['0'].update(target={'sha256': 'reading', 'part': 'P1', 'id': 'm1'},
                                operation={'kind': 'replace-measure', 'version': 1, 'ticksPerQuarter': 48,
                                           'sequences': [{'staff': 1, 'voice': '1', 'events': upper},
                                                         {'staff': 2, 'voice': '1', 'events': lower}]})
        def convert():
            replay = {'measures': [], 'warnings': [], 'musicxml_sha256': 'reading'}
            return importer.convert(importer.xml_root(xml), args, replay), replay
        corrected, replay = convert()
        self.assertEqual(corrected['rh'], 'C4q%accent {bass} E4q')
        self.assertEqual(corrected['lh'], 'C3h')
        self.assertEqual(replay['measures'][0]['practice_lanes']['lh'], {'staff': 2, 'voice': '1', 'hand': None})
        upper[-1]['at'] = 47
        with self.assertRaisesRegex(importer.ImportError, 'operación musical'):
            convert()

    def test_rhythmic_notation_does_not_turn_graphic_position_into_piano_keys(self):
        for fragment, diagnostic in (
            ('<attributes><measure-style><slash type="start"/></measure-style></attributes>'
             + note('C4', 8, 'half'), 'Barras rítmicas'),
            (note('C4', 8, 'half', other='<notehead>slash</notehead>'), 'sin altura de piano confirmada'),
            ('<note><unpitched><display-step>C</display-step><display-octave>4</display-octave>'
             '</unpitched><duration>8</duration><type>half</type></note>', 'sin altura de piano confirmada'),
        ):
            with self.subTest(diagnostic=diagnostic):
                root = importer.xml_root((f'<score-partwise><part id="P1"><measure number="1">{ATTR}{fragment}'
                                          '</measure></part></score-partwise>').encode())
                args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                                       tempo=None, review_source=True)
                report = {'measures': [], 'warnings': []}
                with self.assertRaisesRegex(importer.ImportError, diagnostic):
                    importer.convert(root, args, report)
                self.assertEqual(report['blocked_measure'], 0)

    def test_tie_across_a_gap_is_reported_at_the_source_measure(self):
        start = note('C4', 4, 'quarter', other='<tie type="start"/>')
        stop = note('C4', 8, 'half', other='<tie type="stop"/>')
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        for interruption in ('<forward><duration>4</duration></forward>',
                             '<note><rest/><duration>4</duration><type>quarter</type></note>'):
            with self.subTest(interruption=interruption):
                xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}{start}{interruption}</measure>'
                       f'<measure number="2">{stop}</measure></part></score-partwise>')
                report = {'measures': [], 'warnings': [], 'musicxml_sha256': 'export'}
                with self.assertRaisesRegex(importer.ImportError, 'intervalo sin nota después de una nota ligada'):
                    importer.convert(importer.xml_root(xml.encode()), args, report)
                self.assertEqual(report['blocked_measure'], 0)
                if '<rest' not in interruption:
                    self.assertNotIn('interrupted_ties', report)
                    continue
                candidate, = report['interrupted_ties'].values()
                target = {'sha256': 'export', 'part': 'P1', 'id': 'm1'}
                operation = {'kind': 'unlink-interrupted-tie', 'version': 1, **candidate}
                root = importer.xml_root(xml.encode())
                before = importer.ET.tostring(root)
                corrected, ids, pending, _ = importer.document.materialize_document(root, {'sha256': 'export', 'part': 'P1'},
                    repairs={'0': {'target': target, 'operation': operation}})
                self.assertEqual(importer.ET.tostring(root), before)
                self.assertEqual(set(ids), {'m1:n1', 'm1:n2', 'm2:n1'})
                self.assertEqual(pending, [])
                self.assertFalse(corrected.findall('.//tie'))
                self.assertEqual(corrected.findtext('part/measure/note[2]/duration'), '4')
                self.assertEqual(importer.convert(corrected, args, {'measures': [], 'warnings': []})['rh'], 'C4q rq | C4h')
                operation['destination'] = 'm2:n2'
                with self.assertRaisesRegex(ValueError, 'no coincide'):
                    importer.document.materialize_document(root, {'sha256': 'export', 'part': 'P1'},
                        repairs={'0': {'target': target, 'operation': operation}})

    def test_delayed_cross_bar_tie_is_located_but_not_linked_or_repaired(self):
        start = note('C4', 8, 'half', other='<tie type="start"/>')
        stop = note('C4', 4, 'quarter', other='<tie type="stop"/>')
        opening = note('D4', 2, 'eighth')

        def score(next_notes):
            return importer.xml_root((f'<score-partwise><part id="P1"><measure>{ATTR}{start}</measure>'
                                      f'<measure>{next_notes}</measure></part></score-partwise>').encode())

        root = score(opening + stop + note('E4', 2, 'eighth'))
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        report = {'measures': [], 'warnings': []}
        draft = importer.convert(root, args, report)
        self.assertEqual(draft['rh'], 'C4h~ | D4e C4q E4e')
        note_report = report['measures'][0]['notes'][0]
        self.assertEqual(note_report['delayed_tie_stop'], 'm2:n2')
        self.assertNotIn('tie_next', note_report)
        warning, = [w for w in report['warnings'] if 'posible destino' in w['message']]
        self.assertEqual((warning['index'], warning['event']), (0, 0))
        for next_notes in (stop + opening, opening + stop + stop,
                           '<forward><duration>2</duration></forward>' + stop):
            delayed = {}
            importer.document.tie_links(score(next_notes).findall('part/measure'), delayed)
            self.assertEqual(delayed, {})

    def test_document_bound_rhythm_adaptation_preserves_time_and_other_staff(self):
        start = '<attributes><measure-style number="1"><slash type="start"/></measure-style></attributes>'
        stop = '<attributes><measure-style number="1"><slash type="stop"/></measure-style></attributes>'
        xml = (f'<score-partwise><part id="P1"><measure>{ATTR}{start}{note("C4", 8, "half")}'
               f'{BACK}{note("G3", 8, "half", staff=2)}</measure>'
               f'<measure>{note("D4", 8, "half")}{BACK}{note("A3", 8, "half", staff=2)}</measure>'
               f'<measure>{stop}{note("E4", 8, "half")}</measure></part></score-partwise>').encode()
        root = importer.xml_root(xml)
        before = importer.ET.tostring(root)
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True, omit_unpitched_rhythm={'sha256': 'export', 'part': 'P1'})
        report = {'measures': [], 'warnings': [], 'musicxml_sha256': 'export'}
        song = importer.convert(root, args, report)
        self.assertEqual(song['rh'], 'rh | rh | E4h')
        self.assertEqual(song['lh'], 'G3h | A3h | rh')
        self.assertEqual(importer.ET.tostring(root), before)
        self.assertTrue(report['measures'][1]['notes'][0]['rhythm_only'])
        self.assertNotIn('rhythm_only', report['measures'][1]['notes'][1])
        self.assertNotIn('rhythm_only', report['measures'][2]['notes'][0])
        with self.assertRaisesRegex(importer.ImportError, 'pertenece a otra exportación'):
            importer.convert(root, args, {'measures': [], 'warnings': [], 'musicxml_sha256': 'other'})

    def test_musicxml_duplet_preserves_written_shape_and_exact_timing(self):
        ratio = '<time-modification><actual-notes>2</actual-notes><normal-notes>3</normal-notes></time-modification>'
        xml = (f'<score-partwise><part id="P1"><measure>{ATTR}{note("C4", 3, "eighth", other=ratio)}'
               f'{note("D4", 3, "eighth", other=ratio)}{note("E4", 2, "eighth")}{BACK}'
               f'{note("C3", 8, "half", staff=2)}</measure></part></score-partwise>')
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        report = {'measures': [], 'warnings': []}
        corrected = importer.convert(importer.xml_root(xml.encode()), args, report)
        self.assertEqual(corrected['rh'], 'C4e2 D4e2 E4e')
        notes = report['measures'][0]['notes']
        self.assertEqual([n['ratio'] for n in notes[:2]], [['2', '3'], ['2', '3']])

    def test_tied_transfer_does_not_consume_a_written_rest_or_accept_a_stale_anchor(self):
        def measure(print_object):
            rest = (f'<note print-object="{print_object}"><rest/><duration>4</duration>'
                    '<voice>5</voice><type>quarter</type><staff>2</staff></note>')
            return importer.xml_root((f'<score-partwise><part id="P1"><measure>{ATTR}'
                                      f'{note("E4", 4, "quarter", 2, 5)}{rest}{BACK}{note("C3", 8, "half", 2, 6)}'
                                      '<backup><duration>4</duration></backup>'
                                      f'{note("E4", 4, "quarter", 2, 6)}</measure></part></score-partwise>'
                                      ).encode()).find('part/measure')
        document = importer.document
        self.assertFalse(document.tied_transfer_candidates(measure('yes'), 1, 0))
        hidden = measure('no')
        candidate = document.tied_transfer_candidates(hidden, 1, 0)['3']
        self.assertEqual(candidate, {'note': 'm1:n4', 'previous': 'm1:n1', 'voice': '5', 'rest': 'm1:n2'})
        before = importer.ET.tostring(hidden)
        with self.assertRaisesRegex(ValueError, 'no coincide'):
            document.apply_source_measure_edits([hidden], {'0': {'target': {'id': 'm1'}, 'operation': {
                'kind': 'transfer-tied-note', 'version': 1, **candidate, 'previous': 'm1:n3'}}})
        self.assertEqual(importer.ET.tostring(hidden), before)
        before_notes = hidden.findall('note')
        suppressed, changed = document.apply_source_measure_edits([hidden], {'0': {'target': {'id': 'm1'},
            'operation': {'kind': 'transfer-tied-note', 'version': 1, **candidate}}})
        self.assertEqual(hidden.findall('note'), before_notes)
        self.assertEqual((suppressed, changed), ({before_notes[1]}, {0}))
        for anchor, direction in [(before_notes[0], 'start'), (before_notes[3], 'stop')]:
            self.assertIsNotNone(anchor.find(f"tie[@type='{direction}']"))
            self.assertIsNotNone(anchor.find(f"notations/tied[@type='{direction}']"))

    def test_overlapping_rest_removal_requires_a_longer_plain_rest_in_the_same_voice(self):
        def candidates(second_duration, second_voice, marks=''):
            bars = (f'<score-partwise><part id="P1"><measure>{ATTR}'
                    '<note><rest/><duration>4</duration><voice>1</voice><staff>1</staff></note>'
                    '<backup><duration>4</duration></backup>'
                    f'<note><rest/><duration>{second_duration}</duration><voice>{second_voice}</voice><staff>1</staff>'
                    f'{marks}</note></measure></part></score-partwise>')
            return importer.document.overlapping_rest_candidates(importer.xml_root(bars.encode()).find('part/measure'), 1, 0)
        self.assertEqual(candidates(2, 1), {'1': {'note': 'm1:n2', 'covering': 'm1:n1'}})
        self.assertFalse(candidates(4, 1))
        self.assertFalse(candidates(2, 2))
        self.assertFalse(candidates(2, 1, '<notations><fermata/></notations>'))

    def test_corrected_document_preserves_time_ink_and_source_identities(self):
        document = importer.document
        source = importer.xml_root((f'<score-partwise><part id="P1"><measure>{ATTR}'
            '<note id="kept"><rest/><duration>4</duration><voice>1</voice><staff>1</staff></note>'
            '<backup><duration>4</duration></backup>'
            '<note><rest/><duration>2</duration><voice>1</voice><staff>1</staff></note>'
            '<direction><direction-type><words>espressivo</words></direction-type></direction>'
            f'{note("C4", 2, "eighth", other="<beam number=\'1\'>begin</beam>")}'
            f'{note("D4", 2, "eighth", staff=2, other="<beam number=\'1\'>end</beam>")}'
            '</measure><measure><print new-page="yes"/>'
            f'{note("E4", 8, "half")}</measure></part></score-partwise>').encode())
        identity = {'sha256': 'fixture', 'part': 'P1'}
        before = importer.ET.tostring(source)
        corrected, ids, deferred, applied = document.materialize_document(source, identity, bound_source=identity,
            edits={'m1:n3': {'step': 'B', 'alter': 0, 'octave': 3}},
            repairs={'0': {'target': {**identity, 'id': 'm1'}, 'operation': {
                'kind': 'remove-overlapping-rest', 'version': 1, 'note': 'm1:n2', 'covering': 'm1:n1'}},
                '1': {'operation': {'kind': 'replace-measure'}}},
            projection_edits=({'target': {**identity, 'id': 'm1'}, 'changes': [
                {'id': 'm1:n4', 'before': {'step': 'D', 'octave': 4, 'alter': 0},
                 'after': {'step': 'E', 'octave': 4, 'alter': 0}}]},))
        self.assertEqual(importer.ET.tostring(source), before)
        self.assertEqual(ids, {'m1:n1': 'kept', 'm1:n3': 'oido-m1-n3', 'm1:n4': 'oido-m1-n4', 'm2:n1': 'oido-m2-n1'})
        self.assertEqual(deferred, [1])
        self.assertEqual(applied, 1)
        bar = corrected.find('part/measure')
        self.assertEqual([node.tag for node in bar], ['attributes', 'note', 'backup', 'forward', 'direction', 'note', 'note'])
        self.assertEqual(bar.findtext('forward/duration'), '2')
        self.assertEqual(bar.findtext('direction/direction-type/words'), 'espressivo')
        notes, _ = document.review_notes(bar)
        self.assertEqual([(node.findtext('pitch/step'), node.findtext('staff'), node.findtext('beam'), at, duration)
                          for node, at, duration in notes[1:]],
                         [('B', '1', 'begin', Fraction(1, 2), Fraction(1, 2)), ('E', '2', 'end', 1, Fraction(1, 2))])
        self.assertIsNotNone(corrected.find('part/measure/print[@new-page="yes"]'))

    def test_document_rhythm_replay_preserves_other_voices_and_declines_moved_directions(self):
        document = importer.document
        identity = {'sha256': 'fixture', 'part': 'P1'}
        edits = []
        for i, (step, old_at, old_ticks, new_at, new_ticks) in enumerate(
                [('C', 0, 96, 0, 48), ('D', 96, 48, 48, 96)], 1):
            written = {'step': step, 'octave': 4, 'alter': 0}
            edits.append({'id': f'm1:n{i}', 'before': written, 'after': written, 'timing': {
                'before': {'at': old_at, 'ticks': old_ticks},
                'after': {'at': new_at, 'ticks': new_ticks, 'value': 'q' if i == 1 else 'h', 'dotted': False},
            }})
        for middle in ('', '<direction><direction-type><words>legato</words></direction-type></direction>'):
            with self.subTest(direction=bool(middle)):
                source = importer.xml_root((f'<score-partwise><part id="P1"><measure>{ATTR}'
                    f'{note("C4", 8, "half")}{middle}{note("D4", 4, "quarter")}'
                    '<backup><duration>12</duration></backup>'
                    f'{note("G3", 12, "half", voice=2, staff=2, other="<dot/>")}'
                    '</measure></part></score-partwise>').encode())
                before = importer.ET.tostring(source)
                corrected, ids, _, applied = document.materialize_document(source, identity,
                    projection_edits=({'target': {**identity, 'id': 'm1'}, 'changes': edits},))
                self.assertEqual(importer.ET.tostring(source), before)
                self.assertEqual(applied, 0 if middle else 1)
                self.assertEqual(list(ids), ['m1:n1', 'm1:n2', 'm1:n3'])
                notes, _ = document.review_notes(corrected.find('part/measure'))
                self.assertEqual([(at, duration, node.findtext('type')) for node, at, duration in notes],
                    ([(0, 2, 'half'), (2, 1, 'quarter')] if middle else [(0, 1, 'quarter'), (1, 2, 'half')])
                    + [(0, 3, 'half')])

    def test_document_voice_exchange_preserves_ids_and_timing_and_declines_an_engraved_rest(self):
        document = importer.document
        identity = {'sha256': 'fixture', 'part': 'P1'}
        exchange = {'note': 'm1:n1', 'rest': 'm1:n3', 'staff': 1, 'from': '1', 'to': '2',
                    'at': 0, 'ticks': 48, 'pitch': {'step': 'C', 'octave': 4, 'alter': 0}}
        for rest_content in ('', '<display-step>D</display-step><display-octave>5</display-octave>'):
            with self.subTest(rest_content=rest_content):
                source = importer.xml_root((f'<score-partwise><part id="P1"><measure>{ATTR}'
                    f'{note("C4", 4, "quarter")}{note("D4", 4, "quarter")}{BACK}'
                    f'<note><rest>{rest_content}</rest><duration>4</duration><voice>2</voice><type>quarter</type></note>'
                    f'{note("G4", 4, "quarter", voice=2)}</measure></part></score-partwise>').encode())
                before = importer.ET.tostring(source)
                corrected, ids, _, applied = document.materialize_document(source, identity,
                    projection_edits=({'target': {**identity, 'id': 'm1'}, 'exchange': exchange},))
                self.assertEqual(importer.ET.tostring(source), before)
                self.assertEqual(applied, 0 if rest_content else 2)
                notes, _ = document.review_notes(corrected.find('part/measure'))
                voices = {node.get('id'): (node.findtext('voice'), at, length) for node, at, length in notes}
                self.assertEqual(voices[ids['m1:n1']], ('1' if rest_content else '2', 0, 1))
                self.assertEqual(voices[ids['m1:n3']], ('2' if rest_content else '1', 0, 1))
                self.assertEqual(voices[ids['m1:n2']], ('1', 1, 1))
                self.assertEqual(voices[ids['m1:n4']], ('2', 1, 1))

    def test_document_worker_writes_confirmed_opening_meter_key_and_tempo(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / 'attempt'
            folder.mkdir()
            export = folder / 'original.musicxml'
            contents = FIXTURE.encode()
            export.write_bytes(contents)
            sha = hashlib.sha256(contents).hexdigest()
            (folder / 'revision.json').write_text(json.dumps({
                'musicxml': export.name, 'musicxml_sha256': sha, 'preview_part': 'P1'}), encoding='utf-8')
            command = [sys.executable, str(ROOT / 'tools' / 'score-worker.py'), 'corrected-document', str(folder)]
            state = {'folder': folder.name, 'options': {}}
            (folder.parent / 'state.json').write_text(json.dumps(state), encoding='utf-8')
            plain = json.loads(subprocess.check_output(command))
            state['options'] = {'meter': '2/2', 'key': 'Em', 'tempo': 72, 'pickup': None}
            (folder.parent / 'state.json').write_text(json.dumps(state), encoding='utf-8')
            result = json.loads(subprocess.check_output(command))
            self.assertFalse(result['hasProjectionEdits'])
            self.assertEqual(result['noteIds'], plain['noteIds'])
            first = importer.ET.fromstring(result['xml']).find('part/measure')
            self.assertEqual((first.findtext('attributes/time/beats'), first.findtext('attributes/time/beat-type')), ('2', '2'))
            self.assertEqual((first.findtext('attributes/key/fifths'), first.findtext('attributes/key/mode')), ('1', 'minor'))
            self.assertEqual([child.tag for child in first.find('attributes')][:3], ['divisions', 'key', 'time'])
            opening = first.findall('direction')
            self.assertEqual(opening[0].findtext('direction-type/words'), 'Rubato')
            self.assertIsNone(opening[0].find('sound'))
            self.assertEqual(opening[1].findtext('direction-type/metronome/per-minute'), '72')
            self.assertEqual(opening[1].find('sound').get('tempo'), '72')
            self.assertEqual(opening[2].find('sound').get('tempo'), '100')
            self.assertEqual(export.read_bytes(), contents)

    def test_document_worker_replays_saved_pitch_without_writing_or_accepting_a_changed_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / 'attempt'
            folder.mkdir()
            export = folder / 'original.musicxml'
            contents = FIXTURE.encode()
            export.write_bytes(contents)
            sha = hashlib.sha256(contents).hexdigest()
            identity = {'sha256': sha, 'part': 'P1'}
            (folder / 'revision.json').write_text(json.dumps({
                'musicxml': export.name, 'musicxml_sha256': sha, 'preview_part': 'P1'}), encoding='utf-8')
            state = {'folder': folder.name, 'options': {'note_edit_source': identity,
                'note_edits': {'m1:n1': {'step': 'B', 'alter': 0, 'octave': 4}}}, 'edits': {'rh2': 'projection'}}
            (folder.parent / 'state.json').write_text(json.dumps(state), encoding='utf-8')
            command = [sys.executable, str(ROOT / 'tools' / 'score-worker.py'), 'corrected-document', str(folder)]
            result = json.loads(subprocess.check_output(command))
            self.assertEqual(result['source'], identity)
            amended = importer.ET.fromstring(result['xml'])
            self.assertEqual(amended.find(f".//note[@id='{result['noteIds']['m1:n1']}']/pitch/step").text, 'B')
            self.assertTrue(result['hasProjectionEdits'])
            self.assertEqual(export.read_bytes(), contents)
            export.write_bytes(contents + b'\n')
            stale = subprocess.run(command, capture_output=True)
            self.assertNotEqual(stale.returncode, 0)
            self.assertIn('no coincide', json.loads(stale.stdout)['error'])

    def test_repeat_path_preserves_written_bars_and_reports_ambiguous_when_combined_with_an_ending(self):
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None)
        report = {'measures': [], 'warnings': []}
        song = importer.convert(importer.xml_root(FIXTURE.encode()), args, report)
        self.assertEqual(song['repeats'], [{'from': 1, 'to': 2, 'times': 2, 'explicitStart': False}])
        self.assertEqual(song['rh'].count('|'), 1)
        self.assertEqual(song['lh'].count('|'), 1)
        for mark in ('<ending number="1" type="stop"/>', '<repeat direction="backward" times="2" after-jump="yes"/>'):
            with self.subTest(mark=mark):
                xml = FIXTURE.replace('<repeat direction="backward"/>', '<repeat direction="backward"/>' + mark)
                report = {'measures': [], 'warnings': []}
                song = importer.convert(importer.xml_root(xml.encode()), args, report)
                self.assertNotIn('repeats', song)
                self.assertTrue(any(w.get('measure') == '11' and 'no interpretada' in w['message'] for w in report['warnings']))

    def test_named_logical_voice_keeps_its_tie_lane_when_another_voice_disappears(self):
        start, stop = '<tie type="start"/>', '<tie type="stop"/>'
        xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}{note("C4", 8, "half", voice="01")}'
               f'{BACK}{note("G4", 8, "half", voice="melody:high", other=start)}</measure>'
               f'<measure number="2">{note("G4", 8, "half", voice="melody:high", other=stop)}</measure>'
               '</part></score-partwise>').encode()
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        report = {'measures': [], 'warnings': []}
        song = importer.convert(importer.xml_root(xml), args, report)
        self.assertEqual(song['rh'], 'C4h | rh')
        self.assertEqual(song['rh2'], 'G4h~ | G4h')
        self.assertEqual(report['measures'][0]['practice_lanes']['rh']['voice'], '01')
        self.assertEqual(report['measures'][1]['practice_lanes']['rh2'],
                         {'staff': 1, 'voice': 'melody:high', 'hand': None})

    def test_short_internal_bar_requires_a_marker_or_explicit_confirmation(self):
        header = ATTR.replace('<beats>2</beats>', '<beats>4</beats>')
        xml = (f'<score-partwise><part id="P1"><measure number="1">{header}{note("C4", 16, "whole")}</measure>'
               f'<measure number="2">{note("D4", 12, "half", other="<dot/>")}</measure>'
               f'<measure number="3">{note("E4", 16, "whole")}</measure></part></score-partwise>')
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None, review_source=True)
        report = {'measures': [], 'warnings': []}
        with self.assertRaisesRegex(importer.ImportError, 'Reconocidas 3 negras de 4'):
            importer.convert(importer.xml_root(xml.encode()), args, report)
        self.assertEqual(report['partial_candidate'], {'index': 1, 'part': 'P1', 'label': '2', 'beats': 3, 'nominal': 4})
        # The review report carries the metre, so a missing final figure is not hidden by a uniformly short bar.
        self.assertEqual([(m['nominal_exact'], m['implicit']) for m in report['measures']], [([4, 1], False)] * 3)
        marked = xml.replace('<measure number="2">', '<measure number="2" implicit="yes">')
        marked_report = {'measures': [], 'warnings': []}
        partial = importer.convert(importer.xml_root(marked.encode()), args, marked_report)
        self.assertTrue(marked_report['measures'][1]['implicit'])
        self.assertEqual(partial['partialBars'], [{'bar': 2, 'beats': 3}])
        self.assertEqual(partial['rh'], 'C4w | D4h. | E4w')
        args.partials = {'1': report['partial_candidate']}
        self.assertEqual(importer.convert(importer.xml_root(xml.encode()), args, {'measures': [], 'warnings': []}), partial)
        args.partials['1']['target'] = {'sha256': 'reading', 'part': 'P1', 'id': 'm2'}
        bound = {'measures': [], 'warnings': [], 'musicxml_sha256': 'reading'}
        self.assertEqual(importer.convert(importer.xml_root(xml.encode()), args, bound), partial)
        args.partials['1']['target']['id'] = 'm1'
        with self.assertRaisesRegex(importer.ImportError, 'otro MusicXML, parte o compás'):
            importer.convert(importer.xml_root(xml.encode()), args, {**bound, 'measures': [], 'warnings': []})

    def test_wedge_stop_is_matched_by_staff_and_number(self):
        xml = FIXTURE.replace('<wedge type="stop" number="2"/></direction-type><staff>1</staff>',
                              '<wedge type="stop" number="2"/></direction-type><staff>2</staff>')
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None)
        report = {'measures': [], 'warnings': []}
        song = importer.convert(importer.xml_root(xml.encode()), args, report)
        self.assertNotIn('wedges', song)
        self.assertEqual({w['measure'] for w in report['warnings'] if '<wedge' in w.get('musicxml', '')}, {'10', '11'})

    def test_compound_time_changes_and_confirmed_initial_meter_keep_exact_durations(self):
        missing_meter = ATTR.replace('<time><beats>2</beats><beat-type>4</beat-type></time>', '')
        xml = (f'<score-partwise><part id="P1"><measure number="1">{missing_meter}'
               f'{note("C4", 6, "quarter", other="<dot/>") * 4}</measure>'
               '<measure number="2"><attributes><time><beats>9</beats><beat-type>8</beat-type></time></attributes>'
               f'{note("D4", 6, "quarter", other="<dot/>") * 3}</measure></part></score-partwise>')
        args = SimpleNamespace(title=None, part=None, level=2, meter='12/8', key=None, pickup=None, tempo=None)
        report = {'measures': [], 'warnings': []}
        song = importer.convert(importer.xml_root(xml.encode()), args, report)
        self.assertEqual(song['time'], [12, 8])
        self.assertEqual(song['changes'], [{'bar': 2, 'time': [9, 8]}])
        self.assertEqual(song['rh'], 'C4q. C4q. C4q. C4q. | D4q. D4q. D4q.')
        short = xml.replace(note('D4', 6, 'quarter', other='<dot/>') * 3, note('D4', 6, 'quarter', other='<dot/>') * 2)
        with self.assertRaisesRegex(importer.ImportError, 'Reconocidas 3 negras de 9/2'):
            importer.convert(importer.xml_root(short.encode()), args, {'measures': [], 'warnings': []})

    def test_unmatched_slurs_do_not_invent_endpoints(self):
        xml = FIXTURE.replace('<slur type="stop"/>', '<slur type="stop" number="3"/>')
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None)
        report = {'measures': [], 'warnings': []}
        song = importer.convert(importer.xml_root(xml.encode()), args, report)
        self.assertNotIn('slurs', song)
        warnings = {w['measure']: w['message'] for w in report['warnings'] if '<slur' in w.get('musicxml', '')}
        self.assertIn('sin un final reconocido', warnings['10'])
        self.assertIn('sin pareja inequívoca', warnings['11'])

    def test_short_measure_with_an_outgoing_tie_is_not_replaceable(self):
        tied = note('C4', 4, 'quarter', other='<tie type="start"/>')
        xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}'
               f'{tied}'
               '</measure></part></score-partwise>')
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None,
                               tempo=None, review_source=True)
        report = {'measures': [], 'warnings': []}
        with self.assertRaisesRegex(importer.ImportError, 'Reconocidas 1 negras de 2'):
            importer.convert(importer.xml_root(xml.encode()), args, report)
        self.assertNotIn('repair', report)

    def test_pdf_page_mapping_requires_all_page_breaks(self):
        measures = importer.xml_root(b'<part><measure/><measure/><measure><print new-page="yes"/></measure></part>').findall('measure')
        self.assertEqual(importer.measure_pages(measures, [8, 10]), {0: 8, 1: 8, 2: 10})
        self.assertEqual(importer.measure_pages(measures, [8, 9, 10]), {})

    def test_failed_measure_reports_partial_notes_and_cached_retry_keeps_source(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            source = folder / 'original.pdf'
            source.write_bytes(b'Not a PDF: must not be rasterized')
            cache = folder / 'existing.musicxml'
            cache.write_text(FIXTURE.replace('<beats>2</beats>', '<beats>3</beats>'), encoding='utf-8')
            args = SimpleNamespace(title='Revisión', part=None, level=2, meter=None, key=None, pickup=None,
                                   tempo=None, review_source=True, override_header=True,
                                   cached_xml=cache, cached_pages=[4], audiveris=sys.executable, pages='4',
                                   cached_profile={'adaptive': True})
            args.cached_fingerprint = importer.recognition_fingerprint(source, args.pages, args.audiveris, args.cached_profile)
            blocked = folder / 'blocked'
            blocked.mkdir()
            with self.assertRaisesRegex(importer.ImportError, 'Reconocidas 2 negras de 3'):
                importer.make_draft(source, args, blocked)
            report = json.loads((blocked / 'revision.json').read_text(encoding='utf-8'))
            self.assertEqual((report['stage'], report['blocked_measure'], report['measures'][0]['page']), ('musicxml', 0, 4))
            self.assertTrue(report['measures'][0]['notes'])
            self.assertEqual([(m['source'], m['oido']) for m in report['measures']], [('10', None), ('11', None)])
            self.assertTrue(report['measures'][1]['notes'])
            self.assertFalse((blocked / 'borrador.json').exists())
            report['measures'] = report['measures'][:1]
            report.pop('measure_preview_complete')
            (blocked / 'revision.json').write_text(json.dumps(report), encoding='utf-8')
            preview = json.loads(subprocess.check_output([sys.executable, str(ROOT / 'tools' / 'score-worker.py'),
                                                          'legacy-preview', str(blocked / 'original.musicxml')]))
            self.assertEqual([(m['source'], m['page'], m['oido']) for m in preview['measures']],
                             [('10', 4, None), ('11', 4, None)])
            self.assertEqual([(n['onset'], n['duration']) for n in preview['measures'][1]['notes']],
                             [(0, 1), (1, 1), (0, 2)])
            corrected = folder / 'corrected'
            corrected.mkdir()
            args.meter = 2
            args.tempo = 100
            report = importer.make_draft(source, args, corrected)
            self.assertTrue(report['reused_musicxml'])
            self.assertEqual((corrected / 'original.musicxml').read_bytes(), cache.read_bytes())
            draft = json.loads((corrected / 'borrador.json').read_text(encoding='utf-8'))
            self.assertEqual((draft['bpm'], draft['time']), (100, [2, 4]))
            source.write_bytes(b'New source')
            stale = folder / 'stale'
            stale.mkdir()
            with self.assertRaisesRegex(importer.ImportError, 'No se pudo leer el PDF'):
                importer.make_draft(source, args, stale)
            stale_report = json.loads((stale / 'revision.json').read_text(encoding='utf-8'))
            self.assertNotIn('reused_musicxml', stale_report)
            self.assertNotEqual(stale_report['fingerprint'], args.cached_fingerprint)

    def test_fingerprint_tracks_requested_pages_and_recognition_configuration(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            source, executable = folder / 'score.pdf', folder / 'audiveris.exe'
            source.write_bytes(b'input')
            executable.write_bytes(b'engine A')
            profile = {'dpi': 300}
            before = importer.recognition_fingerprint(source, '1', executable, profile)
            self.assertNotEqual(before, importer.recognition_fingerprint(source, '2', executable, profile))
            self.assertNotEqual(before, importer.recognition_fingerprint(source, '1', executable, {'dpi': 400}))
            stat = executable.stat()
            executable.write_bytes(b'engine B')
            importer.os.utime(executable, ns=(stat.st_atime_ns, stat.st_mtime_ns))
            self.assertNotEqual(before, importer.recognition_fingerprint(source, '1', executable, profile))

    def test_recognition_ranks_recoverability_and_coverage_not_note_count(self):
        def trial(bars, notes, broken, valid=False):
            return {'structure': {'bars': bars, 'notes': notes, 'broken': broken, 'missing': 0}, 'valid': valid,
                    'entry': 'export.mxl' if bars else None}
        baseline = trial(30, 280, 3)
        repaired = trial(30, 263, 0, True)
        fewer_errors = trial(30, 250, 1)
        shorter = trial(28, 280, 0)
        self.assertIs(importer.choose_recognition([baseline, shorter, fewer_errors]), fewer_errors)
        self.assertIs(importer.choose_recognition([baseline, shorter, repaired]), repaired)
        self.assertIs(importer.choose_recognition([baseline, shorter]), baseline)
        unusable = {**trial(0, 0, 0), 'report': {'failed_pages': [1, 2]}}
        parts = {**trial(0, 0, 0), 'entry': 'parts.mxl'}
        fragments = {**trial(0, 0, 0), 'report': {'exports': [{'file': 'segment.mxl'}]}}
        self.assertIs(importer.choose_recognition([unusable, fragments]), fragments)
        self.assertIs(importer.choose_recognition([unusable, fragments, parts]), parts)
        sound = {**trial(1, 1, 0, True), 'signature': [('c',)]}
        added = {**trial(1, 2, 0, True), 'signature': [('c', 'e')]}
        changed = {**trial(1, 2, 0, True), 'signature': [('d', 'e')]}
        self.assertIs(importer.choose_recognition([sound, added]), sound)
        self.assertIs(importer.choose_recognition([sound, changed, dict(changed)]), sound)
        self.assertIs(importer.choose_recognition([sound, added, dict(added)]), added)

    def test_movement_provenance_preserves_overlapping_pages(self):
        log = ('| Exporting sheet(s): [#1#2#3]\n| Score gray.mvt1 exported to gray.mxl\n'
               '| Exporting sheet(s): [#3#4]\n| Score gray.mvt2 exported to gray2.mxl\n')
        self.assertEqual(importer.export_provenance(log, [Path('gray.mvt1.mxl'), Path('gray.mvt2.mxl'),
                                                         Path('unmatched.mxl')], [31, 32, 33, 34]),
                         [{'file': 'gray.mvt1.mxl', 'pages': [31, 32, 33]},
                          {'file': 'gray.mvt2.mxl', 'pages': [33, 34]}, {'file': 'unmatched.mxl', 'pages': None}])

    def test_adaptive_stops_on_reviewable_draft_and_targets_known_failed_pages(self):
        xml = f'<score-partwise><part id="P1"><measure number="1">{ATTR}{note("C4", 8, "half")}</measure></part></score-partwise>'
        options = SimpleNamespace(part=None, pages='7-8', level=2, title=None, tempo=None, pickup=None, meter=None, key=None)
        for failed in (False, True):
            with self.subTest(failed=failed), tempfile.TemporaryDirectory() as tmp:
                workspace = Path(tmp)
                calls = []

                def recognize(pdf, pages, executable, folder, dpi, report, adjusted, *rest):
                    calls.append((folder.name, adjusted))
                    report['pages'] = [7, 8]
                    if failed and not adjusted:
                        report['failed_pages'] = [8]
                        raise importer.ImportError('No systems')
                    export = folder / 'score.musicxml'
                    export.write_text(xml, encoding='utf-8')
                    return export, [7, 8]

                with patch.object(importer, 'run_audiveris', side_effect=recognize):
                    report = {'warnings': []}
                    importer.adaptive_recognition(workspace / 'source.pdf', options, 'audiveris', workspace, report)
                self.assertEqual(calls, [('omr-vector', None)] + ([('omr-contrast', [8])] if failed else []))
                self.assertEqual(report['strategies'][-1]['classification'], 'review')

    def test_recognition_policy_distinguishes_transcription_from_missing_staves(self):
        self.assertEqual(importer.recovery_modes({'transcription_failed_pages': [3]}),
                         ('vector250', 'contrast', 'binary'))
        self.assertEqual(importer.recovery_modes({'failed_pages': [3]}), ('contrast', 'binary'))
        candidate = {'valid': True, 'structure': {'broken': 0, 'missing': 1}, 'report': {}}
        self.assertFalse(importer.usable_recognition(candidate))

    def test_ocr_metronome_truncated_sound_is_tentatively_recovered(self):
        for rate, sound, bpm in [('1oo', '1', 100), ('7o', '7', 70), ('1oo', '92', 92),
                                 ('7o', '10', 10), ('70–80', 'invalid', None)]:
            with self.subTest(rate=rate, sound=sound):
                warnings = []
                direction = importer.ET.fromstring(f'<direction><direction-type><metronome><beat-unit>quarter</beat-unit>'
                                                   f'<per-minute>{rate}</per-minute></metronome></direction-type>'
                                                   f'<sound tempo="{sound}"/></direction>')
                self.assertEqual(importer.direction_tempo(direction, lambda s, _: warnings.append(s)), bpm)
                self.assertTrue(warnings)

    def test_six_eight_retains_written_meter_and_dotted_tempo(self):
        attributes = ATTR.replace('<beats>2</beats><beat-type>4</beat-type>', '<beats>6</beats><beat-type>8</beat-type>')
        music = f'''<score-partwise><part id="P1"><measure number="1">{attributes}
        <direction><direction-type><metronome><beat-unit>quarter</beat-unit><beat-unit-dot/>
        <per-minute>60</per-minute></metronome></direction-type></direction>
        {''.join(note(p, 2, 'eighth') for p in ('C4', 'D4', 'E4', 'F4', 'G4', 'A4'))}
        </measure></part></score-partwise>'''
        args = SimpleNamespace(title=None, part=None, level=2, meter=None, key=None, pickup=None, tempo=None)
        report = {'measures': [], 'warnings': []}
        song = importer.convert(importer.xml_root(music.encode()), args, report)
        self.assertEqual(song['time'], [6, 8])
        self.assertEqual(song['bpm'], 90)
        self.assertEqual(song['rh'], 'C4e D4e E4e F4e G4e A4e')

    def test_pages_checked_and_not_reordered(self):
        self.assertEqual(importer.parse_pages('2, 4-6', 6), [2, 4, 5, 6])
        for text in ('0', '2-1', '4,3', '2,2', '7'):
            with self.subTest(text=text), self.assertRaises(importer.ImportError):
                importer.parse_pages(text, 6)

    def test_compressed_draft_review_validation_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = tmp / 'score.mxl'
            with zipfile.ZipFile(source, 'w') as z:
                z.writestr('META-INF/container.xml', '<container xmlns="urn:x"><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>')
                z.writestr('score.xml', FIXTURE)
            data = tmp / 'data'

            def cli(*args):
                return subprocess.run([sys.executable, str(SCRIPT), *map(str, args), '--data-dir', str(data)],
                                      encoding='utf-8', capture_output=True)

            result = cli('draft', source)
            self.assertEqual(result.returncode, 0, result.stderr)
            folder = next((data / 'imports').iterdir())
            draft = folder / 'borrador.json'
            song = json.loads(draft.read_text(encoding='utf-8'))
            self.assertEqual(song['rh'], 'C5q@mB4 D5q~ | D5q rq')
            self.assertEqual(song['rh2'], 'G4h%tenuto | rh')
            self.assertEqual(song['lh'], 'C3h | E3h')
            self.assertEqual(song['tempoChanges'], [{'bar': 1, 'beat': 2, 'bpm': 100}])
            self.assertEqual(song['tempoDirections'], [{'bar': 1, 'kind': 'rubato'}])
            self.assertEqual(song['dynamics'], [{'bar': 1, 'beat': 2, 'kind': 'pp'}])
            self.assertEqual(song['slurs'], [{'hand': 'right', 'voice': 1, 'side': 'above',
                                              'start': {'bar': 1, 'beat': 1}, 'end': {'bar': 2, 'beat': 1}}])
            self.assertEqual(song['wedges'], [{'hand': 'right', 'kind': 'crescendo',
                                               'start': {'bar': 1, 'beat': 2}, 'end': {'bar': 2, 'beat': 3}}])
            review = json.loads((folder / 'revision.json').read_text(encoding='utf-8'))
            self.assertTrue(review['draft_valid'])
            self.assertEqual(review['measures'], [{'source': '10', 'oido': 1, 'index': 0}, {'source': '11', 'oido': 2, 'index': 1}])
            self.assertFalse(any('<pp' in w.get('musicxml', '') for w in review['warnings']))
            self.assertFalse(any('<slur' in w.get('musicxml', '') for w in review['warnings']))
            self.assertEqual(song['repeats'], [{'from': 1, 'to': 2, 'times': 2, 'explicitStart': False}])
            self.assertTrue(any('Coteja las pasadas' in w['message'] for w in review['warnings']))
            self.assertFalse((data / 'songs').exists())
            result = cli('install', draft, '--name', 'estudio')
            self.assertEqual(result.returncode, 0, result.stderr)
            installed = data / 'songs' / 'estudio.json'
            self.assertEqual(installed.read_bytes(), draft.read_bytes())
            draft.write_text(FIXTURE, encoding='utf-8')
            self.assertNotEqual(cli('install', draft, '--name', 'otro').returncode, 0)
            self.assertFalse((data / 'songs' / 'otro.json').exists())
            self.assertNotEqual(cli('install', installed, '--name', 'estudio').returncode, 0)
            self.assertEqual(json.loads(installed.read_text(encoding='utf-8')), song)

    def test_measure_error_is_located_and_never_rounded(self):
        args = SimpleNamespace(part=None, title=None, tempo=None, level=2, meter=None, key=None, pickup=None)
        report = {'measures': [], 'warnings': []}
        broken = FIXTURE.replace('<duration>4</duration><voice>1</voice><type>quarter</type>',
                                 '<duration>3</duration><voice>1</voice><type>quarter</type>', 1)
        with self.assertRaisesRegex(importer.ImportError, r'Compás MusicXML 10.*3/4'):
            importer.convert(importer.xml_root(broken.encode()), args, report)
        with self.assertRaisesRegex(importer.ImportError, 'entidades'):
            importer.xml_root('<!DOCTYPE test [<!ENTITY hello "hola">]><test>&hello;</test>'.encode('utf-16'))

    def test_implicit_pickup_keeps_the_written_tempo_position(self):
        args = SimpleNamespace(part=None, title=None, tempo=None, level=2, meter=None, key=None, pickup=None)
        report = {'measures': [], 'warnings': []}
        xml = f'''<score-partwise><part id="P1"><measure number="0" implicit="yes">{ATTR}
        {note('C5', 1, '16th')}
        <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type></direction>
        {note('D5', 1, '16th')}
        </measure><measure number="1">{note('E5', 8, 'half')}</measure></part></score-partwise>'''
        song = importer.convert(importer.xml_root(xml.encode()), args, report)
        self.assertEqual(song['pickup'], 0.5)
        self.assertEqual(song['rh'], 'C5s D5s | E5h')
        self.assertEqual(song['tempoChanges'], [{'bar': 0, 'beat': 2.75, 'bpm': 90}])

    def test_batch_keeps_order_and_records_failures_without_installing(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            (tmp / 'estudio.xml').write_text(FIXTURE, encoding='utf-8')
            manifest = tmp / 'lote.json'
            entries = [{'name': 'primera', 'title': 'Primera', 'input': 'falta.pdf', 'pages': '8'},
                       {'name': 'segunda', 'title': 'Segunda', 'input': 'estudio.xml'}]
            manifest.write_text(json.dumps(entries), encoding='utf-8')
            data = tmp / 'data'
            cmd = [sys.executable, str(SCRIPT), 'batch', str(manifest), '--data-dir', str(data)]
            self.assertEqual(subprocess.run([*cmd, '--list'], capture_output=True).returncode, 1)
            self.assertFalse(data.exists())
            result = subprocess.run(cmd, encoding='utf-8', capture_output=True)
            self.assertEqual(result.returncode, 1, result.stderr)
            folder = next((data / 'imports').iterdir())
            summary = json.loads((folder / 'resumen.json').read_text(encoding='utf-8'))
            self.assertEqual([s['name'] for s in summary], ['primera', 'segunda'])
            self.assertIn('falta.pdf', summary[0]['error'])
            self.assertNotIn('draft', summary[0])
            for s in summary:
                self.assertTrue((folder / s['report']).is_file())
            self.assertEqual(json.loads((folder / summary[1]['draft']).read_text(encoding='utf-8'))['title'], 'Segunda')
            self.assertFalse((data / 'songs').exists())
            entries[1]['name'] = entries[0]['name']
            manifest.write_text(json.dumps(entries), encoding='utf-8')
            result = subprocess.run(cmd, encoding='utf-8', capture_output=True)
            self.assertIn('duplicado', result.stderr)
            self.assertEqual(list((data / 'imports').iterdir()), [folder])


if __name__ == '__main__':
    unittest.main()
