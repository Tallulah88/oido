"""Local Audiveris / MusicXML importer for Oído. No network access."""

import argparse
import contextlib
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from collections import Counter, defaultdict
from copy import copy, deepcopy
from fractions import Fraction as F
from importlib.metadata import version, PackageNotFoundError
from pathlib import Path
from importlib.util import module_from_spec, spec_from_file_location
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
document_spec = spec_from_file_location('score_document', Path(__file__).with_name('score-document.py'))
document = module_from_spec(document_spec)
document_spec.loader.exec_module(document)
midi_spec = spec_from_file_location('score_midi', Path(__file__).with_name('score-midi.py'))
score_midi = module_from_spec(midi_spec)
midi_spec.loader.exec_module(score_midi)
parts_spec = spec_from_file_location('score_parts', Path(__file__).with_name('score-parts.py'))
score_parts = module_from_spec(parts_spec)
parts_spec.loader.exec_module(score_parts)
LIMIT = 16 * 1024 * 1024
MAJOR = dict(enumerate(('Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'), -7))
MINOR = dict(enumerate(('Abm', 'Ebm', 'Bbm', 'Fm', 'Cm', 'Gm', 'Dm', 'Am', 'Em', 'Bm', 'F#m', 'C#m', 'G#m', 'D#m', 'A#m'), -7))
PITCH = {-1: 'b', 0: '', 1: '#', 2: 'x'}
DURATIONS = {F(n) * (F(2, 3) if triplet else 1) * (F(3, 2) if dot else 1):
             name + ('3' if triplet else '') + ('.' if dot else '')
             for n, name in [(4, 'w'), (2, 'h'), (1, 'q'), (F(1, 2), 'e'),
                             (F(1, 4), 's'), (F(1, 8), 't'), (F(1, 16), 'u'),
                             (F(1, 32), 'v'), (F(1, 64), 'a'), (F(1, 128), 'b'), (F(1, 256), 'c'),
                             (8, 'd'), (16, 'l'), (32, 'm')]
             for triplet in (True, False) for dot in (True, False)}
TEMPO = {'rit': 'rit', 'ritardando': 'rit', 'rall': 'rit', 'rallentando': 'rit',
         'accelerando': 'accel', 'accel': 'accel', 'rubato': 'rubato',
         'tempo rubato': 'rubato', 'molto rubato': 'moltoRubato', 'a tempo': 'aTempo',
         'molto ritardando': 'moltoRit', 'poco adagio': 'pocoAdagio', 'poco allegro': 'pocoAllegro'}
EXTRA_METERS = ((2, 2), (3, 2), (3, 8), (6, 8), (9, 8), (12, 8))


class ImportError(ValueError):
    pass


class InterruptedTie(ImportError):
    pass


def meter_override(value):
    return list(map(int, value.split('/'))) if isinstance(value, str) else [value, 4]


def parse_pages(text, count):
    selected = []
    for item in re.split(r'[,\s]+', text.strip()):
        m = re.fullmatch(r'([1-9][0-9]*)(?:-([1-9][0-9]*))?', item)
        if not m:
            raise ImportError('Páginas no válidas: usa, por ejemplo, 8 o 20-22,25.')
        a, b = int(m[1]), int(m[2] or m[1])
        if not (1 <= a <= b <= count) or (selected and a <= selected[-1]):
            raise ImportError(f'Páginas fuera de rango (1–{count}), repetidas o desordenadas: {item}.')
        selected.extend(range(a, b + 1))
    return selected


def contrast_pdf(subset, output, chosen, adjusted, dpi, workspace, mode='contrast'):
    import pypdfium2 as pdfium
    from PIL import ImageOps
    from pypdf import PdfReader, PdfWriter

    source = PdfReader(subset)
    writer = PdfWriter()
    with pdfium.PdfDocument(subset) as pdf:
        for index, physical in enumerate(chosen):
            if (workspace / 'cancel').exists():
                raise ImportError('Conversión cancelada.')
            if physical not in adjusted:
                writer.add_page(source.pages[index])
                continue
            with contextlib.closing(pdf[index]) as page:
                w, h = page.get_size()
                scale = dpi / 72
                if w * scale > 7000 or h * scale > 7000 or w * h * scale ** 2 > 24_000_000:
                    raise ImportError(f'Página {physical} demasiado grande para ajustar el contraste a {dpi} ppp.')
                with contextlib.closing(page.render(scale=scale, grayscale=True)) as bitmap:
                    with io.BytesIO() as stream:
                        image = bitmap.to_pil()
                        if mode != 'gray':
                            image = ImageOps.autocontrast(image)
                        if mode == 'binary':
                            image = image.point(lambda shade: 0 if shade < 160 else 255, mode='1')
                        image.save(stream, format='PDF', resolution=dpi, **({} if image.mode == '1' else {'quality': 98}))
                        stream.seek(0)
                        writer.add_page(PdfReader(stream).pages[0])
    writer.write(output)


def export_provenance(log, exports, pages):
    by_name = {}
    pending = None
    for line in log.splitlines():
        if match := re.search(r'Exporting sheet\(s\): \[((?:#\d+)+)\]', line):
            indices = [int(n) for n in re.findall(r'\d+', match[1])]
            pending = [pages[n - 1] for n in indices] if all(1 <= n <= len(pages) for n in indices) else None
        elif match := re.search(r'\| Score (.+?) exported to ', line):
            by_name[match[1]] = pending
            pending = None
    return [{'file': path.name, 'pages': by_name.get(path.name, by_name.get(path.stem))} for path in exports]


def transcription_failures(log, stem, pages):
    indices = {int(n) for n in re.findall(rf'\[{re.escape(stem)}#(\d+)\].*Error processing stub', log)}
    if len(pages) == 1 and re.search(rf'\[{re.escape(stem)}\].*Error processing stub', log):
        indices.add(1)
    return [pages[n - 1] for n in sorted(indices) if 1 <= n <= len(pages)]


def run_audiveris(pdf, pages, executable, workspace, dpi=None, report=None, contrast=None,
                  raster='contrast', cancel=None, deadline=None, grouping=False):
    cancel = cancel or workspace / 'cancel'
    try:
        from pypdf import PdfReader, PdfWriter
        from pypdf.errors import PyPdfError
    except ModuleNotFoundError as exc:
        raise ImportError('Para PDF instala pypdf: py -m pip install pypdf.') from exc
    subset = workspace / 'seleccion.pdf'
    try:
        reader = PdfReader(pdf, strict=False)
        if reader.is_encrypted:
            raise ImportError('El PDF está cifrado; el importador no elimina restricciones.')
        count = len(reader.pages)
        if not count:
            raise ImportError('El PDF no tiene páginas.')
        chosen = parse_pages(pages, count) if pages else list(range(1, count + 1))
        if report is not None:
            report['pages'] = chosen
        writer = PdfWriter()
        geometry = []
        for page in chosen:
            if cancel.exists():
                raise ImportError('Conversión cancelada.')
            original = reader.pages[page - 1]
            geometry.append({'page': page, 'width_pt': round(float(original.cropbox.width), 2),
                             'height_pt': round(float(original.cropbox.height), 2), 'rotation': original.rotation})
            writer.add_page(original, excluded_keys=('/Annots', '/B'))
        writer.write(subset)
        if report is not None:
            report['page_geometry'] = geometry
    except PyPdfError as exc:
        raise ImportError(f'No se pudo leer el PDF: {exc}') from exc
    entry = subset
    if contrast is not None:
        adjusted = [p for p in chosen if not contrast or p in contrast]
        if not adjusted:
            raise ImportError('Ninguna de las páginas seleccionadas coincide con las que necesitan ajuste.')
        entry = workspace / f'{raster}.pdf'
        contrast_pdf(subset, entry, chosen, adjusted, dpi or 300, cancel.parent, raster)
        if report is not None:
            report['processed_pages'] = adjusted
            if raster == 'contrast':
                report['contrast_pages'] = adjusted
            report['warnings'].append({'message': 'Se prepararon imágenes de las páginas indicadas. Coteja los símbolos pequeños con el PDF original.'})
    if report is not None:
        report.update(stage='recognition', recognition_dpi=dpi or 300)
    command = [executable, '-batch', '-export', '-output', str(workspace)]
    if dpi:
        command += ['-constant', f'org.audiveris.omr.image.ImageLoading.pdfResolution={dpi}']
    if grouping:
        command += ['-constant', 'org.audiveris.omr.sheet.grid.PeakGraph.maxConnectionWhiteRatio=0.35']
    command += ['--', str(entry)]
    with (workspace / 'audiveris.log').open('wb') as log:
        with subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT) as process:
            deadline = min(deadline or float('inf'), time.monotonic() + 360)
            while process.poll() is None:
                stopped = cancel.exists()
                if stopped or time.monotonic() >= deadline:
                    process.kill()
                    process.wait()
                    raise ImportError('Conversión cancelada.' if stopped else 'Este intento de reconocimiento agotó su tiempo máximo.')
                time.sleep(0.25)
            status = process.returncode
    exports = sorted(p for p in workspace.iterdir() if p.suffix.lower() in ('.xml', '.musicxml', '.mxl'))
    log_text = (workspace / 'audiveris.log').read_text(encoding='utf-8', errors='replace')
    if report is not None:
        missing = sorted({code for codes in re.findall(r"Missing support for '([a-z_+]+)' language\(s\)", log_text, re.ASCII)
                          for code in codes.split('+') if code})
        if missing or 'Missing support for' in log_text:
            languages = f' ({", ".join(missing)})' if missing else ''
            report['warnings'].append({'message': f'Faltan idiomas para reconocer texto en Audiveris{languages}. '
                'Instálalos en Audiveris → Tools → Languages y reintenta el reconocimiento del PDF, no solo el MusicXML. '
                'Coteja el tempo y las indicaciones impresas con el original.'})
    detection = r'No system found|No regularly spaced lines found'
    if report is not None:
        clusters = {}
        systems = {}
        for line in log_text.splitlines():
            if 'Retrieved raw line clusters:' not in line and '| Systems:' not in line:
                continue
            sheet = re.search(rf'\[{re.escape(entry.stem)}#(\d+)\]', line)
            index = int(sheet[1]) - 1 if sheet else 0 if len(chosen) == 1 else -1
            if not 0 <= index < len(chosen):
                continue
            page = str(chosen[index])
            match = re.search(r'Retrieved raw line clusters: (\d+)', line)
            if match:
                clusters[page] = max(clusters.get(page, 0), int(match[1]))
            else:
                systems[page] = [len(staves.split(',')) for staves in re.findall(r'#\d+\[([^]]+)\]', line)]
        report['staff_clusters'] = clusters
        report['systems_per_page'] = systems
        report['exports'] = export_provenance(log_text, exports, chosen)
        report['engine_exit'] = status
        report['transcription_failed_pages'] = transcription_failures(log_text, entry.stem, chosen)
    if re.search(detection, log_text):
        failed = sorted({int(sheet) for sheet in re.findall(
            rf'\[{re.escape(entry.stem)}#(\d+)\].*(?:{detection})', log_text) if 1 <= int(sheet) <= len(chosen)})
        if report is not None:
            report['failed_pages'] = [chosen[sheet - 1] for sheet in failed] or (chosen if len(chosen) == 1 else [])
        raise ImportError('Audiveris no detectó sistemas de pentagramas en una o más páginas. '
                          'Comprueba qué páginas elegiste. Si la imagen se ve tenue, prueba el ajuste de contraste.')
    if len(exports) > 1:
        raise ImportError(f'Audiveris exportó {len(exports)} segmentos. Pueden compartir página o pertenecer a partes distintas; '
                          'se conservaron por separado y no se unieron automáticamente.')
    if status or not exports:
        raise ImportError(f'Audiveris devolvió {status} y produjo {len(exports)} partituras. '
                          'Revisa audiveris.log y el .omr.')
    return exports[0], chosen


def find_audiveris():
    if executable := shutil.which('Audiveris'):
        return executable
    if local := os.environ.get('LOCALAPPDATA'):
        standalone = Path(local) / 'Oido' / 'tools' / 'Audiveris' / 'Audiveris.exe'
        if standalone.is_file():
            return str(standalone)
    return 'Audiveris'


def read_score(file):
    if file.suffix.lower() == '.mxl':
        with zipfile.ZipFile(file) as archive:
            def member(name):
                if archive.getinfo(name).file_size > LIMIT:
                    raise ImportError('MusicXML demasiado grande.')
                return archive.read(name)
            container = xml_root(member('META-INF/container.xml'))
            entry = next((x.get('full-path') for x in container.iter()
                          if x.tag.split('}')[-1] == 'rootfile' and x.get('full-path')), None)
            if not entry:
                raise ImportError('MXL sin partitura principal.')
            data = member(entry)
    else:
        with file.open('rb') as f:
            data = f.read(LIMIT + 1)
    root = xml_root(data)
    for node in root.iter():
        node.tag = node.tag.split('}')[-1]
    if root.tag != 'score-partwise':
        raise ImportError('Se necesita MusicXML score-partwise.')
    return root


def xml_root(data):
    if len(data) > LIMIT:
        raise ImportError('MusicXML demasiado grande.')
    if re.search(rb'<!ENTITY\b', data.replace(b'\0', b''), re.I):
        raise ImportError('MusicXML con declaraciones de entidades no admitido.')
    return ET.fromstring(data)


def pitch(note):
    step = note.findtext('pitch/step', '')
    alter = F(note.findtext('pitch/alter', '0'))
    octave = note.findtext('pitch/octave', '')
    if step not in tuple('CDEFGAB') or alter not in PITCH or not re.fullmatch(r'-?\d', octave):
        raise ImportError('Altura no admitida (nota no afinada, microtono o alteración fuera de rango).')
    return f'{step}{PITCH[alter]}{octave}'


def spelling(key, spelling_note, up):
    step, octave = spelling_note[0], int(re.search(r'-?\d$', spelling_note)[0])
    idx = 'CDEFGAB'.index(step) + up
    step = 'CDEFGAB'[idx % 7]
    fifths = next(k for k in MAJOR if key in (MAJOR[k], MINOR[k]))
    alter = '#' if fifths > 0 and step in 'FCGDAEB'[:fifths] else 'b' if fifths < 0 and step in 'BEADGCF'[:-fifths] else ''
    return f'{step}{alter}{octave + idx // 7}'


def time_token(note, duration):
    names = {'whole': 'w', 'half': 'h', 'quarter': 'q', 'eighth': 'e', '16th': 's', '32nd': 't',
             '64th': 'u', '128th': 'v', '256th': 'a', '512th': 'b', '1024th': 'c',
             'breve': 'd', 'long': 'l', 'maxima': 'm'}
    kind = names.get(note.findtext('type'))
    dots = len(note.findall('dot'))
    tuplet = note.find('time-modification')
    ratio = None if tuplet is None else (tuplet.findtext('actual-notes'), tuplet.findtext('normal-notes'))
    shape = {None: ('', F(1)), ('3', '2'): ('3', F(2, 3)), ('2', '3'): ('2', F(3, 2))}.get(ratio)
    if kind and shape and dots <= 1 and not (ratio == ('2', '3') and dots):
        suffix, factor = shape
        written = kind + suffix + ('.' if dots else '')
        base = next(n for n, name in DURATIONS.items() if name == kind)
        if duration == base * factor * (F(3, 2) if dots else 1):
            return written
    return None


def rest_tokens(length):
    # Gaps can occur between voices; fill the exact length, never round to a grid.
    tokens = []
    for value, name in sorted(DURATIONS.items(), reverse=True):
        while value <= length and ((length - value) * 24).denominator == 1 and length - value != F(1, 24):
            tokens.append('r' + name)
            length -= value
    if length:
        raise ImportError(f'Silencio de {length} negras no representable.')
    return tokens


def rhythmic_figures(measures):
    slash_staves, notes = set(), {}
    for measure in measures:
        for element in measure:
            if element.tag == 'attributes':
                for style in element.findall('measure-style'):
                    scope = {style.get('number')} if style.get('number') else {'1', '2'}
                    for slash in style.findall('slash'):
                        if slash.get('type') == 'start':
                            slash_staves.update(scope)
                        elif slash.get('type') == 'stop':
                            slash_staves.difference_update(scope)
            elif element.tag == 'note' and element.find('rest') is None:
                if element.findtext('staff', '1') in slash_staves:
                    notes[element] = 'Barras rítmicas'
                elif element.find('unpitched') is not None or element.findtext('notehead') == 'slash':
                    notes[element] = 'Figura rítmica sin altura de piano confirmada'
    return notes


def measure_preview(measure, divisions=1, measure_index=0, octave_shifts=None, transposed=False, rhythm=None):
    notes, divisions = document.review_notes(measure, divisions)
    if rhythm is None:
        rhythm = rhythmic_figures([measure])
    return {'notes': [
        {'index': index, 'id': document.event_id(measure_index, index),
         'onset': float(onset), 'duration': float(duration),
         'attack_exact': document.exact_time(onset), 'duration_exact': document.exact_time(duration),
         'voice_id': n.findtext('voice'), 'hand': None,
         **document.review_pitch(n, octave_shifts.get((measure_index, index), 0) if octave_shifts is not None else None, transposed),
         'staff': n.findtext('staff', '1'), 'voice': n.findtext('voice', '1'),
         'step': n.findtext('pitch/step'), 'alter': n.findtext('pitch/alter'),
         'octave': n.findtext('pitch/octave'), 'type': n.findtext('type'),
         **({'rhythm_only': True, 'sounding_midi': None} if n in rhythm else {}),
         'rest': n.find('rest') is not None, 'chord': n.find('chord') is not None,
         'grace': n.find('grace') is not None, 'dots': len(n.findall('dot')),
         'ratio': [n.findtext('time-modification/actual-notes'), n.findtext('time-modification/normal-notes')]
         if n.find('time-modification') is not None else None}
        for index, (n, onset, duration) in enumerate(notes[:160])], 'notes_truncated': len(notes) > 160}, divisions


def keyboard_issue(note):
    if note.find('pitch') is None:
        return None
    step, octave = note.findtext('pitch/step', ''), note.findtext('pitch/octave', '')
    if step not in PITCH_CLASSES or not re.fullmatch(r'-?\d+', octave):
        return None
    accidental = note.findtext('pitch/alter', '0')
    if not re.fullmatch(r'-?\d+(?:\.\d+)?', accidental):
        return None
    semitones = F(accidental)
    if not 21 <= (int(octave) + 1) * 12 + PITCH_CLASSES[step] + semitones <= 108:
        return f'Nota fuera del teclado: {step}{PITCH.get(semitones, "")}{octave}. Corrige su altura mirando el original.'
    return None


PITCH_CLASSES = dict(zip('CDEFGAB', (0, 2, 4, 5, 7, 9, 11)))


def measure_pages(measures, pages, counts=None):
    if pages and counts and len(pages) == len(counts) and sum(counts) == len(measures):
        return dict(enumerate(page for page, count in zip(pages, counts) for _ in range(count)))
    starts = [i for i, measure in enumerate(measures)
              if i and measure.find("print[@new-page='yes']") is not None]
    if not pages or len(starts) + 1 != len(pages):
        return {}
    return {i: page for (start, stop), page in zip(zip([0, *starts], [*starts, len(measures)]), pages)
            for i in range(start, stop)}


def homr_header_measures(root, report, confirmed):
    parts = root.findall('part')
    if len(parts) != 1:
        return
    part = parts[0]
    measures = part.findall('measure')
    for i, (header, following) in enumerate(zip(measures, measures[1:])):
        if (i and header.find("print[@new-page='yes']") is None) or not len(header):
            continue
        if (not _attributes_only_header(header) or following.find('note') is None or
                following.find("print[@new-page='yes']") is not None):
            continue
        if not confirmed:
            report['homr_header_candidates'] = report.get('homr_header_candidates', 0) + 1
            continue
        for offset, element in enumerate(header):
            following.insert(offset, element)
        part.remove(header)
        report['warnings'].append({'message': 'Cabecera de HOMR trasladada al compás siguiente tras el cotejo. '
                                             'No se añadieron ni eliminaron notas o silencios.'})


def _attributes_only_header(measure):
    return (set(measure.attrib) <= {'number'} and measure.find('attributes') is not None and
            all(element.tag in ('print', 'attributes') for element in measure))


NAVIGATION_SOUND = {'dacapo', 'dalsegno', 'segno', 'fine', 'tocoda', 'coda', 'forward-repeat', 'time-only'}
NAVIGATION_MARKS = {'segno', 'coda'}
NAVIGATION_WARNING = 'Indicación de recorrido no reproducida; coteja los saltos y el final con el original.'


def simple_repeats(measures, tied_entries, report, first):
    """Translate only an unambiguous, non-nested written repeat sequence."""
    start, cursor = None, 0
    repeats, problems, controls = [], [], []
    endings = defaultdict(list)
    open_endings = {}

    def issue(i, message, element=None):
        warning = {'measure': measures[i].get('number', str(i + 1)), 'index': i, 'message': message}
        if element is not None:
            warning['musicxml'] = ET.tostring(element, encoding='unicode').strip()
        problems.append(warning)

    for i, measure in enumerate(measures):
        controls.extend((i, mark) for mark in measure.findall('sound') + measure.findall('direction/sound')
                        if NAVIGATION_SOUND.intersection(mark.attrib))
        controls.extend((i, mark) for mark in measure.findall('direction/direction-type/*') if mark.tag in NAVIGATION_MARKS)
        for side in ('left', 'middle', 'right'):
            for line in (b for b in measure.findall('barline') if b.get('location', 'right') == side):
                for repeat in line.findall('repeat'):
                    direction, times = repeat.get('direction'), repeat.get('times', '2')
                    if direction == 'forward' and side == 'left' and start is None and set(repeat.attrib) == {'direction'}:
                        start = i
                    elif (direction == 'backward' and side == 'right' and times in ('2', '3', '4') and
                          not set(repeat.attrib) - {'direction', 'times'}):
                        begin = cursor if start is None else start
                        if not cursor <= begin <= i or begin in tied_entries:
                            issue(i, 'Repetición con inicio ambiguo o con una ligadura entrante; coteja el recorrido.', repeat)
                        else:
                            repeats.append({'from': begin + first, 'to': i + first, 'times': int(times),
                                            'explicitStart': start is not None})
                        cursor, start = i + 1, None
                    else:
                        issue(i, 'Barra de repetición no interpretada: posición, anidamiento o número de pasadas no admitido.', repeat)
        for ending in measure.findall('barline/ending'):
            number, kind = ending.get('number'), ending.get('type')
            if number in ('1', '2') and kind == 'start' and number not in open_endings:
                open_endings[number] = i
            elif kind in ('stop', 'discontinue') and number in open_endings:
                endings[number].append((open_endings.pop(number) + first, i + first))
            else:
                issue(i, 'Casilla de repetición no interpretada; coteja las distintas pasadas con el original.', ending)
        if any(b.get('location', 'right') not in ('left', 'middle', 'right') for b in measure.findall('barline[repeat]')):
            issue(i, 'Barra de repetición en una posición no válida.')
    if start is not None:
        issue(start, 'Barra de inicio de repetición sin un cierre reconocido.')
    for i in open_endings.values():
        issue(i, 'Casilla de repetición abierta sin final reconocido.')
    consumed = set()
    for one, end in endings['1']:
        repeat = next((r for r in repeats if r['from'] < one <= r['to'] == end and r['times'] == 2), None)
        two = next((span for span in endings['2'] if span[0] == end + 1), None)
        if not repeat or not two or two[0] - first in tied_entries:
            issue(one - first, 'No se puede vincular esta primera casilla con una segunda casilla y una barra de repetición.')
            continue
        tail = next((r for r in repeats if r is not repeat and r['from'] == two[0] and r['to'] <= two[1]), None)
        if tail and (tail['explicitStart'] or tail['times'] != 2 or tail['to'] != two[1]):
            issue(two[0] - first, 'La segunda casilla contiene otra repetición ambigua.')
            continue
        if tail:
            repeats.remove(tail)
            report['warnings'].append({'index': two[1] - first, 'measure': measures[two[1] - first].get('number'),
                                       'message': 'La segunda casilla termina con otra barra de vuelta. Se toca una vez; coteja si esa barra inicia otro recorrido.'})
        repeat.update(firstEnding=one, secondEndingEnd=two[1])
        consumed.add(two)
    for two in endings['2']:
        if two not in consumed:
            issue(two[0] - first, 'Segunda casilla sin una primera casilla compatible.')
    if repeats and controls:
        issue(controls[0][0], 'Hay saltos de navegación además de barras de repetición; el recorrido no se puede confirmar.', controls[0][1])
    if problems:
        report['warnings'].extend(problems)
        if repeats:
            report['warnings'].append({'message': 'No se trasladaron las barras de repetición para evitar un recorrido incompleto.'})
        return []
    return repeats


def direction_tempo(direction, warn):
    sound = direction.find('sound')
    playback = sound.get('tempo') if sound is not None else None
    try:
        bpm = F(playback) if playback is not None else None
    except (ValueError, ZeroDivisionError):
        warn('Tempo de reproducción no numérico; coteja el original.', direction)
        bpm = None
    metro = direction.find('direction-type/metronome')
    if metro is None:
        return bpm
    unit = {'half': F(2), 'quarter': F(1), 'eighth': F(1, 2)}.get(metro.findtext('beat-unit'))
    dots = len(metro.findall('beat-unit-dot'))
    rate = (metro.findtext('per-minute') or '').strip()
    if unit is None or dots > 1 or not rate:
        return bpm
    factor = unit * (F(3, 2) if dots else 1)
    if match := re.fullmatch(r'([1-9][0-9]*)([oO]+)', rate):
        suggested = F(int(match[1] + '0' * len(match[2]))) * factor
        if 30 <= suggested <= 260 and bpm in (None, F(match[1]) * factor, suggested):
            warn(f'Tempo OCR «{rate}»: se propone {suggested} BPM. Confírmalo en el PDF original.', metro)
            return suggested
    try:
        written = F(rate) * factor
    except (ValueError, ZeroDivisionError):
        warn('Tempo textual o intervalo: coteja la indicación original.', metro)
        return bpm
    return bpm if bpm is not None else written


OCR_TEMPO_WORDS = {'grave', 'largo', 'larghetto', 'lento', 'adagio', 'adagietto', 'andante', 'andantino',
                   'moderato', 'allegretto', 'allegro', 'vivace', 'vivo', 'presto', 'prestissimo'}


def ocr_header_tempo(lines, width, height):
    """Read a scanned header without guessing the beat unit: OCR cannot read the note glyph reliably.

    A rate counts only after '=' or a dash, or after the glyph OCR usually returns as «J»."""
    rates, word = {}, None
    for line in lines:
        texts = [str(w.get('text', '')) for w in line.get('words', [])]
        for k, text in enumerate(texts):
            match = re.fullmatch(r'([=\-–—]?)(\d{2,3})', text)
            if not match:
                continue
            previous = texts[k - 1] if k else ''
            glyph = re.fullmatch(r'[Jj]\.?', previous) is not None
            if not (match[1] or glyph or (previous and previous[0] in '=-–—' and len(previous) <= 2)):
                continue
            rate = int(match[2])
            if not 20 <= rate <= 260:
                continue
            boxes = [line['words'][j]['box'] for j in range(max(0, k - 1), k + 1)]
            left = min(b[0] for b in boxes)
            top = min(b[1] for b in boxes)
            right = max(b[0] + b[2] for b in boxes)
            bottom = max(b[1] + b[3] for b in boxes)
            rates.setdefault(rate, ([left / width, top / height, (right - left) / width, (bottom - top) / height],
                                    glyph and previous.endswith('.')))
        first = re.sub(r'[^\w\s]', '', ' '.join(texts)).strip()
        if word is None and first and first.split()[0].casefold() in OCR_TEMPO_WORDS and len(first) <= 48:
            word = first
    result = {'status': 'missing'}
    if len(rates) > 1:
        result = {'status': 'ambiguous'}
    elif rates:
        (rate, (box, dotted)), = rates.items()
        result = {'status': 'ocr', 'rate': rate, 'box': box, 'dotted_hint': dotted}
    if word:
        result['word'] = word
    return result


def header_tempo(text):
    """Return a candidate only for an explicit, unique unit/rate in the PDF header."""
    units = {'♩': (F(1), 'negra'), 'negra': (F(1), 'negra'), 'quarter note': (F(1), 'negra'),
             '♪': (F(1, 2), 'corchea'), 'corchea': (F(1, 2), 'corchea'), 'eighth note': (F(1, 2), 'corchea'),
             '𝅗𝅥': (F(2), 'blanca'), 'blanca': (F(2), 'blanca'), 'half note': (F(2), 'blanca')}
    pattern = r'(?<!\w)(quarter[ \t]+note|eighth[ \t]+note|half[ \t]+note|negra|corchea|blanca|[♩♪𝅗𝅥])'
    pattern += r'[ \t]*(\.|·|con puntillo|dotted)?[ \t]*=[ \t]*(\d{2,3})(?![\w.,]|[ \t]*[-–—/])'
    matches = {(units[' '.join(unit.split())], bool(dot), int(rate))
               for unit, dot, rate in re.findall(pattern, text.casefold())}
    if len(matches) != 1:
        return {'status': 'ambiguous' if matches else 'missing'}
    (factor, unit), dotted, rate = matches.pop()
    bpm = factor * rate * (F(3, 2) if dotted else 1)
    if bpm.denominator != 1 or not 30 <= bpm <= 260:
        return {'status': 'unsupported'}
    return {'status': 'candidate', 'bpm': int(bpm), 'unit': unit, 'dotted': dotted, 'rate': rate}


def select_parts(root, spec):
    """Rebuild the part a saved revision refers to: a single id, or `A+B` for combined parts."""
    ids = score_parts.parse_selection(spec)
    if len(ids) < 2:
        return root
    try:
        return score_parts.merge(root, ids)[0]
    except score_parts.PartError as exc:
        raise ImportError(str(exc)) from exc


def prepare_parts(root, args, report=None):
    """Apply an explicit multi-part choice or an evidenced automatic one; never guess between instruments."""
    spec = getattr(args, 'part', None)
    original = root
    parts = score_parts.describe(root)
    proposal = score_parts.propose(root) if len(parts) > 1 else None
    if report is not None and len(parts) > 1:
        report['source_parts'] = [{k: p[k] for k in ('id', 'name', 'measures', 'staves', 'clefs', 'notes', 'range')} for p in parts]
        report['parts'] = [{k: p[k] for k in ('id', 'name', 'measures')} for p in parts]
        report['part_proposal'] = {k: proposal[k] for k in ('decision', 'parts', 'evidence')}
    mode = 'manual'
    ids = score_parts.parse_selection(spec)
    if not spec and proposal and proposal['decision'] == 'combine':
        ids, mode = proposal['parts'], 'auto'
    if len(ids) < 2:
        return root
    try:
        root, info = score_parts.merge(original, ids)
    except score_parts.PartError as exc:
        raise ImportError(str(exc)) from exc
    args.part = info['id']
    if report is not None:
        report['part_selection'] = {'mode': mode, 'parts': ids, 'id': info['id'], 'staves': info['staves'],
                                    'warnings': info['warnings'],
                                    'evidence': proposal['evidence'] if mode == 'auto' and proposal else []}
        for warning in info['warnings']:
            report['warnings'].append({'message': warning})
        boxes = score_parts.merge_boxes(original, report.get('source_note_boxes') or {}, ids)
        if boxes is not None:
            report.setdefault('source_note_boxes', {})[info['id']] = boxes
    return root


def recheck_selection(root, report, workspace):
    """Compare the combined part with the stored second reading; pure computation, no new recognition."""
    name = (report.get('second_reading') or {}).get('musicxml')
    if not report.get('part_selection') or not name or not (workspace / name).is_file():
        return
    spec = spec_from_file_location('score_crosscheck', Path(__file__).with_name('score-crosscheck.py'))
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    second = workspace / name
    try:
        report['crosscheck'] = module.crosscheck(root, read_score(second), primary_sha=report.get('musicxml_sha256'),
                                                 secondary_sha=module.sha256(second.read_bytes()))
    except IMPORT_ERRORS as exc:
        report['crosscheck'] = None
        report['warnings'].append({'message': f'No se pudo comparar la partitura combinada con la segunda lectura: {exc}'})


def tempo_evidence(report, midi, chosen):
    """Keeps printed, performed (MIDI) and practice tempo apart. Nothing here changes the song's tempo."""
    profile = score_midi.tempo_profile(midi) if midi else None
    written = report.get('written_tempo')
    if not profile and written is None:
        return
    performed = profile['integer'] if profile else None
    if written is not None and performed is not None:
        status = 'confirmed' if abs(written - performed) <= max(1, performed * .03) else 'conflict'
    else:
        status = 'written-only' if written is not None else 'midi-only' if performed is not None else 'midi-irregular'
    report['tempo_evidence'] = {
        'written': written, 'midi': profile, 'status': status, 'practice': chosen or written or 80,
        'proposal': performed if status in ('midi-only', 'conflict') and chosen != performed else None}


def convert(root, args, report):
    root = deepcopy(root)
    parts = root.findall('part')
    if len(parts) > 1 and not report.get('part_selection'):
        names = {p.get('id'): p.findtext('part-name') for p in root.findall('part-list/score-part')}
        report['parts'] = [{'id': p.get('id'), 'name': names.get(p.get('id')), 'measures': len(p.findall('measure'))}
                           for p in parts if p.get('id')]
    if args.part:
        parts = [p for p in parts if p.get('id') == args.part]
    if len(parts) != 1:
        if not root.findall('part'):
            raise ImportError('El MusicXML no contiene ninguna parte con música.')
        raise ImportError('Selecciona una parte de piano con --part. Partes: ' +
                          ', '.join(p.get('id', '?') for p in root.findall('part')))
    measures = parts[0].findall('measure')
    if not measures:
        raise ImportError('La parte no tiene compases.')

    title = args.title or root.findtext('work/work-title') or root.findtext('movement-title') or 'Partitura importada'
    composer = root.findtext("identification/creator[@type='composer']", '')
    song = {'title': title.strip(), 'composer': composer.strip(), 'level': args.level}
    score = []
    mixed_projection = False
    meter, key, divisions = None, None, 1
    clefs = {}
    pick = F(0)
    marks, tempi, dynamics, dynamic_conflicts = {}, {}, {}, set()
    max_voices = defaultdict(int)
    changes = []
    ties = {}
    tied_entries = set()
    open_slurs, slurs, voice_layers, repaired_bars = {}, [], {}, set()
    open_wedges, wedges = {}, []

    def new_event(start, duration, token, rest, trace):
        return {'start': start, 'duration': duration, 'token': token, 'rest': rest, 'notes': [],
                'fermata': False, 'arpeggio': '', 'ornament': '', 'fingers': {},
                **({'source_notes': []} if trace else {})}

    def voice_order(voice):
        return (0, int(voice), voice) if re.fullmatch(r'[0-9]{1,12}', voice) else (1, 0, voice)

    mapped_pages = measure_pages(measures, report.get('pages'), report.get('page_measure_counts'))
    repairs = dict(getattr(args, 'repairs', {}) or {})
    confirmed_partials = dict(getattr(args, 'partials', {}) or {})
    review_source = getattr(args, 'review_source', False)
    if review_source:
        song['practiceGrouping'] = 'staff'
    note_edits = getattr(args, 'note_edits', {}) or {}
    identity = {'sha256': report.get('musicxml_sha256'), 'part': parts[0].get('id')}
    rhythm_policy = getattr(args, 'omit_unpitched_rhythm', None)
    if rhythm_policy is not None and (not identity['sha256'] or rhythm_policy != identity):
        raise ImportError('La adaptación rítmica pertenece a otra exportación o parte. No se aplicó.')
    rhythm = rhythmic_figures(measures)
    try:
        edited_notes, suppressed_rests, source_repaired_bars = document.replay_source_edits(
            measures, repairs, note_edits, getattr(args, 'note_edit_source', None), identity)
    except ValueError as exc:
        raise ImportError(str(exc)) from exc
    for bar in source_repaired_bars:
        repairs.pop(str(bar))
    for bar, joined in document.join_coincident_chords(measures, suppressed_rests).items():
        report['warnings'].append({'measure': measures[bar].get('number', str(bar + 1)), 'index': bar,
                                   'event': joined[0], 'message':
                                   'Figuras simultáneas de igual duración en una misma voz se escriben como acorde '
                                   'en el documento y en la práctica. Coteja el acorde con el original.'})
    delayed_ties = {} if review_source else None
    tie_links = document.tie_links(measures, delayed_ties)
    bridges = {}
    page_ordinals = defaultdict(int)
    system = 0
    issues = []
    preview_divisions = 1
    preview_transposed = any(m.find('attributes/transpose') is not None for m in measures)
    try:
        octave_shifts = document.octave_spans(measures) if review_source else {}
    except (ValueError, TypeError, ZeroDivisionError):
        octave_shifts = None
        report['warnings'].append({'message': 'No se pudo determinar el alcance de las octavas escritas a partir del MusicXML.'})
    system_marked = any(m.find("print[@new-system='yes']") is not None for m in measures)
    nominal = None
    for i, measure in enumerate(measures):
        info = {'source': measure.get('number', str(i + 1)), 'oido': None, 'index': i}
        if (time := measure.find('attributes/time')) is not None:
            try:
                nominal = sum((F(n.text) * 4 / F(d.text) for n, d in zip(time.findall('beats'), time.findall('beat-type'))), F(0)) or None
            except (TypeError, ValueError, ZeroDivisionError):
                nominal = None
        if i in mapped_pages:
            page = mapped_pages[i]
            if not page_ordinals[page] or measure.find("print[@new-system='yes']") is not None:
                system = 1 if not page_ordinals[page] else system + 1
            page_ordinals[page] += 1
            info.update(page=page, page_measure=page_ordinals[page])
            if system_marked:
                info['system'] = system
        report['measures'].append(info)
        if review_source:
            info['id'] = document.measure_id(i)
            preview, preview_divisions = measure_preview(measure, preview_divisions, i, octave_shifts, preview_transposed, rhythm)
            info.update(preview)
            if nominal:
                info['nominal_exact'] = document.exact_time(nominal)
            info['implicit'] = measure.get('implicit') == 'yes'
            for note, element in zip(info['notes'], measure.findall('note')):
                note.update(tie_links.get((i, note['index']), {}))
                if target := delayed_ties.get((i, note['index'])):
                    note['delayed_tie_stop'] = target
                    report['warnings'].append({'index': i, 'event': note['index'], 'measure': info['source'],
                        'message': 'El posible destino de la ligadura llega después de otro ataque en la misma voz. '
                                   'Coteja ambos compases en el original.'})
                if element in suppressed_rests:
                    note['superseded'] = True
            issues.extend({'index': i, 'event': note['index'], 'message': reason}
                          for note, element in zip(info['notes'], measure.findall('note'))
                          if element not in rhythm and (reason := keyboard_issue(element)))
    if review_source:
        report['measure_preview_complete'] = True
        report['preview_part'] = parts[0].get('id')
        if source_hash := report.get('musicxml_sha256'):
            report['review_document'] = {'version': 1, 'sha256': source_hash, 'part': report['preview_part']}
        report['issues'] = issues
    try:
        document.validate_measure_edits(measures, repairs, identity)
        document.validate_measure_edits(measures, confirmed_partials, identity)
    except ValueError as exc:
        raise ImportError(str(exc)) from exc
    source_boxes = (report.get('source_note_boxes') or {}).get(parts[0].get('id'), [])
    if source_boxes and review_source:
        spec = spec_from_file_location('score_verification', Path(__file__).with_name('score-verification.py'))
        verification = module_from_spec(spec)
        spec.loader.exec_module(verification)
        findings = verification.geometric_pitches(measures, source_boxes)
        rhythm_ids = {(index, note['index']) for index, info in enumerate(report['measures'])
                      for note in info['notes'] if note.get('rhythm_only')}
        report['pitch_suspicions'] = [finding for (index, event), finding in findings.items()
                                      if (index, event) not in edited_notes and (index, event) not in rhythm_ids]

    for i, measure in enumerate(measures):
        entering_ties = {track for track, pending in ties.items() if pending}
        if entering_ties:
            tied_entries.add(i)
        info = report['measures'][i]
        label = info['source']

        def warn(message, element=None):
            item = {'measure': label, 'index': i, 'message': message}
            if element is not None:
                item['musicxml'] = ET.tostring(element, encoding='unicode').strip()
            report['warnings'].append(item)

        def rhythm_block(message):
            if review_source and identity['sha256']:
                report['rhythm_policy_candidate'] = {'index': i}
            raise ImportError(message)

        if i in source_repaired_bars:
            warn('Se aplicó una corrección puntual tras el cotejo. El MusicXML original se conserva.')
        try:
            initial_divisions = divisions
            last_key, last_meter = key, meter
            cursor, end = F(0), F(0)
            omitted_rhythm = False
            streams, last, grace, clef_marks = defaultdict(list), {}, {}, defaultdict(dict)
            boxes = source_boxes[i] if i < len(source_boxes) else {}
            note_ordinals = {el: j for j, el in enumerate(measure.findall('note'))} if boxes or review_source or tie_links else {}
            for el in measure:
                if el.tag == 'attributes':
                    divisions = document.read_divisions(el, divisions)
                    if (sig := el.find('time')) is not None:
                        if cursor or sig.find('senza-misura') is not None or len(sig.findall('beats')) != 1:
                            raise ImportError('Compás compuesto aditivo, sin pulso o cambiado dentro del compás.')
                        n, d = int(sig.findtext('beats')), int(sig.findtext('beat-type'))
                        if (n, d) not in EXTRA_METERS and (d != 4 or not (1 if i else 2) <= n <= 7):
                            raise ImportError(f'Compás {n}/{d} no admitido por Oído.')
                        meter = [n, d]
                        if not i and args.meter and getattr(args, 'override_header', False):
                            requested = meter_override(args.meter)
                            if requested != meter:
                                warn('Compás inicial corregido por el usuario; se conservan las duraciones reconocidas.')
                                meter = requested
                    if (sig := el.find('key')) is not None:
                        if cursor or len(el.findall('key')) > 1 or sig.find('fifths') is None:
                            raise ImportError('Armadura no tradicional, distinta por mano o cambiada dentro del compás.')
                        fifths = int(sig.findtext('fifths'))
                        mode = sig.findtext('mode', 'major')
                        if mode not in ('major', 'minor') or fifths not in MAJOR:
                            raise ImportError('Armadura o modo no admitidos.')
                        key = (MINOR if mode == 'minor' else MAJOR)[fifths]
                        if not i and getattr(args, 'override_header', False) and args.key and args.key != key:
                            warn(f'Armadura inicial corregida por el usuario: {key} → {args.key}.')
                            key = args.key
                    if el.find('transpose') is not None:
                        raise ImportError('La parte transpone; selecciona una parte de piano sin transposición.')
                    if int(el.findtext('staves', '1')) > 2:
                        raise ImportError('Oído admite como máximo dos pentagramas de piano.')
                    for clef in el.findall('clef'):
                        staff = int(clef.get('number', '1'))
                        kind = {('G', '2'): 'treble', ('F', '4'): 'bass'}.get((clef.findtext('sign'), clef.findtext('line')))
                        if not kind or int(clef.findtext('clef-octave-change', '0')):
                            raise ImportError('Clave no admitida.')
                        if clefs.get(staff) != kind:
                            clef_marks[staff][cursor] = '{' + kind + '}'
                            clefs[staff] = kind
                elif el.tag in ('backup', 'forward'):
                    duration = document.decimal(el.findtext('duration')) / divisions
                    cursor += duration if el.tag == 'forward' else -duration
                    if cursor < 0 or duration <= 0:
                        raise ImportError('Avance o retroceso de voz no válido.')
                    end = max(end, cursor)
                elif el.tag == 'direction':
                    offset = cursor + document.decimal(el.findtext('offset', '0')) / divisions
                    sound = el.find('sound')
                    bpm = direction_tempo(el, warn)
                    if bpm is not None:
                        rounded = round(bpm)
                        if not 30 <= rounded <= 260 or offset < 0:
                            warn('Tempo fuera del intervalo compatible.', el)
                        elif (i, offset) in tempi and tempi[i, offset] != rounded:
                            warn('Dos tempos distintos en el mismo pulso.', el)
                        else:
                            tempi[i, offset] = rounded
                            if bpm != rounded:
                                warn('Tempo redondeado a una negra por minuto entera.', el)
                    imported_dynamic = False
                    for direction in el.findall('direction-type/*'):
                        if direction.tag in NAVIGATION_MARKS:
                            if sound is None or direction.tag not in sound.attrib:
                                warn(NAVIGATION_WARNING, direction)
                            continue
                        word = (direction.text or '').strip().lower().rstrip('.')
                        if direction.tag == 'wedge':
                            staff = el.findtext('staff')
                            kind = direction.get('type')
                            if staff not in (None, '1', '2') or el.find('voice') is not None or kind not in ('crescendo', 'diminuendo', 'continue', 'stop'):
                                warn('Regulador con voz, pentagrama o tipo no admitido.', direction)
                                continue
                            hand = {'1': 'right', '2': 'left'}.get(staff)
                            ident = (hand, direction.get('number', '1'))
                            anchor = (i, offset)
                            if kind in ('crescendo', 'diminuendo'):
                                if ident in open_wedges:
                                    open_wedges[ident] = None
                                    warn('Inicio de regulador duplicado; coteja sus extremos.', direction)
                                else:
                                    open_wedges[ident] = (anchor, kind, direction)
                            elif kind == 'continue':
                                if not open_wedges.get(ident):
                                    warn('Continuación de regulador sin un inicio reconocido.', direction)
                            else:
                                start = open_wedges.pop(ident, None)
                                if not start or start[0] >= anchor:
                                    warn('Regulador sin extremos inequívocos.', direction)
                                else:
                                    wedges.append((hand, start[0], anchor, start[1], start[2], direction))
                            continue
                        if direction.tag == 'dynamics' and len(direction) == 1 and direction[0].tag in (
                                'ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff'):
                            staff = el.findtext('staff')
                            if staff in (None, '1', '2') and el.find('voice') is None:
                                hand = {'1': 'right', '2': 'left'}.get(staff)
                                k = (i, offset, hand)
                                kind = direction[0].tag
                                if k in dynamic_conflicts or (k in dynamics and dynamics[k][0] != kind):
                                    if k in dynamics:
                                        _, previous = dynamics.pop(k)
                                        warn('Dinámicas contradictorias en el mismo punto; coteja la marca original.', previous)
                                    dynamic_conflicts.add(k)
                                    warn('Dinámicas contradictorias en el mismo punto; coteja la marca original.', direction)
                                else:
                                    dynamics[k] = (kind, direction)
                                    imported_dynamic = True
                                continue
                        if direction.tag == 'words' and word in TEMPO and not offset and i not in marks:
                            marks[i] = TEMPO[word]
                        elif direction.tag != 'metronome' or bpm is None:
                            content = ', '.join(x.tag for x in direction) if direction.tag in ('dynamics', 'articulations') else word
                            detail = f' ({content[:80]})' if content else ''
                            warn(f'Indicación no trasladada a Oído: {direction.tag}{detail}.', direction)
                    if sound is not None:
                        if NAVIGATION_SOUND.intersection(sound.attrib):
                            warn(NAVIGATION_WARNING, sound)
                        transferred = {'tempo', 'dynamics'} if imported_dynamic else {'tempo'}
                        if set(sound.attrib) - transferred - NAVIGATION_SOUND:
                            warn('Control de reproducción MusicXML no trasladado.', sound)
                elif el.tag == 'note':
                    if el in suppressed_rests:
                        if el.find('chord') is None:
                            cursor += document.decimal(el.findtext('duration')) / divisions
                            end = max(end, cursor)
                        continue
                    staff = int(el.findtext('staff', '1'))
                    if staff not in (1, 2):
                        raise ImportError('Pentagrama fuera del rango de piano.')
                    voice = el.findtext('voice', '1')
                    if not voice.strip():
                        raise ImportError('La voz de una figura está vacía.')
                    track = (staff, voice)
                    chord, rest = el.find('chord') is not None, el.find('rest') is not None
                    if el in rhythm:
                        if rhythm_policy is None:
                            rhythm_block(f'{rhythm[el]}. Coteja el documento; no se deducen teclas de su posición gráfica.')
                        if not chord and el.find('grace') is None:
                            duration = document.decimal(el.findtext('duration')) / divisions
                            if duration <= 0:
                                raise ImportError('Una figura rítmica no tiene duración válida.')
                            cursor += duration
                            end = max(end, cursor)
                        if not chord:
                            last.pop(track, None)
                        omitted_rhythm = True
                        continue
                    if el.find('grace') is not None:
                        grace.setdefault(track, []).append(el)
                        for slur in el.findall('notations/slur'):
                            warn('Ligadura de fraseo en una nota de adorno no trasladada.', slur)
                        continue
                    duration = document.decimal(el.findtext('duration')) / divisions
                    if duration <= 0:
                        raise ImportError('Nota o silencio de duración nula.')
                    token = time_token(el, duration)
                    if not token and not (rest and el.find('rest').get('measure') == 'yes'):
                        if el.find('type') is not None:
                            raise ImportError(f'Duración escrita y temporal incompatibles ({duration} negras) o figura no admitida.')
                        token = DURATIONS.get(duration)
                        if not token:
                            raise ImportError(f'Duración de {duration} negras no representable.')
                        warn('Figura ausente: deducida a partir de la duración.', el)

                    if chord:
                        event = last.get(track)
                        if event is None or event['rest'] or rest or event['start'] + event['duration'] != cursor or duration > event['duration']:
                            raise ImportError('Acorde incoherente: revisa la voz y las duraciones de sus notas.')
                        if duration < event['duration']:
                            if el.find('tie') is not None or el.find('notations/tied') is not None or el.find('notations/slur') is not None:
                                raise ImportError('Límite de práctica: no se puede separar una altura ligada de un acorde de duraciones distintas.')
                            if 'short' not in event:
                                event['short'] = new_event(event['start'], duration, token, False, note_ordinals)
                            event = event['short']
                            if event['duration'] != duration or event['token'] != token:
                                raise ImportError('Límite de práctica: el acorde necesita más de dos figuras simultáneas.')
                    else:
                        event = new_event(cursor, duration, token, rest, note_ordinals)
                        streams[track].append(event)
                        last[track] = event
                        cursor += duration
                        end = max(end, cursor)
                    if note_ordinals:
                        event['source_notes'].append(note_ordinals[el])
                    if el.get('print-object') == 'no' or any(child.tag not in {
                            'chord', 'pitch', 'duration', 'voice', 'type', 'dot', 'accidental', 'staff',
                    } for child in el):
                        event['separate_figure'] = True
                    if not rest:
                        name = pitch(el)
                        step, octave, alter = document.pitch_coordinates(el)
                        event.setdefault('midis', set()).add(12 * (octave + 1) + PITCH_CLASSES[step] + alter)
                        tie = {x.get('type') for x in el.findall('tie') + el.findall('notations/tied')}
                        ordinal = note_ordinals.get(el)
                        links = tie_links.get((i, ordinal), {})
                        bridge_in = links.get('tie_previous', {}).get('cross_staff', False)
                        bridge_out = links.get('tie_next', {}).get('cross_staff', False)
                        if bridge_in or bridge_out:
                            bridges[document.event_id(i, ordinal)] = ((i, event['start']), track, name)
                        if bridge_in:
                            tied_entries.add(i)
                        tied = ties.setdefault(track, set())
                        if (not bridge_in and bool(tie & {'stop', 'continue'})) != (name in tied):
                            raise ImportError(f'Ligadura sin pareja para {name}, pentagrama {staff}, voz {voice}.')
                        tied.discard(name)
                        starts_tie = not bridge_out and bool(tie & {'start', 'continue'})
                        if starts_tie:
                            tied.add(name)
                        event['notes'].append(name + ('~' if starts_tie else ''))
                        finger = el.findtext('notations/technical/fingering', '')
                        if finger in tuple('12345'):
                            event['fingers'][name] = finger
                        else:
                            for item in el.findall('notations/technical/fingering'):
                                warn('Digitación no compatible.', item)
                    event['fermata'] |= el.find('notations/fermata') is not None
                    for item in el.findall('notations/fermata'):
                        if (item.text or '').strip() not in ('', 'normal'):
                            warn('Variante de calderón mostrada como calderón normal.', item)
                    for arp in el.findall('notations/arpeggiate'):
                        direction = arp.get('direction', '')
                        if direction in ('', 'up', 'down'):
                            event['arpeggio'] = '!' + direction
                        else:
                            warn('Arpegio con dirección no admitida.', arp)
                    pending = grace.pop(track, [])
                    if pending:
                        if len(pending) == 1 and not rest and not chord and pending[0].find('grace').get('slash') != 'yes':
                            event['ornament'] = '@g' + pitch(pending[0])
                            warn('Apoyatura importada: confirma su figura y realización.', pending[0])
                        else:
                            for item in pending:
                                warn('Grupo de adorno o acciaccatura no trasladado.', item)
                    for orn in el.findall('notations/ornaments/*'):
                        visual = {'placement', 'default-x', 'default-y', 'relative-x', 'relative-y'}
                        if orn.tag in ('mordent', 'inverted-mordent') and not rest and not event['ornament'] and not (set(orn.attrib) - visual):
                            up = orn.tag == 'inverted-mordent'
                            event['ornament'] = ('@p' if up else '@m') + spelling(key or 'C', name, 1 if up else -1)
                            warn('Mordente importado: confirma la altura auxiliar.', orn)
                        else:
                            warn(f'Adorno no trasladado: {orn.tag}.', orn)
                    for item in el.findall('notations/*'):
                        if item.tag == 'slur':
                            ident = (*track, item.get('number', '1'))
                            kind, side = item.get('type'), item.get('placement')
                            anchor = (i, event['start'])
                            if rest or kind not in ('start', 'stop') or side not in (None, 'above', 'below') or item.get('line-type', 'solid') != 'solid':
                                if kind != 'stop':
                                    open_slurs[ident] = None
                                else:
                                    open_slurs.pop(ident, None)
                                warn('Variante de ligadura de fraseo no trasladada.', item)
                            elif kind == 'start':
                                if ident in open_slurs:
                                    open_slurs[ident] = None
                                    warn('Inicio de ligadura de fraseo duplicado; revisa sus extremos.', item)
                                else:
                                    open_slurs[ident] = (anchor, side, item)
                            else:
                                start = open_slurs.pop(ident, None)
                                if not start or start[0] >= anchor or (start[1] and side and start[1] != side):
                                    warn('Ligadura de fraseo sin pareja inequívoca en la misma voz y pentagrama.', item)
                                else:
                                    slurs.append((track, start[0], anchor, start[1] or side, item))
                            continue
                        if item.tag == 'tuplet' and token and ('3' in token or '2' in token):
                            warn('Grupo irregular conservado en duración; su agrupación gráfica se reconstruye en Oído.', item)
                            continue
                        if item.tag == 'articulations':
                            tags = [x.tag for x in item]
                            if not rest and len(tags) == 1 and tags[0] in ('staccato', 'tenuto', 'accent'):
                                event.setdefault('articulations', []).append(tags[0])
                                continue
                        if item.tag not in ('ornaments', 'tied', 'fermata', 'arpeggiate', 'technical'):
                            content = ', '.join(x.tag for x in item) if item.tag == 'articulations' else ''
                            warn(f'Notación no trasladada: {item.tag}{f" ({content})" if content else ""}.', item)
                    for item in el.findall('notations/technical/*'):
                        if item.tag != 'fingering':
                            warn(f'Notación técnica no trasladada: {item.tag}.', item)
                elif el.tag == 'sound' and NAVIGATION_SOUND.intersection(el.attrib):
                    warn(NAVIGATION_WARNING, el)
                    if set(el.attrib) - NAVIGATION_SOUND:
                        warn('Otros controles de reproducción MusicXML no trasladados.', el)
                elif el.tag in ('harmony', 'sound', 'figured-bass'):
                    warn(f'Elemento no trasladado: {el.tag}.', el)
            if pending_notes := [n for notes in grace.values() for n in notes]:
                for n in pending_notes:
                    warn('Adorno al final del compás sin nota principal reconocida.', n)
            if omitted_rhythm:
                warn('Por elección del usuario, no se practican teclas en las figuras rítmicas sin altura de este compás.')
            if not meter:
                if not args.meter:
                    raise ImportError('No se reconoció el compás inicial. Indícalo con --meter, verificándolo en el PDF.')
                meter = meter_override(args.meter)
                warn('Compás inicial tomado de --meter; coteja la cabecera original.')
            if not key:
                key = args.key or 'C'
                warn(f'Sin armadura reconocida: se usa {key}; coteja la cabecera original.')
            if not i and args.pickup is not None and args.pickup != end:
                raise ImportError(f'La anacrusa indicada dura {args.pickup}, pero el MusicXML contiene {end} negras.')
            length = F(meter[0] * 4, meter[1])
            if not i and end < length and (measure.get('implicit') == 'yes' or args.pickup is not None):
                pick = end
                length = pick
            if i and 0 < end < length and streams and all(
                    events and events[-1]['start'] + events[-1]['duration'] == end for events in streams.values()):
                partial = {'index': i, 'part': parts[0].get('id', ''), 'label': label,
                           'beats': float(end), 'nominal': float(length)}
                confirmation = confirmed_partials.pop(str(i), None)
                if confirmation and {k: v for k, v in confirmation.items() if k != 'target'} != partial:
                    raise ImportError('La confirmación del compás parcial no coincide con el reconocimiento guardado.')
                if confirmation or measure.get('implicit') == 'yes':
                    length = end
                    song.setdefault('partialBars', []).append({'bar': i + (0 if pick else 1), 'beats': float(length)})
                    warn('Compás parcial confirmado: se conserva su duración sin añadir figuras.' if confirmation else
                         'MusicXML identifica un compás parcial: coteja su duración y la barra con el original.')
                elif getattr(args, 'review_source', False):
                    report['partial_candidate'] = partial
            corrected = replacement_sequences = None
            auxiliary = defaultdict(list)
            for (staff, _), events in streams.items():
                for event in events:
                    if (short := event.get('short')) is None:
                        continue
                    if any(group.get(mark) for group in (event, short) for mark in ('arpeggio', 'ornament', 'fermata')):
                        raise ImportError('Límite de práctica: no se puede separar este acorde de duraciones distintas '
                                          'sin alterar su arpegio, adorno o calderón.')
                    if event['midis'] & short['midis']:
                        raise ImportError('Límite de práctica: una tecla no puede tener dos duraciones simultáneas.')
                    auxiliary[staff].append(short)
            overlapping = {voice: conflict for voice, events in streams.items()
                           if (conflict := next((j for j, (a, b) in enumerate(zip(events, events[1:]))
                                                if a['start'] + a['duration'] > b['start']), None)) is not None}
            if overlapping or end != length or length <= 0:
                reason = ('Dos notas se solapan dentro de la misma voz.' if overlapping else
                          f'Reconocidas {end} negras de {length}; coteja las figuras, las voces y el compás con el original.')
                tied_tracks = entering_ties | {track for track, pending in ties.items() if pending} | {
                    (int(n.findtext('staff', '1')), n.findtext('voice', '1')) for n in measure.findall('note')
                    if n.find('tie') is not None or n.find('notations/tied') is not None}
                phrased_tracks = {(s, v) for s, v, _ in open_slurs} | {
                    track for track, _, stop, _, _ in slurs if stop[0] == i}
                partial_repair = bool(overlapping and tied_tracks and end == length and
                                      not set(overlapping).intersection(tied_tracks | phrased_tracks))
                empty = (not streams and not len(measure.findall('note')) and not any(clef_marks.values()) and
                         getattr(args, 'compare_engine', None) != 'homr')
                can_repair = (getattr(args, 'review_source', False) and (streams or empty) and length > 0 and
                              not auxiliary and (not tied_tracks or partial_repair) and
                              not any(pos for positions in clef_marks.values() for pos in positions) and
                              not any(bar == i and offset for bar, offset in tempi) and
                              all(sum(s == staff for s, _ in streams) <= 2 for staff in (1, 2)))
                if not can_repair:
                    raise ImportError(reason)
                try:
                    recognized = {}
                    for (s, v), events in sorted(streams.items(), key=lambda item: (item[0][0], voice_order(item[0][1]))):
                        if partial_repair and (s, v) not in overlapping:
                            continue
                        if (s, v) in overlapping:
                            # Stop before the first ambiguous figure or unwritten gap.
                            end_of_prefix = F(0)
                            prefix = []
                            for event in events[:overlapping[s, v]]:
                                if event['start'] != end_of_prefix:
                                    break
                                prefix.append(event)
                                end_of_prefix += event['duration']
                            recognized[f'{s}:{v}'] = render_voice(prefix, end_of_prefix, {}, lambda *_: None)
                        else:
                            recognized[f'{s}:{v}'] = render_voice(
                                events, events[-1]['start'] + events[-1]['duration'], {}, lambda *_: None)
                    if empty:
                        recognized = {'1:1': ''}
                        if clefs.get(2) or measure.findtext('attributes/staves') == '2':
                            recognized['2:1'] = ''
                except ImportError:
                    raise ImportError(reason) from None
                part_id = parts[0].get('id', '')
                repair = repairs.pop(str(i), None)
                if not repair:
                    candidates = {}
                    for track, events in streams.items():
                        if partial_repair and track not in overlapping:
                            continue
                        for event in events:
                            if not event['token'] or not event.get('source_notes'):
                                continue
                            token = render_voice([{**event, 'start': F(0)}], event['duration'], {}, lambda *_: None)
                            for ordinal in event['source_notes']:
                                if ordinal < len(info['notes']):
                                    candidates[str(ordinal)] = token
                    report['repair'] = {'index': i, 'part': part_id, 'label': label, 'beats': float(length),
                                        'voices': recognized, 'figures': candidates,
                                        **({'partialVoices': True} if partial_repair else {}),
                                        **({'overlap': True} if overlapping else {})}
                    if overlapping and identity['sha256']:
                        if transfers := document.tied_transfer_candidates(measure, initial_divisions, i, suppressed_rests):
                            report['repair']['tiedTransfers'] = transfers
                        if rests := document.overlapping_rest_candidates(measure, initial_divisions, i, suppressed_rests):
                            report['repair']['overlappingRests'] = rests
                    raise ImportError(reason)
                if (repair['part'], repair['label'], repair['beats']) != (part_id, label, float(length)):
                    raise ImportError('La corrección guardada no coincide con el compás reconocido. No se aplicó.')
                if 'operation' in repair:
                    replacement_sequences = document.measure_replacement(repair, recognized, length,
                                                                         partial_voices=partial_repair)
                elif partial_repair:
                    raise ImportError('La corrección debe conservar las voces ligadas de este compás.')
                else:
                    corrected = document.legacy_measure_voices(repair['voices'], recognized)
                if empty:
                    for voice in recognized:
                        staff, voice = voice.split(':', 1)
                        streams[int(staff), voice] = []
                if partial_repair:
                    affected = {note_ordinals[n] for n in measure.findall('note') if n in note_ordinals and
                                (int(n.findtext('staff', '1')), n.findtext('voice', '1')) in overlapping}
                    for field in ('issues', 'pitch_suspicions'):
                        if field in report:
                            report[field] = [finding for finding in report[field]
                                             if (finding['index'] != i or finding.get('event') not in affected)]
                else:
                    repaired_bars.add(i)
                warn('Voces solapadas corregidas; las demás voces y sus ligaduras se conservan.' if partial_repair else
                     'Compás reemplazado con las figuras cotejadas por el usuario. El MusicXML original se conserva.')
            number = i + (0 if pick else 1)
            for dynamic_key in [k for k in dynamics if k[0] == i and not 0 <= k[1] < length]:
                _, element = dynamics.pop(dynamic_key)
                warn('Dinámica reconocida fuera de la duración del compás; coteja su posición.', element)
            if not i:
                song.update(time=meter, key=key, pickup=float(pick))
            elif meter != last_meter or key != last_key:
                changes.append({'bar': number, **({'time': meter} if meter != last_meter else {}),
                                **({'key': key} if key != last_key else {})})
            bars = {}
            for staff in sorted({s for s, _ in streams} | clef_marks.keys()):
                voices = sorted((v for s, v in streams if s == staff), key=voice_order)
                short_events = auxiliary.get(staff)
                if short_events and (len(voices) != 1 or any(s == staff and v != voices[0] for s, v in entering_ties)):
                    raise ImportError(f'Límite de práctica: el pentagrama {staff} no dispone de una voz gráfica libre '
                                      'para las figuras cortas de un acorde de duraciones distintas.')
                if len(voices) > 2:
                    raise ImportError(f'Pentagrama {staff}: {len(voices)} voces; Oído admite dos. Revisa la asignación en MusicXML.')
                max_voices[staff] = max(max_voices[staff], len(voices))
                if not i:
                    initial = clef_marks[staff].pop(F(0), None)
                    if initial:
                        song['rhClef' if staff == 1 else 'lhClef'] = initial[1:-1]
                    elif staff in {s for s, _ in streams}:
                        warn(f'Clave inicial no reconocida en el pentagrama {staff}; revisa la clave por defecto.')
                if not voices and clef_marks[staff]:
                    voices = [None]
                    max_voices[staff] = max(max_voices[staff], 1)
                positions = {voice: voice_layers[i - 1, staff, voice] for voice in voices
                             if (staff, voice) in entering_ties and (i - 1, staff, voice) in voice_layers}
                available = iter(j for j in range(2) if j not in positions.values())
                for voice in voices:
                    if voice not in positions:
                        positions[voice] = next(available)
                if short_events and positions[voices[0]] != 0:
                    raise ImportError('Límite de práctica: la voz ligada ocupa el carril auxiliar del acorde.')
                if positions:
                    max_voices[staff] = max(max_voices[staff], 1 + max(positions.values()))
                if 0 not in positions.values() and clef_marks[staff]:
                    bars[staff, 0] = render_voice([], length, clef_marks[staff], warn)
                for voice, j in positions.items():
                    voice_layers[i, staff, voice] = j
                    lane = ('rh' if staff == 1 else 'lh') + ('2' if j else '')
                    if review_source:
                        info.setdefault('practice_lanes', {})[lane] = {'staff': staff, 'voice': voice,
                                                                      'hand': None}
                    directives = clef_marks[staff] if j == 0 else {}
                    voice_id = f'{staff}:{voice}'
                    if replacement_sequences is not None and voice_id in replacement_sequences:
                        events, edited_clefs = replacement_sequences[voice_id]
                        if edited_clefs and j != 0:
                            raise ImportError('Una clave cambia el pentagrama completo, no una voz secundaria.')
                        bars[staff, j] = render_voice(events, length, {**directives, **edited_clefs}, warn)
                        continue
                    replacement = corrected and corrected.get(voice_id)
                    trace = [] if (review_source or boxes) and not replacement else None
                    bars[staff, j] = (' '.join([*directives.values(), replacement]) if replacement
                                      else render_voice(streams[staff, voice], length, directives, warn, trace))
                    if trace:
                        if any(ordinal is not None for ordinal in trace):
                            voice_key = ('rh' if staff == 1 else 'lh') + ('2' if j else '')
                            info.setdefault('figure_sources', {})[voice_key] = trace
                if short_events:
                    lane = 'rh2' if staff == 1 else 'lh2'
                    if review_source:
                        info['practice_lanes'][lane] = {'staff': staff, 'voice': voices[0], 'hand': None,
                                                        'reason': 'mixed-duration-chord'}
                    trace = [] if review_source or boxes else None
                    bars[staff, 1] = render_voice(short_events, length, {}, warn, trace, spacer=True)
                    max_voices[staff] = 2
                    if trace and any(ordinal is not None for ordinal in trace):
                        key2 = 'rh2' if staff == 1 else 'lh2'
                        info.setdefault('figure_sources', {})[key2] = trace
                    mixed_projection = True
            if not streams:
                warn('Compás sin notas ni silencios reconocidos.')
            score.append((bars, length))
            info['oido'] = number
        except (ValueError, TypeError, ZeroDivisionError) as exc:
            report['blocked_measure'] = i
            if isinstance(exc, InterruptedTie) and review_source and identity['sha256']:
                if candidates := document.interrupted_tie_candidates(measures, initial_divisions, i, suppressed_rests):
                    report['interrupted_ties'] = candidates
            raise ImportError(f'Compás MusicXML {label}: {exc}') from exc

    if repairs or confirmed_partials:
        raise ImportError('Una corrección guardada no coincide con un compás incompleto. No se aplicó.')
    if repaired_bars and 'issues' in report:
        report['issues'] = [issue for issue in report['issues'] if issue['index'] not in repaired_bars]
    if any(ties.values()):
        raise ImportError('El final de la partitura contiene una ligadura de prolongación sin destino.')
    for staff, voices in max_voices.items():
        for j in range(voices):
            name = ('rh' if staff == 1 else 'lh') + ('2' if j else '')
            song[name] = ' | '.join(bars[staff, j] if (staff, j) in bars else ' '.join(rest_tokens(length))
                                    for bars, length in score)
    first = 0 if pick else 1
    if repeats := simple_repeats(measures, tied_entries, report, first):
        song['repeats'] = repeats
        report['warnings'].append({'message': 'Coteja las pasadas del modelo con el original. La práctica recorre los compases escritos una sola vez.'})
    initial = tempi.pop((0, F(0)), None)
    report['written_tempo'] = float(initial) if initial is not None else None
    song['bpm'] = args.tempo or initial or 80
    if initial is None and args.tempo is None:
        report['warnings'].append({'message': 'No se reconoció un tempo inicial: 80 BPM es una sugerencia de práctica.'})
    if changes:
        song['changes'] = changes
    if tempi:
        song['tempoChanges'] = [{'bar': i + first, 'beat': float(t + (F(song['time'][0] * 4, song['time'][1]) - pick if not i and pick else 0) + 1), 'bpm': bpm}
                                for (i, t), bpm in sorted(tempi.items())]
    if marks:
        song['tempoDirections'] = [{'bar': i + first, 'kind': kind} for i, kind in sorted(marks.items())]
    if dynamics:
        song['dynamics'] = [
            {'bar': i + first, 'beat': float(offset + (F(song['time'][0] * 4, song['time'][1]) - pick if not i and pick else 0) + 1),
             'kind': kind, **({'hand': hand} if hand else {})}
            for (i, offset, hand), (kind, _) in dynamics.items()
        ]
    def point(anchor):
        bar, offset = anchor
        shift = F(song['time'][0] * 4, song['time'][1]) - pick if not bar and pick else 0
        return {'bar': bar + first, 'beat': float(offset + shift + 1)}

    def span_warning(anchor, message, element):
        report['warnings'].append({'measure': report['measures'][anchor[0]]['source'],
                                   'message': message, 'musicxml': ET.tostring(element, encoding='unicode').strip()})

    def bridge_point(anchor, track):
        staff, voice = track
        layer = voice_layers[anchor[0], staff, voice]
        return {**point(anchor), 'lane': ('rh' if staff == 1 else 'lh') + ('2' if layer else '')}

    for (bar, ordinal), links in tie_links.items():
        following = links.get('tie_next', {})
        if not following.get('cross_staff'):
            continue
        start, start_track, name = bridges[document.event_id(bar, ordinal)]
        end, end_track, _ = bridges[following['id']]
        song.setdefault('crossStaffTies', []).append({
            'pitch': name, 'start': bridge_point(start, start_track), 'end': bridge_point(end, end_track)})
    if song.get('crossStaffTies'):
        report['warnings'].append({'message': 'Se conservaron ligaduras entre pentagramas. Estudia la pieza con ambas manos: '
                                               'el MusicXML no identifica qué mano sostiene esas notas.'})
    if mixed_projection:
        report['warnings'].append({'message': 'Se conservaron las duraciones de las notas simultáneas. '
                                               'Las figuras cortas usan una segunda capa gráfica del mismo pentagrama.'})

    for start in open_slurs.values():
        if start:
            span_warning(start[0], 'Ligadura de fraseo sin un final reconocido.', start[2])
    for (staff, voice), start, stop, side, element in slurs:
        layer = voice_layers.get((start[0], staff, voice))
        if (start[0] in repaired_bars or stop[0] in repaired_bars or
                layer != voice_layers.get((stop[0], staff, voice))):
            span_warning(stop, 'Ligadura de fraseo no trasladada: cambió la voz o se corrigió uno de sus compases.', element)
            continue
        song.setdefault('slurs', []).append({'hand': 'right' if staff == 1 else 'left', 'voice': layer + 1,
                                              'start': point(start), 'end': point(stop), **({'side': side} if side else {})})
    for start in open_wedges.values():
        if start:
            span_warning(start[0], 'Regulador sin un final reconocido.', start[2])
    for hand, start, stop, kind, opener, closer in wedges:
        if not (0 <= start[1] < score[start[0]][1] and 0 <= stop[1] <= score[stop[0]][1]):
            span_warning(stop, 'Regulador fuera de la duración del compás; coteja sus extremos.', closer)
            continue
        niente = (opener if kind == 'crescendo' else closer).get('niente') == 'yes'
        song.setdefault('wedges', []).append({'kind': kind, 'start': point(start), 'end': point(stop),
                                               **({'hand': hand} if hand else {}), **({'niente': True} if niente else {})})
    if song.get('wedges'):
        report['warnings'].append({'message': 'El modelo solo interpreta reguladores con intensidades escritas y coherentes en ambos extremos; los demás son visuales.'})
    song['notes'] = 'Importación local. Comprueba las notas y los compases con la partitura original antes de practicar.'
    return song


def render_voice(events, length, directives, warn, trace=None, *, spacer=False):
    pos, out = F(0), []
    marks = iter(sorted(directives.items()))
    mark = next(marks, None)

    def figures(tokens, source=None):
        out.extend(tokens)
        if trace is not None:
            trace.extend([source] if len(tokens) == 1 else [None] * len(tokens))

    def fill(target):
        nonlocal pos, mark
        while mark and mark[0] <= target:
            if mark[0] < pos:
                raise ImportError('Cambio de clave en medio de una nota.')
            figures(rest_tokens(mark[0] - pos))
            pos = mark[0]
            out.append(mark[1])
            mark = next(marks, None)
        rests = rest_tokens(target - pos)
        figures([rest + '%space' for rest in rests] if spacer else rests)
        pos = target

    for index, event in enumerate(events):
        if event['start'] < pos:
            raise ImportError('Dos notas se solapan dentro de la misma voz.')
        fill(event['start'])
        dur = event['duration']
        token = event['token']
        notes = event['notes']
        following = events[index + 1] if index + 1 < len(events) else None
        next_attack = following['start'] if following is not None else length
        if any(n.endswith('~') for n in notes) and (event['start'] + dur < next_attack or
                                                     (following is not None and following['rest'])):
            raise InterruptedTie('Hay un intervalo sin nota después de una nota ligada. Coteja la duración y el destino de la ligadura.')
        ordinals = event.get('source_notes', [])
        source = ordinals[0] if len(ordinals) == 1 else ordinals or None
        if event['rest'] and not token:
            rests = rest_tokens(dur)
            if event['fermata']:
                rests[-1] += '^'
            figures(rests, source)
        else:
            suffix = '^' if event['fermata'] else ''
            if not event['rest']:
                for field in ('arpeggio', 'ornament'):
                    symbol = event[field]
                    if symbol and ((field == 'arpeggio') == (len(notes) > 1)):
                        suffix += symbol
                    elif symbol:
                        warn(f'{symbol} no trasladado: incompatible con el acorde reconocido.')
            base_notes = [n.rstrip('~') for n in notes]
            if event['fingers']:
                if all(n in event['fingers'] for n in base_notes):
                    order = sorted(base_notes, key=lambda n: (int(n[-1]), 'CDEFGAB'.index(n[0])))
                    suffix = '/' + ''.join(event['fingers'][n] for n in order) + suffix
                else:
                    warn('Digitación parcial de un acorde: revisa MusicXML.')
            if len(notes) == 1 and notes[0].endswith('~'):
                notes, token = base_notes, token + '~'
            if articulations := event.get('articulations'):
                if len(articulations) == 1 and (len(notes) == 1 or event.get('whole_figure_articulation')):
                    suffix += '%' + articulations[0]
                else:
                    warn('Articulación parcial o combinada en un acorde; coteja el MusicXML.')
            figures([('r' if event['rest'] else notes[0] if len(notes) == 1 else '[' + ' '.join(notes) + ']') + token + suffix],
                    source)
        pos += dur
    fill(length)
    return ' '.join(out)


def validate(file):
    if file.stat().st_size > 512 * 1024:
        raise ImportError('El JSON supera los 512 KB admitidos por la biblioteca.')
    result = subprocess.run(
        ['node', '--input-type=module', '-e',
         'import fs from "node:fs"; import {validateSong} from "./public/js/songs.js";'
         'try {validateSong(JSON.parse(fs.readFileSync(process.argv[1], "utf8").replace(/^\\uFEFF/, "")));}'
         'catch(e) {console.error(e.message); process.exitCode = 1}', str(file)],
        cwd=ROOT, encoding='utf-8', capture_output=True, check=False,
        env={**os.environ, 'NODE_OPTIONS': ''})
    if result.returncode:
        raise ImportError('Oído rechazó el JSON: ' + result.stderr.strip())


def recognition_fingerprint(source, pages, executable, profile):
    """Bind a reusable export to the actual input and local recognition environment."""
    digest = hashlib.sha256(Path(__file__).read_bytes())
    digest.update(json.dumps([pages, str(Path(executable).resolve()), profile], sort_keys=True).encode())
    def include(file):
        with file.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)

    include(source)
    app = Path(executable).parent
    leaf = Path('AudiverisLtd') / 'audiveris'
    if os.name == 'nt':
        config = Path(os.environ.get('APPDATA', Path.home() / 'AppData' / 'Roaming')) / leaf / 'config'
    elif sys.platform == 'darwin':
        config = Path.home() / 'Library' / 'Application Support' / leaf / 'config'
    else:
        config = Path(os.environ.get('XDG_CONFIG_HOME', Path.home() / '.config')) / leaf
    tess = Path(os.environ['TESSDATA_PREFIX']) if os.environ.get('TESSDATA_PREFIX') else config / 'tessdata'
    if not tess.is_dir():
        tess = config / 'tessdata'
    files = [Path(executable), *app.glob('app/*.jar'), *app.glob('*.jar'), app / 'runtime' / 'release',
             config / 'run.properties', *tess.glob('*.traineddata'), *config.glob('train/*.zip')]
    for file in sorted(files):
        if file.is_file():
            stat = file.stat()
            digest.update(f'{file}:{stat.st_size}:{stat.st_mtime_ns}\n'.encode())
            if file.name in ('audiveris.jar', 'run.properties', 'release') or file == Path(executable):
                include(file)
    for package in ('pypdf', 'pypdfium2', 'Pillow'):
        try:
            digest.update(f'{package}:{version(package)}'.encode())
        except PackageNotFoundError:
            digest.update(f'{package}:missing'.encode())
    return digest.hexdigest()


def musical_structure(root, part=None):
    parts = root.findall('part')
    if part:
        parts = [p for p in parts if p.get('id') == part]
    if len(parts) != 1:
        return {'parts': len(parts), 'bars': 0, 'notes': 0, 'rests': 0, 'broken': 0, 'missing': 3}, []
    divisions, meter = 1, None
    notes = rests = broken = missing = 0
    bars = []
    for i, measure in enumerate(parts[0].findall('measure')):
        if not i:
            missing = sum(measure.find(f'attributes/{tag}') is None for tag in ('time', 'key', 'clef'))
        cursor = end = onset = F(0)
        bad = False
        events = []
        for el in measure:
            if el.tag == 'attributes':
                divisions = document.read_divisions(el, divisions)
                time = el.find('time')
                if time is not None:
                    meter = sum((F(n) * 4 / F(d) for n, d in zip(
                        (b.text for b in time.findall('beats')), (d.text for d in time.findall('beat-type')))), F(0))
            elif el.tag in ('backup', 'forward', 'note') and el.find('grace') is None:
                dur = document.decimal(el.findtext('duration', '0')) / divisions
                if el.tag == 'backup':
                    cursor -= dur
                    bad |= cursor < 0 or dur <= 0
                elif el.tag == 'forward':
                    cursor += dur
                    end = max(end, cursor)
                else:
                    if el.find('chord') is None:
                        onset = cursor
                        cursor += dur
                    end = max(end, onset + dur)
                    rest = el.find('rest') is not None
                    notes += not rest
                    rests += rest
                    bad |= dur <= 0 or (not rest and el.find('pitch') is None)
                    events.append((onset, dur, el.findtext('staff', '1'), el.findtext('voice', '1'),
                                   el.findtext('pitch/step', 'rest'), el.findtext('pitch/alter', '0'), el.findtext('pitch/octave', '')))
        broken += bad or not events or bool(meter and (end > meter or (end < meter and i and measure.get('implicit') != 'yes')))
        bars.append(tuple(sorted(events)))
    return {'parts': 1, 'bars': len(bars), 'notes': notes, 'rests': rests, 'broken': broken, 'missing': missing}, bars


def recognition_class(candidate):
    if candidate['valid']:
        return 'review'
    if candidate.get('parsed', candidate.get('entry') is not None):
        return 'partial'
    if candidate.get('report', {}).get('exports'):
        return 'fragments'
    return 'unusable'


def choose_recognition(candidates):
    """Rank recoverability and known coverage before structure; note count is not a quality score."""
    classes = {'review': 0, 'partial': 1, 'fragments': 2, 'unusable': 3}
    def missing_pages(c):
        return len(c.get('report', {}).get('failed_pages', []))
    def coverage(c):
        return c['structure']['bars']
    def usability(c):
        return classes[recognition_class(c)]
    best_class = min(usability(c) for c in candidates)
    pool = [c for c in candidates if usability(c) == best_class]
    best_pages = min(missing_pages(c) for c in pool)
    pool = [c for c in pool if missing_pages(c) == best_pages]
    # Blocked readings may look cleaner by dropping measures. For valid readings a
    # shorter result is retained as the best draft, but is flagged for close review.
    best_bars = max(coverage(c) for c in pool)
    pool = [c for c in pool if coverage(c) == best_bars]
    def defects(c):
        structure = c['structure']
        return structure['broken'], structure['missing']
    best_defects = min(defects(c) for c in pool)
    peers = [c for c in pool if defects(c) == best_defects]
    winner = peers[0]
    for c in peers[1:]:
        if better_staff_coverage(winner, c):
            winner = c
            continue
        before, after = winner.get('signature', []), c.get('signature', [])
        if (c['valid'] and before and after and c['structure']['notes'] > winner['structure']['notes'] and
                sum(peer.get('signature') == after for peer in peers) >= 2 and
                all(not (Counter(a) - Counter(b)) for a, b in zip(before, after))):
            winner = c
    return winner


def better_staff_coverage(old, new):
    before = old.get('report', {}).get('systems_per_page', {})
    after = new.get('report', {}).get('systems_per_page', {})
    if not before or before.keys() != after.keys() or not any(2 in s for s in before.values()):
        return False
    # A page of separate one-staff systems beside pages of piano pairs can reflect a lost staff
    # connection. Prefer an intact pair reading only with no loss of pairs anywhere else.
    return (any(s and all(n == 1 for n in s) and after[p].count(2) >= 2 for p, s in before.items()) and
            all(after[p].count(2) >= s.count(2) for p, s in before.items()))


def usable_recognition(candidate):
    structure = candidate['structure']
    systems = candidate['report'].get('systems_per_page', {}).values()
    split_staves = any(2 in s for s in systems) and any(s and all(n == 1 for n in s) for s in systems)
    return (candidate['valid'] and not structure['broken'] and not structure['missing'] and not split_staves
            and not candidate['report'].get('failed_pages'))


def recovery_modes(vector_report):
    if vector_report.get('transcription_failed_pages') and not vector_report.get('failed_pages'):
        return ('vector250', 'contrast', 'binary')
    return ('contrast', 'binary')


def adaptive_recognition(source, args, executable, workspace, report):
    exhaustive = getattr(args, 'exhaustive', False)
    deadline = time.monotonic() + (1150 if exhaustive else 360)
    cancel = workspace / 'cancel'
    candidates = []
    failed_pages = []
    stop = 'strategies_exhausted'
    strategies = {'vector': (300, None), 'contrast': (300, 'failed'), 'binary': (400, []),
                  'gray': (400, []), 'vector250': (250, None), 'grouping': (300, None)}
    plan = ['vector']
    for mode in plan:
        dpi, adjusted = strategies[mode]
        grouping = mode == 'grouping'
        if cancel.exists():
            raise ImportError('Conversión cancelada.')
        if time.monotonic() >= deadline:
            stop = 'time_budget'
            break
        if grouping and not any(candidates[0]['report'].get('staff_clusters', {}).get(str(p), 0) for p in failed_pages):
            continue
        folder = workspace / f'omr-{mode}'
        folder.mkdir()
        started = time.monotonic()
        trial = {'warnings': [], 'measures': [], 'stage': 'preparation'}
        recognition_warnings = []
        entry, error, valid, parsed, signature = None, None, False, False, []
        structure = {'bars': 0, 'notes': 0, 'rests': 0, 'broken': 0, 'missing': 3}
        try:
            entry, _ = run_audiveris(source, args.pages, executable, folder, dpi, trial,
                                     failed_pages if adjusted == 'failed' else adjusted,
                                     mode if mode in ('gray', 'binary') else 'contrast', cancel, deadline, grouping)
            recognition_warnings = list(trial['warnings'])
            trial['musicxml'] = entry.name
            root = read_score(entry)
            parsed = True
            trial['stage'] = 'musicxml'
            trial_args = copy(args)
            root = prepare_parts(root, trial_args)
            structure, signature = musical_structure(root, trial_args.part)
            song = convert(root, trial_args, trial)
            draft = folder / 'borrador.json'
            write_json(draft, song)
            trial['stage'] = 'model'
            validate(draft)
            valid = True
        except IMPORT_ERRORS as exc:
            if cancel.exists():
                raise ImportError('Conversión cancelada.') from exc
            error = str(exc)
        if trial.get('failed_pages') and not failed_pages:
            failed_pages = trial['failed_pages']
        trial['elapsed_seconds'] = round(time.monotonic() - started, 2)
        write_json(folder / 'revision.json', {**trial, 'structure': structure, 'error': error, 'draft_valid': valid})
        candidates.append({'folder': folder, 'mode': mode, 'dpi': dpi, 'entry': entry if parsed else None, 'report': trial,
                           'parsed': parsed,
                           'structure': structure, 'valid': valid, 'error': error, 'signature': signature,
                           'recognition_warnings': recognition_warnings})
        if mode == 'vector':
            plan.extend(('contrast', 'binary', 'gray', 'vector250', 'grouping') if exhaustive else recovery_modes(trial))
        if not exhaustive and usable_recognition(choose_recognition(candidates)):
            stop = 'reviewable'
            break
    if not candidates:
        raise ImportError('No quedó tiempo para reconocer el PDF.')
    winner = choose_recognition(candidates)
    report.update({k: v for k, v in winner['report'].items() if k not in ('measures', 'warnings', 'musicxml')})
    report['warnings'].extend(winner['report']['warnings'] if not winner['entry'] else winner['recognition_warnings'])
    report['strategies'] = [{'mode': c['mode'], 'dpi': c['dpi'], 'musicxml': bool(c['entry']), 'valid': c['valid'],
                             'structure': c['structure'], 'failed_pages': c['report'].get('failed_pages', []),
                             'systems': c['report'].get('systems_per_page', {}),
                             'staff_clusters': c['report'].get('staff_clusters', {}), 'error': c['error'],
                             'classification': recognition_class(c), 'exports': c['report'].get('exports', []),
                             'transcription_failed_pages': c['report'].get('transcription_failed_pages', []),
                             'elapsed_seconds': c['report']['elapsed_seconds']}
                            for c in candidates]
    report['selected_strategy'] = winner['mode']
    report['recognition_stop'] = stop
    for filename in ('audiveris.log', 'seleccion.pdf'):
        if (winner['folder'] / filename).is_file():
            shutil.copyfile(winner['folder'] / filename, workspace / filename)
    if winner['entry'] is None:
        raise ImportError(winner['error'] or 'Ninguna estrategia generó MusicXML.')
    if any(c['structure']['bars'] > winner['structure']['bars'] for c in candidates):
        report['warnings'].append({'message': 'Otra lectura contiene más compases. Comprueba si faltan compases en el borrador seleccionado.'})
    if any(c['signature'] and c['signature'] != winner['signature'] for c in candidates):
        report['warnings'].append({'message': 'Las estrategias discrepan en notas, silencios o duraciones. Coteja la lectura seleccionada con el original.'})
    return winner['entry']


def make_draft(source, args, workspace):
    report = {'input': source.name, 'pages': [], 'measures': [], 'warnings': []}
    started = time.monotonic()
    interpreting = None
    try:
        report['stage'] = 'input'
        if not source.is_file():
            raise ImportError(f'No se encontró el archivo: {source}')
        cached = getattr(args, 'cached_xml', None)
        if cached and getattr(args, 'explicit_reanalysis', False):
            report.update(pages=args.cached_pages, reused_musicxml=True, explicit_reanalysis=True,
                          fingerprint=getattr(args, 'cached_fingerprint', None), profile=getattr(args, 'cached_profile', None))
            report.update(getattr(args, 'comparison_metadata', {}))
            source = Path(cached)
            second = getattr(args, 'cached_second', None)
            if second and Path(second).is_file() and (getattr(args, 'comparison_metadata', {}).get('second_reading') or {}).get('musicxml'):
                shutil.copyfile(second, workspace / report['second_reading']['musicxml'])
        elif getattr(args, 'compare_engine', None):
            source = args.compare_recognize(source, args, workspace, report)
        elif source.suffix.lower() == '.pdf':
            report['stage'] = 'preparation'
            executable = shutil.which(args.audiveris)
            if not executable:
                raise ImportError('No se encontró Audiveris. Instálalo o indica su ejecutable con --audiveris.')
            profile = {'adaptive': bool(getattr(args, 'adaptive', False)),
                       'dpi': getattr(args, 'dpi', None), 'contrast': getattr(args, 'contrast', None)}
            original_profile = getattr(args, 'cached_profile', None)
            if (cached and original_profile and getattr(args, 'cached_fingerprint', None) ==
                    recognition_fingerprint(source, args.pages, executable, original_profile)):
                report.update(pages=args.cached_pages, reused_musicxml=True, profile=original_profile,
                              fingerprint=args.cached_fingerprint)
                source = Path(cached)
            else:
                if cached and (getattr(args, 'repairs', None) or getattr(args, 'partials', None)):
                    raise ImportError('Cambió el reconocimiento. No se aplicaron las correcciones guardadas a otra lectura. '
                                      'Usa «Volver a reconocer todos los PDF» para conservar el intento anterior y empezar de cero.')
                if cached:
                    report['warnings'].append({'message': 'Se descartó el MusicXML anterior porque el reconocimiento ya no está vigente.'})
                report.update(profile=profile, fingerprint=recognition_fingerprint(source, args.pages, executable, profile))
                if profile['adaptive']:
                    source = adaptive_recognition(source, args, executable, workspace, report)
                else:
                    source, report['pages'] = run_audiveris(source, args.pages, executable, workspace,
                                                            profile['dpi'], report, profile['contrast'])
        elif source.suffix.lower() not in ('.xml', '.musicxml', '.mxl') or args.pages:
            raise ImportError('Usa un PDF (opcionalmente --pages) o MusicXML .xml, .musicxml o .mxl.')
        interpreting = time.monotonic()
        report['musicxml'] = source.name
        if source.parent != workspace:
            report['musicxml'] = 'original' + source.suffix
            shutil.copyfile(source, workspace / report['musicxml'])
        report['stage'] = 'musicxml'
        digest = hashlib.sha256()
        with source.open('rb') as exported:
            for block in iter(lambda: exported.read(64 * 1024), b''):
                digest.update(block)
        report['musicxml_sha256'] = digest.hexdigest()
        root = prepare_parts(read_score(source), args, report)
        recheck_selection(root, report, workspace)
        if getattr(args, 'compare_engine', None) == 'homr':
            homr_header_measures(root, report, getattr(args, 'homr_header_confirmed', False))
        midi = None
        if midi_file := getattr(args, 'midi_file', None):
            try:
                midi = score_midi.parse_midi(Path(midi_file).read_bytes())
                parts = [part for part in root.findall('part') if part.get('id') == getattr(args, 'part', None)]
                if not getattr(args, 'part', None) and len(root.findall('part')) == 1:
                    parts = root.findall('part')
                if len(parts) == 1:
                    report['midi_verification'] = score_midi.verify(root, midi, parts[0].get('id'))
                    score_midi.corroborate(report.get('crosscheck'), report['midi_verification'])
                else:
                    report['midi_verification'] = {'version': score_midi.VERSION, 'status': 'unavailable',
                        'reason': 'Selecciona una única parte musical antes de comparar el MIDI.'}
            except (OSError, ValueError) as exc:
                report['midi_verification'] = {'version': score_midi.VERSION, 'status': 'unavailable',
                                                'reason': str(exc)}
                midi = None
                report['warnings'].append({'message': f'No se pudo verificar el MIDI asociado: {exc}'})
        song = convert(root, args, report)
        tempo_evidence(report, midi, getattr(args, 'tempo', None))
        if report.get('issues'):
            issue = report['issues'][0]
            report['blocked_measure'] = issue['index']
            raise ImportError(issue['message'])
        candidate = workspace / 'borrador.json'
        candidate.write_text(json.dumps(song, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        report['stage'] = 'model'
        validate(candidate)
        report['draft_valid'] = True
        report['stage'] = 'review'
    except Exception as exc:
        report.update(draft_valid=False, error=str(exc))
        raise
    finally:
        finished = time.monotonic()
        report['worker_seconds'] = round(finished - started, 3)
        if interpreting is not None:
            report['interpretation_seconds'] = round(finished - interpreting, 3)
        if report.get('reused_musicxml') or Path(report['input']).suffix.lower() in ('.xml', '.musicxml', '.mxl'):
            report['recognition_seconds'] = 0
        write_json(workspace / 'revision.json', report)
    return report


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


IMPORT_ERRORS = (ValueError, TypeError, OSError, ET.ParseError, RuntimeError, zipfile.BadZipFile, KeyError)


def batch_entries(manifest):
    entries = json.loads(manifest.read_text(encoding='utf-8-sig'))
    if not isinstance(entries, list) or not 1 <= len(entries) <= 100:
        raise ImportError('El manifiesto debe contener entre 1 y 100 entradas.')
    seen = set()
    for i, entry in enumerate(entries, 1):
        if not isinstance(entry, dict) or set(entry) - {'name', 'title', 'input', 'pages'}:
            raise ImportError(f'Entrada {i}: solo admite name, title, input y pages (opcional).')
        for field in ('name', 'title', 'input'):
            if not isinstance(entry.get(field), str) or not entry[field].strip():
                raise ImportError(f'Entrada {i}: falta un valor para {field}.')
        name = entry['name']
        if not valid_name(name) or name in seen:
            raise ImportError(f'Entrada {i}: nombre no válido o duplicado: {name}.')
        seen.add(name)
        pages = entry.get('pages')
        if 'pages' in entry:
            if not isinstance(pages, str) or not pages.strip():
                raise ImportError(f'Entrada {i}: pages debe ser un texto, por ejemplo "8" o "20-22".')
            parse_pages(pages, 100000)
        yield name, entry['title'], (manifest.parent / entry['input']).resolve(), pages


def valid_name(name):
    return re.fullmatch(r'[a-z0-9][a-z0-9-]{0,63}', name) and not re.fullmatch(
        r'con|prn|aux|nul|com[1-9]|lpt[1-9]', name)


def run_batch(entries, args, workspace):
    results = []
    failed = False
    summary = workspace / 'resumen.json'
    for name, title, source, pages in entries:
        print(f'[{len(results) + 1}/{len(entries)}] {title}', flush=True)
        folder = workspace / name
        folder.mkdir()
        job = argparse.Namespace(audiveris=args.audiveris, title=title, pages=pages,
                                 part=None, tempo=None, level=2, meter=None, key=None, pickup=None)
        result = {'name': name, 'title': title, 'report': f'{name}/revision.json'}
        try:
            report = make_draft(source, job, folder)
            result.update(status='para revisar', warnings=len(report['warnings']), draft=f'{name}/borrador.json')
        except IMPORT_ERRORS as exc:
            failed = True
            result.update(status='requiere corrección', error=str(exc))
        results.append(result)
        write_json(summary, results)
        print(f"  {result['status']}" + (f": {result['error']}" if 'error' in result else
                                       f" ({result['warnings']} avisos)"), flush=True)
    print(f'Resumen: {summary}\nNo se ha instalado ninguna canción.')
    return int(failed)


def main():
    for stream in (sys.stdout, sys.stderr):
        if not stream.isatty():
            stream.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    def data_option(p):
        p.add_argument('--data-dir', type=Path, default=ROOT / 'data', help='carpeta local de datos de Oído')
    draft = commands.add_parser('draft', help='preparar un borrador local y un informe')
    data_option(draft)
    draft.add_argument('input', type=Path)
    draft.add_argument('--pages', help='páginas físicas del PDF, desde 1: 8 o 20-22,25')
    draft.add_argument('--audiveris', default=find_audiveris(), help='ruta al ejecutable instalado')
    draft.add_argument('--part', help='id de la parte de piano en MusicXML')
    draft.add_argument('--title')
    draft.add_argument('--tempo', type=int, choices=range(30, 261), metavar='30..260')
    draft.add_argument('--level', type=int, choices=range(4), default=2)
    draft.add_argument('--meter', type=lambda value: int(value) if value.isdecimal() else value,
                       choices=(*range(2, 8), *(f'{n}/{d}' for n, d in EXTRA_METERS)),
                       help='compás inicial si no se detectó; usa un número para N/4')
    draft.add_argument('--key', choices=sorted(set(MAJOR.values()) | set(MINOR.values())), help='armadura inicial si no se detectó')
    draft.add_argument('--pickup', type=F, help='duración en negras de una anacrusa no marcada en el MusicXML')
    install = commands.add_parser('install', help='validar e instalar un JSON que ya has revisado')
    data_option(install)
    install.add_argument('input', type=Path)
    install.add_argument('--name', required=True, help='nombre local sin .json (letras a-z, números o guiones)')
    batch = commands.add_parser('batch', help='preparar borradores de un manifiesto local sin instalarlos')
    data_option(batch)
    batch.add_argument('input', type=Path, help='manifiesto JSON con los títulos, archivos y páginas')
    batch.add_argument('--audiveris', default=find_audiveris(), help='ruta al ejecutable instalado')
    batch.add_argument('--list', action='store_true', help='comprobar el manifiesto y las rutas sin convertir')
    args = parser.parse_args()
    workspace = None
    source, data = args.input.resolve(), args.data_dir.resolve()
    try:
        if data.is_relative_to(ROOT) and not data.is_relative_to(ROOT / 'data'):
            raise ImportError('Dentro de Oído, guarda archivos de importación solo bajo data/, excluida de Git.')
        if args.command == 'install':
            if not valid_name(args.name):
                raise ImportError('Usa entre 1 y 64 letras a-z, números y guiones.')
            dest = data / 'songs' / (args.name + '.json')
            dest.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix='.import-', dir=dest.parent) as temp:
                staged = Path(temp) / 'partitura.json'
                if source.stat().st_size > 512 * 1024:
                    raise ImportError('El JSON supera los 512 KB admitidos por la biblioteca.')
                shutil.copyfile(source, staged)
                validate(staged)
                os.link(staged, dest)
            print(f'Instalado: {dest}. Vuelve a abrir Oído para cargar la biblioteca.')
            return 0
        parent = data / 'imports'
        if args.command == 'batch':
            entries = list(batch_entries(source))
            if args.list:
                missing = False
                for _, title, file, pages in entries:
                    exists = file.is_file()
                    missing |= not exists
                    print(f'{"OK" if exists else "NO ENCONTRADO"}: {title} — {file.name} ({pages or "completo"})')
                return int(missing)
            parent.mkdir(parents=True, exist_ok=True)
            workspace = Path(tempfile.mkdtemp(prefix='lote-', dir=parent))
            return run_batch(entries, args, workspace)
        parent.mkdir(parents=True, exist_ok=True)
        workspace = Path(tempfile.mkdtemp(prefix='partitura-', dir=parent))
        report = make_draft(source, args, workspace)
        print(f'Borrador: {workspace / "borrador.json"}\nAvisos: {len(report["warnings"])}. Revisa {workspace / "revision.json"} antes de instalar.')
        return 0
    except IMPORT_ERRORS as exc:
        print(f'Error: {exc}', file=sys.stderr)
        if workspace:
            print(f'Archivos de revisión: {workspace}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
