"""Local MIDI parsing and conservative score-to-MIDI comparison."""
from array import array
from collections import Counter, defaultdict
from fractions import Fraction
import hashlib
import struct


VERSION = 1
MAX_MIDI_BYTES = 16 * 1024 * 1024
MAX_ALIGNMENT_CELLS = 1_000_000
STEPS = 'CDEFGAB'
PITCH_CLASS = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
NATURAL_BY_CLASS = {value: step for step, value in PITCH_CLASS.items()}


def _vlq(data, offset, limit):
    value = 0
    for _ in range(4):
        if offset >= limit:
            raise ValueError('MIDI truncated while reading variable-length data.')
        byte = data[offset]
        offset += 1
        value = (value << 7) | (byte & 0x7f)
        if not byte & 0x80:
            return value, offset
    raise ValueError('MIDI variable-length value exceeds four bytes.')


def parse_midi(data):
    if len(data) > MAX_MIDI_BYTES:
        raise ValueError('MIDI exceeds the 16 MB import limit.')
    if len(data) < 14 or data[:4] != b'MThd':
        raise ValueError('File is not a Standard MIDI File.')
    header_length = struct.unpack_from('>I', data, 4)[0]
    if header_length < 6 or 8 + header_length > len(data):
        raise ValueError('MIDI header is incomplete.')
    file_format, track_count, division = struct.unpack_from('>HHH', data, 8)
    if file_format not in (0, 1) or not 1 <= track_count <= 256:
        raise ValueError('Only Standard MIDI formats 0 and 1 are supported.')
    if division == 0 or division & 0x8000:
        raise ValueError('MIDI must use ticks per quarter note, not SMPTE timing.')

    offset = 8 + header_length
    notes, tempi, track_names = [], [], []
    for track_index in range(track_count):
        if offset + 8 > len(data) or data[offset:offset + 4] != b'MTrk':
            raise ValueError(f'MIDI track {track_index + 1} is missing.')
        size = struct.unpack_from('>I', data, offset + 4)[0]
        start, end = offset + 8, offset + 8 + size
        if end > len(data):
            raise ValueError(f'MIDI track {track_index + 1} is truncated.')
        offset = end
        tick = 0
        running = None
        cursor = start
        while cursor < end:
            delta, cursor = _vlq(data, cursor, end)
            tick += delta
            if cursor >= end:
                raise ValueError(f'MIDI track {track_index + 1} ends inside an event.')
            first = data[cursor]
            if first & 0x80:
                status = first
                cursor += 1
                if status < 0xf0:
                    running = status
                else:
                    running = None
                first_data = None
            else:
                if running is None:
                    raise ValueError(f'MIDI track {track_index + 1} has invalid running status.')
                status = running
                first_data = first
                cursor += 1

            if status == 0xff:
                if cursor >= end:
                    raise ValueError('MIDI metadata event is incomplete.')
                meta_type = data[cursor]
                cursor += 1
                length, cursor = _vlq(data, cursor, end)
                if cursor + length > end:
                    raise ValueError('MIDI metadata event is truncated.')
                payload = data[cursor:cursor + length]
                cursor += length
                if meta_type == 0x51 and length == 3:
                    microseconds = int.from_bytes(payload, 'big')
                    if microseconds:
                        tempi.append((tick, microseconds))
                elif meta_type == 0x03:
                    track_names.append(payload.decode('utf-8', errors='replace')[:120])
                continue
            if status in (0xf0, 0xf7):
                length, cursor = _vlq(data, cursor, end)
                if cursor + length > end:
                    raise ValueError('MIDI system-exclusive event is truncated.')
                cursor += length
                continue
            if status >= 0xf0:
                raise ValueError(f'MIDI track {track_index + 1} uses an unsupported system event.')

            command, channel = status & 0xf0, status & 0x0f
            count = 1 if command in (0xc0, 0xd0) else 2
            values = []
            if first_data is not None:
                values.append(first_data)
            while len(values) < count:
                if cursor >= end or data[cursor] & 0x80:
                    raise ValueError(f'MIDI track {track_index + 1} has an incomplete channel event.')
                values.append(data[cursor])
                cursor += 1
            if command == 0x90 and values[1] > 0 and channel != 9:
                notes.append({'tick': tick, 'pitch': values[0], 'channel': channel, 'track': track_index})

    if offset != len(data):
        raise ValueError('MIDI contains data outside its declared tracks.')
    if not notes:
        raise ValueError('MIDI contains no pitched note attacks.')
    notes.sort(key=lambda event: (event['tick'], event['track'], event['channel'], event['pitch']))
    return {'format': file_format, 'ppq': division, 'notes': notes, 'tempi': sorted(tempi),
            'tracks': track_count, 'track_names': track_names, 'sha256': hashlib.sha256(data).hexdigest()}


def inspect_midi(file):
    parsed = parse_midi(file.read_bytes())
    return {'tracks': parsed['tracks'], 'note_attacks': len(parsed['notes']), 'ppq': parsed['ppq'],
            'format': parsed['format'], 'sha256': parsed['sha256']}


def _midi_pitch(pitch):
    step = pitch.findtext('step', '')
    octave = pitch.findtext('octave', '')
    alter = pitch.findtext('alter', '0')
    if step not in PITCH_CLASS:
        return None
    try:
        accidental = Fraction(alter)
        octave = int(octave)
    except (ValueError, TypeError, ZeroDivisionError):
        return None
    value = (octave + 1) * 12 + PITCH_CLASS[step] + accidental
    return int(value) if value.denominator == 1 and 0 <= value <= 127 else None


def _score_groups(root, part_id):
    parts = [part for part in root.findall('part') if part.get('id') == part_id]
    if len(parts) != 1:
        return None
    part = parts[0]
    divisions, meter, absolute, key_fifths = Fraction(1), Fraction(4), Fraction(0), 0
    groups = []
    for bar, measure in enumerate(part.findall('measure')):
        cursor = last = end = Fraction(0)
        ordinal = -1
        notes = []
        for element in measure:
            if element.tag == 'attributes':
                try:
                    divisions = Fraction(element.findtext('divisions', '1'))
                    time = element.find('time')
                    if time is not None:
                        meter = sum((Fraction(n.text) * 4 / Fraction(d.text)
                                     for n, d in zip(time.findall('beats'), time.findall('beat-type'))), Fraction(0))
                    key = element.find('key')
                    if key is not None:
                        key_fifths = int(key.findtext('fifths', '0'))
                except (ValueError, TypeError, ZeroDivisionError):
                    pass
            elif element.tag in ('backup', 'forward'):
                try:
                    duration = Fraction(element.findtext('duration', '0')) / divisions
                except (ValueError, TypeError, ZeroDivisionError):
                    continue
                cursor += duration if element.tag == 'forward' else -duration
                end = max(end, cursor)
            elif element.tag == 'note':
                ordinal += 1
                try:
                    duration = Fraction(element.findtext('duration', '0')) / divisions
                except (ValueError, TypeError, ZeroDivisionError):
                    duration = Fraction(0)
                if element.find('chord') is None:
                    last = cursor
                    if element.find('grace') is None:
                        cursor += duration
                end = max(end, last + duration)
                tie_types = ({tie.get('type') for tie in element.findall('tie')} |
                             {tie.get('type') for tie in element.findall('notations/tied')})
                if (element.find('grace') is not None or element.find('cue') is not None or
                        element.find('rest') is not None or 'stop' in tie_types):
                    continue
                pitch = _midi_pitch(element.find('pitch'))
                if pitch is None:
                    continue
                notes.append({'onset': last, 'pitch': pitch, 'ordinal': ordinal,
                              'staff': int(element.findtext('staff', '1')),
                              'key_fifths': key_fifths,
                              'accidental': element.find('accidental') is not None,
                              'tie': bool(element.findall('tie') or element.findall('notations/tied'))})
        by_onset = defaultdict(list)
        for note in notes:
            by_onset[note['onset']].append(note)
        for onset, members in sorted(by_onset.items()):
            groups.append({'bar': bar, 'onset': absolute + onset, 'notes': members})
        length = end if measure.get('implicit') == 'yes' and 0 < end < meter else max(meter, end)
        absolute += length
    return groups


def _midi_groups(midi, score=None):
    groups = []
    # Tolerate inter-hand skew, but never let that tolerance absorb a short written attack interval.
    tolerance = max(1, midi.get('ppq', 480) // 24)
    if score:
        intervals = [b['onset'] - a['onset'] for a, b in zip(score, score[1:])
                     if b['onset'] > a['onset']]
        if intervals:
            tolerance = min(tolerance, int(min(intervals) * midi.get('ppq', 480) / 3))
    for note in midi['notes']:
        if not groups or note['tick'] - groups[-1]['tick'] > tolerance:
            groups.append({'tick': note['tick'], 'pitches': []})
        groups[-1]['pitches'].append(note['pitch'])
    return groups


def _group_cost(score, midi):
    left = Counter(note['pitch'] for note in score['notes'])
    right = Counter(midi['pitches'])
    overlap = (left & right).total()
    return 1 - (2 * overlap / max(1, left.total() + right.total()))


def _align(score, midi):
    n, m = len(score), len(midi)
    if not n or not m or n * m > MAX_ALIGNMENT_CELLS:
        return None
    width = m + 1
    costs = array('d', [0.0]) * ((n + 1) * width)
    moves = bytearray((n + 1) * width)
    ways = bytearray((n + 1) * width)
    for i in range(n + 1):
        costs[i * width] = i * 1.1
        moves[i * width] = 1
        ways[i * width] = 1
    for j in range(m + 1):
        costs[j] = j * 1.1
        moves[j] = 2
        ways[j] = 1
    for i in range(1, n + 1):
        row, previous = i * width, (i - 1) * width
        for j in range(1, m + 1):
            index = row + j
            candidates = (costs[previous + j - 1] + _group_cost(score[i - 1], midi[j - 1]),
                          costs[previous + j] + 1.1,
                          costs[row + j - 1] + 1.1)
            best = min(candidates)
            move = candidates.index(best)
            moves[index] = move
            costs[index] = best
            ways[index] = min(2, sum(ways[source] for source, value in
                                     ((previous + j - 1, candidates[0]),
                                      (previous + j, candidates[1]),
                                      (row + j - 1, candidates[2])) if value == best))
    pairs, score_only, midi_only = [], [], []
    i, j = n, m
    while i or j:
        move = moves[i * width + j]
        if i and j and move == 0:
            pairs.append((i - 1, j - 1))
            i, j = i - 1, j - 1
        elif i and (not j or move == 1):
            score_only.append(i - 1)
            i -= 1
        else:
            midi_only.append(j - 1)
            j -= 1
    pairs.reverse()
    score_only.reverse()
    midi_only.reverse()
    return {'pairs': pairs, 'score_only': score_only, 'midi_only': midi_only,
            'cost': costs[n * width + m], 'unique': ways[n * width + m] == 1}


def _patch(score_notes, midi_pitches):
    left, right = list(score_notes), list(midi_pitches)
    unmatched_score = []
    for note in left:
        if note['pitch'] in right:
            right.remove(note['pitch'])
        else:
            unmatched_score.append(note)
    if len(unmatched_score) != 1 or len(right) != 1:
        return None
    source, target = unmatched_score[0], right[0]
    step = NATURAL_BY_CLASS.get(target % 12)
    octave = target // 12 - 1
    if (step is None or source['key_fifths'] != 0 or source['accidental'] or source['tie'] or
            not 21 <= target <= 108):
        return None
    return {'ordinal': source['ordinal'], 'from_midi': source['pitch'], 'to_midi': target,
            'step': step, 'alter': 0, 'octave': octave}


def _merge_unisons(expected, observed):
    """A pitch written once per hand at the same instant may be played, or exported, as a single MIDI note."""
    adjusted = Counter(expected)
    for pitch, count in expected.items():
        if count > 1 and 0 < observed[pitch] < count:
            adjusted[pitch] = observed[pitch]
    return adjusted


def _timing_suspicions(score, midi, pairs, ppq):
    if len(pairs) < 7:
        return []
    ratios = []
    for (a, b), (c, d) in zip(pairs, pairs[1:]):
        score_delta = score[c]['onset'] - score[a]['onset']
        midi_delta = midi[d]['tick'] - midi[b]['tick']
        if score_delta > 0 and midi_delta > 0:
            ratios.append((c, float(Fraction(midi_delta, ppq) / score_delta)))
    findings = []
    for index, (score_index, ratio) in enumerate(ratios):
        local = [value for _, value in ratios[max(0, index - 2):index + 3]]
        if len(local) < 4:
            continue
        baseline = sorted(local)[len(local) // 2]
        if baseline > 0 and abs(ratio - baseline) / baseline > .45:
            neighbor_flags = sum(abs(value - baseline) / baseline > .45 for value in local)
            if neighbor_flags == 1:
                findings.append(score_index)
    return findings


def verify(root, midi, part_id):
    score = _score_groups(root, part_id)
    if score is None:
        return {'version': VERSION, 'status': 'unavailable', 'reason': 'No single selected MusicXML part.'}
    midi_groups = _midi_groups(midi, score)
    aligned = _align(score, midi_groups)
    if aligned is None:
        return {'version': VERSION, 'status': 'unavailable', 'reason': 'The score is empty or too large to align safely.'}
    score_notes = sum(len(group['notes']) for group in score)
    midi_notes = sum(len(group['pitches']) for group in midi_groups)
    matched_notes = sum((Counter(note['pitch'] for note in score[a]['notes']) &
                         Counter(midi_groups[b]['pitches'])).total() for a, b in aligned['pairs'])
    overlap = matched_notes / max(1, max(score_notes, midi_notes))
    coverage = len(aligned['pairs']) / max(1, max(len(score), len(midi_groups)))
    ratio = midi_notes / max(1, score_notes)
    if not aligned['unique'] or overlap < .65 or coverage < .65 or not .55 <= ratio <= 1.8:
        return {'version': VERSION, 'status': 'ambiguous', 'part': part_id,
                'score_groups': len(score), 'midi_groups': len(midi_groups),
                'score_note_attacks': score_notes, 'midi_note_attacks': midi_notes,
                'matched_groups': len(aligned['pairs']), 'pitch_overlap': round(overlap, 4),
                'group_coverage': round(coverage, 4), 'note_count_ratio': round(ratio, 4),
                'reason': 'The MIDI may be a different arrangement, include repeats or ornaments, or have too little unique alignment.'}

    units = {}
    matched_score = {a for a, _ in aligned['pairs']}
    matched_midi = {b for _, b in aligned['pairs']}
    for score_index, midi_index in aligned['pairs']:
        written, played = score[score_index], midi_groups[midi_index]
        observed = Counter(played['pitches'])
        expected = _merge_unisons(Counter(note['pitch'] for note in written['notes']), observed)
        if expected == observed:
            continue
        bar = written['bar']
        unit = units.setdefault(bar, {'bar': bar, 'status': 'differ', 'kind': 'pitch-or-chord',
                                      'score': [], 'midi': [], 'missing': [], 'extra': []})
        unit['score'].extend([{**note, 'onset': str(written['onset'])} for note in written['notes']])
        unit['midi'].extend(played['pitches'])
        missing = expected - observed
        extra = observed - expected
        unit['missing'].extend(pitch for pitch, count in sorted(missing.items()) for _ in range(count))
        unit['extra'].extend(pitch for pitch, count in sorted(extra.items()) for _ in range(count))
        if patch := _patch(written['notes'], played['pitches']):
            unit['patches'] = [*unit.get('patches', []), {**patch, 'bar': bar}]

    for score_index in aligned['score_only']:
        written = score[score_index]
        unit = units.setdefault(written['bar'], {'bar': written['bar'], 'status': 'differ', 'kind': 'missing-attack',
                                                 'score': [], 'midi': [], 'missing': [], 'extra': []})
        unit['score'].extend([{**note, 'onset': str(written['onset'])} for note in written['notes']])
        unit['missing'].extend(note['pitch'] for note in written['notes'])

    for midi_index in aligned['midi_only']:
        before = [(a, b) for a, b in aligned['pairs'] if b < midi_index]
        after = [(a, b) for a, b in aligned['pairs'] if b > midi_index]
        if before and after:
            left, right = before[-1][0], after[0][0]
            if right - left > 2:
                continue
            bar = score[left]['bar'] if score[left]['bar'] == score[right]['bar'] else score[right]['bar']
        elif before:
            bar = score[before[-1][0]]['bar']
        elif after:
            bar = score[after[0][0]]['bar']
        else:
            continue
        unit = units.setdefault(bar, {'bar': bar, 'status': 'differ', 'kind': 'extra-attack',
                                      'score': [], 'midi': [], 'missing': [], 'extra': []})
        unit['midi'].extend(midi_groups[midi_index]['pitches'])
        unit['extra'].extend(midi_groups[midi_index]['pitches'])

    for score_index in _timing_suspicions(score, midi_groups, aligned['pairs'], midi['ppq']):
        bar = score[score_index]['bar']
        unit = units.setdefault(bar, {'bar': bar, 'status': 'differ', 'kind': 'timing',
                                      'score': [], 'midi': [], 'missing': [], 'extra': []})
        unit['timing_suspected'] = True

    ordered = [units[key] for key in sorted(units)]
    return {'version': VERSION, 'status': 'aligned', 'part': part_id,
            'score_groups': len(score), 'midi_groups': len(midi_groups),
            'score_note_attacks': score_notes, 'midi_note_attacks': midi_notes,
            'matched_groups': len(aligned['pairs']), 'pitch_overlap': round(overlap, 4),
            'group_coverage': round(coverage, 4), 'note_count_ratio': round(ratio, 4),
            'tempo_events': len(midi['tempi']), 'midi_sha256': midi['sha256'],
            'units': ordered,
            'notes': 'Pitch and attack comparison only. MIDI note-off lengths are performance data, not proof of written duration.'}


def tempo_profile(midi):
    """Interpreted tempo from the MIDI tempo map: the dominant tempo plus short slowdowns (fermatas, ritardandi).

    This is the performance tempo of that file, not proof of the printed marking.
    """
    tempi = midi.get('tempi') or []
    ppq = midi.get('ppq') or 480
    if not tempi:
        return None
    end = max([note['tick'] for note in midi['notes']] + [tempi[-1][0]])
    spans = [(start, (tempi[i + 1][0] if i + 1 < len(tempi) else end), 60_000_000 / micros)
             for i, (start, micros) in enumerate(tempi) if micros > 0]
    weight = defaultdict(int)
    for start, stop, bpm in spans:
        weight[round(bpm, 1)] += max(0, stop - start)
    if not weight or not sum(weight.values()):
        return {'bpm': round(60_000_000 / tempi[0][1], 1), 'slowdowns': [], 'changes': []}
    base = max(weight, key=weight.get)
    slowdowns, changes = [], []
    for start, stop, bpm in spans:
        if abs(bpm - base) / base <= .03 or stop <= start:
            continue
        item = {'tick': start, 'beats': round((stop - start) / ppq, 2), 'bpm': round(bpm, 1)}
        (slowdowns if bpm < base * .7 and stop - start <= 4 * ppq else changes).append(item)
    return {'bpm': base, 'integer': round(base) if abs(base - round(base)) <= .15 else None,
            'slowdowns': slowdowns, 'changes': changes}


def _spelled_midi(text):
    if not text or len(text) < 2 or text[0] not in PITCH_CLASS:
        return None
    body = text[1:]
    accidental = {'': 0, '#': 1, 'b': -1, '##': 2, 'bb': -2}
    for length in (2, 1, 0):
        sign, octave = body[:length], body[length:]
        if sign in accidental and octave.lstrip('-').isdigit() and len(sign) == length:
            return (int(octave) + 1) * 12 + PITCH_CLASS[text[0]] + accidental[sign]
    return None


def corroborate(crosscheck, verification):
    """Relates each two-reader discrepancy to the MIDI pitch evidence of the same bar.

    The MIDI can side with one reading only about attacks and pitches; it never says what duration was written.
    """
    if not crosscheck or not verification or verification.get('status') != 'aligned':
        return
    by_bar = {unit['bar']: unit for unit in verification.get('units', [])}
    explained = set()
    for unit in crosscheck.get('units', []):
        if unit.get('status') != 'differ' or unit.get('bar') is None:
            continue
        mine = Counter(p for e in unit['primary'] if not e['rest'] and (p := _spelled_midi(e['pitch'])) is not None)
        theirs = Counter(p for e in unit['secondary'] if not e['rest'] and (p := _spelled_midi(e['pitch'])) is not None)
        only_primary, only_secondary = mine - theirs, theirs - mine
        if not only_primary and not only_secondary:
            unit['midi_support'] = {'verdict': 'neutral',
                                    'note': 'La diferencia no afecta a las alturas: el MIDI no decide duraciones escritas.'}
            continue
        midi_unit = by_bar.get(unit['bar'])
        extra = Counter(midi_unit['extra']) - Counter(midi_unit['missing']) if midi_unit else Counter()
        missing = Counter(midi_unit['missing']) - Counter(midi_unit['extra']) if midi_unit else Counter()
        if midi_unit is None:
            unit['midi_support'] = {'verdict': 'primary', 'confirmed': sorted(only_primary.elements()),
                                    'unconfirmed': sorted(only_secondary.elements())}
            continue
        confirmed = only_secondary & extra
        wrong = only_primary & missing
        if confirmed + wrong:
            verdict = 'secondary' if confirmed == only_secondary and wrong == only_primary else 'partial'
        else:
            verdict = 'neither'
        unit['midi_support'] = {'verdict': verdict, 'confirmed': sorted((confirmed + wrong).elements()),
                                'unconfirmed': sorted(((only_secondary - confirmed) + (only_primary - wrong)).elements())}
        if extra <= only_secondary and missing <= only_primary:
            explained.add(unit['bar'])
    for unit in verification.get('units', []):
        if unit['bar'] in explained:
            unit['explained_by_crosscheck'] = True