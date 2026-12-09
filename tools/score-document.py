"""MusicXML note index for review; the source tree remains the authority."""
from fractions import Fraction
from xml.etree import ElementTree as ET

LETTERS = 'CDEFGAB'
SEMITONES = dict(zip(LETTERS, (0, 2, 4, 5, 7, 9, 11)))


def timeline(measure, divisions=1, *, strict=False):
    """Return events in source order with exact quarter-note coordinates."""
    cursor = last = Fraction(0)
    events = []
    for el in measure:
        if el.tag == 'attributes':
            text = el.findtext('divisions')
            if text is not None:
                if text.isdecimal() and int(text) > 0:
                    divisions = int(text)
                elif strict:
                    raise ValueError('Invalid MusicXML divisions')
        elif el.tag in ('note', 'backup', 'forward'):
            text = el.findtext('duration', '0')
            duration = Fraction(text) / divisions if strict or text.isdecimal() else Fraction(0)
            if el.tag == 'backup':
                cursor -= duration
            elif el.tag == 'forward':
                cursor += duration
            else:
                if el.find('chord') is None:
                    last = cursor
                    if el.find('grace') is None:
                        cursor += duration
                events.append((el, last, duration))
        elif el.tag == 'direction':
            offset = el.findtext('offset', '0')
            if strict or offset.lstrip('-+').isdecimal():
                events.append((el, cursor + Fraction(offset) / divisions, Fraction(0)))
    return events, divisions


def review_notes(measure, divisions=1):
    events, divisions = timeline(measure, divisions)
    return [(node, attack, duration) for node, attack, duration in events if node.tag == 'note'], divisions


def exact_time(value):
    return [value.numerator, value.denominator]


def event_id(measure, note):
    return f'm{measure + 1}:n{note + 1}'


def apply_pitch_edits(measures, edits, bound_source, current_source):
    """Apply reversible pitch overrides to the in-memory export, never to the artifact."""
    if edits and bound_source and bound_source != current_source:
        raise ValueError('Las correcciones de altura pertenecen a otro MusicXML o parte. No se aplicaron.')
    for address, change in edits.items():
        try:
            bar, ordinal = map(int, address.split(':'))
            if min(bar, ordinal) < 0:
                raise IndexError
            note = measures[bar].findall('note')[ordinal]
            pitch = note.find('pitch')
            step, octave = pitch.find('step'), pitch.find('octave')
            corrected = (change['octave'] + 1) * 12 + SEMITONES[change['step']] + change['alter']
        except (AttributeError, IndexError, KeyError, TypeError, ValueError):
            raise ValueError('La corrección no corresponde a una nota del reconocimiento guardado.') from None
        if step is None or octave is None:
            raise ValueError('La corrección no corresponde a una nota del reconocimiento guardado.')
        if not 21 <= corrected <= 108:
            raise ValueError('La altura elegida queda fuera del teclado de piano.')
        step.text = change['step']
        octave.text = str(change['octave'])
        for element in pitch.findall('alter'):
            pitch.remove(element)
        if change['alter']:
            accidental = ET.Element('alter')
            accidental.text = str(change['alter'])
            pitch.insert(1, accidental)
        for element in note.findall('accidental'):
            note.remove(element)


def pitch_coordinates(element):
    """MusicXML pitch is the performed value before any instrument transpose."""
    pitch = element.find('pitch')
    if pitch is None:
        return None
    step, octave = pitch.findtext('step'), pitch.findtext('octave', '')
    if step not in SEMITONES or not octave.lstrip('-').isdecimal():
        return None
    try:
        alter = Fraction(pitch.findtext('alter', '0'))
    except (ValueError, ZeroDivisionError):
        return None
    return step, int(octave), alter


def octave_spans(measures):
    """Map addressed notes to the octave displacement printed relative to MusicXML pitch."""
    if not any(m.find('direction/direction-type/octave-shift') is not None for m in measures):
        return {}
    active, affected, divisions = {}, {}, 1
    for bar, measure in enumerate(measures):
        events, divisions = timeline(measure, divisions, strict=True)
        ordered, ordinal = [], -1
        for element, at, _ in events:
            staff = element.findtext('staff', '1')
            if element.tag == 'note':
                ordinal += 1
                ordered.append((at, 1, staff, ordinal))
            else:
                for mark in element.findall('direction-type/octave-shift'):
                    ordered.append((at, 0, staff, mark))
        for _, phase, staff, entry in sorted(ordered, key=lambda item: item[:2]):
            if phase:
                shifts = [shift for (s, _), shift in active.items() if s == staff]
                if shifts:
                    affected[bar, entry] = shifts[0] if len(shifts) == 1 else None
                continue
            key = (staff, entry.get('number', '1'))
            kind = entry.get('type')
            if kind == 'stop':
                active.pop(key, None)
            elif kind == 'continue':
                active.setdefault(key, None)
            else:
                size = {'8': 1, '15': 2, '22': 3}.get(entry.get('size', '8'))
                active[key] = None if size is None or kind not in ('up', 'down') else size * (1 if kind == 'up' else -1)
    return affected


def review_pitch(element, octave_shift, transposed):
    if (coords := pitch_coordinates(element)) is None:
        return {}
    step, octave, alter = coords
    written = None if octave_shift is None else {'step': step, 'octave': octave + octave_shift, 'alter': exact_time(alter)}
    sounding = None if transposed else exact_time((octave + 1) * 12 + SEMITONES[step] + alter)
    return {'written_pitch': written, 'sounding_midi': sounding}
