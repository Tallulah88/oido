"""Double-reading cross-check: compares two independent OMR readings per bar and staff.

A unit is one bar of one staff. Units whose written notes and visible rests agree are only provisionally accepted:
agreement is not proof of fidelity, and it says nothing about ties, ornaments, tuplet notation, dynamics or repeats.
Nothing here chooses a winner; it locates disagreements so a person can decide.
"""
import hashlib
from collections import Counter
from fractions import Fraction as F

STEPS = 'CDEFGAB'
VERSION = 1


def _number(text, default=F(0)):
    return F(text.strip()) if text and text.strip() else default


def extract(root):
    """Events per bar index. Parts are stacked as consecutive staves. Grace, cue and unpitched figures are skipped."""
    bars, offset = [], 0
    for part in root.findall('part'):
        divisions, staves, fifths, meter = F(1), 1, 0, F(4)
        for i, measure in enumerate(part.findall('measure')):
            while len(bars) <= i:
                bars.append([])
            first = len(bars[i])
            cursor = onset = F(0)
            ordinal = -1
            for el in measure:
                if el.tag == 'attributes':
                    divisions = _number(el.findtext('divisions'), divisions) or divisions
                    staves = int(el.findtext('staves') or staves)
                    fifths = int(el.findtext('key/fifths') or fifths)
                    if (time := el.find('time')) is not None:
                        try:
                            meter = sum((F(b.text) * 4 / F(t.text) for b, t in zip(time.findall('beats'), time.findall('beat-type'))), F(0))
                        except (ValueError, TypeError, ZeroDivisionError):
                            pass
                elif el.tag in ('backup', 'forward'):
                    delta = _number(el.findtext('duration')) / divisions
                    cursor += delta if el.tag == 'forward' else -delta
                elif el.tag == 'note':
                    ordinal += 1
                    if el.find('grace') is not None or el.find('cue') is not None:
                        continue
                    length = _number(el.findtext('duration')) / divisions
                    if el.find('chord') is None:
                        onset = cursor
                        cursor += length
                    rest = el.find('rest') is not None
                    pitch = None
                    if not rest:
                        if el.find('pitch') is None:
                            continue
                        pitch = (el.findtext('pitch/step'), _number(el.findtext('pitch/alter')),
                                 int(el.findtext('pitch/octave')))
                    bars[i].append({'bar': i, 'ordinal': ordinal, 'onset': onset, 'dur': length,
                                    'staff': offset + int(el.findtext('staff') or 1), 'rest': rest,
                                    'hidden': el.get('print-object') == 'no', 'pitch': pitch,
                                    'key_fifths': fifths, 'meter': meter, 'accidental': el.find('accidental') is not None,
                                    'tie': bool(el.findall('tie') or el.findall('notations/tied'))})
            safe_natural = (not any(note.find('accidental') is not None or
                                     (note.findtext('pitch/alter') and F(note.findtext('pitch/alter')) != 0)
                                     for note in measure.findall('note')) and
                            all(int(key.findtext('fifths') or 0) == 0 for key in measure.findall('attributes/key')))
            for event in bars[i][first:]:
                event['safe_natural'] = safe_natural
        offset += staves
    return bars


def _key(event):
    return (event['staff'], event['onset'], event['dur'], 'rest' if event['rest'] else event['pitch'])


def _counted(bar):
    return Counter(_key(e) for e in bar if not (e['rest'] and e['hidden']))


def align(first, second):
    """Maps bar indices of `first` to bar indices of `second` by edit distance weighted by event overlap."""
    a, b = [_counted(bar) for bar in first], [_counted(bar) for bar in second]
    m, n = len(a), len(b)
    cost = [[0.0] * (n + 1) for _ in range(m + 1)]
    move = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(1, m + 1):
        cost[i][0], move[i][0] = i, 1
    for j in range(1, n + 1):
        cost[0][j], move[0][j] = j, 2
    for i in range(1, m + 1):
        for j in range(1, n + 1):
            similarity = 2 * (a[i - 1] & b[j - 1]).total() / max(1, a[i - 1].total() + b[j - 1].total())
            options = (cost[i - 1][j - 1] + 1 - similarity, cost[i - 1][j] + 1, cost[i][j - 1] + 1)
            move[i][j] = min(range(3), key=options.__getitem__)
            cost[i][j] = options[move[i][j]]
    pairs = {}
    while m or n:
        if move[m][n] == 0:
            m, n = m - 1, n - 1
            pairs[m] = n
        elif move[m][n] == 1:
            m -= 1
        else:
            n -= 1
    return pairs


def _spell(pitch):
    step, alter, octave = pitch
    sign = {F(0): '', F(1): '#', F(-1): 'b', F(2): '##', F(-2): 'bb'}.get(alter, f'({alter})')
    return f'{step}{sign}{octave}'


def _describe(event):
    return {'ordinal': event['ordinal'], 'onset': str(event['onset']), 'dur': str(event['dur']),
            'rest': event['rest'], 'pitch': None if event['rest'] else _spell(event['pitch'])}


def _delta(first, second):
    """Event-level differences between two versions of one unit, as stable keys of the first and second readings."""
    def unmatched(events, other):
        left = Counter(_key(e) for e in other)
        marks = []
        for index, event in enumerate(events):
            if left[_key(event)] > 0:
                left[_key(event)] -= 1
            else:
                marks.append(index)
        return marks

    return unmatched(first, second), unmatched(second, first)


def _kind(first, second):
    if not first or not second:
        return 'missing-staff'
    notes_a = Counter(_key(e) for e in first if not e['rest'])
    notes_b = Counter(_key(e) for e in second if not e['rest'])
    if notes_a == notes_b:
        return 'rests'
    attacks_a = Counter((e['onset'], e['dur']) for e in first if not e['rest'])
    attacks_b = Counter((e['onset'], e['dur']) for e in second if not e['rest'])
    if attacks_a == attacks_b:
        return 'pitch'
    if Counter(e['pitch'] for e in first if not e['rest']) == Counter(e['pitch'] for e in second if not e['rest']):
        return 'timing'
    if sum(attacks_a.values()) != sum(attacks_b.values()):
        return 'count'
    return 'rhythm'


def localized_pitch_patches(first, second):
    """Return only unambiguous natural-pitch changes at identical written attacks."""
    slots_a, slots_b = {}, {}
    for event in first:
        slots_a.setdefault((event['onset'], event['dur']), []).append(event)
    for event in second:
        slots_b.setdefault((event['onset'], event['dur']), []).append(event)
    if slots_a.keys() != slots_b.keys():
        return []
    patches = []
    for key, left in slots_a.items():
        right = slots_b[key]
        if len(left) != len(right) or sum(e['rest'] for e in left) != sum(e['rest'] for e in right):
            return []
        left_notes = [e for e in left if not e['rest']]
        right_notes = [e for e in right if not e['rest']]
        remaining = list(right_notes)
        unmatched = []
        for event in left_notes:
            match = next((i for i, other in enumerate(remaining) if event['pitch'] == other['pitch']), None)
            if match is None:
                unmatched.append(event)
            else:
                remaining.pop(match)
        if len(unmatched) != len(remaining):
            return []
        while unmatched and remaining:
            if len(unmatched) != 1 or len(remaining) != 1:
                return []
            original, alternative = unmatched.pop(), remaining.pop()
            if (original['pitch'][1] != 0 or alternative['pitch'][1] != 0 or
                    original['key_fifths'] != 0 or original['accidental'] or alternative['accidental'] or
                    original['tie'] or alternative['tie'] or
                    not original['safe_natural'] or not alternative['safe_natural']):
                return []
            patches.append({'ordinal': original['ordinal'], 'from': _spell(original['pitch']),
                            'to': _spell(alternative['pitch']), 'step': alternative['pitch'][0],
                            'alter': 0, 'octave': alternative['pitch'][2]})
    return patches


def adoptable(events):
    """One monophonic voice (chords allowed) with no gaps and no overlaps, or None.

    This is what could replace a staff without inventing silence: anything else needs a person.
    """
    if not events or any(e['dur'] <= 0 or e['staff'] not in (1, 2) for e in events):
        return None
    if any(e['onset'] < 0 or e['onset'] + e['dur'] > e['meter'] for e in events):
        return None
    slots = {}
    for e in events:
        slots.setdefault((e['onset'], e['dur']), []).append(e)
    cursor, result = F(0), []
    for (onset, dur), group in sorted(slots.items()):
        rests = [e for e in group if e['rest']]
        if onset != cursor or (rests and len(group) != 1):
            return None
        notes = [] if rests else [[e['pitch'][0], int(e['pitch'][1]), e['pitch'][2]] for e in group]
        if any(F(e['pitch'][1]).denominator != 1 for e in group if not e['rest']):
            return None
        result.append({'at': str(onset), 'dur': str(dur), 'notes': notes})
        cursor = onset + dur
    return {'staff': events[0]['staff'], 'events': result}


def regroup_serialized(root, bars, wanted):
    """Some readers emit each staff of a grand staff as its own one-staff system, one after the other.

    Consecutive one-staff systems of equal length are stacked as staves 1..wanted of one system. This is only a
    hypothesis about the layout: the caller keeps it only if it makes the two readings agree on more units.
    """
    parts = root.findall('part')
    if len(parts) != 1 or wanted < 2:
        return None
    measures = parts[0].findall('measure')
    starts = [i for i, m in enumerate(measures)
              if i == 0 or any(p.get('new-system') == 'yes' or p.get('new-page') == 'yes' for p in m.findall('print'))]
    runs = [(a, b) for a, b in zip(starts, starts[1:] + [len(bars)])]
    single = [all(e['staff'] == 1 for bar in bars[a:b] for e in bar) and any(bars[a:b]) for a, b in runs]
    result, merged, k = [], 0, 0
    while k < len(runs):
        a, b = runs[k]
        group = [runs[k]]
        if single[k]:
            while (len(group) < wanted and k + len(group) < len(runs) and single[k + len(group)] and
                   runs[k + len(group)][1] - runs[k + len(group)][0] == b - a):
                group.append(runs[k + len(group)])
        if len(group) > 1:
            for offset in range(b - a):
                bar = []
                for staff, (ga, _) in enumerate(group, 1):
                    bar += [{**e, 'staff': staff, 'bar': len(result)} for e in bars[ga + offset]]
                result.append(bar)
            merged += 1
        else:
            for bar in bars[a:b]:
                result.append([{**e, 'bar': len(result)} for e in bar])
        k += len(group)
    return (result, merged) if merged else None


def _agreeing(first, second):
    mapping = align(first, second)
    total = 0
    for i, j in mapping.items():
        for staff in {e['staff'] for e in first[i] + second[j]}:
            mine = [e for e in first[i] if e['staff'] == staff and not (e['rest'] and e['hidden'])]
            theirs = [e for e in second[j] if e['staff'] == staff and not (e['rest'] and e['hidden'])]
            total += bool(mine) and Counter(_key(e) for e in mine) == Counter(_key(e) for e in theirs)
    return total


def _coverage(units, first, second):
    """Collapses missing-staff and unpaired units into one record per staff.

    A reader that does not see a staff says nothing about its notes: those bars are unverified, not independent errors.
    """
    gaps = {}
    for unit in units:
        if unit['status'] != 'agree' and unit.get('kind') in ('missing-staff', 'unpaired-bar'):
            gaps.setdefault((unit['staff'], 'secondary' if unit['primary'] else 'primary'), []).append(unit)
    collapsed, coverage = set(), []
    for (staff, side), items in sorted(gaps.items()):
        bars = sorted({u['bar'] for u in items if u['bar'] is not None})
        if side != 'secondary' or len(bars) < 3 or any(u['secondary'] for u in items):
            continue
        collapsed.update(id(u) for u in items)
        coverage.append({'staff': staff, 'bars': bars, 'reason': 'no-events'})
    kept = [u for u in units if id(u) not in collapsed]
    return kept, coverage


def crosscheck(primary, secondary, *, primary_sha=None, secondary_sha=None):
    """Compares two MusicXML roots. Returns a JSON-ready report ordered by bar then staff."""
    first, second = extract(primary), extract(secondary)
    layout = None
    if regrouped := regroup_serialized(secondary, second, max((e['staff'] for bar in first for e in bar), default=1)):
        if _agreeing(first, regrouped[0]) > _agreeing(first, second):
            second, layout = regrouped[0], {'regrouped_systems': regrouped[1], 'secondary_bars': len(extract(secondary))}
    mapping = align(first, second)
    paired = set(mapping.values())
    staves = sorted({e['staff'] for bar in first + second for e in bar})
    units = []
    for i, bar in enumerate(first):
        j = mapping.get(i)
        for staff in staves:
            mine = [e for e in bar if e['staff'] == staff and not (e['rest'] and e['hidden'])]
            if j is None:
                if mine:
                    units.append({'bar': i, 'staff': staff, 'status': 'unpaired', 'kind': 'unpaired-bar',
                                  'primary': [_describe(e) for e in mine], 'secondary': [], 'differences': [[], []]})
                continue
            theirs = [e for e in second[j] if e['staff'] == staff and not (e['rest'] and e['hidden'])]
            if not mine and not theirs:
                continue
            same = Counter(_key(e) for e in mine) == Counter(_key(e) for e in theirs)
            unit = {'bar': i, 'staff': staff, 'secondary_bar': j, 'status': 'agree' if same else 'differ'}
            if not same:
                unit |= {'kind': _kind(mine, theirs), 'primary': [_describe(e) for e in mine],
                         'secondary': [_describe(e) for e in theirs], 'differences': list(_delta(mine, theirs))}
                if patches := localized_pitch_patches(mine, theirs):
                    unit['patches'] = patches
                if theirs and (adopt := adoptable(theirs)):
                    unit['adopt'] = adopt
                if any(e['onset'] < 0 or e['onset'] + e['dur'] > e['meter'] for e in theirs):
                    unit['secondary_invalid'] = 'overflow'
            units.append(unit)
    for j, bar in enumerate(second):
        if j not in paired and any(not (e['rest'] and e['hidden']) for e in bar):
            by_staff = {}
            for e in bar:
                if not (e['rest'] and e['hidden']):
                    by_staff.setdefault(e['staff'], []).append(_describe(e))
            for staff, events in sorted(by_staff.items()):
                units.append({'bar': None, 'staff': staff, 'secondary_bar': j, 'status': 'unpaired',
                              'kind': 'unpaired-bar', 'primary': [], 'secondary': events, 'differences': [[], []]})
    units, coverage = _coverage(units, first, second)
    flagged = [u for u in units if u['status'] != 'agree']
    return {'version': VERSION, 'primary_sha256': primary_sha, 'secondary_sha256': secondary_sha,
            'bars': [len(first), len(second), len(mapping)], 'units': units, 'coverage': coverage,
            **({'layout': layout} if layout else {}),
            'summary': {'units': len(units), 'agree': len(units) - len(flagged), 'flagged': len(flagged),
                        'kinds': dict(Counter(u['kind'] for u in flagged))}}


def sha256(data):
    return hashlib.sha256(data).hexdigest()
