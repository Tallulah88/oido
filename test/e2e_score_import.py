"""Real Edge and Audiveris import test with a public-domain PDF and synthetic MusicXML."""
import argparse
from collections import deque
from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from threading import Thread
import time
from types import SimpleNamespace
from urllib.parse import urljoin
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET

from playwright.sync_api import expect, sync_playwright

import fixtures
from e2e_songs import start
from e2e_pieces import press
from import_score_test import ATTR, BACK, FIXTURE, importer as score_importer, note
from score_midi_test import make_midi

ROOT = Path(__file__).resolve().parents[1]


def inject_discrepancy_fixture(work, job_id):
    """Make a controlled alternative reading from the recognized source for GUI workflow testing."""
    jobs = work / 'data' / 'imports' / 'gui' / 'jobs'
    state_path = jobs / job_id / 'state.json'
    state = json.loads(state_path.read_text(encoding='utf-8'))
    folder = jobs / job_id / state['folder']
    report_path = folder / 'revision.json'
    report = json.loads(report_path.read_text(encoding='utf-8'))
    export = folder / report['musicxml']
    root = ET.parse(export).getroot()
    measures = root.find('part').findall('measure')

    def safe_measure(measure):
        return (all(int(key.findtext('fifths') or 0) == 0 for key in measure.findall('attributes/key')) and
                not any(note.find('accidental') is not None or
                        (note.findtext('pitch/alter') and int(note.findtext('pitch/alter')) != 0)
                        for note in measure.findall('note')))

    def staff_notes(measure, staff='1'):
        return [note for note in measure.findall('note')
                if note.find('pitch') is not None and note.findtext('staff', '1') == staff]

    first, second = staff_notes(measures[0])[0], staff_notes(measures[1])[0]
    original_tie_pitch = deepcopy(first.find('pitch'))
    second.remove(second.find('pitch'))
    second.insert(0, original_tie_pitch)
    for note, tie_kind in ((first, 'start'), (second, 'stop')):
        duration_at = list(note).index(note.find('duration')) + 1
        note.insert(duration_at, ET.Element('tie', type=tie_kind))
        notations = note.find('notations')
        if notations is None:
            notations = ET.SubElement(note, 'notations')
        ET.SubElement(notations, 'tied', type=tie_kind)

    measure = measures[0]
    if not safe_measure(measure):
        raise AssertionError('The synthetic control bar must use natural pitches with no key signature.')
    target = next((note for note in staff_notes(measure, '2')
                   if not note.findall('tie') and not note.findall('notations/tied')), None)
    if target is None:
        raise AssertionError('No unlinked source note is available for the crosscheck control.')
    pitch = target.find('pitch')
    source_step = pitch.findtext('step')
    target_step = {'C': 'D', 'D': 'E', 'E': 'F', 'F': 'G', 'G': 'A', 'A': 'B', 'B': 'C'}[source_step]
    notations = target.find('notations')
    if notations is None:
        notations = ET.SubElement(target, 'notations')
    articulations = ET.SubElement(notations, 'articulations')
    ET.SubElement(articulations, 'staccato')
    ornaments = ET.SubElement(notations, 'ornaments')
    ET.SubElement(ornaments, 'trill-mark')
    technical = ET.SubElement(notations, 'technical')
    ET.SubElement(technical, 'fingering').text = '2'

    direction = ET.Element('direction')
    ET.SubElement(ET.SubElement(direction, 'direction-type'), 'words').text = 'dolce'
    ET.SubElement(ET.SubElement(direction, 'direction-type'), 'dynamics').append(ET.Element('p'))
    measure = measures[0]
    insert_at = next((i + 1 for i, child in enumerate(measure) if child.tag == 'attributes'), 0)
    measure.insert(insert_at, direction)

    primary_data = ET.tostring(root, encoding='utf-8', xml_declaration=True)
    export.write_bytes(primary_data)
    primary_hash = sha256(primary_data).hexdigest()
    secondary = deepcopy(root)
    secondary_target = secondary.findall('part')[0].findall('measure')[0].findall('note')[
        measures[0].findall('note').index(target)]
    secondary_pitch = secondary_target.find('pitch')
    secondary_pitch.find('step').text = target_step
    secondary_data = ET.tostring(secondary, encoding='utf-8', xml_declaration=True)
    second_path = folder / 'second-homr.musicxml'
    second_path.write_bytes(secondary_data)

    spec = importlib.util.spec_from_file_location('score_crosscheck_e2e', ROOT / 'tools' / 'score-crosscheck.py')
    crosscheck = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(crosscheck)
    check = crosscheck.crosscheck(root, secondary, primary_sha=primary_hash,
                                  secondary_sha=sha256(secondary_data).hexdigest())
    unit = next((item for item in check['units'] if item['bar'] == 0 and item['staff'] == 2), None)
    if not unit or not unit.get('patches'):
        raise AssertionError((unit, check['summary']))
    report['musicxml_sha256'] = primary_hash
    report['review_document']['sha256'] = primary_hash
    report['crosscheck'] = check
    report['second_reading'] = {'engine': 'homr', 'status': 'ready', 'musicxml': second_path.name,
                                'musicxml_sha256': check['secondary_sha256'], 'raster_dpi': 200}
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return {'job_id': job_id, 'title': state['title'], 'bar': 0, 'staff': 2, 'source_step': source_step,
            'target_step': target_step, 'target_octave': int(pitch.findtext('octave')),
            'target_ordinal': next(i for i, note in enumerate(measures[0].findall('note')) if note is target),
            'tie_pitch': original_tie_pitch.findtext('step'), 'old_folder': state['folder']}


def midi_number(step, octave):
    return (octave + 1) * 12 + {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}[step]


def matching_midi_fixture(pdf, work):
    baseline = work / 'midi-baseline'
    baseline.mkdir()
    spec = importlib.util.spec_from_file_location('score_compare_midi_e2e', ROOT / 'tools' / 'score-compare.py')
    comparison = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(comparison)
    options = SimpleNamespace(compare_engine='copisteria', pages=None, title='MIDI baseline', part=None,
                              level=2, meter=None, key=None, pickup=None, tempo=None, review_source=True,
                              override_header=True,
                              compare_recognize=lambda *args: comparison.recognize(score_importer, *args))
    score_importer.make_draft(pdf.resolve(), options, baseline.resolve())
    report = json.loads((baseline / 'revision.json').read_text(encoding='utf-8'))
    if not report.get('musicxml'):
        raise AssertionError(f'Could not create a Copisteria MIDI fixture: {report.get("error")}')
    root = score_importer.read_score(baseline / report['musicxml'])
    part = root.findall('part')[0]
    groups = score_importer.score_midi._score_groups(root, part.get('id'))
    attacks = [(int(group['onset'] * 480), note['pitch'], 180)
               for group in groups for note in group['notes']]
    natural = {0, 2, 4, 5, 7, 9, 11}
    candidate = next(((group, event) for group in groups for event in group['notes']
                      if event['key_fifths'] == 0 and
                      not event['accidental'] and not event['tie'] and event['pitch'] % 12 in natural and
                      any(21 <= event['pitch'] + offset <= 108 and (event['pitch'] + offset) % 12 in natural
                          and event['pitch'] + offset not in {note['pitch'] for note in group['notes']}
                          for offset in (2, -2))), None)
    if candidate is None:
        sample = [(group['bar'], group['onset'], group['notes']) for group in groups[:6]]
        raise AssertionError(f'No unambiguous natural note is available for the MIDI correction control: '
                             f'{report.get("error")} / {sample!r}')
    group, event = candidate
    target = next(event['pitch'] + offset for offset in (2, -2)
                  if 21 <= event['pitch'] + offset <= 108 and (event['pitch'] + offset) % 12 in natural)
    tick = int(group['onset'] * 480)
    attack_index = next(i for i, attack in enumerate(attacks) if attack[:2] == (tick, event['pitch']))
    attacks[attack_index] = (tick, target, 180)
    midi_file = work / 'same-arrangement.mid'
    midi_file.write_bytes(make_midi(attacks))
    source_note = part.findall('measure')[group['bar']].findall('note')[event['ordinal']]
    target_step = score_importer.score_midi.NATURAL_BY_CLASS[target % 12]
    target_octave = target // 12 - 1
    return {'path': midi_file, 'bar': group['bar'], 'event': event['ordinal'],
            'source_step': source_note.findtext('pitch/step'), 'source_octave': int(source_note.findtext('pitch/octave')),
            'target_step': target_step, 'target_octave': target_octave, 'target_midi': target}


def run_midi_assisted_workflow(url, work, headed, screenshots=None):
    from omr_reference_probe import render

    xml, pdf = work / 'midi-control.musicxml', work / 'midi-control.pdf'
    bars = ''.join(f'<measure number="{i}">{ATTR if i == 1 else ""}'
                   f'{note(pitch, 8, "half")}<backup><duration>8</duration></backup>'
                   f'{note("C3", 8, "half", staff=2)}</measure>'
                   for i, pitch in enumerate(('C4', 'D4', 'E4', 'F4'), 1))
    xml.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                   f'</score-part></part-list><part id="P1">{bars}</part></score-partwise>', encoding='utf-8')
    assert render(xml, pdf) == 1
    fixture = matching_midi_fixture(pdf, work)

    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(viewport={'width': 1366, 'height': 900}, permissions=['midi', 'midi-sysex'])
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        page.locator('[data-import-files]').set_input_files(str(pdf))
        page.locator('[data-import-source]').select_option(label='midi-control.pdf · 1 páginas')
        page.locator('[data-import-midi-files]').set_input_files(str(fixture['path']))
        expect(page.locator('[data-import-midi-source] option').filter(has_text='same-arrangement.mid')).to_have_count(1)
        page.locator('[data-import-midi-source]').select_option(label='same-arrangement.mid')
        page.get_by_label('Título', exact=True).fill('Control de MIDI asistido')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        row = page.locator('[data-import-jobs] li').filter(has_text='Control de MIDI asistido')
        expect(row.get_by_role('button', name='Revisar')).to_be_visible(timeout=90_000)
        fixture['job_id'] = row.locator('[data-action="review"]').get_attribute('data-job')
        fixture['title'] = 'Control de MIDI asistido'

        def review():
            return page.request.get(url + f"/api/score-import/jobs/{fixture['job_id']}/review").json()

        def job_state():
            path = work / 'data' / 'imports' / 'gui' / 'jobs' / fixture['job_id']
            state = json.loads((path / 'state.json').read_text(encoding='utf-8'))
            report = json.loads((path / state['folder'] / 'revision.json').read_text(encoding='utf-8'))
            return path, state, report

        def wait_reanalysis(old_folder):
            deadline = time.monotonic() + 120
            while time.monotonic() < deadline:
                status = page.request.get(url + '/api/score-import/jobs').json()
                job = next(item for item in status if item['id'] == fixture['job_id'])
                if job['folder'] != old_folder and job['status'] in ('revisar', 'error'):
                    return
                page.wait_for_timeout(400)
            raise AssertionError('The MIDI correction history did not finish its reanalysis.')

        before = review()
        verification = before['report'].get('midi_verification', {})
        assert verification.get('status') == 'aligned', verification
        incident = next((item for item in before['incidents']
                         if item.get('cause') == 'midi' and item['index'] == fixture['bar']), None)
        assert incident and incident.get('proposal'), before['incidents']
        assert incident['proposal']['step'] == fixture['target_step'], incident

        row.get_by_role('button', name='Revisar').click()
        issue = page.locator('[data-review-crosscheck]')
        for _ in range(len(before['incidents']) + 1):
            if issue.is_visible() and 'cotejo con MIDI' in (issue.text_content() or ''):
                break
            page.locator('[data-review-next-issue]').click()
        expect(issue).to_contain_text('MIDI')
        expect(issue).to_contain_text(fixture['target_step'])
        proposal = page.locator('[data-review-proposal]')
        expect(proposal).to_be_visible()
        expect(proposal).to_contain_text('propuesta MIDI')
        old_folder = job_state()[1]['folder']
        proposal.click()
        wait_reanalysis(old_folder)
        expect(page.locator('[data-import-message]')).to_contain_text('Altura guardada', timeout=120_000)
        corrected = review()
        reviewed_note = corrected['report']['measures'][fixture['bar']]['notes'][fixture['event']]
        assert (reviewed_note['step'], int(reviewed_note['octave'])) == (
            fixture['target_step'], fixture['target_octave']), reviewed_note
        assert not [item for item in corrected['incidents'] if item.get('cause') == 'midi'], corrected['incidents']

        jobs, state, report = job_state()
        primary = score_importer.read_score(jobs / state['folder'] / report['musicxml'])
        document, _, deferred, _ = score_importer.document.materialize_document(
            primary, {'sha256': report['musicxml_sha256'], 'part': report['preview_part']},
            repairs=state['options'].get('repairs'), edits=state['options'].get('note_edits'),
            bound_source=state['options'].get('note_edit_source'), projection_edits=state.get('projectionEdits', ()))
        assert not deferred
        document_note = document.find('part').findall('measure')[fixture['bar']].findall('note')[fixture['event']]
        assert (document_note.findtext('pitch/step'), int(document_note.findtext('pitch/octave'))) == (
            fixture['target_step'], fixture['target_octave'])
        document_toggle = page.locator('[data-review-document-toggle]')
        if document_toggle.get_attribute('aria-expanded') == 'false':
            document_toggle.click()
        expect(page.locator('[data-review-document-image] img')).to_be_visible()
        expect(page.locator('[data-review-document-status]')).to_contain_text('MusicXML guardado')
        if screenshots:
            screenshots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=screenshots / 'oido-midi-document.png', full_page=True)
        page.get_by_role('button', name='Ver partitura de práctica').click()
        expect(page.locator('[data-review-score] svg')).to_be_visible()
        expect(page.locator(f'[data-review-score] [data-notes~="{fixture["target_midi"]}"]')).to_have_count(1)

        page.get_by_role('button', name='Volver al lote').click()
        row.get_by_role('button', name='Revisar').click()
        assert review()['report']['measures'][fixture['bar']]['notes'][fixture['event']]['step'] == fixture['target_step']
        old_folder = job_state()[1]['folder']
        page.get_by_role('button', name='Deshacer altura').click()
        wait_reanalysis(old_folder)
        expect(page.get_by_role('button', name='Rehacer altura')).to_be_enabled(timeout=30_000)
        undone = review()
        assert undone['report']['measures'][fixture['bar']]['notes'][fixture['event']]['step'] == fixture['source_step']
        assert any(item.get('cause') == 'midi' for item in undone['incidents']), undone['incidents']
        old_folder = job_state()[1]['folder']
        page.get_by_role('button', name='Rehacer altura').click()
        wait_reanalysis(old_folder)
        redone = review()
        assert redone['report']['measures'][fixture['bar']]['notes'][fixture['event']]['step'] == fixture['target_step']
        assert not [item for item in redone['incidents'] if item.get('cause') == 'midi'], redone['incidents']
        if errors:
            raise AssertionError(errors)
    return fixture


def verify_restarted_midi(url, fixture, headed, screenshots=None):
    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(viewport={'width': 1366, 'height': 900}, permissions=['midi', 'midi-sysex'])
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        row = page.locator('[data-import-jobs] li').filter(has_text=fixture['title'])
        row.get_by_role('button', name='Revisar').click(timeout=30_000)
        result = page.request.get(url + f"/api/score-import/jobs/{fixture['job_id']}/review").json()
        reviewed_note = result['report']['measures'][fixture['bar']]['notes'][fixture['event']]
        assert (reviewed_note['step'], int(reviewed_note['octave'])) == (
            fixture['target_step'], fixture['target_octave']), reviewed_note
        assert result['report']['midi_verification']['status'] == 'aligned'
        assert not [item for item in result['incidents'] if item.get('cause') == 'midi'], result['incidents']
        document_toggle = page.locator('[data-review-document-toggle]')
        if document_toggle.get_attribute('aria-expanded') == 'false':
            document_toggle.click()
        expect(page.locator('[data-review-document-image] img')).to_be_visible()
        page.get_by_role('button', name='Ver partitura de práctica').click()
        expect(page.locator('[data-review-score] svg')).to_be_visible()
        expect(page.locator(f'[data-review-score] [data-notes~="{fixture["target_midi"]}"]')).to_have_count(1)
        if screenshots:
            page.screenshot(path=screenshots / 'oido-midi-persisted.png', full_page=True)


def two_hands_fixture(work):
    """A piano piece engraved as two independent one-staff parts, with a multitrack MIDI whose hands are slightly late."""
    from omr_reference_probe import render
    import struct

    def bars(pitches, clef, last):
        out = ''
        for i, pitch in enumerate(pitches, 1):
            attrs = ('<attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>4</beats>'
                     f'<beat-type>4</beat-type></time><clef><sign>{clef[0]}</sign><line>{clef[1]}</line></clef></attributes>'
                     if i == 1 else '')
            out += f'<measure number="{i}">{attrs}{note(pitch, 8, "half")}{note(last, 8, "half")}</measure>'
        return out

    right, left = ['E5', 'G5', 'A5', 'F5'], ['C3', 'D3', 'E3', 'F3']
    xml, pdf = work / 'two-hands.musicxml', work / 'two-hands.pdf'
    xml.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part>'
                   '<score-part id="P2"><part-name>Piano</part-name></score-part></part-list>'
                   f'<part id="P1">{bars(right, ("G", 2), "C5")}</part>'
                   f'<part id="P2">{bars(left, ("F", 4), "G2")}</part></score-partwise>', encoding='utf-8')
    assert render(xml, pdf) == 1

    def vlq(value):
        out = [value & 0x7f]
        value >>= 7
        while value:
            out.insert(0, (value & 0x7f) | 0x80)
            value >>= 7
        return bytes(out)

    def track(attacks, tempo=False):
        events = [(0, b'\xff\x51\x03' + (500000).to_bytes(3, 'big'))] if tempo else []
        for tick, pitch in attacks:
            events += [(tick, bytes((0x90, pitch, 80))), (tick + 900, bytes((0x80, pitch, 0)))]
        events.sort(key=lambda item: (item[0], item[1][0] == 0x80))
        body, previous = bytearray(), 0
        for tick, event in events:
            body += vlq(tick - previous) + event
            previous = tick
        body += b'\x00\xff\x2f\x00'
        return b'MTrk' + struct.pack('>I', len(body)) + bytes(body)

    right_attacks = [(bar * 1920 + beat * 960, midi_number(pitch[0], int(pitch[1])))
                     for bar, first in enumerate(right) for beat, pitch in enumerate((first, 'C5'))]
    left_attacks = [(bar * 1920 + beat * 960 + 6 + 3 * beat, midi_number(pitch[0], int(pitch[1])))
                    for bar, first in enumerate(left) for beat, pitch in enumerate((first, 'G2'))]
    midi = work / 'two-hands.mid'
    midi.write_bytes(b'MThd' + struct.pack('>IHHH', 6, 1, 3, 480) + track([], True) + track(right_attacks) + track(left_attacks))
    return pdf, midi, right, left


def run_standard_figures_workflow(url, work, headed, screenshots=None):
    """Exact uncommon rests and dotted notes from an existing MusicXML, without optical rerecognition."""
    from omr_reference_probe import render
    source, pdf = work / 'standard-figures.musicxml', work / 'standard-figures.pdf'
    header = ATTR.replace('<divisions>4</divisions>', '<divisions>16</divisions>').replace('<beats>2</beats>', '<beats>4</beats>')
    rests = ''.join(f'<note><rest/><duration>{d}</duration><voice>1</voice><type>{t}</type><staff>1</staff></note>'
                    for d, t in [(1, '64th'), (2, '32nd'), (4, '16th'), (1, '64th')])
    upper = note('C5', 24, 'quarter', other='<dot/>') + rests + note('D5', 32, 'half')
    lower = note('C3', 24, 'quarter', staff=2, other='<dot/>') + note('D3', 8, 'eighth', staff=2) + note('E3', 32, 'half', staff=2)
    source.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                      f'</score-part></part-list><part id="P1"><measure number="17">{header}{upper}'
                      f'<backup><duration>64</duration></backup>{lower}</measure></part></score-partwise>', encoding='utf-8')
    assert render(source, pdf) == 1
    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(viewport={'width': 1366, 'height': 900})
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        page.locator('[data-import-files]').set_input_files(str(source))
        page.locator('[data-import-source]').select_option(label=source.name)
        page.get_by_label('Título', exact=True).fill('Figuras estándar exactas')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        row = page.locator('[data-import-jobs] li').filter(has_text='Figuras estándar exactas')
        expect(row.get_by_role('button', name='Revisar')).to_be_visible(timeout=60_000)
        job = row.locator('[data-action="review"]').get_attribute('data-job')
        data = page.request.get(url + f'/api/score-import/jobs/{job}/review').json()
        assert data['draft']['rh'] == 'C5q. ru rt rs ru D5h', data['draft']
        row.get_by_role('button', name='Revisar').click()
        page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
        expect(page.locator('[data-voice="rh"]')).to_have_value('C5q. ru rt rs ru D5h')
        expect(page.locator('[data-voice="lh"]')).to_have_value('C3q. D3e E3h')
        toggle = page.locator('[data-review-document-toggle]')
        expect(toggle).to_be_visible(timeout=30_000)
        if toggle.get_attribute('aria-expanded') == 'false':
            toggle.click()
        expect(page.locator('[data-review-document-image] img')).to_be_visible(timeout=60_000)
        page.get_by_role('button', name='Ver partitura de práctica').click()
        expect(page.locator('[data-review-score] svg')).to_be_visible()
        assert '\ue4e9' in page.locator('[data-review-score] svg').text_content()
        assert '\ue4e8' in page.locator('[data-review-score] svg').text_content()
        if screenshots:
            screenshots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=screenshots / 'oido-standard-figures.png', full_page=True)
        page.get_by_role('button', name='Guardar borrador').click()
        expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado')
        persisted = page.request.get(url + f'/api/score-import/jobs/{job}/review').json()
        assert persisted['draft']['rh'] == data['draft']['rh']
        # A separate deliberately inconsistent fixture exercises the fallback view, not the faithful original.
        blocked = work / 'standard-figures-blocked.musicxml'
        blocked.write_text(source.read_text(encoding='utf-8').replace('<type>half</type>', '<type>quarter</type>', 1),
                           encoding='utf-8')
        page.get_by_role('button', name='Volver al lote').click()
        page.locator('[data-import-files]').set_input_files(str(blocked))
        page.locator('[data-import-source]').select_option(label=blocked.name)
        page.get_by_label('Título', exact=True).fill('Figuras provisionales')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        broken = page.locator('[data-import-jobs] li').filter(has_text='Figuras provisionales')
        broken.get_by_role('button', name='Ver error').click(timeout=60_000)
        expect(page.locator('.import-fragment')).to_contain_text('negra con puntillo')
        expect(page.locator('.import-fragment')).to_contain_text('semifusa')
        assert '\ue4e9' in page.locator('[data-review-provisional-score]').text_content()
    print('STANDARD FIGURES E2E OK: existing MusicXML, exact 64th/32nd/16th rests, dotted quarters, Verovio, practice and saved draft')


def run_two_hands_workflow(url, work, headed, screenshots=None):
    pdf, midi, right, left = two_hands_fixture(work)
    title = 'Dos manos en partes separadas'
    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(viewport={'width': 1366, 'height': 900}, permissions=['midi', 'midi-sysex'])
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        page.locator('[data-import-files]').set_input_files([str(pdf), str(midi)])
        page.locator('[data-import-source]').select_option(label='two-hands.pdf · 1 páginas')
        page.locator('[data-import-midi-source]').select_option(label='two-hands.mid')
        page.get_by_label('Título', exact=True).fill(title)
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        row = page.locator('[data-import-jobs] li').filter(has_text=title)
        expect(row.get_by_role('button', name='Revisar')).to_be_visible(timeout=120_000)
        job_id = row.locator('[data-action="review"]').get_attribute('data-job')

        def review(job=job_id):
            return page.request.get(url + f'/api/score-import/jobs/{job}/review').json()

        report = review()['report']
        selection = report['part_selection']
        assert (selection['mode'], selection['parts'], selection['id']) == ('auto', ['P1', 'P2'], 'P1+P2'), selection
        assert [p['id'] for p in report['source_parts']] == ['P1', 'P2']
        assert report['midi_verification']['status'] == 'aligned', report['midi_verification']
        assert not report['midi_verification']['units'], report['midi_verification']['units']

        row.get_by_role('button', name='Revisar').click()
        page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
        expect(page.locator('[data-voice="rh"]')).to_have_value(f'{right[0]}h C5h')
        expect(page.locator('[data-voice="lh"]')).to_have_value(f'{left[0]}h G2h')
        toggle = page.locator('[data-review-document-toggle]')
        expect(toggle).to_be_visible(timeout=30_000)
        if toggle.get_attribute('aria-expanded') == 'false':
            toggle.click()
        expect(page.locator('[data-review-document-image] img')).to_be_visible(timeout=60_000)
        if screenshots:
            screenshots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=screenshots / 'oido-two-hands-document.png', full_page=True)
        page.get_by_role('button', name='Ver partitura de práctica').click()
        expect(page.locator('[data-review-score] svg')).to_be_visible()
        expect(page.locator('[data-review-score] [data-notes~="48"]').first).to_be_visible()
        expect(page.locator('[data-review-score] [data-notes~="76"]').first).to_be_visible()

        details = page.locator('[data-part-review]')
        details.locator('summary').click()
        expect(details.locator('summary')).to_contain_text('P1 + P2')
        boxes = details.locator('[data-part-choice]')
        expect(boxes).to_have_count(2)
        assert all(boxes.nth(i).is_checked() for i in range(2))
        boxes.nth(1).uncheck()
        before = {item['id'] for item in page.request.get(url + '/api/score-import/jobs').json()}
        details.get_by_role('button', name='Crear revisión con estas partes').click()
        deadline = time.monotonic() + 120
        single = None
        while time.monotonic() < deadline and not single:
            for item in page.request.get(url + '/api/score-import/jobs').json():
                if item['id'] not in before and item['status'] in ('revisar', 'error'):
                    single = item
            page.wait_for_timeout(500)
        assert single, 'La revisión con una sola parte no terminó.'
        original = review()
        assert original['report']['part_selection']['id'] == 'P1+P2', 'La revisión anterior debe conservarse.'
        only_first = review(single['id'])['report']
        assert only_first.get('part_selection') is None and only_first['preview_part'] == 'P1', only_first.get('part_selection')
        assert only_first['midi_verification']['status'] != 'aligned' or only_first['midi_verification']['units']
        if errors:
            raise AssertionError(errors)
    return {'job_id': job_id, 'title': title}


def run_discrepancy_review_workflow(url, work, headed, screenshots=None):
    from omr_reference_probe import render

    xml, pdf = work / 'crosscheck.musicxml', work / 'crosscheck.pdf'
    bars = ''.join(f'<measure number="{i}">{ATTR if i == 1 else ""}'
                   f'{note(pitch, 8, "half")}<backup><duration>8</duration></backup>'
                   f'{note("C3", 8, "half", staff=2)}</measure>'
                   for i, pitch in enumerate(('C4', 'D4', 'E4', 'F4'), 1))
    xml.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                   f'</score-part></part-list><part id="P1">{bars}</part></score-partwise>', encoding='utf-8')
    assert render(xml, pdf) == 1

    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(viewport={'width': 1366, 'height': 900}, permissions=['midi', 'midi-sysex'])
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        page.locator('[data-import-files]').set_input_files(str(pdf))
        page.locator('[data-import-source]').select_option(label='crosscheck.pdf · 1 páginas')
        page.get_by_label('Título', exact=True).fill('Control de discrepancias')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        row = page.locator('[data-import-jobs] li').filter(has_text='Control de discrepancias')
        expect(row.get_by_role('button', name='Revisar')).to_be_visible(timeout=90_000)
        job_id = row.locator('[data-action="review"]').get_attribute('data-job')
        fixture = inject_discrepancy_fixture(work, job_id)

        def review():
            return page.request.get(url + f'/api/score-import/jobs/{job_id}/review').json()

        def state_and_report():
            jobs = work / 'data' / 'imports' / 'gui' / 'jobs' / job_id
            state = json.loads((jobs / 'state.json').read_text(encoding='utf-8'))
            report = json.loads((jobs / state['folder'] / 'revision.json').read_text(encoding='utf-8'))
            return jobs, state, report

        def wait_reanalysis(old_folder):
            deadline = time.monotonic() + 120
            while time.monotonic() < deadline:
                state = page.request.get(url + '/api/score-import/jobs').json()
                job = next(item for item in state if item['id'] == job_id)
                if job['folder'] != old_folder and job['status'] in ('revisar', 'error'):
                    return
                page.wait_for_timeout(400)
            raise AssertionError('The source-pitch correction did not finish its reanalysis.')

        row.get_by_role('button', name='Revisar').click()
        before = review()
        assert before['report']['crosscheck']['summary']['flagged'] == 1
        issue = page.locator('[data-review-crosscheck]')
        for _ in range(20):
            if issue.is_visible():
                break
            page.locator('[data-review-next-issue]').click()
        expect(issue).to_be_visible()
        expect(issue).to_contain_text('Copisteria')
        expect(issue).to_contain_text('HOMR')
        expect(page.locator('[data-review-image] img')).to_be_visible()
        patch_button = issue.locator('[data-cc-homr]')
        expect(patch_button).to_be_visible()
        expect(patch_button).to_contain_text('conservando la notación')
        if screenshots:
            screenshots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=screenshots / 'oido-discrepancia-original.png', full_page=True)

        jobs, state, report = state_and_report()
        engraving_url = url + f'/api/score-import/jobs/{job_id}/engraving'

        def rendered_note_y():
            response = page.request.get(engraving_url, params={'attempt': state_and_report()[1]['folder'],
                                                               'measure': fixture['bar']})
            assert response.ok, response.text()
            drawing = response.json()
            hit = next(box for box in drawing['hitboxes']
                       if box['id'] == f"m{fixture['bar'] + 1}:n{fixture['target_ordinal'] + 1}")
            return hit['box'][1]

        y_before = rendered_note_y()
        old_folder = state['folder']
        patch_button.click()
        wait_reanalysis(old_folder)
        expect(page.locator('[data-import-message]')).to_contain_text('Altura guardada', timeout=120_000)
        adopted = review()
        assert adopted['adoptedReadings'] == [{'bar': fixture['bar'], 'staff': fixture['staff']}]
        target = adopted['report']['measures'][fixture['bar']]['notes'][fixture['target_ordinal']]
        assert target['step'] == fixture['target_step'], target
        y_after = rendered_note_y()
        assert y_after != y_before, (y_before, y_after)

        # Materialize the exact source document consumed by Verovio and assert every unrelated marking remains.
        from omr_reference_probe import importer
        jobs, state, report = state_and_report()
        primary = importer.read_score(jobs / state['folder'] / report['musicxml'])
        corrected, _, deferred, _ = importer.document.materialize_document(
            primary, {'sha256': report['musicxml_sha256'], 'part': report['preview_part']},
            repairs=state['options'].get('repairs'), edits=state['options'].get('note_edits'),
            bound_source=state['options'].get('note_edit_source'))
        assert not deferred
        corrected_measures = corrected.find('part').findall('measure')
        corrected_notes = corrected_measures[fixture['bar']].findall('note')
        corrected_target = corrected_notes[fixture['target_ordinal']]
        assert corrected_target.findtext('pitch/step') == fixture['target_step']
        assert corrected_target.find('notations/articulations/staccato') is not None
        assert corrected_target.find('notations/ornaments/trill-mark') is not None
        assert corrected_target.find('notations/technical/fingering').text == '2'
        assert corrected_measures[0].find('note/tie[@type="start"]') is not None
        assert corrected_measures[1].find('note/tie[@type="stop"]') is not None
        assert corrected_measures[0].find('direction/direction-type/words').text == 'dolce'
        assert corrected_measures[0].find('direction/direction-type/dynamics/p') is not None

        page.get_by_role('button', name='Volver al lote').click()
        row.get_by_role('button', name='Revisar').click()
        expect(page.locator('[data-review-document-toggle]')).to_be_visible(timeout=30_000)
        practice_toggle = page.get_by_role('button', name='Ver partitura de práctica')
        if practice_toggle.is_visible():
            practice_toggle.click()
        expect(page.locator('[data-review-score] svg')).to_be_visible()
        practice_pitch = midi_number(fixture['target_step'], fixture['target_octave'])
        expect(page.locator(f'[data-review-score] [data-notes~="{practice_pitch}"]')).to_have_count(1)
        if screenshots:
            page.screenshot(path=screenshots / 'oido-discrepancia-practica.png', full_page=True)

        page.get_by_role('button', name='Volver al lote').click()
        row.get_by_role('button', name='Revisar').click()
        persisted = review()
        assert persisted['adoptedReadings'] == adopted['adoptedReadings']
        assert persisted['report']['measures'][fixture['bar']]['notes'][fixture['target_ordinal']]['step'] == fixture['target_step']
        old_folder = state_and_report()[1]['folder']
        page.get_by_role('button', name='Deshacer cambio de compás').click()
        wait_reanalysis(old_folder)
        expect(page.locator('[data-import-message]')).to_contain_text('Altura guardada', timeout=120_000)
        undone = review()
        assert not undone['adoptedReadings']
        assert undone['report']['measures'][fixture['bar']]['notes'][fixture['target_ordinal']]['step'] == fixture['source_step']
        old_folder = state_and_report()[1]['folder']
        page.get_by_role('button', name='Rehacer cambio de compás').click()
        wait_reanalysis(old_folder)
        expect(page.locator('[data-import-message]')).to_contain_text('Altura guardada', timeout=120_000)
        redone = review()
        assert redone['adoptedReadings'] == adopted['adoptedReadings']
        assert redone['report']['measures'][fixture['bar']]['notes'][fixture['target_ordinal']]['step'] == fixture['target_step']

    return fixture


def verify_restarted_crosscheck(url, work, headed, fixture, screenshots=None):
    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(viewport={'width': 1366, 'height': 900}, permissions=['midi', 'midi-sysex'])
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        row = page.locator('[data-import-jobs] li').filter(has_text=fixture['title'])
        row.get_by_role('button', name='Revisar').click(timeout=30_000)
        result = page.request.get(url + f"/api/score-import/jobs/{fixture['job_id']}/review").json()
        assert result['adoptedReadings'] == [{'bar': fixture['bar'], 'staff': fixture['staff']}]
        assert result['report']['measures'][fixture['bar']]['notes'][fixture['target_ordinal']]['step'] == fixture['target_step']
        assert result['draft']
        expect(page.locator('[data-review-image] img')).to_be_visible()
        page.get_by_role('button', name='Ver partitura de práctica').click()
        expect(page.locator('[data-review-score] svg')).to_be_visible()
        expect(page.locator(f'[data-review-score] [data-notes~="{midi_number(fixture["target_step"], fixture["target_octave"])}"]')).to_have_count(1)
        if screenshots:
            page.screenshot(path=screenshots / 'oido-discrepancia-persistida.png', full_page=True)


def run(url, pdf, weak_pdf, data, headed):
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge', headless=not headed, args=['--mute-audio'])
        page = browser.new_page(viewport={'width': 1280, 'height': 900}, permissions=['midi', 'midi-sysex'])
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        open_panel = page.get_by_role('button', name='MusicXML o reconocer PDF')
        open_panel.click()
        file_input = page.locator('[data-import-files]')
        file_input.set_input_files([{'name': pdf.name, 'mimeType': 'application/pdf', 'buffer': pdf.read_bytes()},
            {'name': 'sin-compas.musicxml', 'mimeType': 'application/xml',
             'buffer': FIXTURE.replace('<time><beats>2</beats><beat-type>4</beat-type></time>', '').encode()}])
        source = page.locator('[data-import-source]')
        try:
            expect(source.locator('option')).to_have_count(3, timeout=35_000)
        except AssertionError as error:
            raise AssertionError(page.locator('[data-import-message]').text_content()) from error
        source.select_option(label='sin-compas.musicxml')
        page.get_by_label('Título', exact=True).fill('Ejercicio recuperable')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        jobs = page.locator('[data-import-jobs]')
        expect(jobs.locator('li')).to_have_count(1)
        source.select_option(label=f'{pdf.name} · 2 páginas')
        with page.expect_response(lambda r: '/page?n=2' in r.url) as thumbnail:
            page.get_by_role('button', name='Página siguiente').click()
        assert thumbnail.value.ok, thumbnail.value.text()
        page.get_by_alt_text('Página 2 del PDF original').evaluate('(img) => img.decode()')
        page.get_by_label('Incluir esta página').check()
        expect(page.get_by_label('Páginas elegidas')).to_have_value('2')
        page.get_by_label('Título', exact=True).fill('Minueto público de prueba')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        expect(jobs.locator('li')).to_have_count(2)
        page.get_by_label('Título', exact=True).fill('Cancelar en cola')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        expect(jobs.locator('li')).to_have_count(3)

        page.reload()
        open_panel.click()
        expect(jobs.locator('li')).to_have_count(3)
        piece = jobs.get_by_role('listitem').filter(has_text='Minueto público de prueba')
        piece_id = piece.locator('[data-action="compare"]').get_attribute('data-job')
        response = page.request.post(url + f'/api/score-import/jobs/{piece_id}/start', data={'dpi': 300})
        assert response.ok, response.text()
        page.get_by_role('button', name='Convertir lote').click()
        cancelled = jobs.get_by_role('listitem').filter(has_text='Cancelar en cola')
        cancelled.get_by_role('button', name='Cancelar', exact=True).click()
        expect(cancelled).to_contain_text('Cancelada', timeout=20_000)
        problem = jobs.get_by_role('listitem').filter(has_text='Ejercicio recuperable')
        problem.get_by_role('button', name='Ver error').click(timeout=30_000)
        expect(page.locator('[data-import-review]')).to_contain_text('No se reconoció el compás inicial')
        expect(page.locator('[data-review-partial-notes]')).to_contain_text('Compás 10')
        page.locator('[data-review-partial]').select_option(value='1')
        expect(page.locator('[data-review-partial-notes]')).to_contain_text('Compás 11')
        page.locator('[data-review-retry] select[name="meter"]').select_option('2/4')
        page.get_by_role('button', name='Reintentar conversión').click()
        expect(piece).to_contain_text('Pendiente de revisión musical', timeout=150_000)
        expect(problem).to_contain_text('Pendiente de revisión musical', timeout=30_000)
        cancelled.get_by_role('button', name='Reintentar').click()
        expect(cancelled).to_contain_text('Convirtiendo')
        cancelled.get_by_role('button', name='Cancelar', exact=True).click()
        expect(cancelled).to_contain_text('Cancelada', timeout=20_000)
        piece.get_by_role('button', name='Revisar').click()
        expect(page.locator('[data-review-score] svg')).to_be_visible()
        page.wait_for_function('() => document.querySelector("[data-review-image] img")?.naturalWidth > 0')
        page.locator('[data-review-zoom]').select_option('200')
        assert page.locator('[data-review-image]').evaluate('(box) => box.scrollWidth > box.clientWidth')
        page.locator('[data-review-zoom]').select_option('100')
        preview = page.locator('[data-review-image]')
        original_url = preview.locator('img').get_attribute('src')
        page.get_by_role('button', name='Ver parte superior').click()
        expect(preview.locator('.import-pdf-crop img')).to_have_attribute('src', original_url)
        expect(page.locator('[data-review-zoom]')).to_be_disabled()
        page.get_by_role('button', name='Ver página completa').click()
        page.get_by_role('button', name='Seleccionar zona').click()
        page.wait_for_function('() => document.querySelector("[data-review-image] img")?.naturalWidth > 0')
        preview.scroll_into_view_if_needed()
        box = preview.locator('img').bounding_box()
        page.mouse.move(box['x'] + box['width'] * .2, box['y'] + 40)
        page.mouse.down()
        page.mouse.move(box['x'] + box['width'] * .7, box['y'] + 160, steps=4)
        page.mouse.up()
        expect(preview.locator('.import-pdf-crop img')).to_have_attribute('src', original_url)
        assert preview.locator('.import-pdf-crop img').evaluate('(img) => img.offsetWidth > img.parentNode.clientWidth * 1.8')
        page.get_by_role('button', name='Ver página completa').click()
        expect(page.locator('[data-review-zoom]')).to_be_enabled()
        page.get_by_role('button', name='Escuchar fragmento').click()
        expect(page.locator('[data-import-message]')).to_contain_text('Escuchando')
        page.get_by_role('button', name='Detener', exact=True).click()

        for width in (1280, 400):
            page.set_viewport_size({'width': width, 'height': 900})
            assert page.locator('#score-import').evaluate('(d) => d.scrollWidth <= d.clientWidth + 1'), width
        page.set_viewport_size({'width': 1280, 'height': 900})
        page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
        editor = page.locator('[data-review-form]')
        editor.get_by_label('Título', exact=True).fill('Minueto revisado de prueba')
        voice = editor.locator('[data-voice="rh"]')
        edit_status = editor.locator('[data-review-save-status]')
        original = voice.input_value()
        voice.fill('C4q')
        page.get_by_role('button', name='Comprobar cambios').click()
        expect(page.locator('[data-import-message]')).to_contain_text('El compás')
        expect(edit_status).to_be_visible()
        expect(edit_status).to_have_attribute('data-state', 'error')
        voice.fill(original)
        expect(edit_status).to_be_hidden()
        page.get_by_role('button', name='Comprobar cambios').click()
        expect(edit_status).to_contain_text('Cambios válidos')
        page.get_by_role('button', name='Guardar borrador').click()
        expect(edit_status).to_contain_text('Borrador guardado')
        expect(edit_status).to_have_attribute('data-state', 'saved')
        page.get_by_role('button', name='Volver al lote').click()
        jobs.get_by_role('listitem').filter(has_text='Minueto revisado de prueba').get_by_role('button', name='Revisar').click()
        page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
        expect(editor.get_by_label('Título', exact=True)).to_have_value('Minueto revisado de prueba')
        page.get_by_text('Volver a interpretar el MusicXML', exact=True).click()
        editor.get_by_label('Título', exact=True).fill('Edición sin guardar')
        page.get_by_role('button', name='Crear otra revisión').click()
        expect(page.locator('[data-import-message]')).to_contain_text('Guarda los cambios del borrador')
        editor.get_by_label('Título', exact=True).fill('Minueto revisado de prueba')
        page.get_by_role('button', name='Crear otra revisión').click()
        copy = jobs.get_by_role('listitem').filter(has_text='Nueva revisión')
        copy.get_by_role('button', name='Revisar').click(timeout=30_000)
        expect(page.locator('[data-import-review]')).to_contain_text('Se reutilizó el MusicXML')
        expect(page.get_by_label('He cotejado esta versión', exact=False)).not_to_be_checked()
        page.get_by_role('button', name='Volver al lote').click()
        jobs.get_by_role('listitem').filter(has_text='Minueto revisado de prueba').get_by_role('button', name='Revisar').click()
        page.get_by_role('button', name='Añadir a la biblioteca').click()
        expect(page.locator('[data-import-review]')).to_be_visible()
        assert not page.locator('[data-song] option').filter(has_text='Minueto revisado de prueba').count()
        page.get_by_label('He cotejado esta versión', exact=False).check()
        page.get_by_role('button', name='Añadir a la biblioteca').click()
        expect(page.locator('[data-import-message]')).to_contain_text('Añadida a la biblioteca')
        page.get_by_role('button', name='Cerrar', exact=True).click()
        picker = page.locator('[data-song]')
        picker.select_option(label='Minueto revisado de prueba · biblioteca')
        page.wait_for_function('() => oido.midi.status !== "init"')
        start(page)
        notes = page.evaluate('() => oido.trainer.q.compiled.perf[0].notes')
        press(page, notes)
        page.wait_for_function('() => oido.trainer.take?.follower?.i === 1')
        test_manifests(page, url, data, pdf)
        test_contrast_retry(page, url, weak_pdf)
        test_compound_meter_retry(page, data)
        test_confirm_partial_bar(page, data)
        test_choose_xml_part(page, data)
        test_voice_transfer(page, data, pdf)
        test_simple_repeat(page, data)
        browser.close()
    assert not errors, errors


def test_manifests(page, url, data, pdf):
    def save(name, entries):
        (data / name).write_text(json.dumps(entries, ensure_ascii=False), encoding='utf-8-sig')

    manifest = 'lote-pendientes-oido.json'
    save(manifest, [
        {'name': 'minueto', 'title': 'Minueto del lote', 'input': str(pdf), 'pages': '2'},
        {'name': 'faltante', 'title': 'MusicXML por recuperar', 'input': 'faltante.musicxml'},
    ])
    save('lote-otro.json', [{'name': 'otro', 'title': 'Otro lote', 'input': 'otro.musicxml'}])
    save('lote-invalido.json', [
        {'name': 'no-guardar', 'title': 'No guardar', 'input': 'otro.musicxml'},
        {'name': 'sin-orden', 'title': 'Sin orden', 'input': str(pdf), 'pages': '2,1'},
    ])
    page.reload()
    panel = page.get_by_role('button', name='MusicXML o reconocer PDF')
    panel.click()
    jobs = page.locator('[data-import-jobs]')
    minuet = jobs.get_by_role('listitem').filter(has_text='Minueto del lote')
    missing = jobs.get_by_role('listitem').filter(has_text='MusicXML por recuperar')
    expect(minuet).to_contain_text(f'{pdf.name} · Pág. 2')
    expect(minuet).to_contain_text('Guardada')
    expect(missing).to_contain_text('Guardada')
    state_root = data / 'imports' / 'gui'
    states = [json.loads(file.read_text(encoding='utf-8')) for file in state_root.glob('jobs/*/state.json')]
    assert all('folder' not in row and not (state_root / 'sources' / row['source']).exists()
               for row in states if row.get('manifest') == manifest)
    page.get_by_text('Cargar un lote preparado', exact=True).click()
    menu = page.get_by_label('Lote local', exact=True)
    load = page.get_by_role('button', name='Cargar lote', exact=True)
    load.click()
    status = page.locator('[data-import-message]')
    expect(status).to_contain_text('No se han duplicado')
    expect(minuet).to_have_count(1)
    menu.select_option('lote-invalido.json')
    load.click()
    expect(status).to_contain_text('Pieza 2:')
    expect(jobs.get_by_text('No guardar', exact=True)).to_have_count(0)
    page.get_by_role('button', name='Convertir lote').click()
    minuet_review = minuet.locator('[data-action="review"]')
    expect(minuet_review).to_be_visible(timeout=150_000)
    job_id = minuet_review.get_attribute('data-job')
    report = page.request.get(url + f'/api/score-import/jobs/{job_id}/review').json()['report']
    assert report['engine'] == 'copisteria' and report.get('musicxml'), report
    expect(jobs.get_by_role('listitem').filter(has_text='Cancelar en cola')).to_contain_text('Cancelada')
    missing.get_by_role('button', name='Ver error').click(timeout=30_000)
    expect(page.locator('[data-import-review]')).to_contain_text('No se encontró el archivo del lote')
    (data / 'faltante.musicxml').write_text(FIXTURE, encoding='utf-8')
    page.get_by_role('button', name='Volver al lote').click()
    page.get_by_role('button', name='Reintentar solo fallidas').click()
    missing.get_by_role('button', name='Revisar').click(timeout=30_000)
    expect(page.locator('[data-review-original]')).to_contain_text('Compás 10')
    expect(page.locator('[data-review-score] [data-dynamic="pp"]')).to_have_count(1)
    expect(page.locator('[data-review-score] .phrase-slur')).to_have_count(1)
    expect(page.locator('[data-review-score] [data-wedge="crescendo"]')).to_have_count(1)
    page.get_by_text('Corregir dinámicas', exact=True).click()
    page.locator('[data-dynamic-kind]').select_option('f')
    page.get_by_text('Corregir ligaduras de fraseo', exact=True).click()
    page.locator('[data-slur-side]').select_option('below')
    page.locator('[data-slur-end-beat]').fill('1.5')
    page.get_by_role('button', name='Comprobar cambios').click()
    expect(page.locator('[data-import-message]')).to_contain_text('debe enlazar dos notas de la misma voz')
    page.locator('[data-slur-end-beat]').fill('1')
    page.get_by_text('Corregir reguladores', exact=True).click()
    page.locator('[data-wedge-kind]').select_option('diminuendo')
    page.get_by_role('button', name='Guardar borrador').click()
    expect(page.locator('[data-review-score] [data-dynamic="f"]')).to_have_count(1)
    page.get_by_role('button', name='Volver al lote').click()
    missing.get_by_role('button', name='Revisar').click()
    expect(page.locator('[data-review-score] [data-dynamic="f"]')).to_have_count(1)
    expect(page.locator('[data-review-score] [data-wedge="diminuendo"]')).to_have_count(1)
    page.get_by_text('Corregir ligaduras de fraseo', exact=True).click()
    expect(page.locator('[data-slur-side]')).to_have_value('below')
    page.get_by_role('button', name='Volver al lote').click()
    expect(minuet.locator('[data-action="review"]')).to_have_attribute('data-job', job_id)
    menu.select_option('lote-otro.json')
    load.click()
    expect(jobs.get_by_role('listitem').filter(has_text='Otro lote')).to_contain_text('Guardada')
    page.set_viewport_size({'width': 400, 'height': 850})
    assert page.locator('#score-import').evaluate('(d) => d.scrollWidth <= d.clientWidth + 1')
    test_duration_repair(page, data)


def test_duration_repair(page, data):
    source = data / 'compas-corto.musicxml'
    xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}'
           f'{note("C4", 4, "quarter")}<backup><duration>4</duration></backup>{note("C3", 4, "quarter", staff=2)}'
           '</measure></part></score-partwise>')
    source.write_text(xml, encoding='utf-8')
    (data / 'lote-reparacion.json').write_text(json.dumps([
        {'name': 'compas-corto', 'title': 'Reparación polifónica', 'input': source.name},
    ]), encoding='utf-8')
    page.get_by_role('button', name='Cerrar', exact=True).click()
    page.get_by_role('button', name='MusicXML o reconocer PDF').click()
    menu = page.get_by_label('Lote local', exact=True)
    if not menu.is_visible():
        page.get_by_text('Cargar un lote preparado', exact=True).click()
    menu.select_option('lote-reparacion.json')
    page.get_by_role('button', name='Cargar lote', exact=True).click()
    row = page.locator('[data-import-jobs]').get_by_role('listitem').filter(has_text='Reparación polifónica')
    expect(row).to_contain_text('Guardada')
    page.get_by_role('button', name='Convertir lote').click()
    open_error = row.get_by_role('button', name='Ver error')
    job_id = open_error.get_attribute('data-job')
    open_error.click()
    expect(page.locator('[data-review-bar-actions] [data-review-repair]')).to_be_visible()
    page.locator('svg [data-fragment-note="0"] .draft-hit').click()
    expect(page.locator('[data-repair-toggle]')).to_have_attribute('aria-expanded', 'true')
    expect(page.locator('[data-correction] [data-figure-choice]')).to_be_focused()
    expect(page.locator('[data-correction] [data-figure-choice]')).to_have_value('1 · Do4 · Negra')
    page.get_by_text('Editar voces como texto', exact=True).click()
    right = page.locator('textarea[name="1:1"]')
    left = page.locator('textarea[name="2:1"]')
    expect(right).to_have_value('C4q')
    expect(left).to_have_value('C3q')
    editor = page.locator('[data-correction]')
    editor.get_by_label('Nota', exact=True).select_option('D')
    editor.get_by_role('button', name='Insertar después').click()
    expect(right).to_have_value('C4q D4q')
    editor.get_by_role('button', name='Deshacer').click()
    expect(right).to_have_value('C4q')
    editor.get_by_role('button', name='Rehacer').click()
    expect(page.locator('[data-repair-draft-status]')).to_have_text('Borrador guardado. Aún no está aplicado.')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Ver error').click()
    page.get_by_text('Corregir compás 1', exact=True).click()
    page.get_by_text('Editar voces como texto', exact=True).click()
    expect(right).to_have_value('C4q D4q')
    expect(left).to_have_value('C3q')
    expect(page.locator('[data-repair-draft-status]')).to_contain_text('Borrador recuperado')
    page.get_by_role('button', name='Reintentar conversión').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Aplica o descarta el borrador')
    page.locator('[data-repair-confirm]').check()
    save = page.get_by_role('button', name='Guardar corrección del compás')
    save.click()
    expect(page.locator('[data-import-message]')).to_contain_text('2:1: dura 1')
    editor.get_by_label('Voz', exact=True).select_option(index=1)
    editor.get_by_label('Duración', exact=True).select_option('h')
    editor.get_by_role('button', name='Aplicar figura').click()
    page.locator('[data-repair-confirm]').check()
    save.click()
    expect(page.locator('[data-import-message]')).to_contain_text('Corrección guardada')
    state = json.loads((data / 'imports' / 'gui' / 'jobs' / job_id / 'state.json').read_bytes())
    assert state['options']['repairs']['0']['target'] == {
        'sha256': sha256(source.read_bytes()).hexdigest(), 'part': 'P1', 'id': 'm1',
    }
    right.fill('C4q')
    expect(page.locator('[data-repair-draft-status]')).to_have_text('Borrador guardado. Aún no está aplicado.')
    page.get_by_role('button', name='Descartar borrador del compás').click()
    expect(page.get_by_role('button', name='Descartar borrador del compás')).to_be_hidden()
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Ver error').click()
    page.get_by_text('Corregir compás 1', exact=True).click()
    page.get_by_text('Editar voces como texto', exact=True).click()
    expect(right).to_have_value('C4q D4q')
    expect(left).to_have_value('C3h')
    page.get_by_role('button', name='Reintentar conversión').click()
    row.get_by_role('button', name='Revisar').click()
    expect(page.locator('[data-review-score] svg')).to_be_visible()
    page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
    expect(page.locator('[data-voice="rh"]')).to_have_value('C4q D4q')
    expect(page.locator('[data-voice="lh"]')).to_have_value('C3h')
    editor = page.locator('[data-correction]')
    started = time.monotonic()
    page.locator('[data-review-score] [data-figure-staff="0"][data-figure-index="1"] .score-figure-hit').first.click()
    expect(editor.locator('[data-figure-choice]')).to_have_value('2 · Re4 · Negra')
    editor.get_by_label('Nota', exact=True).select_option('E')
    editor.get_by_role('button', name='Aplicar figura').click()
    expect(page.locator('[data-review-score] [data-notes="64"]')).to_have_count(1)
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado automáticamente')
    print(f'Visual correction of a silent pitch error: 3 control actions, {time.monotonic()-started:.2f} s automated interaction')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Revisar').click()
    expect(page.locator('[data-review-score] [data-notes="64"]')).to_have_count(1)
    page.locator('[data-review-score] [data-figure-staff="0"][data-figure-index="1"] .score-figure-hit').first.click()
    editor.get_by_role('button', name='Tomar altura del piano MIDI').click()
    page.evaluate("() => oido.midi.simulate('noteon', { note: 66, source: 'midi', voice: 'test' })")
    expect(editor.locator('[data-midi-status]')).to_contain_text('Altura propuesta')
    expect(editor.get_by_label('Nota', exact=True)).to_have_value('F')
    expect(page.locator('[data-review-score] [data-notes="64"]')).to_have_count(1)
    page.evaluate("() => oido.midi.simulate('noteoff', { note: 66, source: 'midi', voice: 'test' })")
    page.locator('[data-review-score] [data-figure-staff="0"][data-figure-index="1"] .score-figure-hit').first.click()
    editor.get_by_label('Duración', exact=True).select_option('h')
    editor.get_by_role('button', name='Aplicar figura').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Figuras en curso guardadas')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Revisar').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Figuras en curso recuperadas')
    expect(page.locator('[data-review-score] [data-notes="64"]')).to_have_count(1)
    page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
    expect(page.locator('[data-voice="rh"]')).to_have_value('C4q E4h')
    editor.locator('[data-figure-choice]').select_option(index=1)
    editor.get_by_label('Duración', exact=True).select_option('q')
    editor.get_by_role('button', name='Aplicar figura').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado automáticamente')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Revisar').click()
    expect(page.locator('[data-import-message]')).not_to_contain_text('Figuras en curso recuperadas')
    editor.locator('[data-figure-choice]').select_option(index=1)
    editor.get_by_text('Articulación, arpegio y adorno', exact=True).click()
    editor.get_by_label('Articulación', exact=True).select_option('accent')
    editor.get_by_label('Adorno', exact=True).select_option('p')
    editor.get_by_label('Nota auxiliar', exact=True).select_option('F')
    editor.get_by_role('button', name='Aplicar figura').click()
    expect(page.locator('[data-review-score] [data-articulation="accent"]')).to_have_count(1)
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado automáticamente')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Revisar').click()
    editor.locator('[data-figure-choice]').select_option(index=1)
    editor.get_by_text('Articulación, arpegio y adorno', exact=True).click()
    expect(editor.get_by_label('Adorno', exact=True)).to_have_value('p')
    editor.get_by_label('Adorno', exact=True).select_option('')
    editor.get_by_role('button', name='Aplicar figura').click()
    expect(page.locator('[data-review-score] [data-articulation="accent"]')).to_have_count(1)
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado automáticamente')
    assert source.read_text(encoding='utf-8') == xml


def test_overlap_repair(page, data, screenshots=None):
    chord = note('E4', 4, 'quarter').replace('<note>', '<note><chord/>')
    tied_bass = (note('C3', 4, 'quarter', staff=2, voice=5,
                      other='<tie type="start"/><notations><slur type="start"/></notations>') +
                 note('C3', 4, 'quarter', staff=2, voice=5,
                      other='<tie type="stop"/><notations><slur type="stop"/></notations>'))
    ratio = '<time-modification><actual-notes>2</actual-notes><normal-notes>3</normal-notes></time-modification>'
    duplet = note('C4', 3, 'eighth', other=ratio) + note('D4', 3, 'eighth', other=ratio) + note('E4', 2, 'eighth')
    xml = (f'<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>'
           f'<part id="P1"><measure number="1">{ATTR}{duplet}'
           f'<sound dacapo="yes"/></measure><measure number="2">{note("G4", 4, "quarter")}{note("C4", 4, "quarter")}'
           f'<backup><duration>4</duration></backup>{note("D4", 4, "quarter", other="<stem>up</stem>")}{chord}'
           f'<backup><duration>8</duration></backup>{tied_bass}</measure></part></score-partwise>')
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(
        {'name': 'solapamiento.musicxml', 'mimeType': 'application/xml', 'buffer': xml.encode()})
    page.locator('[data-import-source]').select_option(label='solapamiento.musicxml')
    page.get_by_label('Título', exact=True).fill('Control de voces solapadas')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    page.get_by_role('button', name='Convertir lote').click()
    row = page.locator('[data-import-jobs] li').filter(has_text='Control de voces solapadas')
    open_error = row.get_by_role('button', name='Ver error')
    job_id = open_error.get_attribute('data-job')
    job_dir = data / 'imports' / 'gui' / 'jobs' / job_id
    state_path = job_dir / 'state.json'
    state_before = state_path.read_bytes()
    attempt = job_dir / json.loads(state_before)['folder']
    report_path = attempt / 'revision.json'
    current_report = report_path.read_bytes()
    legacy = json.loads(current_report)
    for key in ('review_document', 'musicxml_sha256', 'preview_part'):
        legacy.pop(key, None)
    report_path.write_text(json.dumps(legacy), encoding='utf-8')
    open_error.click()
    page.get_by_role('button', name='Ver documento musical').click()
    expect(page.locator('[data-review-view]')).to_have_text('Documento musical · Verovio')
    page.wait_for_function('() => document.querySelector("[data-review-document-image] img")?.naturalWidth > 0')
    page.locator('[data-review-partial]').select_option('0')
    page.locator('[data-review-document-image] [data-figure-id="m1:n1"]').press('Enter')
    expect(page.locator('[data-review-note-editor]').get_by_label('Nota', exact=True)).to_have_value('C')
    page.locator('[data-review-partial]').select_option('1')
    page.get_by_role('button', name='Ver lectura provisional').click()
    expect(page.locator('[data-review-view]')).to_have_text('Lectura provisional')
    assert state_path.read_bytes() == state_before
    assert json.loads(report_path.read_bytes()) == legacy
    report_path.write_bytes(current_report)
    page.get_by_role('button', name='Volver al lote').click()
    open_error.click()
    status = page.locator('[data-review-issue-status]')
    expect(status).to_contain_text('Bloqueo · Compás 2')
    page.get_by_role('button', name='Posponer esta').click()
    expect(status).to_contain_text('Aviso · Compás 1')
    expect(page.locator('[data-review-partial]')).to_have_value('0')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Ver error').click()
    expect(page.get_by_role('button', name='Recuperar pospuestas')).to_be_visible()
    page.get_by_role('button', name='Siguiente incidencia').click()
    expect(status).to_contain_text('Aviso · Compás 1')
    page.get_by_role('button', name='Recuperar pospuestas').click()
    page.get_by_role('button', name='Siguiente incidencia').click()
    expect(page.locator('[data-review-partial]')).to_have_value('1')
    fragment = page.locator('.import-fragment')
    fragment.locator('[data-fragment-note="3"]').click()
    restore = page.get_by_role('button', name='Recuperar el acorde en esta voz')
    if screenshots:
        screenshots.mkdir(parents=True, exist_ok=True)
        restore.scroll_into_view_if_needed()
        page.screenshot(path=screenshots / 'oido-recuperar-acorde.png', animations='disabled')
    restore.click()
    editor = page.locator('[data-correction]')
    choice = editor.get_by_label('Figura', exact=True)
    expect(choice).to_have_value('2 · Re4 + Mi4 · Negra')
    fragment.locator('[data-fragment-note="1"]').click()
    expect(page.locator('[data-restore-figure]')).to_have_count(0)
    expect(choice).to_have_value('2 · Re4 + Mi4 · Negra')
    editor.get_by_role('button', name='Deshacer', exact=True).click()
    expect(choice).to_have_value('1 · Sol4 · Negra')
    editor.get_by_role('button', name='Rehacer', exact=True).click()
    expect(page.locator('[data-repair-draft-status]')).to_have_text('Borrador guardado. Aún no está aplicado.')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Ver error').click()
    page.locator('[data-review-prev-issue]').click()
    expect(status).to_contain_text('Aviso · Compás 1')
    page.get_by_role('button', name='Posponer esta').click()
    expect(status).to_contain_text('Bloqueo · Compás 2')
    page.get_by_role('button', name='Corregir compás 2', exact=True).click()
    expect(choice).to_have_value('1 · Sol4 · Negra')
    jobs_url = page.url.rstrip('/') + '/api/score-import/jobs'
    attempt = next(entry['folder'] for entry in page.request.get(jobs_url).json() if entry['id'] == job_id)
    repair_url = f'{jobs_url}/{job_id}/save-repair'
    unsafe = {'attempt': attempt, 'index': 1, 'confirmed': True}
    assert page.request.post(repair_url, data={**unsafe, 'voices': {'1:1': 'G4q [D4 E4]q', '2:5': 'C3h'}}).status == 400
    assert page.request.post(repair_url, data={**unsafe, 'voices': {'1:1': '{bass} G4q [D4 E4]q'}}).status == 400
    page.locator('[data-repair-confirm]').check()
    page.get_by_role('button', name='Guardar corrección del compás').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Corrección guardada')
    state = next(entry for entry in page.request.get(page.url.rstrip('/') + '/api/score-import/jobs').json()
                 if entry['id'] == job_id)
    operation = state['options']['repairs']['1']
    assert 'voices' not in operation and operation['target']['id'] == 'm2'
    assert operation['operation']['kind'] == 'replace-overlapping-voices'
    sequence, = operation['operation']['sequences']
    prefix, figure = sequence['events']
    assert (sequence['staff'], sequence['voice'], figure['at'], figure['ticks']) == (1, '1', 48, 48)
    assert (prefix['notes'][0]['step'], prefix['at'], prefix['ticks']) == ('G', 0, 48)
    assert [pitch['step'] for pitch in figure['notes']] == ['D', 'E']
    page.get_by_role('button', name='Reintentar conversión').click()
    row.get_by_role('button', name='Revisar').click()
    restored = page.get_by_role('button', name='Recuperar pospuestas')
    expect(restored).to_be_visible()
    restored.click()
    expect(restored).to_be_hidden()
    page.get_by_role('button', name='Siguiente incidencia').click()
    expect(page.locator('[data-review-issue-status]')).to_contain_text('Aviso · Compás 1')
    page.get_by_role('button', name='Siguiente compás').click()
    expect(page.locator('[data-review-score] [data-notes="62 64"]')).to_have_count(1)
    page.locator('[data-review-bar]').select_option('0')
    expect(page.locator('[data-review-score] .tuplet')).to_have_text('2')
    page.get_by_role('button', name='Siguiente compás').click()
    page.get_by_role('button', name='Deshacer cambio de compás').click()
    expect(page.locator('[data-review-partial]')).to_be_visible()
    page.get_by_role('button', name='Rehacer cambio de compás').click()
    expect(page.locator('[data-review-score] svg')).to_be_visible()
    review = page.request.get(page.url.rstrip('/') + f'/api/score-import/jobs/{job_id}/review').json()
    assert review['draft']['rh'] == 'C4e2 D4e2 E4e | G4q [D4 E4]q'
    assert review['draft']['lh'] == 'rh | C3q~ C3q'
    slur, = review['draft']['slurs']
    assert slur['hand'] == 'left' and slur['start'] == {'bar': 2, 'beat': 1}
    assert review['report']['reused_musicxml'] is True
    print('Overlap correction: recovered the written chord while keeping the unedited bass tie through undo and redo')


def test_tied_transfer(page):
    start = '<notations><slur type="start" number="3"/></notations>'
    stop = '<notations><slur type="stop" number="3"/></notations>'
    hidden = '<note print-object="no"><rest/><duration>4</duration><voice>5</voice><staff>2</staff></note>'
    upper = ('<note><rest/><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>'
             '<backup><duration>4</duration></backup>'
             '<note><rest/><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>'
             f'<forward><duration>2</duration></forward>{note("G4", 4, "quarter")}')
    xml = (f'<score-partwise><part id="P1"><measure number="1">{ATTR}{upper}{BACK}'
           f'{note("E4", 4, "quarter", 2, 5, start)}{hidden}{BACK}{note("C3", 8, "half", 2, 6)}'
           f'<backup><duration>4</duration></backup>{note("E4", 4, "quarter", 2, 6, stop)}'
           '</measure></part></score-partwise>')
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(
        {'name': 'traslado-ligado.musicxml', 'mimeType': 'application/xml', 'buffer': xml.encode()})
    page.locator('[data-import-source]').select_option(label='traslado-ligado.musicxml')
    page.get_by_label('Título', exact=True).fill('Control del traslado ligado')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    page.get_by_role('button', name='Convertir lote').click()
    row = page.locator('[data-import-jobs] li').filter(has_text='Control del traslado ligado')
    error = row.get_by_role('button', name='Ver error')
    job_id = error.get_attribute('data-job')
    error.click()
    page.get_by_role('button', name='Siguiente incidencia').click()
    page.get_by_role('button', name='Ver nota y ligadura').click()
    expect(page.locator('.import-fragment [data-fragment-note="6"]').first).to_have_attribute('aria-pressed', 'true')
    expect(page.get_by_text('Se sustituirá el silencio invisible', exact=False)).to_be_visible()
    page.get_by_role('button', name='Confirmar traslado y ligadura').click()
    page.get_by_role('button', name='Ver silencios superpuestos').click(timeout=15000)
    expect(page.locator('.import-fragment [data-fragment-note="1"]').first).to_have_attribute('aria-pressed', 'true')
    page.get_by_role('button', name='Quitar el silencio superpuesto').click()
    expect(page.locator('[data-review-score] svg')).to_be_visible(timeout=15000)
    page.get_by_role('button', name='Deshacer cambio de compás').click()
    expect(page.locator('[data-review-partial]')).to_be_visible()
    expect(page.get_by_role('button', name='Ver silencios superpuestos')).to_be_visible()
    page.get_by_role('button', name='Rehacer cambio de compás').click()
    expect(page.locator('[data-review-score] svg')).to_be_visible()
    review = page.request.get(page.url.rstrip('/') + f'/api/score-import/jobs/{job_id}/review').json()
    assert {review['draft']['lh'], review['draft']['lh2']} == {'C3h', 'E4q~ E4q'}
    assert review['draft']['rh'] == 'rq G4q'
    assert len(review['draft']['slurs']) == 1
    assert review['report']['reused_musicxml'] is True
    notes = review['report']['measures'][0]['notes']
    assert notes[1]['superseded'] and notes[4]['superseded'] and notes[6]['id'] == 'm1:n7' and notes[6]['voice'] == '5'
    assert notes[6]['tie_previous']['id'] == 'm1:n4'
    print('Combined score corrections: explicit continuation, existing slur and written rest survived undo and redo')


def test_contrast_retry(page, url, pdf):
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(str(pdf))
    page.locator('[data-import-source]').select_option(label=f'{pdf.name} · 2 páginas')
    page.get_by_label('Páginas elegidas').fill('1-2')
    page.get_by_label('Título', exact=True).fill('Escaneo tenue de prueba')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    row = page.locator('[data-import-jobs]').get_by_role('listitem').filter(
        has_text='Escaneo tenue de prueba', has_not_text='Revisión anterior conservada')
    job_id = row.locator('[data-action="compare"]').get_attribute('data-job')
    response = page.request.post(url + f'/api/score-import/jobs/{job_id}/start', data={'dpi': 300})
    assert response.ok, response.text()
    row.get_by_role('button', name='Ver error').click(timeout=240_000)
    retry = page.locator('[data-review-retry]')
    retry.locator('select[name="dpi"]').select_option('contrast')
    retry.get_by_role('button', name='Reintentar conversión').click()
    row.get_by_role('button', name='Revisar').click(timeout=240_000)
    expect(page.locator('[data-review-score] svg')).to_be_visible()
    assert not page.get_by_label('He cotejado esta versión', exact=False).is_checked()
    assert not page.locator('[data-song] option').filter(has_text='Escaneo tenue de prueba').count()
    page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
    page.get_by_label('Compositor', exact=True).fill('Edición de prueba')
    page.get_by_role('button', name='Guardar borrador').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado')
    page.get_by_role('button', name='Volver al lote').click()
    page.get_by_role('button', name='Volver a reconocer todos los PDF').click()
    page.get_by_role('button', name='Iniciar reconocimiento desde cero').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Reconocimiento desde cero en cola')
    archived = page.get_by_role('listitem').filter(has_text='Revisión anterior conservada')
    archived.get_by_role('button', name='Revisar').click()
    page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
    expect(page.get_by_label('Compositor', exact=True)).to_have_value('Edición de prueba')
    page.get_by_role('button', name='Volver al lote').click()
    expect(row).not_to_contain_text('Pendiente de revisión musical')
    expect(page.get_by_role('listitem').filter(has_text='Minueto revisado de prueba')).to_contain_text('En la biblioteca')
    action = row.locator('[data-action="review"]')
    action.click(timeout=150_000)
    review = page.locator('[data-import-review]')
    report = page.request.get(url + f'/api/score-import/jobs/{job_id}/review').json()['report']
    assert report['engine'] == 'copisteria'
    expect(review).not_to_contain_text('Se reutilizó el MusicXML')
    if not report.get('error'):
        expect(page.get_by_label('He cotejado esta versión', exact=False)).not_to_be_checked()


def test_compound_meter_retry(page, data):
    source = data / 'sin-metrica-compuesta.musicxml'
    header = ATTR.replace('<time><beats>2</beats><beat-type>4</beat-type></time>', '')
    source.write_text(f'<score-partwise><part id="P1"><measure number="1">{header}'
                      f'{note("C4", 6, "quarter", other="<dot/>") * 4}</measure></part></score-partwise>',
                      encoding='utf-8')
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(str(source))
    page.locator('[data-import-source]').select_option(label=source.name)
    page.get_by_label('Título', exact=True).fill('Compás compuesto de prueba')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    row = page.locator('[data-import-jobs]').get_by_role('listitem').filter(has_text='Compás compuesto de prueba')
    page.get_by_role('button', name='Convertir lote').click()
    row.get_by_role('button', name='Ver error').click()
    page.locator('[data-review-retry] select[name="meter"]').select_option('12/8')
    page.get_by_role('button', name='Reintentar conversión').click()
    row.get_by_role('button', name='Revisar').click()
    expect(page.locator('[data-review-score] svg')).to_have_attribute('aria-label', re.compile(r'compás 12/8, 1 compás'))


def test_confirm_partial_bar(page, data):
    source = data / 'division-metrica.musicxml'
    header = ATTR.replace('<beats>2</beats>', '<beats>4</beats>')
    source.write_text(f'<score-partwise><part id="P1"><measure number="1">{header}{note("C4", 16, "whole")}</measure>'
                      f'<measure number="2">{note("D4", 12, "half", other="<dot/>")}</measure></part></score-partwise>',
                      encoding='utf-8')
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(str(source))
    page.locator('[data-import-source]').select_option(label=source.name)
    page.get_by_label('Título', exact=True).fill('Compás parcial por cotejar')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    row = page.locator('[data-import-jobs]').get_by_role('listitem').filter(has_text='Compás parcial por cotejar')
    page.get_by_role('button', name='Convertir lote').click()
    open_error = row.get_by_role('button', name='Ver error')
    job_id = open_error.get_attribute('data-job')
    open_error.click()
    page.get_by_text('Confirmar compás parcial 2', exact=True).click()
    expect(page.locator('[data-review-partial-form]')).to_contain_text('3 negras en vez de 4')
    page.locator('[data-partial-confirm]').check()
    page.get_by_role('button', name='Guardar compás parcial').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Compás parcial confirmado')
    page.get_by_role('button', name='Reintentar conversión').click()
    row.get_by_role('button', name='Revisar').click()
    verify = page.get_by_role('button', name='Confirmar cotejo del compás')
    verify.click()
    page.get_by_role('button', name='Siguiente compás').click()
    expect(page.locator('[data-review-score] svg')).to_have_attribute('aria-label', re.compile(r'Compás parcial 2'))
    verify.click()
    expect(page.locator('[data-review-coverage]')).to_contain_text('2 de 2')
    page.get_by_role('button', name='Deshacer cambio de compás').click()
    expect(page.locator('[data-review-partial-form]')).to_be_visible()
    redo = page.get_by_role('button', name='Rehacer cambio de compás')
    expect(redo).to_be_enabled()
    base = page.url.rstrip('/') + f'/api/score-import/jobs/{job_id}'
    job = page.request.get(base + '/review').json()
    voices = job['report']['repair']['voices']
    state = next(entry for entry in page.request.get(page.url.rstrip('/') + '/api/score-import/jobs').json()
                 if entry['id'] == job_id)
    attempt = state['folder']
    repair = {'attempt': attempt, 'index': 1, 'voices': voices}
    assert page.request.post(base + '/save-repair-draft', data=repair).ok
    blocked = page.request.post(base + '/measure-history', data={'attempt': attempt, 'direction': 'redo'})
    assert blocked.status == 400
    assert page.request.get(base + '/review').json()['pendingRepair'] == voices
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Ver error').click()
    expect(redo).to_be_disabled()
    assert page.request.post(base + '/discard-repair-draft', data={'attempt': attempt}).ok
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Ver error').click()
    redo.click()
    expect(page.locator('[data-review-coverage]')).to_contain_text('1 de 2')
    updated = page.request.get(base + '/review').json()
    assert updated['verifiedBars'] == [0]
    assert updated['draft']['partialBars'] == [{'bar': 2, 'beats': 3}]
    assert page.request.post(base + '/measure-history', data={'attempt': attempt, 'direction': 'undo'}).status == 409
    page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
    selected = page.locator('[data-review-bar]').select_option(label='2')
    assert selected == ['1'], selected
    expect(page.locator('[data-voice="rh"]')).to_have_value('D4h.')


def test_choose_xml_part(page, data):
    source = data / 'dos-partes.musicxml'
    tempo = ('<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>7o</per-minute>'
             '</metronome></direction-type><sound tempo="7"/></direction>')
    source.write_text('<score-partwise><part-list>'
                      '<score-part id="P1"><part-name>Parte A</part-name></score-part>'
                      '<score-part id="P2"><part-name>Parte B</part-name></score-part></part-list>'
                      f'<part id="P1"><measure number="1">{ATTR}{note("C4", 8, "half")}</measure></part>'
                      f'<part id="P2"><measure number="1">{ATTR}{tempo}{note("D4", 8, "half")}</measure></part>'
                      '</score-partwise>', encoding='utf-8')
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(str(source))
    page.locator('[data-import-source]').select_option(label=source.name)
    page.get_by_label('Título', exact=True).fill('Partes separadas de prueba')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    row = page.locator('[data-import-jobs]').get_by_role('listitem').filter(has_text='Partes separadas de prueba')
    page.get_by_role('button', name='Convertir lote').click()
    row.get_by_role('button', name='Ver error').click()
    chooser = page.locator('[data-review-retry] select[name="part"]')
    expect(chooser.locator('option')).to_have_text(['Elige la parte del original', 'P1 · Parte A · 1 compás', 'P2 · Parte B · 1 compás'])
    chooser.select_option('P2')
    page.get_by_role('button', name='Reintentar conversión').click()
    row.get_by_role('button', name='Revisar').click()
    page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
    expect(page.locator('[data-voice="rh"]')).to_have_value('D4h')
    expect(page.locator('[data-review-form] input[name="bpm"]')).to_have_value('70')
    assert not page.get_by_label('He cotejado esta versión', exact=False).is_checked()


def test_voice_transfer(page, data, reference_pdf=None):
    source = data / 'cambio-voz.musicxml'
    rest = '<note><rest/><duration>4</duration><voice>2</voice><type>quarter</type><staff>1</staff></note>'
    source.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                      f'</score-part></part-list><part id="P1"><measure number="1">{ATTR}'
                      f'{note("C4", 4, "quarter")}{note("D4", 4, "quarter")}'
                      f'<backup><duration>8</duration></backup>{rest}{note("F4", 4, "quarter", voice=2)}'
                      '</measure></part></score-partwise>', encoding='utf-8')
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(str(source))
    page.locator('[data-import-source]').select_option(label=source.name)
    page.get_by_label('Título', exact=True).fill('Cambio de voz de prueba')
    if reference_pdf:
        page.get_by_text('Adjuntar PDF original para cotejar el MusicXML', exact=True).click()
        page.get_by_label('PDF original', exact=True).select_option(label=reference_pdf.name)
        page.get_by_label('Páginas del original', exact=True).fill('2')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    row = page.locator('[data-import-jobs]').get_by_role('listitem').filter(has_text='Cambio de voz de prueba')
    page.get_by_role('button', name='Convertir lote').click()
    review_button = row.get_by_role('button', name='Revisar')
    job_id = review_button.get_attribute('data-job')
    review_button.click()
    if reference_pdf:
        expect(page.locator('[data-review-image] img')).to_have_attribute('alt', 'Página 2 del PDF original')
    editor = page.locator('[data-correction]')
    editor.get_by_role('button', name='Mover a la otra voz').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado automáticamente')
    if not reference_pdf:
        state = json.loads((data / 'imports' / 'gui' / 'jobs' / job_id / 'state.json').read_bytes())
        response = page.request.get(urljoin(page.url, f'/api/score-import/jobs/{job_id}/engraving'),
                                    params={'attempt': state['folder'], 'measure': 0})
        assert response.ok, response.text()
        rendered = response.json()
        assert not rendered['hasProjectionEdits']
        assert {'m1:n1', 'm1:n3'} <= {hit['id'] for hit in rendered['hitboxes']}
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Revisar').click()
    page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
    expect(page.locator('[data-voice="rh"]')).to_have_value('rq D4q')
    expect(page.locator('[data-voice="rh2"]')).to_have_value('C4q F4q')
    page.get_by_label('Indicación de tempo inicial', exact=True).fill('Allegro')
    page.get_by_role('button', name='Guardar borrador').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Revisar').click()
    expect(page.locator('[data-review-score]')).to_contain_text('Allegro')
    page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
    page.get_by_label('Indicación de tempo inicial', exact=True).fill('')
    page.get_by_role('button', name='Guardar borrador').click()
    expect(page.locator('[data-review-score]')).not_to_contain_text('Allegro')


def test_simple_repeat(page, data):
    source = data / 'repeticion.musicxml'
    source.write_text(f'<score-partwise><part id="P1"><measure number="1">{ATTR}'
                      '<direction><sound tempo="160"/></direction>'
                      '<barline location="left"><repeat direction="forward"/></barline>'
                      f'{note("C4", 8, "half")}</measure><measure number="2">{note("D4", 8, "half")}'
                      '<barline location="right"><repeat direction="backward"/></barline></measure>'
                      f'<measure number="3">{note("E4", 8, "half")}</measure></part></score-partwise>', encoding='utf-8')
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(str(source))
    page.locator('[data-import-source]').select_option(label=source.name)
    page.get_by_label('Título', exact=True).fill('Repetición de prueba')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    row = page.locator('[data-import-jobs]').get_by_role('listitem').filter(has_text='Repetición de prueba')
    page.get_by_role('button', name='Convertir lote').click()
    row.get_by_role('button', name='Revisar').click()
    expect(page.locator('[data-review-score] .repeat-start')).to_be_visible()
    expect(page.locator('[data-review-score] .repeat-end')).to_be_visible()
    page.get_by_text('Claves, compases, armaduras y repeticiones', exact=True).click()
    structure = page.locator('[data-review-structure]')
    structure.get_by_label('Compás inicial', exact=True).select_option('3/4')
    page.get_by_role('button', name='Comprobar cambios').click()
    expect(page.locator('[data-import-message]')).to_contain_text('compás', ignore_case=True)
    structure.get_by_label('Compás inicial', exact=True).select_option('2/4')
    structure.get_by_label('Clave inicial derecha', exact=True).select_option('bass')
    structure.get_by_role('button', name='Añadir cambio de armadura o compás').click()
    structure.get_by_label('Armadura del cambio', exact=True).select_option('G')
    structure.get_by_label('Mostrar barra de apertura').uncheck()
    page.get_by_role('button', name='Guardar borrador').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Revisar').click()
    expect(page.locator('[data-review-score] .repeat-start')).to_have_count(0)
    expect(page.locator('[data-review-score] .repeat-end')).to_be_visible()
    page.get_by_text('Claves, compases, armaduras y repeticiones', exact=True).click()
    expect(structure.get_by_label('Clave inicial derecha', exact=True)).to_have_value('bass')
    expect(structure.get_by_label('Armadura del cambio', exact=True)).to_have_value('G')
    page.get_by_label('He cotejado esta versión', exact=False).check()
    page.get_by_role('button', name='Añadir a la biblioteca').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Añadida a la biblioteca')
    page.get_by_role('button', name='Cerrar', exact=True).click()
    page.locator('[data-song]').select_option(label='Repetición de prueba · biblioteca')
    start(page)
    expect(page.locator('#p-prompt')).to_contain_text('Una pasada por compás')
    page.locator('#btn-repeat').click()
    for bar in (0, 1, 0, 1, 2):
        page.wait_for_function('bar => { const score = document.querySelector("#p-score"); '
                               'return score.querySelector(`.bar-current[data-score-bar="${bar}"]`) && '
                               'score.querySelector(`.ev-cursor[data-ev="${bar}"]`); }', arg=bar)
    page.wait_for_function('() => oido.trainer.phase === "answering"')
    for i, midi in enumerate((60, 62, 64)):
        press(page, [midi])
        page.wait_for_function('i => oido.trainer.take?.follower?.i === i', arg=i + 1)


def run_comparison(url, pdf, data, headed, screenshots=None):
    failures = []
    manifest = [{'name': 'control', 'title': 'Control OMR', 'input': str(pdf.resolve()), 'pages': '1-2'}]
    (data / 'lote-pendientes-oido.json').write_text(json.dumps(manifest), encoding='utf-8')
    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(viewport={'width': 1280, 'height': 900}, permissions=['midi', 'midi-sysex'])
        page.on('pageerror', lambda error: failures.append(str(error)))
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        page.get_by_role('button', name='Comparar motores').click()
        rows = page.locator('[data-import-jobs] li')
        expect(rows).to_have_count(4, timeout=20_000)
        for engine in ('Audiveris', 'Copisteria', 'HOMR'):
            row = rows.filter(has_text=f'Comparación · {engine}')
            expect(row).to_contain_text('s de reconocimiento', timeout=180_000)
            row.get_by_role('button', name=re.compile('Revisar|Ver error')).click()
            expect(page.locator('[data-import-review]')).to_contain_text(engine)
            page.locator('[data-review-image] img').evaluate('(img) => img.decode()')
            region = page.locator('[data-review-region]')
            if region.count():
                page.get_by_text('Zonas que Copisteria reinterpretó').click()
                region.select_option(index=1)
                page.get_by_role('button', name='Ampliar zona detectada').click()
                expect(page.locator('[data-review-crop-status]')).not_to_be_empty()
            if engine == 'Copisteria':
                expect(page.locator('[data-import-review]')).to_contain_text('se solapan')
                job_id = row.locator('[data-action="review"]').get_attribute('data-job')
                report = page.request.get(url + f'/api/score-import/jobs/{job_id}/review').json()['report']
                boxes = report['source_note_boxes'][report['preview_part']]
                for page_number in (2, 1):
                    index, event = next((index, event) for index, notes in enumerate(boxes)
                                        for event, box in notes.items() if box['page'] == page_number and
                                        report['measures'][index]['notes'][int(event)].get('step'))
                    page.locator('[data-review-partial]').select_option(str(index))
                    page.locator(f'.import-fragment [data-fragment-note="{event}"]').click()
                    expect(page.locator('[data-review-page]')).to_have_value(str(page_number))
                    expect(page.locator('.import-region-highlight')).to_be_visible()
                    expect(page.locator('[data-review-crop-status]')).to_contain_text('Símbolo detectado')
                    if screenshots and page_number == 2:
                        screenshots.mkdir(parents=True, exist_ok=True)
                        page.locator('.import-region-highlight').scroll_into_view_if_needed()
                        page.screenshot(path=screenshots / 'oido-localizacion-copisteria.png', animations='disabled')
                page.locator('[data-review-partial]').select_option('0')
                toggle = page.get_by_role('button', name='Corregir compás 1', exact=True)
                if toggle.get_attribute('aria-expanded') == 'false':
                    toggle.click()
                expect(page.locator('[data-review-repair]')).to_contain_text('voces con figuras solapadas')
                page.get_by_text('Editar voces como texto', exact=True).click()
                page.locator('textarea[name="1:2"]').fill('rw')  # The reference has no sounding notes in this extra voice.
                page.locator('textarea[name="2:5"]').fill('rs E4e. E4q rs E4e. E4q')
                page.locator('textarea[name="2:6"]').fill('C4h C4h')
                page.locator('[data-repair-confirm]').check()
                page.get_by_role('button', name='Guardar corrección del compás').click()
                expect(page.locator('[data-import-message]')).to_contain_text('Corrección guardada')
                page.wait_for_timeout(11_000)
            page.locator('[data-review-back]').click()
        expect(page.locator('[data-import-progress-text]')).to_have_text('0 de 1 procesadas')
        page.get_by_role('button', name='Volver al lote', exact=True).click()
        page.get_by_role('button', name='Comparar motores').click()
        expect(rows).to_have_count(4)
        result = rows.filter(has_text='Comparación · Copisteria')
        result.get_by_role('button', name='Archivar resultado').click()
        expect(result).to_have_count(0)
        page.get_by_text('Resultados archivados', exact=True).click()
        page.get_by_role('button', name='Restaurar resultado').click()
        expect(result.get_by_role('button', name=re.compile('Revisar|Ver error'))).to_be_visible()
        expect(page.locator('[data-import-progress-text]')).to_have_text('0 de 1 procesadas')
        jobs = data / 'imports/gui/jobs'
        states = [json.loads(p.read_text(encoding='utf-8')) for p in jobs.glob('*/state.json')]
        candidates = [s for s in states if s.get('compare')]
        assert len(candidates) == 3 and len({s['compare']['group'] for s in candidates}) == 1
        assert len({s['source'] for s in states}) == 1
        copisteria = next(s for s in candidates if s['compare']['engine'] == 'copisteria')
        assert copisteria['compare']['activeSeconds'] >= 1
        assert copisteria['compare']['corrections'] == 1
        sequences = copisteria['options']['repairs']['0']['operation']['sequences']
        bass = next(s for s in sequences if s['staff'] == 2 and s['voice'] == '6')
        assert [(e['at'], e['ticks'], e['notes'][0]['step']) for e in bass['events']] == [(0, 96, 'C'), (96, 96, 'C')]
        assert all(not s['options'].get('repairs') for s in states if s['id'] != copisteria['id'])
        reports = [json.loads((jobs / s['id'] / s['folder'] / 'revision.json').read_text(encoding='utf-8'))
                   for s in candidates]
        assert all(r.get('musicxml') for r in reports), [r.get('error') for r in reports]
        assert len({tuple(r['image_sha256']) for r in reports}) == 1
        assert not failures, failures


def run_pitch_workflow(url, pdf, screenshots, headed):
    wrong = note('C8', 8, 'half').replace('<note>', '<note><chord/>').replace('<octave>', '<alter>1</alter><octave>')
    xml = (f'<score-partwise><part id="P1"><measure number="8">{ATTR}{note("C4", 8, "half")}</measure>'
           f'<measure number="8"><sound dacapo="yes"/>{note("A3", 8, "half")}{wrong}</measure></part></score-partwise>')
    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(viewport={'width': 1366, 'height': 868}, permissions=['midi', 'midi-sysex'])
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        page.locator('[data-import-files]').set_input_files([{'name': pdf.name, 'mimeType': 'application/pdf',
            'buffer': pdf.read_bytes()}, {'name': 'revision.musicxml',
            'mimeType': 'application/xml', 'buffer': xml.encode()}])
        page.locator('[data-import-source]').select_option(label='revision.musicxml')
        page.get_by_text('Adjuntar PDF original para cotejar el MusicXML', exact=True).click()
        page.locator('[data-import-reference-source]').select_option(index=1)
        page.locator('[data-import-reference-pages]').fill('1')
        page.get_by_label('Título', exact=True).fill('Ejercicio de revisión')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        page.get_by_role('button', name='Ver error').click()
        expect(page.locator('[data-review-partial]')).to_have_value('1')
        expect(page.locator('[data-import-review]')).to_contain_text('Indicación de recorrido no reproducida')
        page.locator('[data-review-image] img').evaluate('(img) => img.decode()')
        expect(page.locator('svg .draft-issue')).to_have_count(1)
        page.get_by_role('button', name='Escuchar compás reconocido').click()
        expect(page.locator('[data-import-message]')).to_contain_text('1 figura no reproducible')
        page.get_by_role('button', name='Detener', exact=True).click()
        page.locator('svg .draft-issue .draft-hit').click()
        panel = page.locator('[data-review-note-editor]')
        expect(panel.get_by_label('Octava')).to_have_value('8')
        expect(panel).to_contain_text('No hay una posición fiable')
        expect(page.locator('.import-region-highlight')).to_have_count(0)
        assert page.locator('#score-import').evaluate('(d) => d.scrollWidth <= d.clientWidth + 1')
        if screenshots:
            screenshots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=screenshots / 'oido-revision-altura.png', animations='disabled')
            page.set_viewport_size({'width': 390, 'height': 844})
            assert page.locator('#score-import').evaluate('(d) => d.scrollWidth <= d.clientWidth + 1')
            panel.scroll_into_view_if_needed()
            page.screenshot(path=screenshots / 'oido-revision-altura-estrecha.png', animations='disabled')
            page.set_viewport_size({'width': 1366, 'height': 868})
        start_at = time.perf_counter()
        panel.get_by_label('Nota', exact=True).select_option('D')
        panel.get_by_label('Alteración').select_option('0')
        panel.get_by_label('Octava').fill('4')
        panel.get_by_role('button', name='Guardar altura').click()
        expect(page.locator('[data-review-score] svg')).to_be_visible(timeout=30_000)
        expect(page.locator('[data-import-review]')).to_contain_text('Indicación de recorrido no reproducida')
        print(f'Pitch correction: 4 control actions, {time.perf_counter() - start_at:.2f} s including revalidation (automated)')
        page.get_by_role('button', name='Deshacer altura').click()
        expect(page.locator('svg .draft-issue')).to_be_visible()
        page.get_by_role('button', name='Rehacer altura').click()
        expect(page.locator('[data-review-score] svg')).to_be_visible()
        page.locator('[name="approved"]').check()
        page.get_by_role('button', name='Añadir a la biblioteca').click()
        expect(page.locator('[data-import-message]')).to_contain_text('Añadida a la biblioteca')
        page.locator('[data-import-source]').select_option(label=f'{pdf.name} · 1 páginas')
        page.get_by_label('Título', exact=True).fill('Control del motor principal')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        row = page.locator('[data-import-jobs] li').filter(has_text='Control del motor principal')
        row.get_by_role('button', name=re.compile('Revisar|Ver error')).click(timeout=45_000)
        report = page.request.get(url + '/api/score-import/jobs/' + row.locator('[data-action="review"]').get_attribute('data-job') + '/review').json()['report']
        assert report['engine'] == 'copisteria' and report.get('musicxml'), report.get('error')
        assert not errors, errors


def omitted_source_fixture(work):
    from omr_reference_probe import render

    original, recognized, pdf = (work / name for name in ('original-chord.musicxml', 'omitted.musicxml', 'original-chord.pdf'))
    start = ('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
             f'</score-part></part-list><part id="P1"><measure number="1">{ATTR}{note("C4", 8, "half")}')
    end = '</measure></part></score-partwise>'
    missing = note('G4', 8, 'half').replace('<note>', '<note><chord/>')
    original.write_text(start + missing + end, encoding='utf-8')
    recognized.write_text(start + end, encoding='utf-8')
    heads = []
    assert render(original, pdf, first_page_noteheads=heads) == 1
    assert len(heads) == 2, heads
    return recognized, pdf, min(heads, key=lambda point: point[1])


def test_omitted_source_note(page, url, fixture, screenshots):
    recognized, pdf, (x, y) = fixture
    source_bytes = recognized.read_bytes()
    page.locator('[data-import-files]').set_input_files([pdf, recognized])
    page.locator('[data-import-source]').select_option(label=recognized.name)
    page.get_by_text('Adjuntar PDF original para cotejar el MusicXML', exact=True).click()
    page.get_by_label('PDF original', exact=True).select_option(label=pdf.name)
    page.get_by_label('Páginas del original', exact=True).fill('1')
    page.get_by_label('Título', exact=True).fill('Control de nota omitida')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    row = page.locator('[data-import-jobs] li').filter(has_text='Control de nota omitida')
    page.get_by_role('button', name='Convertir lote').click()
    review_button = row.get_by_role('button', name='Revisar')
    job_id = review_button.get_attribute('data-job')
    review_button.click()
    review_url = url + f'/api/score-import/jobs/{job_id}/review'
    svg = page.locator('[data-review-score]')
    expect(svg.locator('[data-notes="60"]')).to_have_count(1)
    attempt = next(job['folder'] for job in page.request.get(url + '/api/score-import/jobs').json()
                   if job['id'] == job_id)
    endpoint = review_url.removesuffix('/review') + '/mark-source'
    assert page.request.post(endpoint, data={'attempt': attempt, 'index': 0, 'page': 2, 'point': [x, y]}).status == 400
    image = page.locator('[data-review-image] img')
    page.wait_for_function('() => document.querySelector("[data-review-image] img")?.naturalWidth > 0')
    mark = page.get_by_role('button', name='Señalar figura omitida')
    mark.click()
    page.keyboard.press('Escape')
    expect(mark).to_have_attribute('aria-pressed', 'false')
    mark.click()
    bounds = image.bounding_box()
    page.mouse.click(bounds['x'] + bounds['width'] * x, bounds['y'] + bounds['height'] * y)
    expect(page.locator('.import-source-mark')).to_be_visible()
    expect(page.locator('[data-review-crop-status]')).to_contain_text('La marca no añade música')
    result = page.request.get(review_url).json()
    assert result['draft']['rh'] == 'C4h'
    exported_sha = result['report']['musicxml_sha256']
    assert result['sourceMarks'][0]['target']['id'] == 'm1'
    assert all(abs(actual - expected) < .003 for actual, expected in zip(result['sourceMarks'][0]['point'], (x, y)))
    page.get_by_role('button', name='Volver al lote').click()
    review_button.click()
    expect(page.locator('.import-source-mark')).to_be_visible()
    page.get_by_role('button', name='Corregir en el compás').click()
    editor = page.locator('[data-correction]')
    expect(editor.get_by_label('Voz', exact=True)).to_be_focused()
    editor.get_by_role('button', name='Añadir nota al acorde').click()
    editor.get_by_label('Nota', exact=True).last.select_option('G')
    editor.get_by_role('button', name='Aplicar figura').click()
    expect(svg.locator('[data-notes="60 67"]')).to_have_count(1)
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado automáticamente')
    if screenshots:
        screenshots.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=screenshots / 'oido-figura-omitida.png', animations='disabled')
    page.set_viewport_size({'width': 400, 'height': 850})
    assert page.locator('#score-import').evaluate('(d) => d.scrollWidth <= d.clientWidth + 1')
    expect(page.locator('.import-source-mark')).to_be_visible()
    if screenshots:
        page.locator('[data-review-image]').scroll_into_view_if_needed()
        page.screenshot(path=screenshots / 'oido-figura-omitida-estrecha.png', animations='disabled')
    page.get_by_role('button', name='Mover marca').click()
    page.keyboard.press('ArrowRight')
    page.keyboard.press('Enter')
    expect(page.locator('[data-review-crop-status]')).to_contain_text('La marca no añade música')
    keyboard_point = page.request.get(review_url).json()['sourceMarks'][0]['point']
    assert abs(keyboard_point[0] - (max(0, min(.58, x - .21)) + .52 * .42)) < .003
    page.set_viewport_size({'width': 1280, 'height': 720})
    page.get_by_role('button', name='Quitar marca').click()
    expect(page.locator('.import-source-mark')).to_have_count(0)
    result = page.request.get(review_url).json()
    assert not result['sourceMarks']
    assert result['draft']['rh'] == '[C4 G4]h'
    assert result['report']['musicxml_sha256'] == exported_sha
    saved = next(job for job in page.request.get(url + '/api/score-import/jobs').json() if job['id'] == job_id)
    assert 'rh' not in saved['edits']
    operation, = saved['figureEdits']
    assert operation['kind'] == 'replace-voice-sequence' and operation['target']['id'] == 'm1'
    assert operation['voice'] == '1' and operation['staff'] == 1
    assert operation['events'][0]['ticks'] == 96
    history = result['figureHistory']
    assert history['undo'] and not history['redo']
    page.get_by_role('button', name='Volver al lote').click()
    review_button.click()
    page.get_by_role('button', name='Deshacer edición de figuras').click()
    expect(svg.locator('[data-notes="60"]')).to_have_count(1)
    expect(page.get_by_role('button', name='Deshacer edición de figuras')).to_be_disabled()
    endpoint = review_url.removesuffix('/review') + '/figure-history'
    assert page.request.post(endpoint, data={'attempt': attempt, 'direction': 'undo',
                                             'revision': history['revision']}).status == 409
    page.get_by_role('button', name='Rehacer edición de figuras').click()
    expect(svg.locator('[data-notes="60 67"]')).to_have_count(1)
    assert page.request.get(review_url).json()['draft']['rh'] == '[C4 G4]h'
    assert recognized.read_bytes() == source_bytes
    print('Omitted chord note: marked, recovered, undone and redone after reopening; original export unchanged')


def run_valid_source_workflow(url, work, headed, screenshots=None, vector_evidence=False):
    from omr_reference_probe import render

    xml = work / 'control.musicxml'
    pdf = work / 'control.pdf'
    bars = ''.join(f'<measure number="{i}">{ATTR if i == 1 else ""}'
                   f'{note(pitch, 8, "half")}<backup><duration>8</duration></backup>'
                   f'{note("C3", 8, "half", staff=2)}</measure>'
                   for i, pitch in enumerate(('C4', 'D4', 'E4', 'F4'), 1))
    xml.write_text(f'<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                   f'</score-part></part-list><part id="P1">{bars}</part></score-partwise>', encoding='utf-8')
    reference_heads = [] if vector_evidence else None
    assert render(xml, pdf, {'font': 'Bravura'} if vector_evidence else None,
                  first_page_noteheads=reference_heads) == 1
    if vector_evidence:
        from omr_vector_probe import assess_linked_export, calibrate
        vector_templates = calibrate(work)

    motif_xml, motif_pdf = work / 'motif.musicxml', work / 'motif.pdf'
    header_xml = ATTR.replace('<beats>2</beats>', '<beats>4</beats>')
    bass = ''.join(note(pitch, 4, 'quarter', staff=2, voice=2) for pitch in ('A3', 'D3', 'G3', 'F3'))
    normal = ''.join(note(pitch, 4, 'quarter') for pitch in ('E4', 'G4', 'B4', 'D5'))
    dotted = note('E4', 6, 'quarter').replace('</type>', '</type><dot/>')
    variant = dotted + note('G4', 2, 'eighth') + note('B4', 4, 'quarter') + note('D5', 4, 'quarter')
    motif_bars = ''.join(f'<measure number="{i}">{header_xml if i == 1 else ""}'
                         f'{normal if i < 4 else variant}<backup><duration>16</duration></backup>'
                         f'{bass}</measure>' for i in range(1, 5))
    motif_xml.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                         f'</score-part></part-list><part id="P1">{motif_bars}</part></score-partwise>', encoding='utf-8')
    assert render(motif_xml, motif_pdf) == 1
    omitted = omitted_source_fixture(work)

    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(permissions=['midi', 'midi-sysex'])
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        test_omitted_source_note(page, url, omitted, screenshots)
        page.get_by_role('button', name='Volver al lote').click()
        page.locator('[data-import-files]').set_input_files(pdf)
        page.locator('[data-import-source]').select_option(label=f'{pdf.name} · 1 páginas')
        page.get_by_label('Título', exact=True).fill('Control de trazabilidad')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        row = page.locator('[data-import-jobs] li').filter(has_text='Control de trazabilidad')
        row.get_by_role('button', name=re.compile('Revisar|Ver error')).click(timeout=45_000)
        job_id = row.locator('[data-action="review"]').get_attribute('data-job')
        def review():
            return page.request.get(url + f'/api/score-import/jobs/{job_id}/review').json()
        result = review()
        assert result['draft'], result['report'].get('error')
        assert result['report']['measures'][0]['figure_sources']['rh'][0] is not None
        assert any(box.get('geometry') for measure in result['report']['source_note_boxes'][result['report']['preview_part']]
                   for box in measure.values()), 'Copisteria did not supply ink-line evidence for the control PDF'
        if vector_evidence:
            from omr_benchmark import model_notes
            from omr_reference_probe import importer

            print('VECTOR WITH REAL BOXES:',
                  json.dumps(assess_linked_export(pdf, reference_heads, result['report'], vector_templates)))
            compiled = work / 'traceability-draft.json'
            compiled.write_text(json.dumps(result['draft']), encoding='utf-8')
            print('PRACTICE FIDELITY [matched, reference, compiled]:', model_notes(importer.read_score(xml), compiled))
        expect(page.locator('[data-review-document-image] img')).to_be_visible()
        first_note = page.locator('[data-figure-id="m1:n1"]')
        expect(first_note).to_be_visible()
        first_note.click()
        expect(page.locator('.import-region-highlight')).to_be_visible()
        state_file = work / 'data' / 'imports' / 'gui' / 'jobs' / job_id / 'state.json'
        engraving_url = url + f'/api/score-import/jobs/{job_id}/engraving'
        engraving_args = {'attempt': json.loads(state_file.read_bytes())['folder'], 'measure': 0}

        def first_note_height():
            response = page.request.get(engraving_url, params=engraving_args)
            assert response.ok, response.text()
            result = response.json()
            assert not result['hasProjectionEdits'], result.keys()
            return next(hit['box'][1] for hit in result['hitboxes'] if hit['id'] == 'm1:n1')

        original_height = first_note_height()
        page.get_by_role('button', name='Ver partitura de práctica').click()
        expect(page.locator('[data-review-score] svg')).to_be_visible()
        figure = page.locator('[data-review-score] [data-figure-staff="0"][data-figure-index="0"] .score-figure-hit').first
        highlight = page.locator('.import-region-highlight')
        figure.click()
        expect(highlight).to_be_visible()
        editor = page.locator('[data-correction]')
        editor.get_by_label('Nota', exact=True).select_option('G')
        editor.get_by_role('button', name='Aplicar figura').click()
        expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado automáticamente')
        assert review()['changedSourceBars']['rh'] == [0]
        assert first_note_height() < original_height
        page.get_by_role('button', name='Volver al lote').click()
        row.get_by_role('button', name='Revisar').click()
        figure.click()
        expect(highlight).to_have_count(0)
        expect(page.locator('[data-review-crop-status]')).to_contain_text('No hay una posición fiable')
        page.get_by_role('button', name='Confirmar cotejo del compás').click()
        expect(page.locator('[data-review-coverage]')).to_contain_text('1 de 4 compases')
        page.get_by_role('button', name='Volver al lote').click()
        row.get_by_role('button', name='Revisar').click()
        expect(page.locator('[data-review-coverage]')).to_contain_text('Compás confirmado')
        page.get_by_role('button', name='Siguiente compás').click()
        expect(page.locator('[data-review-bar]')).to_have_value('1')
        expect(page.locator('[data-review-crop-status]')).to_contain_text('Zona de las figuras vinculadas')
        figure.click()
        expect(highlight).to_be_visible()
        page.get_by_role('button', name='Confirmar cotejo del compás').click()
        expect(page.locator('[data-review-coverage]')).to_contain_text('2 de 4 compases')
        editor.get_by_label('Nota', exact=True).select_option('G')
        editor.get_by_role('button', name='Aplicar figura').click()
        expect(page.locator('[data-review-coverage]')).to_contain_text('1 de 4 compases')
        assert review()['verifiedBars'] == [0]
        page.get_by_role('button', name='Confirmar cotejo del compás').click()
        expect(page.locator('[data-review-coverage]')).to_contain_text('2 de 4 compases')
        page.get_by_role('button', name='Deshacer edición de figuras').click()
        expect(page.locator('[data-import-message]')).to_contain_text('Edición de figuras deshecha')
        expect(page.locator('[data-review-bar]')).to_have_value('1')
        assert review()['changedSourceBars']['rh'] == [0]
        assert review()['verifiedBars'] == [0]
        page.get_by_role('button', name='Rehacer edición de figuras').click()
        expect(page.locator('[data-import-message]')).to_contain_text('Edición de figuras rehecha')
        assert review()['changedSourceBars']['rh'] == [0, 1]
        assert review()['verifiedBars'] == [0]
        saved_job_id = job_id
        before_copy = review()
        page.get_by_text('Volver a interpretar el MusicXML', exact=True).click()
        page.get_by_role('button', name='Crear otra revisión').click()
        expect(page.locator('[data-import-message]')).to_contain_text('Nueva revisión en cola')
        copy = row.filter(has_text='Nueva revisión')
        copy_button = copy.get_by_role('button', name='Revisar')
        job_id = copy_button.get_attribute('data-job', timeout=30_000)
        assert job_id != saved_job_id
        copy_button.click()
        copied = review()
        assert copied['draft']['rh'] == before_copy['draft']['rh']
        assert copied['verifiedBars'] == [0]
        assert copied['report']['musicxml_sha256'] == before_copy['report']['musicxml_sha256']
        assert copied['report']['source_note_boxes'] == before_copy['report']['source_note_boxes']
        assert copied['report']['reused_musicxml'] is True
        assert before_copy['report']['recognition_seconds'] > 0
        assert copied['report']['recognition_seconds'] == 0
        assert 0 <= copied['report']['interpretation_seconds'] <= copied['report']['worker_seconds']
        job_id = saved_job_id
        assert review()['draft']['rh'] == before_copy['draft']['rh']

        # Inject a labeled verifier result into a separate, untouched recognition attempt.
        page.get_by_role('button', name='Volver al lote').click()
        page.get_by_label('Título', exact=True).fill('Control de propuesta geométrica')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        row = page.locator('[data-import-jobs] li').filter(has_text='Control de propuesta geométrica')
        expect(row.get_by_role('button', name='Revisar')).to_be_visible(timeout=45_000)
        job_id = row.locator('[data-action="review"]').get_attribute('data-job')
        job = work / 'data' / 'imports' / 'gui' / 'jobs' / job_id
        state_path = job / 'state.json'
        saved_state = state_path.read_bytes()
        state = json.loads(saved_state)
        filename = job / state['folder'] / 'revision.json'
        report = json.loads(filename.read_text(encoding='utf-8'))
        assert report['measures'][0]['notes'][0]['step'] == 'C'
        older = json.loads(json.dumps(report))
        older.pop('pitch_suspicions', None)
        for part in older['source_note_boxes'].values():
            for bar in part:
                for box in bar.values():
                    box.pop('geometry', None)
        export = filename.parent / report['musicxml']
        original = export.read_bytes()
        old_xml = ET.fromstring(original)
        old_xml.find('part/measure/note/pitch/octave').text = '6'
        older['measures'][0]['notes'][0]['octave'] = 6
        old_export = ET.tostring(old_xml, encoding='utf-8')
        export.write_bytes(old_export)
        old_report = json.dumps(older).encode('utf-8')
        filename.write_bytes(old_report)
        draft_path = filename.parent / 'borrador.json'
        saved_draft = draft_path.read_bytes()
        recovered = [item for item in review()['pitchSuspicions'] if item['cause'] == 'entre-pentagramas']
        assert [(item['index'], item['event']) for item in recovered] == [(0, 0)], recovered
        assert 'proposal' not in recovered[0]
        row.get_by_role('button', name='Revisar').click()
        expect(page.locator('[data-review-issue-status]')).to_contain_text('Sospecha')
        page.get_by_role('button', name='Ver esta figura').click()
        expect(highlight).to_be_visible()
        source_page = page.locator('[data-review-page]')
        selected_page = source_page.input_value()
        selected_bar = page.locator('[data-review-bar]').input_value()
        def normalized_highlight():
            return highlight.evaluate('marker => { const box = marker.getBoundingClientRect(); '
                                      'const img = marker.previousElementSibling.getBoundingClientRect(); '
                                      'return [(box.left - img.left) / img.width, (box.top - img.top) / img.height, '
                                      'box.width / img.width, box.height / img.height]; }')
        linked_box = normalized_highlight()
        page.get_by_role('button', name='Ver sistema', exact=True).click()
        expect(page.locator('[data-review-crop-status]')).to_contain_text('desde el margen izquierdo')
        expect(page.locator('[data-review-bar]')).to_have_value(selected_bar)
        expect(source_page).to_have_value(selected_page)
        expect(highlight).to_be_visible()
        assert all(abs(a - b) < .002 for a, b in zip(linked_box, normalized_highlight()))
        if screenshots:
            screenshots.mkdir(parents=True, exist_ok=True)
            page.locator('[data-review-image]').scroll_into_view_if_needed()
            page.screenshot(path=screenshots / 'oido-contexto-del-sistema.png', animations='disabled')
        page.get_by_role('button', name='Volver al detalle', exact=True).click()
        expect(page.locator('[data-review-crop-status]')).to_contain_text('Símbolo detectado')
        assert all(abs(a - b) < .002 for a, b in zip(linked_box, normalized_highlight()))
        page.get_by_role('button', name='Ver página completa', exact=True).click()
        expect(page.get_by_role('button', name='Ver sistema', exact=True)).to_have_count(0)
        page.get_by_role('button', name='Volver al lote').click()
        assert filename.read_bytes() == old_report and state_path.read_bytes() == saved_state
        assert export.read_bytes() == old_export and draft_path.read_bytes() == saved_draft
        older['image_sha256'] = ['0' * 64]
        filename.write_text(json.dumps(older), encoding='utf-8')
        assert not any(item['cause'] == 'entre-pentagramas' for item in review()['pitchSuspicions'])
        export.write_bytes(original)
        report['pitch_suspicions'] = [
            {'index': 0, 'event': 0, 'cause': 'geometría', 'message': 'Propuesta sintética.',
             'proposal': {'step': 'C', 'octave': 5, 'alter': 0}},
            {'index': 1, 'event': 0, 'cause': 'geometría', 'message': 'Segunda figura sintética.'},
        ]
        filename.write_text(json.dumps(report), encoding='utf-8')
        for bar in (0, 1):
            confirmed = page.request.post(url + f'/api/score-import/jobs/{job_id}/verify-bar',
                                          data={'attempt': state['folder'], 'bar': bar, 'verified': True})
            assert confirmed.ok, confirmed.text()
        stale = page.request.post(url + f'/api/score-import/jobs/{job_id}/save-note',
                                  data={'attempt': state['folder'], 'index': 0, 'event': 0,
                                        'noteId': 'm2:n1', 'step': 'C', 'octave': 5, 'alter': 0})
        assert stale.status == 409, stale.text()
        row.get_by_role('button', name='Revisar').click()
        expect(page.locator('[data-review-issue-status]')).to_contain_text('Sospecha')
        page.get_by_role('button', name='Ver esta figura').click()
        expect(highlight).to_be_visible()
        related = page.get_by_role('button', name='Siguiente del mismo tipo')
        related.click()
        expect(page.locator('[data-review-bar]')).to_have_value('1')
        expect(editor.get_by_label('Nota', exact=True)).to_have_value('D')
        related.click()
        page.get_by_role('button', name='Confirmar C5 tras cotejar').click()
        try:
            expect(page.locator('[data-review-score] [data-notes="72"]')).to_have_count(1, timeout=30_000)
        except AssertionError as error:
            latest = json.loads(state_path.read_bytes())
            raise AssertionError((page.locator('[data-import-message]').text_content(), latest['status'],
                                  latest.get('error'), latest['folder'] == state['folder'])) from error
        corrected = review()
        assert corrected['verifiedBars'] == [1]
        assert corrected['report']['review_document'] == report['review_document']
        assert corrected['report']['measures'][0]['notes'][0]['id'] == report['measures'][0]['notes'][0]['id']
        persisted = json.loads(state_path.read_bytes())
        assert set(persisted['options']['note_edits']) == {'m1:n1'}
        assert persisted['noteHistory']['entries'][-1]['key'] == 'm1:n1'
        assert export.read_bytes() == original
        page.get_by_role('button', name='Deshacer altura').click()
        expect(page.locator('[data-review-score] [data-notes="60"]')).to_have_count(1, timeout=30_000)
        assert review()['verifiedBars'] == [0, 1]
        page.get_by_role('button', name='Rehacer altura').click()
        expect(page.locator('[data-review-score] [data-notes="72"]')).to_have_count(1, timeout=30_000)
        assert review()['verifiedBars'] == [1]

        header = browser.new_page()
        header.set_content('<p>Study 103</p><p>quarter note = 94</p><p style="margin-top: 700px">quarter note = 112</p>')
        header_pdf = header.pdf(format='A4')
        header.close()
        page.get_by_role('button', name='Volver al lote').click()
        header_source = xml.read_text(encoding='utf-8').replace('</measure>',
            f'{BACK}{note("G4", 8, "half", voice=2)}</measure>', 1)
        page.locator('[data-import-files]').set_input_files([
            {'name': 'cabecera.pdf', 'mimeType': 'application/pdf', 'buffer': header_pdf},
            {'name': 'metronomo.musicxml', 'mimeType': 'application/xml', 'buffer': header_source.encode()},
        ])
        page.locator('[data-import-source]').select_option(label='metronomo.musicxml')
        if not page.locator('[data-import-reference-source]').is_visible():
            page.get_by_text('Adjuntar PDF original para cotejar el MusicXML', exact=True).click()
        page.locator('[data-import-reference-source]').select_option(label='cabecera.pdf')
        page.locator('[data-import-reference-pages]').fill('1')
        page.get_by_label('Título', exact=True).fill('Control de tempo de cabecera')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        row = page.locator('[data-import-jobs] li').filter(has_text='Control de tempo de cabecera')
        row.get_by_role('button', name='Revisar').click()
        page.get_by_role('button', name='Buscar tempo inicial').click()
        tempo = page.get_by_label('Tempo (BPM)', exact=True)
        expect(tempo).to_have_value('80')
        expect(page.locator('[data-review-tempo-status]')).to_contain_text('negra = 94')
        page.get_by_role('button', name='Usar 94 BPM tras cotejar').click()
        expect(tempo).to_have_value('94')
        details = page.get_by_text('Corregir título, tempo, notas o silencios', exact=True)
        edit_status = page.locator('[data-review-save-status]')
        if not page.get_by_role('button', name='Comprobar cambios').is_visible():
            details.click()
        voice = page.locator('[data-review-form] [data-voice="rh"]')
        original_voice = voice.input_value()
        voice.fill('C4q')
        page.get_by_role('button', name='Comprobar cambios').click()
        expect(edit_status).to_be_visible()
        expect(edit_status).to_have_attribute('data-state', 'error')
        voice.fill(original_voice)
        expect(edit_status).to_be_hidden()
        page.get_by_role('button', name='Comprobar cambios').click()
        expect(edit_status).to_have_attribute('data-state', 'valid')
        page.get_by_role('button', name='Guardar borrador', exact=True).click()
        expect(edit_status).to_be_visible()
        expect(edit_status).to_have_attribute('data-state', 'saved')
        notation = page.locator('[data-review-score]')
        original_svg = notation.inner_html()
        document_toggle = page.locator('[data-review-document-toggle]')
        if document_toggle.get_attribute('aria-expanded') == 'false':
            document_toggle.click()
        expect(notation).to_be_hidden()
        image = page.locator('[data-review-document-image] img')
        expect(image).to_be_visible()
        page.wait_for_function('() => document.querySelector("[data-review-document-image] img")?.naturalWidth > 0')
        expect(page.locator('[data-review-document-status]')).to_contain_text('no incorpora todos los ajustes')
        secondary = page.locator('[data-figure-id="m1:n3"]')
        expect(secondary).to_be_visible()
        secondary.click()
        expect(page.locator('[data-review-document-status]')).to_contain_text('voz 2')
        expect(page.locator('[data-correction]').get_by_label('Nota', exact=True)).to_have_value('G')
        page.get_by_role('button', name='Ver partitura de práctica').click()
        expect(notation).to_be_visible()
        assert notation.inner_html() == original_svg
        with browser.new_context() as reopened:
            fresh = reopened.new_page()
            fresh.goto(url)
            fresh.get_by_role('button', name='MusicXML o reconocer PDF').click()
            fresh.locator('[data-import-jobs] li').filter(has_text='Control de tempo de cabecera').get_by_role(
                'button', name='Revisar').click()
            expect(fresh.get_by_label('Tempo (BPM)', exact=True)).to_have_value('94')

        page.get_by_role('button', name='Volver al lote').click()
        page.locator('[data-import-files]').set_input_files(motif_pdf)
        source_list = page.locator('[data-import-source]')
        motif_option = source_list.locator('option').filter(has_text='motif.pdf')
        source_list.select_option(value=motif_option.get_attribute('value'))
        page.get_by_label('Título', exact=True).fill('Control de pasaje repetido')
        page.get_by_role('button', name='Guardar pieza en el lote').click()
        page.get_by_role('button', name='Convertir lote').click()
        row = page.locator('[data-import-jobs] li').filter(has_text='Control de pasaje repetido')
        row.get_by_role('button', name='Revisar').click(timeout=45_000)
        job_id = row.locator('[data-action="review"]').get_attribute('data-job')
        motif = review()
        assert motif['draft'], motif['report'].get('error')
        findings = motif['consistencySuspicions']
        assert [(f['index'], f['event']) for f in findings] == [(3, 0)], findings
        status = page.locator('[data-review-issue-status]')
        for _ in range(1 + len(motif['report']['warnings']) + len(motif['pitchSuspicions'])):
            if 'variante escrita' in status.inner_text():
                break
            page.get_by_role('button', name='Siguiente incidencia').click()
        expect(status).to_contain_text('variante escrita')
        expect(page.locator('[data-review-bar]')).to_have_value('3')
        page.get_by_role('button', name='Ver esta figura').click()
        expect(highlight).to_be_visible()
        page.locator('[data-review-bar]').select_option('0')
        voice = page.locator('[data-review-form] [data-voice="rh"]')
        if not voice.is_visible():
            page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
        expect(voice).to_have_value('E4q G4q B4q D5q')
        voice.fill('E4q. G4e B4q D5q')
        page.get_by_role('button', name='Guardar borrador', exact=True).click()
        expect(page.locator('[data-review-save-status]')).to_have_attribute('data-state', 'saved')
        state = json.loads((work / 'data' / 'imports' / 'gui' / 'jobs' / job_id / 'state.json').read_bytes())
        assert state['figureEdits'][0]['target']['id'] == 'm1'
        response = page.request.get(url + f'/api/score-import/jobs/{job_id}/engraving',
                                    params={'attempt': state['folder'], 'measure': 0})
        assert response.ok, response.text()
        document = response.json()
        assert not document['hasProjectionEdits'], document.keys()
        assert {'m1:n1', 'm1:n2'} <= {hit['id'] for hit in document['hitboxes']}
        return job_id, state['folder']


def verify_restarted_review(url, headed, job_id, attempt):
    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page()
        page.goto(url)
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        jobs = page.locator('[data-import-jobs] li')
        jobs.filter(has_text='Control de tempo de cabecera').get_by_role('button', name='Revisar').click()
        expect(page.get_by_label('Tempo (BPM)', exact=True)).to_have_value('94')
        page.get_by_role('button', name='Volver al lote').click()
        jobs.filter(has_text='Control de pasaje repetido').get_by_role('button', name='Revisar').click()
        page.locator('[data-review-bar]').select_option('0')
        expect(page.locator('[data-review-form] [data-voice="rh"]')).to_have_value('E4q. G4e B4q D5q')
        response = page.request.get(url + f'/api/score-import/jobs/{job_id}/engraving',
                                    params={'attempt': attempt, 'measure': 0})
        assert response.ok, response.text()
        assert not response.json()['hasProjectionEdits']


def open_synthetic_review(page, source, title):
    page.locator('[data-import-files]').set_input_files(str(source))
    page.locator('[data-import-source]').select_option(label=source.name)
    page.get_by_label('Título', exact=True).fill(title)
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    row = page.locator('[data-import-jobs]').get_by_role('listitem').filter(has_text=title)
    page.get_by_role('button', name='Convertir lote').click()
    row.get_by_role('button', name='Revisar').click()


def test_mixed_chord(page, data, screenshots):
    source = data / 'acorde-de-dos-figuras.musicxml'
    short = note('G4', 4, 'quarter').replace('<note>', '<note><chord/>')
    source.write_text(f'<score-partwise><part id="P1"><measure number="1">{ATTR}{note("C4", 8, "half")}{short}'
                      f'<backup><duration>8</duration></backup>{note("C3", 8, "half", staff=2, voice=2)}'
                      '</measure></part></score-partwise>', encoding='utf-8')
    page.get_by_role('button', name='Volver al lote').click()
    open_synthetic_review(page, source, 'Acorde de prueba')
    engraving = page.locator('[data-review-score]')
    expect(engraving.locator('[data-figure-staff]')).to_have_count(3)
    engraving.locator('[data-notes="67"] .score-figure-hit').first.click()
    expect(page.get_by_label('Duración', exact=True)).to_have_value('q')
    if screenshots:
        screenshots.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(screenshots / 'oido-acorde-dos-figuras.png'))
    page.get_by_label('He cotejado esta versión', exact=False).check()
    page.get_by_role('button', name='Añadir a la biblioteca').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Añadida a la biblioteca')
    page.get_by_role('button', name='Cerrar', exact=True).click()
    page.locator('[data-song]').select_option(label='Acorde de prueba · biblioteca')
    choice = page.locator('[data-practice-setting="songHand"]')
    expect(choice.locator('xpath=..')).to_contain_text('Pentagramas')
    choice.select_option(label='Superior')
    expect(choice).to_have_value('right')
    choice.select_option(label='Ambos')
    page.get_by_role('button', name='MusicXML o reconocer PDF').click()
    print('Mixed chord: two written figures selectable separately, with no extra written rest')


def test_document_chord_member(page, url, data):
    source = data / 'acorde-documental.musicxml'
    chord = note('C4', 8, 'half').replace('<note>', '<note><chord/>')
    source.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                      f'</score-part></part-list><part id="P1"><measure number="1">{ATTR}'
                      f'{note("G4", 8, "half")}{chord}{BACK}{note("C3", 8, "half", staff=2, voice=2)}'
                      '</measure></part></score-partwise>', encoding='utf-8')
    open_synthetic_review(page, source, 'Nota de un acorde')
    job_id = page.locator('[data-import-jobs] li').filter(has_text='Nota de un acorde').locator(
        '[data-action="review"]').get_attribute('data-job')
    state_file = data / 'imports' / 'gui' / 'jobs' / job_id / 'state.json'
    engraving = url + f'/api/score-import/jobs/{job_id}/engraving'

    def positions():
        state = json.loads(state_file.read_bytes())
        response = page.request.get(engraving, params={'attempt': state['folder'], 'measure': 0})
        assert response.ok, response.text()
        document = response.json()
        assert not document['hasProjectionEdits']
        return {hit['id']: hit['box'][1] for hit in document['hitboxes']}

    before = positions()
    page.get_by_role('button', name='Ver documento musical').click()
    c = page.locator('[data-figure-id="m1:n2"]')
    expect(c).to_be_visible()
    c.press('Enter')
    editor = page.locator('[data-correction]')
    expect(editor.get_by_label('Nota', exact=True).and_(page.locator(':focus'))).to_have_value('C')
    editor.get_by_role('button', name='Tomar altura del piano MIDI').click()
    page.evaluate('''() => oido.midi.dispatchEvent(new CustomEvent('noteon', {
        detail: { source: 'midi', note: 69 }
    }))''')
    assert sorted(editor.get_by_label('Nota', exact=True).evaluate_all('(items) => items.map(i => i.value)')) == ['A', 'G']
    engraving_pixels = '''() => {
        const img = document.querySelector('[data-review-document-image] img');
        if (!img?.naturalWidth) return null;
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 680;
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL();
    }'''
    page.wait_for_function(engraving_pixels)
    original_pixels = page.evaluate(engraving_pixels)
    editor.get_by_role('button', name='Aplicar figura').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Borrador guardado automáticamente')
    page.wait_for_function(f'''original => {{
        const current = ({engraving_pixels})();
        return current !== null && current !== original;
    }}''', arg=original_pixels)
    after = positions()
    assert after['m1:n2'] < before['m1:n2']
    assert abs(after['m1:n1'] - before['m1:n1']) < .001
    print('Document chord: selected C4 by source identity and changed only that note using MIDI')


def test_document_scrolls_to_selected_measure(page, data):
    source = data / 'compases-documentales.musicxml'
    bars = ''.join(f'<measure number="{i}">{ATTR if i == 1 else ""}{note("C4", 8, "half")}'
                   f'{BACK}{note("E3", 8, "half", staff=2)}</measure>' for i in range(1, 49))
    source.write_text('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name>'
                      f'</score-part></part-list><part id="P1">{bars}</part></score-partwise>', encoding='utf-8')
    page.get_by_role('button', name='Volver al lote').click()
    open_synthetic_review(page, source, 'Navegación del documento')
    page.locator('[data-review-document-image]').evaluate("(panel) => panel.style.maxHeight = '160px'")
    page.get_by_role('button', name='Ver documento musical').click()
    page.locator('[data-review-bar]').evaluate("(bar) => { bar.value = '19'; bar.dispatchEvent(new Event('change')); }")
    page.wait_for_function('''() => {
      const panel = document.querySelector('[data-review-document-image]');
      const hits = [...panel.querySelectorAll('[data-figure-id^="m20:"]')];
      const bounds = panel.getBoundingClientRect();
      return panel.scrollTop > 0 && hits.length === 2 && hits.every(hit => {
        const box = hit.getBoundingClientRect();
        return box.height > 0 && box.top >= bounds.top && box.bottom <= bounds.bottom;
      });
    }''')
    page.get_by_role('button', name='Ver partitura de práctica').click()
    expect(page.locator('[data-review-bar]')).to_have_value('19')


def test_cross_staff_tie(page, data, screenshots):
    source = data / 'ligadura-entre-pentagramas.musicxml'
    start_note = note('C4', 8, 'half', voice='melody:main', other='<tie type="start"/>')
    end_note = note('C4', 8, 'half', staff=2, voice='melody:main', other='<tie type="stop"/>')
    source.write_text(f'<score-partwise><part id="P1"><measure number="1">{ATTR}{start_note}</measure>'
                      f'<measure number="2"><print new-page="yes"/>{end_note}'
                      f'<backup><duration>8</duration></backup>{note("D4", 8, "half", voice=2)}</measure>'
                      '</part></score-partwise>', encoding='utf-8')
    open_synthetic_review(page, source, 'Ligadura de prueba')
    expect(page.locator('[data-review-score] .tie-cross-staff')).to_be_visible()
    page.get_by_label('He cotejado esta versión', exact=False).check()
    page.get_by_role('button', name='Añadir a la biblioteca').click()
    expect(page.locator('[data-import-message]')).to_contain_text('Añadida a la biblioteca')
    page.get_by_role('button', name='Cerrar', exact=True).click()
    page.locator('[data-song]').select_option(label='Ligadura de prueba · biblioteca')
    expect(page.locator('[data-practice-setting="songHand"]')).to_have_count(0)
    start(page)
    expect(page.locator('#p-score .tie-cross-staff').first).to_be_visible()
    if screenshots:
        screenshots.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(screenshots / 'oido-ligadura-entre-pentagramas.png'))
    for i, midi in enumerate((60, 62)):
        press(page, [midi])
        page.wait_for_function('i => oido.trainer.take?.follower?.i === i', arg=i + 1)
    print('Cross-staff tie: engraved, installed and practised in Edge without a second C4 attack')


def test_unlink_interrupted_tie(page, url, data):
    start = note('C4', 4, 'quarter', other='<tie type="start"/><notations><tied type="start"/></notations>')
    stop = note('C4', 8, 'half', other='<tie type="stop"/><notations><tied type="stop"/></notations>')
    rest = '<note><rest/><duration>4</duration><type>quarter</type></note>'
    xml = (f'<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>'
           f'<part id="P1"><measure number="1">{ATTR}{start}{rest}</measure>'
           f'<measure number="2">{stop}</measure></part></score-partwise>').encode()
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(
        {'name': 'ligadura-interrumpida.musicxml', 'mimeType': 'application/xml', 'buffer': xml})
    page.locator('[data-import-source]').select_option(label='ligadura-interrumpida.musicxml')
    page.get_by_label('Título', exact=True).fill('Control de ligadura interrumpida')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    page.get_by_role('button', name='Convertir lote').click()
    row = page.locator('[data-import-jobs] li').filter(has_text='Control de ligadura interrumpida')
    blocked = row.get_by_role('button', name='Ver error')
    job_id = blocked.get_attribute('data-job')
    blocked.click()
    page.get_by_role('button', name='Quitar ligadura tras cotejar').click()
    expect(page.locator('[data-review-form]')).to_be_visible(timeout=20_000)
    base = url + f'/api/score-import/jobs/{job_id}'
    review = page.request.get(base + '/review').json()
    assert review['draft']['rh'] == 'C4q rq | C4h'
    job = data / 'imports' / 'gui' / 'jobs' / job_id
    state = json.loads((job / 'state.json').read_bytes())
    assert (job / state['folder'] / review['report']['musicxml']).read_bytes() == xml
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Revisar').click()
    page.get_by_role('button', name='Deshacer cambio de compás').click()
    expect(page.get_by_role('button', name='Quitar ligadura tras cotejar')).to_be_visible(timeout=20_000)
    assert page.request.get(base + '/review').json()['draft'] is None
    page.get_by_role('button', name='Rehacer cambio de compás').click()
    expect(page.locator('[data-review-form]')).to_be_visible(timeout=20_000)
    assert page.request.get(base + '/review').json()['draft']['rh'] == 'C4q rq | C4h'


def test_locate_delayed_tie(page, url, data):
    import pymupdf

    start = note('C4', 8, 'half', other='<tie type="start"/>')
    stop = note('C4', 4, 'quarter', other='<tie type="stop"/>')
    xml = (f'<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>'
           f'<part id="P1"><measure number="1">{ATTR}{start}</measure>'
           f'<measure number="2"><print new-page="yes"/>{note("D4", 2, "eighth")}{stop}{note("E4", 2, "eighth")}</measure>'
           '</part></score-partwise>').encode()
    source = data / 'ligadura-desplazada.musicxml'
    source.write_bytes(xml)
    reference = data / 'ligadura-referencia.pdf'
    with pymupdf.open() as document:
        for label in ('Synthetic review source', 'Synthetic review destination'):
            document.new_page().insert_text((50, 50), label)
        document.save(reference)
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files([source, reference])
    page.locator('[data-import-source]').select_option(label=source.name)
    page.get_by_label('Título', exact=True).fill('Control de ligadura desplazada')
    page.get_by_text('Adjuntar PDF original para cotejar el MusicXML', exact=True).click()
    page.get_by_label('PDF original', exact=True).select_option(label=reference.name)
    page.get_by_label('Páginas del original', exact=True).fill('1-2')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    page.get_by_role('button', name='Convertir lote').click()
    row = page.locator('[data-import-jobs] li').filter(has_text='Control de ligadura desplazada')
    blocked = row.get_by_role('button', name='Ver error')
    job_id = blocked.get_attribute('data-job')
    blocked.click()
    review = page.request.get(url + f'/api/score-import/jobs/{job_id}/review').json()
    findings = [i for i in review['report']['warnings'] if 'posible destino de la ligadura' in i['message']]
    assert [(i['index'], i['event']) for i in findings] == [(0, 0)]
    assert review['report']['measures'][0]['notes'][0]['delayed_tie_stop'] == 'm2:n2'
    page.get_by_role('button', name='Siguiente incidencia').click()
    expect(page.get_by_role('group', name='Navegación de incidencias')).to_contain_text('El posible destino de la ligadura')
    expect(page.get_by_role('combobox', name='Compás reconocido')).to_have_value('0')
    pdf = page.locator('[data-review-image] img')
    expect(pdf).to_have_attribute('alt', 'Página 1 del PDF original')
    expect(page.get_by_text('El PDF no está vinculado por compás', exact=False)).to_be_visible()
    expect(page.get_by_role('button', name='Ver posible destino en el PDF')).to_have_count(0)
    page.locator('[data-review-page]').select_option('2')
    expect(pdf).to_have_attribute('alt', 'Página 2 del PDF original')
    page.locator('[data-review-page]').select_option('1')
    expect(pdf).to_have_attribute('alt', 'Página 1 del PDF original')
    expect(page.get_by_role('combobox', name='Compás reconocido')).to_have_value('0')
    expect(page.get_by_role('button', name='Quitar ligadura tras cotejar')).to_have_count(0)


def scanned_header_fixture(data):
    import pymupdf
    from omr_raster_probe import page_image
    from omr_reference_probe import render

    direction = ('<direction placement="above"><direction-type><words>Moderato</words></direction-type>'
                 '<direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>108</per-minute>'
                 '</metronome></direction-type></direction>')
    bars = ''.join(f'<measure number="{k + 1}">' + (ATTR + direction if not k else '') + note('C4', 8, 'half')
                   + '</measure>' for k in range(8))
    data.mkdir(parents=True, exist_ok=True)
    source = data / 'cabecera-escaneada.musicxml'
    source.write_text('<score-partwise version="4.0"><work><work-title>Synthetic Study</work-title></work>'
                      '<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>'
                      f'<part id="P1">{bars}</part></score-partwise>', encoding='utf-8')
    vector = data / 'cabecera-vectorial.pdf'
    render(source, vector)
    image = page_image(vector, 200)
    png, scanned = data / 'cabecera.png', data / 'cabecera-escaneada.pdf'
    image.save(png)
    with pymupdf.open() as pdf:
        sheet = pdf.new_page(width=image.width * 72 / 200, height=image.height * 72 / 200)
        sheet.insert_image(sheet.rect, filename=str(png))
        pdf.save(scanned)
    # The tempo must come from the image, not from the MusicXML used to build the review.
    plain = data / 'sin-tempo.musicxml'
    plain.write_text(source.read_text(encoding='utf-8').replace(direction, ''), encoding='utf-8')
    return plain, scanned


def test_scanned_header_tempo(page, fixture):
    plain, scanned = fixture
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files([plain, scanned])
    page.locator('[data-import-source]').select_option(label=plain.name)
    page.get_by_label('Título', exact=True).fill('Control de cabecera escaneada')
    if not page.locator('[data-import-reference-source]').is_visible():
        page.get_by_text('Adjuntar PDF original para cotejar el MusicXML', exact=True).click()
    page.locator('[data-import-reference-source]').select_option(label=scanned.name)
    page.locator('[data-import-reference-pages]').fill('1')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    page.get_by_role('button', name='Convertir lote').click()
    row = page.locator('[data-import-jobs] li').filter(has_text='Control de cabecera escaneada')
    row.get_by_role('button', name='Revisar').click()
    page.get_by_role('button', name='Buscar tempo inicial').click()
    status = page.locator('[data-review-tempo-status]')
    expect(status).to_contain_text('se lee «= 108», pero no la figura', timeout=30_000)
    expect(page.get_by_role('button', name='Usar 108 BPM tras cotejar')).to_be_hidden()
    units = page.get_by_role('group', name='Figura del metrónomo')
    expect(units.get_by_role('button')).to_have_count(4)
    units.get_by_role('button', name='Negra = 108 → 108 BPM').click()
    expect(page.get_by_label('Tempo (BPM)', exact=True)).to_have_value('108')
    page.get_by_role('button', name='Usar «Moderato» como indicación tras cotejar').click()
    expect(page.get_by_label('Indicación de tempo inicial', exact=True)).to_have_value('Moderato')
    print('Scanned header: OCR located «= 108», the student chose the note value, and Moderato was prepared')


def test_unpitched_rhythm_policy(page, url, data):
    upper = note('C4', 4, 'quarter', other='<notehead>slash</notehead>') + note('D4', 4, 'quarter')
    xml = (f'<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>'
           f'<part id="P1"><measure number="1">{ATTR}{upper}</measure></part></score-partwise>').encode()
    page.get_by_role('button', name='Volver al lote').click()
    page.locator('[data-import-files]').set_input_files(
        {'name': 'ritmo-sin-altura.musicxml', 'mimeType': 'application/xml', 'buffer': xml})
    page.locator('[data-import-source]').select_option(label='ritmo-sin-altura.musicxml')
    page.get_by_label('Título', exact=True).fill('Control de ritmo sin altura')
    page.get_by_role('button', name='Guardar pieza en el lote').click()
    page.get_by_role('button', name='Convertir lote').click()
    row = page.locator('[data-import-jobs] li').filter(has_text='Control de ritmo sin altura')
    blocked = row.get_by_role('button', name='Ver error')
    job_id = blocked.get_attribute('data-job')
    blocked.click()
    page.get_by_role('button', name='Conservar el tiempo sin tocar teclas').click()
    expect(page.get_by_text('Adaptación de práctica: figuras rítmicas sin altura omitidas.')).to_be_visible()
    base = url + f'/api/score-import/jobs/{job_id}'
    review = page.request.get(base + '/review').json()
    assert review['draft']['rh'] == 'rq D4q'
    assert review['report']['reused_musicxml']
    job = data / 'imports' / 'gui' / 'jobs' / job_id
    state = json.loads((job / 'state.json').read_bytes())
    assert (job / state['folder'] / review['report']['musicxml']).read_bytes() == xml
    page.get_by_role('button', name='Ver documento musical').click()
    page.wait_for_function('() => document.querySelector("[data-review-document-image] img")?.naturalWidth > 0')
    page.get_by_role('button', name='Volver al lote').click()
    row.get_by_role('button', name='Revisar').click()
    page.get_by_role('button', name='Crear otra revisión sin omitirlas').click()
    copy = row.filter(has_text='Nueva revisión')
    expect(copy.get_by_role('button', name='Ver error')).to_be_visible(timeout=20_000)
    assert page.request.get(base + '/review').json()['draft']['rh'] == 'rq D4q'
    copy.get_by_role('button', name='Ver error').click()


def test_unwritten_time(page, url, data):
    # An OMR export that lost a notehead: the next attack stays in place and <forward> hides the gap.
    source = data / 'figura-omitida.musicxml'
    source.write_text(
        '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part>'
        f'</part-list><part id="P1"><measure number="1">{ATTR}{note("E5", 2, "eighth")}'
        '<forward><duration>2</duration><voice>1</voice><staff>1</staff></forward>'
        f'{note("C5", 4, "quarter")}{BACK}{note("C3", 8, "half", staff=2, voice=2)}</measure>'
        f'<measure number="2">{note("C5", 8, "half")}{BACK}{note("C3", 8, "half", staff=2, voice=2)}</measure>'
        '</part></score-partwise>', encoding='utf-8')
    page.get_by_role('button', name='Volver al lote').click()
    open_synthetic_review(page, source, 'Control de figura omitida')
    row = page.locator('[data-import-jobs] li').filter(has_text='Control de figura omitida')
    base = url + f'/api/score-import/jobs/{row.locator("[data-action=review]").get_attribute("data-job")}/review'
    review = page.request.get(base).json()
    assert review['draft'], review['report'].get('error')
    gaps = [i for i in review['incidents'] if i.get('cause') == 'tiempo-sin-figura']
    assert [(i['index'], i['kind']) for i in gaps] == [(0, 'Sospecha')], review['incidents']
    status = page.locator('[data-review-issue-status]')
    for _ in range(len(review['incidents'])):
        if 'ni silencio escritos' in status.inner_text():
            break
        page.get_by_role('button', name='Siguiente incidencia').click()
    expect(status).to_contain_text('entre ½ y 1 negras')
    expect(page.locator('[data-review-bar]')).to_have_value('0')
    voice = page.locator('[data-review-form] [data-voice="rh"]')
    if not voice.is_visible():
        page.get_by_text('Corregir título, tempo, notas o silencios', exact=True).click()
    written = voice.input_value()
    assert written.startswith('E5e re C5q'), written
    voice.fill(written.replace('E5e re', 'E5e D5e', 1))
    page.get_by_role('button', name='Guardar borrador', exact=True).click()
    expect(page.locator('[data-review-save-status]')).to_have_attribute('data-state', 'saved')
    corrected = page.request.get(base).json()
    assert not [i for i in corrected['incidents'] if i.get('cause') == 'tiempo-sin-figura'], corrected['incidents']
    print('Unwritten time: lost eighth reported in a bar that adds up, cleared after writing the figure')


def run_rhythm_workflow(url, data, headed, screenshots=None):
    scanned_header = scanned_header_fixture(data.parent / 'fixtures-scanned')
    with sync_playwright() as playwright, playwright.chromium.launch(
            channel='msedge', headless=not headed, args=['--mute-audio']) as browser:
        page = browser.new_page(viewport={'width': 400, 'height': 850}, permissions=['midi', 'midi-sysex'])
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready')
        page.get_by_role('button', name='MusicXML o reconocer PDF').click()
        test_duration_repair(page, data)
        test_overlap_repair(page, data, screenshots)
        test_tied_transfer(page)
        test_confirm_partial_bar(page, data)
        test_mixed_chord(page, data, screenshots)
        test_document_chord_member(page, url, data)
        test_document_scrolls_to_selected_measure(page, data)
        test_voice_transfer(page, data)
        test_unlink_interrupted_tie(page, url, data)
        test_locate_delayed_tie(page, url, data)
        test_scanned_header_tempo(page, scanned_header)
        test_unpitched_rhythm_policy(page, url, data)
        test_unwritten_time(page, url, data)
        page.get_by_role('button', name='Volver al lote').click()
        test_cross_staff_tie(page, data, screenshots)
        assert not errors, errors


@contextmanager
def review_server(install_root, work, assets):
    with subprocess.Popen(['node', str(install_root / 'server.mjs'), '--port', '0', '--no-pianoteq',
            '--data-dir', str(work / 'data'), '--assets-dir', str(assets)], stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, encoding='utf-8') as server:
        url, log_reader = None, None
        server_log = deque(maxlen=30)
        try:
            for line in server.stdout:
                if 'Oído at ' in line:
                    url = line.strip().split('Oído at ')[1]
                    break
                server_log.append(line)
            assert url, 'Oído no inició'
            log_reader = Thread(target=lambda: server_log.extend(server.stdout), daemon=True)
            log_reader.start()
            yield url
        except Exception:
            print(''.join(server_log), end='')
            raise
        finally:
            if url and server.poll() is None:
                with urlopen(Request(f'{url}/api/shutdown', method='POST'), timeout=5):
                    pass
            if server.poll() is None:
                server.wait(15)
            if log_reader:
                log_reader.join(timeout=2)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('pdf', type=Path, nargs='?', help='One-page public-domain Petzold minuet (Mutopia A4)')
    parser.add_argument('--headed', action='store_true')
    parser.add_argument('--install-root', type=Path, default=ROOT)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--compare', action='store_true', help='Exercise all engines on the two-page Bach BWV 846 benchmark PDF')
    modes.add_argument('--repair-pitch', action='store_true', help='Exercise a synthetic bad pitch next to a reference PDF')
    modes.add_argument('--repair-rhythm', action='store_true', help='Exercise synthetic graphical rhythm repair without a PDF')
    modes.add_argument('--valid-source', action='store_true', help='Exercise detector localization in a valid synthetic score')
    modes.add_argument('--discrepancy-review', action='store_true',
                       help='Exercise HOMR discrepancy adoption, undo, practice and persistence in Edge')
    modes.add_argument('--two-hands', action='store_true',
                       help='Exercise a piano score recognized as two independent parts, with a multitrack MIDI, in Edge')
    modes.add_argument('--midi-review', action='store_true',
                       help='Exercise PDF plus MIDI review, localized correction, undo/redo and persistence in Edge')
    parser.add_argument('--screenshots', type=Path)
    parser.add_argument('--vector-evidence', action='store_true', help='Measure vector alignment using the existing --valid-source reading')
    args = parser.parse_args()
    if args.vector_evidence and not args.valid_source:
        parser.error('--vector-evidence requires --valid-source')
    if args.pdf is None and not (args.repair_rhythm or args.valid_source or args.discrepancy_review or args.midi_review or args.two_hands):
        parser.error('a PDF is required unless a synthetic workflow is selected')
    with tempfile.TemporaryDirectory(prefix='oido-e2e-import-') as tmp:
        work = Path(tmp)
        env = os.environ.copy()
        python = env.get('OIDO_IMPORT_PYTHON') or str(Path(env['LOCALAPPDATA']) / 'Oido/import-env/Scripts/python.exe')
        pdf = work / 'minueto.pdf'
        if not (args.compare or args.repair_pitch or args.repair_rhythm or args.valid_source or
                args.discrepancy_review or args.midi_review or args.two_hands):
            subprocess.run([python, '-c', 'from pypdf import PdfWriter; import sys; w=PdfWriter(); '
                'w.add_blank_page(width=595,height=842); w.append(sys.argv[1],pages=(0,1)); w.write(sys.argv[2])',
                str(args.pdf), str(pdf)], check=True)
            subprocess.run([python, '-c', 'import sys; from pathlib import Path; '
                'from omr_contrast_probe import prepare; prepare(Path(sys.argv[1]), Path(sys.argv[2]))',
                str(args.pdf.resolve()), str(work)], cwd=ROOT / 'test', check=True)
        assets = work / 'assets'
        fixtures.make_assets(assets)
        with review_server(args.install_root, work, assets) as url:
            if args.compare:
                run_comparison(url, args.pdf, work / 'data', args.headed, args.screenshots)
                print('COMPARISON E2E OK: Edge, tres motores, PDF original y esfuerzo local')
            elif args.repair_pitch:
                run_pitch_workflow(url, args.pdf, args.screenshots, args.headed)
            elif args.repair_rhythm:
                run_rhythm_workflow(url, work / 'data', args.headed, args.screenshots)
            elif args.valid_source:
                saved = run_valid_source_workflow(url, work, args.headed, args.screenshots, args.vector_evidence)
            elif args.discrepancy_review:
                saved = run_discrepancy_review_workflow(url, work, args.headed, args.screenshots)
            elif args.midi_review:
                saved = run_midi_assisted_workflow(url, work, args.headed, args.screenshots)
            elif args.two_hands:
                run_two_hands_workflow(url, work, args.headed, args.screenshots)
                run_standard_figures_workflow(url, work, args.headed, args.screenshots)
                print('TWO HANDS E2E OK: Edge, automatic combination, multitrack MIDI, Verovio, practice and reusable part changes')
            else:
                run(url, pdf, work / 'weak.pdf', work / 'data', args.headed)
                print('IMPORT E2E OK: Edge, Audiveris, reintento, cancelación, revisión, audio e instalación en caliente')
        if args.valid_source:
            with review_server(args.install_root, work, assets) as url:
                verify_restarted_review(url, args.headed, *saved)
            print('VALID SOURCE E2E OK: Edge, exact source links, repeated-passage review and persisted edits after restart')
        elif args.discrepancy_review:
            with review_server(args.install_root, work, assets) as url:
                verify_restarted_crosscheck(url, work, args.headed, saved, args.screenshots)
            print('DISCREPANCY REVIEW E2E OK: Edge, localized correction, preserved notation, undo/redo and restart persistence')
        elif args.midi_review:
            with review_server(args.install_root, work, assets) as url:
                verify_restarted_midi(url, saved, args.headed, args.screenshots)
            print('MIDI REVIEW E2E OK: Edge, PDF/MIDI alignment, localized correction, undo/redo and restart persistence')
