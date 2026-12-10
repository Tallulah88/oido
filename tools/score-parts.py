"""Combine MusicXML parts that form one piano performance. Pure computation, no I/O."""

import re
from copy import deepcopy
from fractions import Fraction as F
from math import lcm
from xml.etree import ElementTree as ET

SEPARATOR = '+'
STEPS = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
KEYBOARD = re.compile(r'piano|klavier|clavier|pianoforte|keyboard|teclado|\bhand\b|\bmano\b|right|left|derecha|izquierda|'
                      r'\brh\b|\blh\b|treble|agudos|graves|upper|lower', re.I)
OTHER = re.compile(r'voice|vocal|soprano|alto\b|tenor|baritone|choir|coro|violin|viola|cello|violonc|contrabass|double bass|'
                   r'flute|flauta|oboe|clarinet|bassoon|fagot|saxo|trumpet|trompeta|horn|trombone|tuba|guitar|guitarra|'
                   r'harp|arpa|bass guitar|drum|percussion|batería|bateria|marimba|xylophone|organ|órgano|organo|'
                   r'voz|canto|lyrics|melody|melod', re.I)
GENERIC = re.compile(r'^\s*(p(art)?\s*\d*|music|musica|música|staff\s*\d*|track\s*\d*|parte\s*\d*)\s*$', re.I)
PIANO_PROGRAMS = range(0, 8)


class PartError(ValueError):
    pass


def _attr_int(node, default=1):
    try:
        return int(node.text)
    except (AttributeError, TypeError, ValueError):
        return default


def part_names(root):
    return {p.get('id'): (p.findtext('part-name') or p.findtext('part-abbreviation') or '').strip()
            for p in root.findall('part-list/score-part')}


def _program(root, part_id):
    score_part = next((p for p in root.findall('part-list/score-part') if p.get('id') == part_id), None)
    if score_part is None:
        return None, ''
    program = score_part.findtext('midi-instrument/midi-program')
    instrument = (score_part.findtext('score-instrument/instrument-name') or '').strip()
    try:
        return int(program) - 1, instrument
    except (TypeError, ValueError):
        return None, instrument


def _midi(note):
    step = note.findtext('pitch/step')
    octave = note.findtext('pitch/octave')
    if step not in STEPS or octave is None:
        return None
    try:
        return 12 * (int(octave) + 1) + STEPS[step] + int(F(note.findtext('pitch/alter', '0')))
    except (ValueError, ZeroDivisionError):
        return None


def describe(root):
    """Per-part facts used to propose and explain a combination."""
    names = part_names(root)
    out = []
    for part in root.findall('part'):
        pid = part.get('id')
        measures = part.findall('measure')
        staves, clefs, meters, pitches, notes = 1, {}, [], [], 0
        for measure in measures:
            for attrs in measure.findall('attributes'):
                if attrs.find('staves') is not None:
                    staves = max(staves, _attr_int(attrs.find('staves')))
                for clef in attrs.findall('clef'):
                    clefs.setdefault(int(clef.get('number', '1')), f"{clef.findtext('sign', '')}{clef.findtext('line', '')}")
            time = measure.find('attributes/time')
            meters.append(None if time is None else (time.findtext('beats'), time.findtext('beat-type')))
            for note in measure.findall('note'):
                if note.find('rest') is None and note.find('grace') is None:
                    notes += 1
                    if (m := _midi(note)) is not None:
                        pitches.append(m)
        program, instrument = _program(root, pid)
        out.append({'id': pid, 'name': names.get(pid, ''), 'measures': len(measures), 'staves': staves,
                    'clefs': [clefs[k] for k in sorted(clefs)], 'notes': notes, 'program': program,
                    'instrument': instrument,
                    'mean_pitch': round(sum(pitches) / len(pitches), 1) if pitches else None,
                    'range': [min(pitches), max(pitches)] if pitches else None})
    return out


def _meter_sequence(part):
    meter, out = None, []
    for measure in part.findall('measure'):
        time = measure.find('attributes/time')
        if time is not None:
            meter = (time.findtext('beats'), time.findtext('beat-type'))
        out.append(meter)
    return out


def propose(root):
    """Return a decision with the evidence behind it; never combines without positive evidence."""
    parts = describe(root)
    musical = [p for p in parts if p['notes']]
    if len(parts) <= 1 or len(musical) <= 1:
        return {'decision': 'single', 'parts': [p['id'] for p in (musical or parts)][:1], 'evidence': [], 'details': parts}
    if len(musical) > 2:
        return {'decision': 'ambiguous', 'parts': [], 'details': parts,
                'evidence': [f'Hay {len(musical)} partes con música; elige cuáles forman el piano.']}
    a, b = musical
    by_id = {p.get('id'): p for p in root.findall('part')}
    against, evidence = [], []
    if a['measures'] != b['measures']:
        against.append(f"las partes tienen distinto número de compases ({a['measures']} y {b['measures']})")
    elif _meter_sequence(by_id[a['id']]) != _meter_sequence(by_id[b['id']]):
        against.append('las partes no comparten la métrica')
    else:
        evidence.append(f"ambas tienen {a['measures']} compases y la misma métrica")
    if a['staves'] + b['staves'] > 2:
        against.append('juntas sumarían más de dos pentagramas')
    labels = [f"{p['name']} {p['instrument']}".strip() for p in (a, b)]
    if any(OTHER.search(label) for label in labels):
        against.append('el nombre de alguna parte indica otro instrumento')
    programs = [p['program'] for p in (a, b)]
    if any(x is not None and x not in PIANO_PROGRAMS for x in programs):
        against.append('el instrumento MIDI de alguna parte no es de tipo piano')
    named = all(KEYBOARD.search(label) or GENERIC.match(label) or not label for label in labels)
    if not named and not against:
        against.append('los nombres no permiten asegurar que sean partes de piano')
    elif named:
        evidence.append('los nombres son genéricos o de piano/mano')
    low, high = sorted(musical, key=lambda p: p['mean_pitch'] if p['mean_pitch'] is not None else 60)
    clef_pair = bool(high['clefs'] and low['clefs'] and high['clefs'][0].startswith('G') and low['clefs'][0].startswith('F'))
    gap = (high['mean_pitch'] or 0) - (low['mean_pitch'] or 0)
    if clef_pair:
        evidence.append('una parte está en clave de sol y la otra en clave de fa')
    if gap >= 5:
        evidence.append(f'sus registros son complementarios (diferencia media de {round(gap)} semitonos)')
    complementary = clef_pair or gap >= 5
    if not complementary and not against:
        against.append('no hay evidencia de registros o claves complementarias')
    if against:
        independent = any('otro instrumento' in x or 'tipo piano' in x or 'compases' in x or 'métrica' in x for x in against)
        return {'decision': 'independent' if independent else 'ambiguous', 'parts': [], 'details': parts,
                'evidence': against}
    ordered = [high['id'], low['id']]
    if a['staves'] == 2 or b['staves'] == 2:
        ordered = [a['id'], b['id']]
    return {'decision': 'combine', 'parts': ordered, 'evidence': evidence, 'details': parts}


def parse_selection(spec):
    ids = [x.strip() for x in str(spec or '').split(SEPARATOR) if x.strip()]
    if len(set(ids)) != len(ids):
        raise PartError('No repitas la misma parte.')
    return ids


def merged_id(ids):
    return SEPARATOR.join(ids)


NOTE_STAFF_BEFORE = {'beam', 'notations', 'lyric', 'play', 'footnote-unused'}
NOTE_VOICE_BEFORE = {'type', 'dot', 'accidental', 'time-modification', 'stem', 'notehead', 'notehead-text',
                     'staff', 'beam', 'notations', 'lyric', 'play'}
NUMBERED = ('slur', 'wedge', 'bracket', 'dashes', 'octave-shift', 'tuplet', 'glissando', 'slide')


def _insert_before(node, child, tags, fallback_after=None):
    for index, existing in enumerate(list(node)):
        if existing.tag in tags:
            node.insert(index, child)
            return
    node.append(child)


def _set_child(node, tag, value, before):
    child = node.find(tag)
    if child is None:
        child = ET.Element(tag)
        _insert_before(node, child, before)
    child.text = str(value)


def _scale(parts_measures, target):
    """Rewrite every duration to the common divisions, tracking changes inside each part."""
    for measures in parts_measures:
        current = None
        for measure in measures:
            for el in measure:
                if el.tag == 'attributes' and el.find('divisions') is not None:
                    current = _attr_int(el.find('divisions'))
                    el.find('divisions').text = str(target)
                    continue
                if el.tag in ('note', 'backup', 'forward'):
                    if current is None:
                        raise PartError('Falta <divisions> antes de la primera nota.')
                    factor = F(target, current)
                    for tag in ('duration',):
                        node = el.find(tag)
                        if node is not None:
                            value = F(node.text) * factor
                            if value.denominator != 1:
                                raise PartError('No se pudo unificar la subdivisión temporal de las partes.')
                            node.text = str(int(value))
                elif el.tag in ('direction', 'harmony') and el.find('offset') is not None and current:
                    node = el.find('offset')
                    node.text = str(int(F(node.text) * F(target, current)))


def _divisions(measures):
    values = {_attr_int(d) for m in measures for d in m.findall('attributes/divisions')}
    if not values:
        raise PartError('Falta <divisions> en una de las partes.')
    return values


def _signature(node):
    clone = deepcopy(node)
    for tag in ('staff', 'voice'):
        for child in clone.findall(tag):
            clone.remove(child)
    return ET.tostring(clone, encoding='unicode')


def _cursor_end(elements):
    cursor = F(0)
    for el in elements:
        if el.tag == 'note' and el.find('chord') is None and el.find('grace') is None:
            cursor += F(el.findtext('duration', '0'))
        elif el.tag == 'forward':
            cursor += F(el.findtext('duration', '0'))
        elif el.tag == 'backup':
            cursor -= F(el.findtext('duration', '0'))
    return cursor


def _max_voice(part):
    voices = [_attr_int(v) for v in part.iter('voice')]
    return max(voices, default=1)


def _max_number(part, tag):
    values = [int(el.get('number', '1')) for el in part.iter(tag)]
    return max(values, default=0)


def _barline_key(bar):
    return (bar.get('location', 'right'), bar.findtext('bar-style'), (bar.find('repeat').get('direction') if bar.find('repeat') is not None else None),
            (bar.find('ending').get('number'), bar.find('ending').get('type')) if bar.find('ending') is not None else None)


def merge(root, ids):
    """Build one part with the given parts as consecutive staves (first id = upper staff).

    Returns (new root, info). The source tree is not modified."""
    if len(ids) < 2:
        raise PartError('Selecciona al menos dos partes para combinarlas.')
    by_id = {p.get('id'): p for p in root.findall('part')}
    missing = [i for i in ids if i not in by_id]
    if missing:
        raise PartError('No existe la parte ' + ', '.join(missing) + '.')
    if len(ids) > 2:
        raise PartError('Oído combina como máximo dos partes (mano derecha e izquierda).')
    new = deepcopy(root)
    sources = [next(p for p in new.findall('part') if p.get('id') == i) for i in ids]
    first, second = sources
    ma, mb = first.findall('measure'), second.findall('measure')
    if len(ma) != len(mb):
        raise PartError(f'Las partes tienen distinto número de compases ({len(ma)} y {len(mb)}).')
    if _meter_sequence(first) != _meter_sequence(second):
        raise PartError('Las partes no comparten la misma métrica; no se combinan.')
    info_by_id = {d['id']: d for d in describe(root)}
    staves = [info_by_id[i]['staves'] for i in ids]
    if sum(staves) > 2:
        raise PartError('Juntas sumarían más de dos pentagramas; Oído solo admite piano de dos pentagramas.')
    target = lcm(*(_divisions(ma) | _divisions(mb)))
    _scale((ma, mb), target)
    staff_offset = staves[0]
    voice_offset = _max_voice(first)
    number_offset = {tag: _max_number(first, tag) for tag in NUMBERED}
    warnings = []
    key_a = [(k.findtext('fifths'), k.findtext('mode')) for k in ma[0].findall('attributes/key')]
    key_b = [(k.findtext('fifths'), k.findtext('mode')) for k in mb[0].findall('attributes/key')]
    if key_a != key_b:
        warnings.append('Las partes tienen armaduras distintas; se usa la de la primera.')
    total = sum(staves)
    out = ET.Element('part', {'id': merged_id(ids)})
    for measure_a, measure_b in zip(ma, mb):
        merged = ET.SubElement(out, 'measure', dict(measure_a.attrib))
        first_elements, prints, barlines = [], [], []
        for el in measure_a:
            (prints if el.tag == 'print' else barlines if el.tag == 'barline' else first_elements).append(el)
        second_elements = []
        seen = {_barline_key(b) for b in barlines}
        for el in measure_b:
            if el.tag == 'print':
                if not prints:
                    prints.append(el)
            elif el.tag == 'barline':
                if _barline_key(el) not in seen:
                    seen.add(_barline_key(el))
                    barlines.append(el)
            else:
                second_elements.append(el)
        for el in prints:
            merged.append(el)
        for bar in [b for b in barlines if b.get('location') == 'left']:
            merged.append(bar)
        for el in first_elements:
            if el.tag == 'attributes':
                has_header = el.find('divisions') is not None or el.find('staves') is not None
                _renumber_attributes(el, 0, total if has_header else None, staves[0] == 1 and total > 1)
            merged.append(el)
        end = _cursor_end(first_elements)
        if first_elements and second_elements and end:
            backup = ET.SubElement(merged, 'backup')
            ET.SubElement(backup, 'duration').text = str(int(end))
        known = {}
        holder = [F(0)]
        for el in first_elements:
            _advance_track(el, known, holder)
        cursor = F(0)
        for el in second_elements:
            if el.tag == 'attributes':
                keep = ET.Element('attributes')
                for child in el:
                    if child.tag in ('clef', 'staff-details', 'transpose'):
                        keep.append(child)
                if not len(keep):
                    continue
                _renumber_attributes(keep, staff_offset, None, False, secondary=True)
                merged.append(keep)
                continue
            if el.tag in ('note', 'forward', 'direction', 'harmony'):
                _move_to_staff(el, staff_offset, voice_offset, number_offset)
            if el.tag in ('direction', 'harmony') and _duplicate_tempo(el, known, cursor):
                continue
            merged.append(el)
            holder = [cursor]
            _advance_track(el, {}, holder)
            cursor = holder[0]
        for bar in [b for b in barlines if b.get('location') != 'left']:
            merged.append(bar)
    # Rewrite the part list: the merged part takes the place of the first selected part.
    part_list = new.find('part-list')
    names = part_names(root)
    if part_list is not None:
        replaced = False
        for score_part in list(part_list.findall('score-part')):
            sid = score_part.get('id')
            if sid == ids[0]:
                score_part.set('id', merged_id(ids))
                name = score_part.find('part-name')
                if name is None:
                    name = ET.Element('part-name')
                    score_part.insert(0, name)
                name.text = ' + '.join(names.get(i) or i for i in ids)
                for extra in ('part-abbreviation', 'part-abbreviation-display', 'part-name-display'):
                    for node in score_part.findall(extra):
                        score_part.remove(node)
                replaced = True
            elif sid in ids:
                part_list.remove(score_part)
        if not replaced:
            raise PartError('La lista de partes del MusicXML no contiene la parte principal.')
    for source in sources:
        index = list(new).index(source)
        if source.get('id') == ids[0]:
            new.remove(source)
            new.insert(index, out)
        else:
            new.remove(source)
    info = {'ids': list(ids), 'id': merged_id(ids), 'staves': _staff_map(ids, staves),
            'divisions': target, 'warnings': warnings}
    return new, info


def _staff_map(ids, staves):
    out, start = {}, 1
    for i, count in zip(ids, staves):
        out[i] = list(range(start, start + count))
        start += count
    return out


def _renumber_attributes(attrs, offset, total, number_first, secondary=False):
    if total is not None and total > 1:
        node = attrs.find('staves')
        if node is None:
            node = ET.Element('staves')
            anchor = max((i for i, c in enumerate(attrs) if c.tag in ('divisions', 'key', 'time')), default=-1)
            attrs.insert(anchor + 1, node)
        node.text = str(total)
    for clef in attrs.findall('clef'):
        if secondary:
            clef.set('number', str(int(clef.get('number', '1')) + offset))
        elif number_first and clef.get('number') is None:
            clef.set('number', '1')
    for details in attrs.findall('staff-details'):
        if secondary:
            details.set('number', str(int(details.get('number', '1')) + offset))


def _move_to_staff(el, staff_offset, voice_offset, number_offset):
    if el.tag == 'note':
        _set_child(el, 'staff', int(el.findtext('staff', '1')) + staff_offset, NOTE_STAFF_BEFORE)
        _set_child(el, 'voice', int(el.findtext('voice', '1')) + voice_offset, NOTE_VOICE_BEFORE)
    elif el.tag == 'forward':
        voice = el.find('voice')
        _set_child(el, 'voice', int(el.findtext('voice', '1')) + voice_offset, set())
        _set_child(el, 'staff', int(el.findtext('staff', '1')) + staff_offset, set())
    elif el.tag in ('direction', 'harmony'):
        _set_child(el, 'staff', int(el.findtext('staff', '1')) + staff_offset, {'sound'})
        if el.find('voice') is not None:
            el.find('voice').text = str(int(el.findtext('voice', '1')) + voice_offset)
    for tag, base in number_offset.items():
        for node in el.iter(tag):
            if node.get('number') is not None or base:
                node.set('number', str(min(16, int(node.get('number', '1')) + base)))


def _advance_track(el, known, holder):
    cursor = holder[0]
    if el.tag == 'note' and el.find('chord') is None and el.find('grace') is None:
        holder[0] = cursor + F(el.findtext('duration', '0'))
    elif el.tag == 'forward':
        holder[0] = cursor + F(el.findtext('duration', '0'))
    elif el.tag == 'backup':
        holder[0] = cursor - F(el.findtext('duration', '0'))
    elif el.tag in ('direction', 'harmony') and _is_tempo(el):
        known[(cursor, _signature(el))] = True


def _is_tempo(el):
    return el.tag == 'harmony' or el.find('sound[@tempo]') is not None or el.find('direction-type/metronome') is not None


def _duplicate_tempo(el, known, cursor):
    return _is_tempo(el) and (cursor, _signature(el)) in known


def reassign(root, spec, report=None):
    """Apply a part selection (single id or `A+B`) and return (root, info or None)."""
    ids = parse_selection(spec)
    if len(ids) < 2:
        return root, None
    return merge(root, ids)


def merge_boxes(root, boxes_by_part, ids):
    """Concatenate per-measure note regions with the ordinal shift produced by merge()."""
    first = next((p for p in root.findall('part') if p.get('id') == ids[0]), None)
    boxes = [boxes_by_part.get(i) for i in ids]
    if first is None or any(b is None for b in boxes):
        return None
    measures = first.findall('measure')
    if any(len(b) != len(measures) for b in boxes):
        return None
    merged = []
    for index, measure in enumerate(measures):
        offset = len(measure.findall('note'))
        entry = {str(k): v for k, v in boxes[0][index].items()}
        for key, value in boxes[1][index].items():
            entry[str(int(key) + offset)] = value
        merged.append(entry)
    return merged
