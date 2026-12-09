"""Run the installed Copisteria pipeline with optional note provenance."""
import hashlib
import json
import math
from numbers import Integral


def traced_write(writer, reading, options):
    sub, note = writer._sub, writer._note
    layout = getattr(reading, 'layout', None)
    if not all(hasattr(layout, field) for field in ('syms', 'staves', 'systems', 'width', 'height')):
        return writer.write(reading, **options), None
    measures, parts = {}, {}

    def track_measure(parent, tag, *args, **kwargs):
        element = sub(parent, tag, *args, **kwargs)
        if tag == 'measure' and parent.tag == 'part':
            rows = parts.setdefault(parent.get('id'), [])
            row = {'number': element.get('number'), 'notes': {}}
            rows.append(row)
            measures[element] = row
        return element

    def track_note(measure, event, *args, **kwargs):
        before = len(measure)
        result = note(measure, event, *args, **kwargs)
        row = measures.get(measure)
        index = getattr(event, 'si', -1)
        if (row is None or len(measure) != before + 1 or measure[-1].tag != 'note' or
                getattr(event, 'copied', True) or not isinstance(index, Integral) or not 0 <= index < len(layout.syms)):
            return result
        symbol = layout.syms[index]
        staff = getattr(symbol, 'staff', -1)
        box = getattr(symbol, 'box', ())
        if (getattr(symbol, 'i', None) != index or getattr(symbol, 'synthetic', True) or
                not 0 <= staff < len(layout.staves) or len(box) != 4 or not all(math.isfinite(v) for v in box)):
            return result
        x1, y1, x2, y2 = map(float, box)
        if not 0 <= x1 < x2 <= layout.width or not 0 <= y1 < y2 <= layout.height:
            return result
        ordinal = len(measure.findall('note')) - 1
        system = getattr(layout.staves[staff], 'system', -1)
        if ordinal < 160 and 0 <= system < len(layout.systems):
            row['notes'][ordinal] = {'symbol': int(index), 'system': int(system) + 1,
                                     'box': [x1, y1, x2, y2]}
            if getattr(layout, 'ink', False) and getattr(symbol, 'fam', '') == 'note':
                staves = [layout.staves[s] for s in layout.systems[system].staves]
                if len(staves) == 2 and all(s.x0 <= (x1 + x2) / 2 <= s.x1 and s.y1 > s.y0 for s in staves):
                    row['notes'][ordinal]['staff_lines'] = [[float(s.y0), float(s.y1)] for s in staves]
        return result

    original = writer.write
    writer._sub, writer._note = track_measure, track_note
    try:
        xml = original(reading, **options)
    finally:
        writer._sub, writer._note = sub, note
    return xml, {'size': [float(layout.width), float(layout.height)], 'parts': parts}


def main():
    from copisteria import pipeline

    writer = pipeline.write
    if not all(callable(getattr(writer, name, None)) for name in ('_sub', '_note', 'write')) or not callable(
            getattr(pipeline, 'run_page', None)):
        print('Copisteria: export hooks unavailable; using page-only provenance.', flush=True)
        return pipeline.main()
    original_page = pipeline.run_page

    def run_page(png, model, out, device='cpu'):
        original_write = writer.write
        traces = []

        def write(reading, **options):
            writer.write = original_write
            xml, provenance = traced_write(writer, reading, options)
            traces.append(provenance)
            return xml

        writer.write = write
        try:
            row = original_page(png, model, out, device)
        finally:
            writer.write = original_write
        if len(traces) == 1 and traces[0] is not None:
            traces[0]['musicxml_sha256'] = hashlib.sha256((out / f'{png.stem}.musicxml').read_bytes()).hexdigest()
            (out / f'{png.stem}.locations.json').write_text(json.dumps(traces[0]), encoding='utf-8')
        return row

    pipeline.run_page = run_page
    return pipeline.main()


if __name__ == '__main__':
    main()
