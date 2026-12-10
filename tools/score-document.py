"""MusicXML note index for review; the source tree remains the authority."""
from collections import Counter, defaultdict
from copy import deepcopy
from fractions import Fraction
F = Fraction
import re
from xml.etree import ElementTree as ET

LETTERS = 'CDEFGAB'
SEMITONES = dict(zip(LETTERS, (0, 2, 4, 5, 7, 9, 11)))
DECIMAL = re.compile(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)')


def decimal(text):
    if text is None or not DECIMAL.fullmatch(text.strip()):
        raise ValueError('Valor decimal MusicXML no válido.')
    return Fraction(text)


def read_divisions(attributes, previous):
    value = attributes.findtext('divisions')
    if value is None:
        return previous
    result = decimal(value)
    if result <= 0:
        raise ValueError('Divisiones MusicXML no válidas.')
    return result


def timeline(measure, divisions=1, *, strict=False):
    """Return events in source order with exact quarter-note coordinates."""
    cursor = last = Fraction(0)
    events = []
    for el in measure:
        if el.tag == 'attributes':
            try:
                divisions = read_divisions(el, divisions)
            except ValueError:
                if strict:
                    raise
        elif el.tag in ('note', 'backup', 'forward'):
            try:
                duration = decimal(el.findtext('duration', '0')) / divisions
            except ValueError:
                if strict:
                    raise
                duration = Fraction(0)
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
            try:
                offset = decimal(el.findtext('offset', '0')) / divisions
            except ValueError:
                if strict:
                    raise
            else:
                events.append((el, cursor + offset, Fraction(0)))
    return events, divisions


def review_notes(measure, divisions=1):
    events, divisions = timeline(measure, divisions)
    return [(node, attack, duration) for node, attack, duration in events if node.tag == 'note'], divisions


PLAIN_CHORD_MEMBER = {'chord', 'pitch', 'duration', 'voice', 'type', 'dot', 'accidental', 'staff'}


def join_coincident_chords(measures, suppressed=()):
    """Write an unequivocal same-voice simultaneity as one MusicXML chord.

    Recognizers may export ``note · backup · note`` inside one voice for a chord.
    Only that backup is removed and ``<chord/>`` is added, so note order and source
    identities stay unchanged. Returns {bar: [ordinals that now join a chord]}.
    """
    joined, divisions = {}, 1
    for bar, measure in enumerate(measures):
        entering = divisions
        while True:
            events, divisions = timeline(measure, entering)
            timing = {node: (attack, duration) for node, attack, duration in events if node.tag == 'note'}
            children = list(measure)
            ordinals = {node: i for i, node in enumerate(measure.findall('note'))}
            change = None
            for k, element in enumerate(children):
                if element.tag != 'backup' or not 0 < k < len(children) - 1:
                    continue
                follower = children[k + 1]
                if follower.tag != 'note' or follower.find('chord') is not None:
                    continue
                first = k - 1
                while first >= 0 and children[first].tag == 'note' and children[first].find('chord') is not None:
                    first -= 1
                if first < 0 or children[first].tag != 'note':
                    continue
                end = k + 2
                while end < len(children) and children[end].tag == 'note' and children[end].find('chord') is not None:
                    end += 1
                group = children[first:k] + children[k + 1:end]
                if plain_simultaneity(group, timing, suppressed):
                    change = element, follower
                    break
            if change is None:
                break
            backup, follower = change
            measure.remove(backup)
            follower.insert(0, ET.Element('chord'))
            joined.setdefault(bar, []).append(ordinals[follower])
    return joined


def plain_simultaneity(group, timing, suppressed):
    def shape(note):
        return (timing.get(note), note.findtext('type'), len(note.findall('dot')),
                note.findtext('voice'), note.findtext('staff', '1'))

    reference, pitches = group[0], set()
    for note in group:
        if (note.tag != 'note' or note in suppressed or note not in timing or note.find('rest') is not None or
                note.get('print-object') == 'no' or any(child.tag not in PLAIN_CHORD_MEMBER for child in note) or
                any(dot.attrib for dot in note.findall('dot')) or shape(note) != shape(reference)):
            return False
        if (pitch := pitch_coordinates(note)) is None:
            return False
        step, octave, alter = pitch
        pitches.add(12 * octave + SEMITONES[step] + alter)
    return timing[reference][1] > 0 and len(pitches) == len(group)


def exact_time(value):
    return [value.numerator, value.denominator]


ATTRIBUTE_ORDER = ('footnote', 'level', 'divisions', 'key', 'time', 'staves', 'part-symbol', 'instruments', 'clef')


def apply_header_overrides(measures, header):
    """Write confirmed opening meter, key and tempo into the document. Returns unapplied names."""
    if not header or not measures:
        return set()
    first, skipped = measures[0], set()
    attributes = first.find('attributes')

    def place(tag, build):
        nonlocal attributes
        if attributes is None:
            attributes = ET.Element('attributes')
            first.insert(next((i for i, el in enumerate(first) if el.tag not in ('print', 'barline')), len(first)),
                         attributes)
        found = attributes.findall(tag)
        if len(found) > 1 or any(el.get('number') for el in found):
            return False
        if found:
            element = found[0]
            for child in list(element):
                element.remove(child)
        else:
            element = ET.Element(tag)
            later = ATTRIBUTE_ORDER[ATTRIBUTE_ORDER.index(tag) + 1:]
            position = next((i for i, child in enumerate(attributes) if child.tag in later), len(attributes))
            attributes.insert(position, element)
        build(element)
        return True

    def text(parent, tag, value):
        ET.SubElement(parent, tag).text = str(value)

    if (meter := header.get('meter')) is not None:
        if not place('time', lambda el: (text(el, 'beats', meter[0]), text(el, 'beat-type', meter[1]))):
            skipped.add('meter')
    if (key := header.get('key')) is not None:
        if not place('key', lambda el: (text(el, 'fifths', key[0]), text(el, 'mode', key[1]))):
            skipped.add('key')
    if (tempo := header.get('tempo')) is not None:
        opening = []
        for el in first:
            if el.tag in ('note', 'backup', 'forward'):
                break
            if el.tag == 'direction' and el.find('offset') is None:
                opening.append(el)
        for direction in opening:
            sound = direction.find('sound')
            if sound is not None and 'tempo' in sound.attrib:
                del sound.attrib['tempo']
                if not sound.attrib and not len(sound):
                    direction.remove(sound)
            for kind in direction.findall('direction-type'):
                if kind.find('metronome') is not None:
                    direction.remove(kind)
            if direction.find('direction-type') is None and direction.find('sound') is None:
                first.remove(direction)
        mark = ET.Element('direction', placement='above')
        metronome = ET.SubElement(ET.SubElement(mark, 'direction-type'), 'metronome')
        text(metronome, 'beat-unit', 'quarter')
        text(metronome, 'per-minute', tempo)
        ET.SubElement(mark, 'sound', tempo=str(tempo))
        first.insert(next((i for i, child in enumerate(first) if child.tag in ('note', 'backup', 'forward')),
                          len(first)), mark)
    return skipped


def measure_id(measure):
    return f'm{measure + 1}'


def event_id(measure, note):
    return f'{measure_id(measure)}:n{note + 1}'


def validate_measure_edits(measures, records, current_source):
    for address, record in records.items():
        if (target := record.get('target')) is None:
            continue
        try:
            index = int(address)
            if str(index) != address or not 0 <= index < len(measures) or not current_source.get('sha256'):
                raise ValueError
            if target != {**current_source, 'id': measure_id(index)}:
                raise ValueError
        except (TypeError, ValueError):
            raise ValueError('La corrección de compás pertenece a otro MusicXML, parte o compás. No se aplicó.') from None


SOURCE_REPAIR_KINDS = {'adopt-secondary-staff', 'patch-secondary-pitches', 'transfer-tied-note',
                       'remove-overlapping-rest', 'unlink-interrupted-tie', 'source-measure-edits'}


def replay_source_edits(measures, repairs, edits, bound_source, identity):
    edited_notes = apply_pitch_edits(measures, edits, bound_source, identity)
    source_repairs = {address: record for address, record in repairs.items()
                      if record.get('operation', {}).get('kind') in SOURCE_REPAIR_KINDS}
    validate_measure_edits(measures, source_repairs, identity)
    suppressed, changed = apply_source_measure_edits(measures, source_repairs)
    return edited_notes, suppressed, changed


def materialize_document(root, identity, *, repairs=None, edits=None, bound_source=None, projection_edits=()):
    """Build the renderer input and an explicit link from its notes to source identities."""
    if not identity.get('sha256'):
        raise ValueError('No se puede identificar la exportación MusicXML.')
    root = deepcopy(root)
    parts = [part for part in root.findall('part') if part.get('id') == identity['part']]
    if len(parts) != 1 or not (measures := parts[0].findall('measure')):
        raise ValueError('No se puede identificar la parte MusicXML del documento.')
    repairs = repairs or {}
    _, suppressed, changed = replay_source_edits(measures, repairs, edits or {}, bound_source, identity)
    identities = {note: event_id(mi, ni) for mi, measure in enumerate(measures)
                  for ni, note in enumerate(measure.findall('note'))}
    applied = 0
    for group in sorted(projection_edits, key=lambda item: 'exchange' in item):
        group_target = group['target']
        match = re.fullmatch(r'm([1-9][0-9]*)', group_target.get('id', ''))
        if not match or {k: group_target.get(k) for k in identity} != identity:
            continue
        mi = int(match[1]) - 1
        if mi >= len(measures):
            continue
        nodes = {identities[node]: node for node in measures[mi].findall('note')}
        if 'exchange' in group:
            if replay_voice_exchange(measures, mi, nodes, group['exchange'], suppressed):
                applied += 2
            continue
        changes, timing = {}, {}
        for edit in group['changes']:
            node, before = nodes.get(edit['id']), edit['before']
            if (node is None or node in suppressed or
                    pitch_coordinates(node) != (before['step'], before['octave'], before['alter']) or
                    node.find('tie') is not None or node.find('notations/tied') is not None):
                break
            changes[edit['id']] = edit['after']
            if 'timing' in edit:
                timing[edit['id']] = edit['timing']
        if changes and len(changes) == len(group['changes']):
            if timing and not replay_local_timing(measures, mi, nodes, timing):
                continue
            apply_pitch_edits(measures, {edit['id']: edit['after'] for edit in group['changes']
                                        if edit['before'] != edit['after']}, identity, identity)
            applied += 1
    join_coincident_chords(measures, suppressed)
    xml_id = '{http://www.w3.org/XML/1998/namespace}id'
    taken = {value for node in root.iter() for attr in ('id', xml_id) if (value := node.get(attr))}
    note_id_counts = Counter(node.get('id') or node.get(xml_id) for node in root.iter('note'))
    note_ids = {}
    for measure in measures:
        for note in measure.findall('note'):
            identity_key = identities[note]
            if note in suppressed:
                if note.find('chord') is not None:
                    measure.remove(note)
                    continue
                # Removing the note must not also remove the original cursor advance.
                forward = ET.Element('forward')
                for tag in ('duration', 'voice', 'staff'):
                    if (child := note.find(tag)) is not None:
                        forward.append(deepcopy(child))
                position = list(measure).index(note)
                measure.remove(note)
                measure.insert(position, forward)
                continue
            identifier = note.get('id') or note.get(xml_id)
            if identifier and note_id_counts[identifier] > 1:
                raise ValueError('Los identificadores MusicXML de las notas no son únicos.')
            if not identifier:
                identifier = f'oido-{identity_key.replace(":", "-")}'
                while identifier in taken:
                    identifier += '-'
                taken.add(identifier)
                note.set('id', identifier)
            note_ids[identity_key] = identifier
    return root, note_ids, sorted(int(address) for address in repairs if int(address) not in changed), applied


def entering_divisions(measures, index):
    divisions = 1
    for measure in measures[:index]:
        for attrs in measure.findall('attributes'):
            divisions = read_divisions(attrs, divisions)
    return divisions


def replay_voice_exchange(measures, index, nodes, exchange, suppressed):
    """Exchange two written slots at the same time without moving any other musical event."""
    measure = measures[index]
    note, rest = nodes.get(exchange['note']), nodes.get(exchange['rest'])
    before = exchange['pitch']
    if (note is None or rest is None or note in suppressed or rest in suppressed or note is rest or
            pitch_coordinates(note) != (before['step'], before['octave'], before['alter']) or
            rest.find('rest') is None or rest.find('rest').attrib or len(rest.find('rest')) or
            any(node.get('print-object') == 'no' for node in (note, rest))):
        return False
    if (note.findtext('voice') != exchange['from'] or rest.findtext('voice') != exchange['to'] or
            exchange['from'] == exchange['to'] or
            any(node.findtext('staff', '1') != str(exchange['staff']) for node in (note, rest))):
        return False
    plain_rest = {'rest', 'duration', 'voice', 'type', 'dot', 'staff'}
    plain_note = {'pitch', 'duration', 'voice', 'type', 'dot', 'accidental', 'staff'}
    if (any(child.tag not in plain_rest for child in rest) or any(child.tag not in plain_note for child in note) or
            any(dot.attrib for node in (note, rest) for dot in node.findall('dot'))):
        return False
    children = list(measure)
    slots = [children.index(node) for node in (note, rest)]
    for slot in slots:
        follower = next((child for child in children[slot + 1:] if child.tag in ('note', 'backup', 'forward')), None)
        if follower is not None and follower.find('chord') is not None:
            return False
    events, _ = timeline(measure, entering_divisions(measures, index), strict=True)
    expected = Fraction(str(exchange['at'])) / 48, Fraction(str(exchange['ticks'])) / 48
    if ([(at, length) for node, at, length in events if node in (note, rest)] != [expected, expected] or
            decimal(note.findtext('duration')) != decimal(rest.findtext('duration'))):
        return False
    children[slots[0]], children[slots[1]] = rest, note
    note.find('voice').text, rest.find('voice').text = exchange['to'], exchange['from']
    measure[:] = children
    return True


def replay_local_timing(measures, index, nodes, timing):
    """Accept a rhythm repair only when all other attacks and the cursor stay in place."""
    measure = measures[index]
    if any(child.tag in ('harmony', 'figured-bass', 'sound', 'listening') for child in measure):
        return False
    divisions = initial_divisions = entering_divisions(measures, index)
    music_started = False
    for child in measure:
        music_started |= child.tag in ('note', 'forward', 'backup')
        if child.tag == 'attributes':
            if music_started:
                return False
            divisions = read_divisions(child, divisions)
    candidate = deepcopy(measure)
    copy_of = dict(zip(measure, candidate))
    before, _ = timeline(measure, initial_divisions, strict=True)
    original_times = {node: (at, length) for node, at, length in before}
    target_times, new_shapes = {}, {}
    total_delta = Fraction(0)
    types = {'w': 'whole', 'h': 'half', 'q': 'quarter', 'e': 'eighth', 's': '16th', 't': '32nd',
             'u': '64th', 'v': '128th', 'a': '256th', 'b': '512th', 'c': '1024th',
             'd': 'breve', 'l': 'long', 'm': 'maxima'}
    for key, change in timing.items():
        node = nodes[key]
        previous, updated = change['before'], change['after']
        shape = types.get(updated['value'])
        duration = Fraction(str(updated['ticks'])) / 48
        units = duration * divisions
        if (not shape or units.denominator != 1 or units <= 0 or node.find('duration') is None or
                node.find('type') is None or any(node.find(tag) is not None for tag in
                    ('chord', 'cue', 'grace', 'beam', 'notations', 'time-modification')) or
                any(dot.attrib for dot in node.findall('dot')) or
                (shape == 'whole' and node.find('stem') is not None)):
            return False
        # A leading note of a chord must not be edited independently either.
        siblings = list(measure)
        following = next((el for el in siblings[siblings.index(node) + 1:] if el.tag in ('note', 'backup', 'forward')), None)
        if following is not None and following.find('chord') is not None:
            return False
        old_at, original = original_times[node]
        if (old_at, original) != (Fraction(str(previous['at'])) / 48, Fraction(str(previous['ticks'])) / 48):
            return False
        total_delta += duration - original
        target_times[node] = (Fraction(str(updated['at'])) / 48, duration)
        new_shapes[node] = (str(units), shape, updated['dotted'])
        copy_of[node].find('duration').text = str(units)
    if total_delta:
        return False
    after, _ = timeline(candidate, initial_divisions, strict=True)
    if [(copy_of[node], *target_times.get(node, (at, length))) for node, at, length in before] != after:
        return False
    for node, (duration, shape, dotted) in new_shapes.items():
        node.find('duration').text = duration
        figure = node.find('type')
        figure.text = shape
        for dot in node.findall('dot'):
            node.remove(dot)
        if dotted:
            node.insert(list(node).index(figure) + 1, ET.Element('dot'))
    return True


def tied_transfer_candidates(measure, divisions, bar, suppressed=()):
    notes, _ = review_notes(measure, divisions)
    tracks, single = defaultdict(list), set()
    for i, (node, at, duration) in enumerate(notes):
        if node in suppressed:
            continue
        voice = node.findtext('voice', '1')
        track = (node.findtext('staff', '1'), voice)
        tracks[track].append((i, at, at + duration))
        if (duration > 0 and at >= 0 and pitch_coordinates(node) is not None and
                all(node.find(tag) is None for tag in ('chord', 'grace', 'cue', 'tie', 'time-modification')) and
                all(item.tag == 'slur' for item in node.findall('notations/*')) and
                (i + 1 == len(notes) or notes[i + 1][0].find('chord') is None)):
            single.add(i)

    candidates = {}
    for (staff, voice), source in tracks.items():
        for i, start, end in source:
            if i not in single or not any(j != i and at < end and stop > start for j, at, stop in source):
                continue
            options = []
            for (dest_staff, dest_voice), target in tracks.items():
                if dest_staff != staff or dest_voice == voice:
                    continue
                previous = [j for j, _, stop in target if j < i and stop == start and j in single and
                            pitch_coordinates(notes[j][0]) == pitch_coordinates(notes[i][0])]
                if len(previous) != 1:
                    continue
                first = notes[previous[0]][0].findall('notations/slur')
                last = notes[i][0].findall('notations/slur')
                if first or last:
                    if (len(first) != 1 or len(last) != 1 or first[0].get('type') != 'start' or
                            last[0].get('type') != 'stop' or first[0].get('number', '1') != last[0].get('number', '1')):
                        continue
                after = [(j, at, stop) for j, at, stop in target if stop > start or j > previous[0]]
                rests = [j for j, at, stop in after if at == start and stop == end and
                         notes[j][0].get('print-object') == 'no' and notes[j][0].find('rest') is not None and
                         notes[j][0].find('notations') is None and notes[j][0].find('chord') is None]
                if after and (len(after) != 1 or len(rests) != 1):
                    continue
                options.append({'note': event_id(bar, i), 'previous': event_id(bar, previous[0]),
                                'voice': dest_voice, 'rest': event_id(bar, rests[0]) if rests else None})
            if len(options) == 1:
                candidates[str(i)] = options[0]
    return candidates


def overlapping_rest_candidates(measure, divisions, bar, suppressed=()):
    notes, _ = review_notes(measure, divisions)
    rests = defaultdict(list)
    for i, (node, at, duration) in enumerate(notes):
        rest = node.find('rest')
        if (node not in suppressed and at >= 0 and duration > 0 and rest is not None and not rest.attrib and
                node.get('print-object') != 'no' and node.find('notations') is None and
                node.find('time-modification') is None and node.find('chord') is None):
            rests[node.findtext('staff', '1'), node.findtext('voice', '1'), at].append((i, duration))
    candidates = {}
    for same_onset in rests.values():
        if len(same_onset) != 2:
            continue
        (short, a), (long, b) = sorted(same_onset, key=lambda item: item[1])
        if a < b:
            candidates[str(short)] = {'note': event_id(bar, short), 'covering': event_id(bar, long)}
    return candidates


def interrupted_tie_candidates(measures, divisions, bar, suppressed=()):
    if bar + 1 >= len(measures):
        return {}
    entries, next_divisions = review_notes(measures[bar], divisions)
    following, _ = review_notes(measures[bar + 1], next_divisions)

    def track(note):
        return note.findtext('staff', '1'), note.findtext('voice', '1')

    def endpoint(note, kind):
        sound = note.findall('tie')
        written = note.findall('notations/tied')
        return (len(sound) == 1 and len(written) <= 1 and
                all(mark.get('type') == kind and mark.get('time-only') is None for mark in sound + written) and
                note.find('grace') is None and note.find('cue') is None)

    candidates = {}
    for i, (note, at, duration) in enumerate(entries):
        if note in suppressed or at < 0 or duration <= 0 or not endpoint(note, 'start'):
            continue
        pitch = pitch_coordinates(note)
        if pitch is None:
            continue
        end_at = at + duration
        tail = [(n, start) for n, start, length in entries if n not in suppressed and
                track(n) == track(note) and start >= end_at and length > 0 and n.find('grace') is None]
        if len(tail) != 1 or tail[0][1] != end_at or tail[0][0].find('rest') is None:
            continue
        stops = [j for j, (n, start, length) in enumerate(following) if n not in suppressed and start == 0 and
                 length > 0 and track(n) == track(note) and pitch_coordinates(n) == pitch and endpoint(n, 'stop')]
        if len(stops) == 1:
            candidates[str(i)] = {'note': event_id(bar, i), 'destination': event_id(bar + 1, stops[0])}
    counts = Counter(item['destination'] for item in candidates.values())
    return {key: item for key, item in candidates.items() if counts[item['destination']] == 1}


TYPES = {F(32): 'maxima', F(16): 'long', F(8): 'breve', F(4): 'whole', F(2): 'half',
         F(1): 'quarter', F(1, 2): 'eighth', F(1, 4): '16th', F(1, 8): '32nd',
         F(1, 16): '64th', F(1, 32): '128th', F(1, 64): '256th', F(1, 128): '512th', F(1, 256): '1024th'}


def adopt_secondary_staff(measure, divisions, step, suppressed):
    """Replace every figure of one staff with the second reading's single voice, keeping the first reading intact."""
    try:
        staff, events = step['staff'], step['events']
        if (step.get('version') != 1 or staff not in (1, 2) or not isinstance(events, list) or not events or
                set(step) - {'kind', 'version', 'staff', 'events', 'source'}):
            raise ValueError
        for attrs in measure.findall('attributes'):
            divisions = read_divisions(attrs, divisions)
        cursor, parsed = F(0), []
        for event in events:
            at, dur = F(event['at']), F(event['dur'])
            if at != cursor or dur <= 0 or (dur * divisions).denominator != 1 or set(event) - {'at', 'dur', 'notes'}:
                raise ValueError
            notes = event['notes']
            if not isinstance(notes, list) or any(
                    not (isinstance(n, list) and len(n) == 3 and n[0] in LETTERS and len(n[0]) == 1 and
                         isinstance(n[1], int) and -2 <= n[1] <= 2 and isinstance(n[2], int) and 0 <= n[2] <= 9)
                    for n in notes):
                raise ValueError
            parsed.append((dur, notes))
            cursor += dur
    except (KeyError, TypeError, ValueError, ArithmeticError):
        raise ValueError('La lectura alternativa no es una voz v?lida para sustituir este pentagrama.') from None
    old = [n for n in measure.findall('note') if n not in suppressed and n.findtext('staff', '1') == str(staff)]
    if not old:
        raise ValueError('El pentagrama no tiene figuras en esta lectura.')
    voice = old[0].findtext('voice', '1')
    length = sum(dur for dur, _ in parsed)
    end = F(0)
    for el in measure:
        if el.tag in ('backup', 'forward') or (el.tag == 'note' and el.find('chord') is None and el.find('grace') is None):
            delta = decimal(el.findtext('duration', '0')) / divisions
            end += -delta if el.tag == 'backup' else delta
    if end > 0:
        backup = ET.SubElement(measure, 'backup')
        ET.SubElement(backup, 'duration').text = str(int(end * divisions))
    suppressed.update(old)
    for dur, notes in parsed:
        for i, (step_name, alter, octave) in enumerate(notes or [None]):
            note = ET.SubElement(measure, 'note')
            if i:
                ET.SubElement(note, 'chord')
            if notes:
                pitch = ET.SubElement(note, 'pitch')
                ET.SubElement(pitch, 'step').text = step_name
                if alter:
                    ET.SubElement(pitch, 'alter').text = str(alter)
                ET.SubElement(pitch, 'octave').text = str(octave)
            else:
                ET.SubElement(note, 'rest')
            ET.SubElement(note, 'duration').text = str(int(dur * divisions))
            ET.SubElement(note, 'voice').text = voice
            plain = dur / F(3, 2) if (dur / F(3, 2)) in TYPES else None
            if dur in TYPES or plain:
                ET.SubElement(note, 'type').text = TYPES[dur if dur in TYPES else plain]
                if plain:
                    ET.SubElement(note, 'dot')
            ET.SubElement(note, 'staff').text = str(staff)
    return length


def patch_secondary_pitches(measure, nodes, step, bar, inherited_fifths=0):
    """Correct only safe, matched natural pitches; leave every other MusicXML node untouched."""
    try:
        patches = step['patches']
        if (step.get('version') != 1 or step.get('staff') not in (1, 2) or
                not isinstance(patches, list) or not 1 <= len(patches) <= 32 or
                set(step) - {'kind', 'version', 'source', 'staff', 'patches'}):
            raise ValueError
        fifths = [int(value.text) for value in measure.findall('attributes/key/fifths') if value.text is not None]
        if (inherited_fifths != 0 or any(value != 0 for value in fifths) or
                any(note.find('accidental') is not None or
                    (note.findtext('pitch/alter') and decimal(note.findtext('pitch/alter')) != 0)
                    for note in measure.findall('note'))):
            raise ValueError
        seen = set()
        for patch in patches:
            if (not isinstance(patch, dict) or set(patch) != {'ordinal', 'from', 'to', 'step', 'alter', 'octave'} or
                    not isinstance(patch['ordinal'], int) or patch['ordinal'] in seen or
                    patch['step'] not in LETTERS or not isinstance(patch['octave'], int) or
                    not 0 <= patch['octave'] <= 9 or patch['alter'] != 0):
                raise ValueError
            seen.add(patch['ordinal'])
            note = nodes[event_id(bar, patch['ordinal'])]
            pitch = note.find('pitch')
            old_step = pitch.findtext('step') if pitch is not None else None
            old_alter = decimal(pitch.findtext('alter', '0')) if pitch is not None else None
            old_octave = pitch.findtext('octave') if pitch is not None else None
            if (note.findtext('staff', '1') != str(step['staff']) or note.find('rest') is not None or
                    note.find('accidental') is not None or note.findall('tie') or note.findall('notations/tied') or
                    old_alter != 0 or
                    f'{old_step}{old_octave}' != patch['from'] or patch['to'] != f"{patch['step']}{patch['octave']}"):
                raise ValueError
            pitch.find('step').text = patch['step']
            pitch.find('octave').text = str(patch['octave'])
    except (KeyError, TypeError, ValueError, ArithmeticError, IndexError):
        raise ValueError('La altura alternativa ya no coincide con una nota natural inequívoca.') from None


def apply_source_measure_edits(measures, repairs):
    """Apply confirmed operations without moving XML nodes or renumbering notes."""
    if not repairs:
        return set(), set()
    divisions, inherited_fifths, suppressed, changed = 1, 0, set(), set()
    for bar, measure in enumerate(measures):
        key_at_start = inherited_fifths
        for key in measure.findall('attributes/key'):
            try:
                inherited_fifths = int(key.findtext('fifths', '0'))
            except (TypeError, ValueError):
                continue
        record = repairs.get(str(bar), {})
        op = record.get('operation', {})
        if record:
            operations = op.get('steps') if op.get('kind') == 'source-measure-edits' else [op]
            if (not record.get('target') or op.get('version') != 1 or not isinstance(operations, list) or
                    not 1 <= len(operations) <= 32):
                raise ValueError('La corrección puntual no coincide con esta lectura.')
            nodes = {event_id(bar, i): node for i, node in enumerate(measure.findall('note'))}
            for step in operations:
                kind = step.get('kind') if isinstance(step, dict) else None
                if kind == 'adopt-secondary-staff':
                    adopt_secondary_staff(measure, divisions, step, suppressed)
                    continue
                if kind == 'patch-secondary-pitches':
                    patch_secondary_pitches(measure, nodes, step, bar, key_at_start)
                    continue
                if kind == 'transfer-tied-note':
                    candidates = tied_transfer_candidates(measure, divisions, bar, suppressed)
                elif kind == 'remove-overlapping-rest':
                    candidates = overlapping_rest_candidates(measure, divisions, bar, suppressed)
                elif kind == 'unlink-interrupted-tie':
                    candidates = interrupted_tie_candidates(measures, divisions, bar, suppressed)
                else:
                    raise ValueError('Operación puntual de compás no válida.')
                selected = [c for c in candidates.values() if step == {'kind': kind, 'version': 1, **c}]
                if len(selected) != 1:
                    raise ValueError('La corrección puntual no coincide con las figuras de esta lectura.')
                candidate = selected[0]
                note = nodes[candidate['note']]
                if kind == 'remove-overlapping-rest':
                    suppressed.add(note)
                    continue
                if kind == 'unlink-interrupted-tie':
                    destination = next(n for i, n in enumerate(measures[bar + 1].findall('note'))
                                       if event_id(bar + 1, i) == candidate['destination'])
                    for anchor in (note, destination):
                        anchor.remove(anchor.find('tie'))
                        for notation in anchor.findall('notations'):
                            for tied in notation.findall('tied'):
                                notation.remove(tied)
                            if not len(notation) and not notation.attrib:
                                anchor.remove(notation)
                    continue
                previous = nodes[candidate['previous']]
                voice = note.find('voice')
                if voice is None:
                    voice = ET.Element('voice')
                    preceding = {'duration', 'tie', 'instrument', 'footnote', 'level'}
                    index = max(i for i, child in enumerate(note) if child.tag in preceding) + 1
                    note.insert(index, voice)
                voice.text = candidate['voice']
                for anchor, tie in ((note, 'stop'), (previous, 'start')):
                    anchor.insert(list(anchor).index(anchor.find('duration')) + 1, ET.Element('tie', type=tie))
                    notations = anchor.find('notations')
                    if notations is None:
                        index = next((i for i, child in enumerate(anchor) if child.tag in ('lyric', 'play', 'listen')),
                                     len(anchor))
                        notations = ET.Element('notations')
                        anchor.insert(index, notations)
                    ET.SubElement(notations, 'tied', type=tie)
                if candidate['rest']:
                    suppressed.add(nodes[candidate['rest']])
            changed.add(bar)
            if len(changed) == len(repairs):
                break
        for attrs in measure.findall('attributes'):
            divisions = read_divisions(attrs, divisions)
    return suppressed, changed


def tie_links(measures, delayed=None):
    """Link explicit, adjacent tie endpoints without using staff as voice identity."""
    if not any(m.find('note/tie') is not None or m.find('note/notations/tied') is not None for m in measures):
        return {}
    starts, stops = defaultdict(list), defaultdict(list)
    entries, later_stops = defaultdict(set), defaultdict(list)
    divisions, bar_length = 1, None
    for bar, measure in enumerate(measures):
        notes, divisions = review_notes(measure, divisions)
        times = measure.findall('attributes/time')
        if times:
            time = times[0]
            beats, unit = time.findall('beats'), time.findall('beat-type')
            simple = len(times) == len(beats) == len(unit) == 1 and time.get('number') is None
            signature = [beats[0].text or '', unit[0].text or ''] if simple else []
            bar_length = (Fraction(4 * int(signature[0]), int(signature[1]))
                          if signature and all(s.isdecimal() and int(s) > 0 for s in signature) else None)
        boundary = bar_length
        if measure.get('implicit') == 'yes':
            boundary = (max((attack + duration for _, attack, duration in notes), default=None)
                        if measure.find('forward') is None else None)
        for ordinal, (element, attack, duration) in enumerate(notes):
            marks = element.findall('tie') + element.findall('notations/tied')
            if (not marks and (delayed is None or attack != 0)) or duration <= 0 or attack < 0:
                continue
            if element.find('grace') is not None:
                continue
            voice, pitch = element.findtext('voice'), pitch_coordinates(element)
            if not voice or pitch is None:
                continue
            staff = element.findtext('staff', '1')
            if delayed is not None and attack == 0 and element.find('cue') is None:
                entries[bar, voice, staff].add(pitch)
            if not marks or any(mark.get('time-only') for mark in marks):
                continue
            types = {mark.get('type') for mark in marks}
            endpoint = ((bar, ordinal), staff)
            if types & {'stop', 'continue'}:
                stops[bar, attack, voice, pitch].append(endpoint)
                if delayed is not None and attack > 0 and types == {'stop'} and element.find('cue') is None:
                    later_stops[bar, voice, staff, pitch].append(endpoint[0])
            if types & {'start', 'continue'}:
                end = attack + duration
                target = (bar + 1, Fraction(0)) if boundary == end else (bar, end)
                starts[(*target, voice, pitch)].append(endpoint)

    links = defaultdict(dict)
    for key, sources in starts.items():
        targets = stops.get(key, ())
        if len(sources) == len(targets) == 1:
            (source, source_staff), (target, target_staff) = sources[0], targets[0]
            cross_staff = source_staff != target_staff
            links[source]['tie_next'] = {'id': event_id(*target), 'cross_staff': cross_staff}
            links[target]['tie_previous'] = {'id': event_id(*source), 'cross_staff': cross_staff}
    if delayed is not None:
        for key, sources in starts.items():
            bar, attack, voice, pitch = key
            if attack != 0 or len(sources) != 1 or stops.get(key):
                continue
            (source, staff), = sources
            opening = entries[bar, voice, staff]
            if source[0] != bar - 1 or not opening or pitch in opening:
                continue
            candidates = later_stops.get((bar, voice, staff, pitch), ())
            if len(candidates) == 1 and 'tie_previous' not in links.get(candidates[0], {}):
                delayed[source] = event_id(*candidates[0])
    return links


def apply_pitch_edits(measures, edits, bound_source, current_source):
    """Apply reversible pitch overrides to the in-memory export, never to the artifact."""
    if edits and bound_source and bound_source != current_source:
        raise ValueError('Las correcciones de altura pertenecen a otro MusicXML o parte. No se aplicaron.')
    plan = {}
    for address, change in edits.items():
        try:
            if match := re.fullmatch(r'm([1-9][0-9]*):n([1-9][0-9]*)', address):
                if not bound_source or not bound_source.get('sha256'):
                    raise ValueError
                bar, ordinal = (int(item) - 1 for item in match.groups())
            else:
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
        if (bar, ordinal) in plan:
            raise ValueError('Dos correcciones guardadas apuntan a la misma nota. No se aplicaron.')
        plan[bar, ordinal] = note, pitch, step, octave, change
    for note, pitch, step, octave, change in plan.values():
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
    return set(plan)


def legacy_measure_voices(voices, expected_voices):
    if set(voices) == set(expected_voices):
        return voices
    aliases = {}
    for address in expected_voices:
        staff, voice = address.split(':', 1)
        legacy = f'{staff}:{int(voice)}' if re.fullmatch(r'[+-]?[0-9]{1,12}', voice.strip()) else address
        if legacy in aliases:
            break
        aliases[legacy] = address
    else:
        if set(aliases) == set(voices):
            return {address: voices[legacy] for legacy, address in aliases.items()}
    raise ValueError('Las voces de la corrección no coinciden con el MusicXML.')


def measure_replacement(repair, expected_voices, beats, *, partial_voices=False):
    """Read a measure edit in document coordinates, without assigning hands or practice lanes."""
    operation = repair.get('operation')
    try:
        kind = 'replace-overlapping-voices' if partial_voices else 'replace-measure'
        if (operation['kind'], operation['version'], operation['ticksPerQuarter']) != (kind, 1, 48) or not repair.get('target'):
            raise ValueError
        sequences = {}
        def spelling(pitch):
            step, alter, octave = pitch['step'], pitch['alter'], pitch['octave']
            if type(octave) is not int or not 21 <= 12 * (octave + 1) + SEMITONES[step] + alter <= 108:
                raise ValueError
            return step + {-1: 'b', 0: '', 1: '#', 2: 'x'}[alter] + str(octave)

        for sequence in operation['sequences']:
            voice = f"{sequence['staff']}:{sequence['voice']}"
            if voice not in expected_voices or voice in sequences:
                raise ValueError
            at, figures, clefs = 0, [], {}
            for event in sequence['events']:
                if type(event['at']) not in (int, float) or F(str(event['at'])) != at:
                    raise ValueError
                position = F(at) / 48
                if 'clef' in event:
                    if partial_voices or event['clef'] not in ('bass', 'treble'):
                        raise ValueError
                    clefs[position] = '{' + event['clef'] + '}'
                    continue
                duration = dict(m=F(1536), l=F(768), d=F(384), w=F(192), h=F(96), q=F(48),
                                e=F(24), s=F(12), t=F(6), u=F(3), v=F(3, 2), a=F(3, 4),
                                b=F(3, 8), c=F(3, 16))[event['value']]
                if 'duplet' in event and type(event['duplet']) is not bool:
                    raise ValueError
                if event.get('duplet'):
                    if event['triplet'] or event['dotted']:
                        raise ValueError
                    duration = duration * 3 / 2
                elif event['triplet']:
                    duration = duration * 2 / 3
                if event['dotted']:
                    duration = duration * 3 / 2
                if type(event['ticks']) not in (int, float) or F(str(event['ticks'])) != duration:
                    raise ValueError
                notes = event['notes']
                figures.append({'start': position, 'duration': duration / 48,
                                'token': event['value'] + ('2' if event.get('duplet') else '3' if event['triplet'] else '') +
                                ('.' if event['dotted'] else ''),
                                'notes': [spelling(n) for n in notes], 'rest': not notes,
                                'fermata': event.get('fermata', False),
                                'arpeggio': {None: '', 'plain': '!', 'up': '!up', 'down': '!down'}[event.get('arpeggio')],
                                'ornament': ('@' + event['ornament']['kind'] + spelling(event['ornament']['pitch'])
                                             if 'ornament' in event else ''),
                                'fingers': {spelling(n): str(n['finger']) for n in notes if 'finger' in n},
                                **({'articulations': [event['articulation']], 'whole_figure_articulation': True}
                                   if 'articulation' in event else {})})
                at += duration
            if at / 48 != beats:
                raise ValueError
            sequences[voice] = figures, clefs
        if set(sequences) != set(expected_voices):
            raise ValueError
        return sequences
    except (KeyError, TypeError, ValueError, OverflowError):
        raise ValueError('La operación musical del compás no es válida para esta lectura.') from None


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
