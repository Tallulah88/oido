"""Conservative pitch checks from linked notehead and ink staff coordinates."""
from contextlib import closing
from fractions import Fraction
from hashlib import sha256
from io import BytesIO


def recover_staff_geometry(pdf, pages, hashes, boxes, find_staves):
    """Recover advisory evidence only, from the same pixels the export was linked to."""
    recovered = [{} for row in boxes]
    if len(pages) != len(hashes):
        return recovered
    by_page = {}
    for i, row in enumerate(boxes):
        for ordinal, region in row.items():
            by_page.setdefault(region['page'], []).append((i, ordinal, region))
    for page, fingerprint in zip(pages, hashes):
        if not 1 <= page <= len(pdf) or page not in by_page:
            continue
        with closing(pdf[page - 1]) as sheet:
            width, height = sheet.get_size()
            if width * height * (300 / 72) ** 2 > 25_000_000:
                continue
            with closing(sheet.render(scale=300 / 72)) as bitmap:
                image = bitmap.to_pil().convert('RGB')
        with BytesIO() as png:
            image.save(png, format='PNG')
            if sha256(png.getbuffer()).hexdigest() != fingerprint:
                continue
        regions = by_page[page]
        staves = find_staves(image).staves
        if len(staves) != 2 * max(region['system'] for _, _, region in regions):
            continue
        for i, ordinal, region in regions:
            system = region['system'] - 1
            if not 0 <= system < len(staves) // 2 or region.get('geometry'):
                continue
            left, top, width, height = region['box']
            dx, dy, dw, dh = region['highlight']
            x, y = (left + dx * width) * image.width, (top + dy * height) * image.height
            w, h = dw * width * image.width, dh * height * image.height
            upper, lower = staves[2 * system:2 * system + 2]
            if not (upper.bottom < y + h / 2 < lower.top and
                    all(s.x0 <= x < x + w <= s.x1 for s in (upper, lower)) and
                    .8 <= upper.spacing / lower.spacing <= 1.25):
                continue
            recovered[i][ordinal] = {'geometry': {'head': [x, y, x + w, y + h],
                                                  'staves': [[s.top, s.bottom] for s in (upper, lower)]}}
    return recovered


def octave_shift_notes(measures):
    """Find affected notes in score time, even when MusicXML backs up to another voice."""
    if not any(m.find('direction/direction-type/octave-shift') is not None for m in measures):
        return set()
    timeline = []
    divisions = 1
    for index, measure in enumerate(measures):
        cursor, last, note = Fraction(0), Fraction(0), -1
        for order, element in enumerate(measure):
            if element.tag == 'attributes':
                value = element.findtext('divisions')
                if value is not None:
                    divisions = int(value)
            elif element.tag in ('backup', 'forward'):
                duration = Fraction(element.findtext('duration')) / divisions
                cursor += duration if element.tag == 'forward' else -duration
            elif element.tag == 'direction':
                offset = Fraction(element.findtext('offset', '0')) / divisions
                staff = element.findtext('staff', '1')
                for mark in element.findall('direction-type/octave-shift'):
                    timeline.append((index, cursor + offset, 0, order, staff, mark.get('type'), mark.get('number', '1')))
            elif element.tag == 'note':
                note += 1
                if element.find('chord') is None:
                    last = cursor
                    if element.find('grace') is None:
                        cursor += Fraction(element.findtext('duration', '0')) / divisions
                timeline.append((index, last, 1, order, element.findtext('staff', '1'), 'note', note))
    active, affected = set(), set()
    for index, _, _, _, staff, kind, ident in sorted(timeline, key=lambda item: item[:4]):
        if kind == 'note':
            if any(s == staff for s, _ in active):
                affected.add((index, ident))
        elif kind == 'stop':
            active.discard((staff, ident))
        else:
            active.add((staff, ident))
    return affected


def geometric_pitches(measures, boxes):
    try:
        shifted = octave_shift_notes(measures)
    except (ValueError, TypeError, ZeroDivisionError):
        # Malformed timing is diagnosed by the compiler; do not infer unaffected spans.
        return {}
    clefs, key, findings = {}, None, {}
    steps = 'CDEFGAB'
    for index, measure in enumerate(measures):
        row = boxes[index] if index < len(boxes) else {}
        altered = any(n.findtext('pitch/alter', '0') != '0' or n.find('accidental') is not None
                      for n in measure.findall('note'))
        ordinal = -1
        for element in measure:
            if element.tag == 'attributes':
                for clef in element.findall('clef'):
                    sign, line = clef.findtext('sign'), clef.findtext('line')
                    clefs[clef.get('number', '1')] = {('G', '2'): 30, ('F', '4'): 18}.get((sign, line)) \
                        if clef.findtext('clef-octave-change', '0') == '0' else None
                signature = element.find('key')
                if signature is not None:
                    key = signature.findtext('fifths')
                continue
            if element.tag != 'note':
                continue
            ordinal += 1
            if (index, ordinal) in shifted:
                continue
            geometry = row.get(str(ordinal), {}).get('geometry')
            staff, step, octave = element.findtext('staff', '1'), element.findtext('pitch/step'), element.findtext('pitch/octave')
            if not geometry or staff not in ('1', '2') or step not in tuple(steps) or octave not in tuple('012345678'):
                continue
            bottom_pitch = clefs.get(staff)
            if bottom_pitch is None or element.find('grace') is not None:
                continue
            x1, y1, x2, y2 = geometry['head']
            staves = geometry['staves']
            top, bottom = staves[int(staff) - 1]
            space = (bottom - top) / 4
            if not 0.35 * space <= y2 - y1 <= 1.5 * space or not 0.55 * space <= x2 - x1 <= 2.25 * space:
                continue
            y = (y1 + y2) / 2
            offset = (bottom - y) * 2 / space
            slot = round(offset)
            exported = int(octave) * 7 + steps.index(step)
            visual = bottom_pitch + slot
            if abs(offset - slot) > .29 or abs(exported - visual) < 2:
                continue
            between = staves[0][1] < y < staves[1][0]
            if not between and not -4 <= slot <= 12:
                continue
            if between:
                reason = 'Cabeza entre pentagramas: la altura no concuerda con el pentagrama exportado. Coteja clave y líneas adicionales.'
            else:
                reason = 'La altura exportada no concuerda con la posición de la cabeza respecto a las líneas.'
            finding = {'index': index, 'event': ordinal, 'message': reason, 'cause': 'entre-pentagramas' if between else 'geometría'}
            # A new letter can change accidental interpretation. Only suggest pure octaves
            # on an unaltered note in C major, with no written accidental or tie.
            if (not between and not altered and 0 <= slot <= 8 and key == '0' and (exported - visual) % 7 == 0 and
                    element.findtext('pitch/alter', '0') == '0' and element.find('accidental') is None and
                    element.find('tie') is None and element.find('notations/tied') is None):
                finding['proposal'] = {'step': step, 'octave': visual // 7, 'alter': 0}
            findings[index, ordinal] = finding
    return findings
