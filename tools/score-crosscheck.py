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
        divisions, staves = F(1), 1
        for i, measure in enumerate(part.findall('measure')):
            while len(bars) <= i:
                bars.append([])
            cursor = onset = F(0)
            ordinal = -1
            for el in measure:
                if el.tag == 'attributes':
                    divisions = _number(el.findtext('divisions'), divisions) or divisions
                    staves = int(el.findtext('staves') or staves)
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
                                    'hidden': el.get('print-object') == 'no', 'pitch': pitch})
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


def adoptable(events):
    """One monophonic voice (chords allowed) with no gaps and no overlaps, or None.

    This is what could replace a staff without inventing silence: anything else needs a person.
    """
    if not events or any(e['dur'] <= 0 or e['staff'] not in (1, 2) for e in events):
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


def crosscheck(primary, secondary, *, primary_sha=None, secondary_sha=None):
    """Compares two MusicXML roots. Returns a JSON-ready report ordered by bar then staff."""
    first, second = extract(primary), extract(secondary)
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
                if theirs and (adopt := adoptable(theirs)):
                    unit['adopt'] = adopt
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
    flagged = [u for u in units if u['status'] != 'agree']
    return {'version': VERSION, 'primary_sha256': primary_sha, 'secondary_sha256': secondary_sha,
            'bars': [len(first), len(second), len(mapping)], 'units': units,
            'summary': {'units': len(units), 'agree': len(units) - len(flagged), 'flagged': len(flagged),
                        'kinds': dict(Counter(u['kind'] for u in flagged))}}


def sha256(data):
    return hashlib.sha256(data).hexdigest()
