"""Offline 200-DPI PDF preparation and independent notehead benchmark.

Requires the benchmark environment, PyMuPDF and opencv-python-headless.
Uses only generated synthetic inputs.
"""
import argparse
from collections import Counter
from contextlib import closing
from hashlib import sha256
from io import BytesIO
import json
from math import dist, hypot
import os
from pathlib import Path
from time import perf_counter
from types import SimpleNamespace

import cv2
import numpy as np
from PIL import Image, ImageEnhance, ImageFilter
import pymupdf
import pypdfium2

from omr_compare import adapter
from omr_reference_probe import compare, importer, render
from omr_vector_probe import STEPS, engraving


def layout(page):
    images = page.get_image_info(xrefs=True)
    marks = Counter(kind for kind, _ in page.get_bboxlog() if kind != 'ignore-text')
    non_image = any(kind != 'fill-image' for kind in marks)
    kind = 'hybrid' if images and non_image else 'raster' if images else 'vector' if non_image else 'empty'
    return kind, images, marks


def image_placements(page, images):
    masks = {row[0]: row[1] for row in page.get_images()}
    placements = []
    for item in images:
        a, b, c, d, _, _ = item['transform']
        axis = (hypot(a, b), hypot(c, d))
        resolution = [round(72 * pixels / size, 2) if size else None
                      for pixels, size in zip((item['width'], item['height']), axis, strict=True)]
        placements.append({'size': [item['width'], item['height']], 'effective_dpi': resolution,
                           'placement': item['transform'], 'soft_mask': bool(masks.get(item['xref']))})
    return placements


def page_image(pdf, dpi):
    with pypdfium2.PdfDocument(pdf) as doc, closing(doc[0]) as page, closing(page.render(scale=dpi / 72)) as bitmap:
        return bitmap.to_pil().convert('RGB')


def native_image(doc, page, info):
    """Return a candidate only for a single axis-aligned, full-page image."""
    kind, images, marks = info
    if kind != 'raster' or len(images) != 1 or marks != {'fill-image': 1} or page.rotation:
        return None
    item = images[0]
    a, b, c, d, e, f = item['transform']
    if (not item['xref'] or a <= 0 or d <= 0 or max(abs(b), abs(c), abs(e), abs(f),
            abs(a - page.rect.width), abs(d - page.rect.height)) > .05):
        return None
    image = doc.extract_image(item['xref'])
    pixels = pymupdf.Pixmap(doc, item['xref'])
    if image['smask']:
        mask = pymupdf.Pixmap(doc, image['smask'])
        if pixels.alpha or (pixels.width, pixels.height) != (mask.width, mask.height):
            return None
        pixels = pymupdf.Pixmap(pixels, mask)
    if pixels.colorspace is None:
        return None
    if pixels.colorspace.n != 3:
        pixels = pymupdf.Pixmap(pymupdf.csRGB, pixels)
    rgba = Image.frombytes('RGBA' if pixels.alpha else 'RGB', (pixels.width, pixels.height),
                           pixels.samples_mv, 'raw', 'RGBa' if pixels.alpha else 'RGB').convert('RGBA')
    white = Image.new('RGBA', rgba.size, 'white')
    return Image.alpha_composite(white, rgba).convert('RGB')


def make_pdf(path, rgb, mask=False, overlay=False, rotate=False):
    width, height = (value * 72 / 200 for value in rgb.size)
    with pymupdf.open() as doc:
        page = doc.new_page(width=width, height=height)
        array = np.asarray(rgb.convert('L'))
        if mask:
            black = pymupdf.Pixmap(pymupdf.csRGB, rgb.width, rgb.height, bytes(rgb.width * rgb.height * 3), False)
            alpha = pymupdf.Pixmap(pymupdf.csGRAY, rgb.width, rgb.height, (255 - array).tobytes(), False)
            page.insert_image(page.rect, stream=black.tobytes('png'), mask=alpha.tobytes('png'))
        else:
            stream = BytesIO()
            rgb.save(stream, format='PNG')
            page.insert_image(page.rect, stream=stream.getvalue(), rotate=90 if rotate else 0, keep_proportion=False)
        if overlay:
            page.draw_line((width - 25, height - 35), (width - 5, height - 35), width=2)
            page.insert_text((20, height - 20), 'Synthetic overlay')
        doc.save(path)


def ink(image):
    return 255 - np.asarray(image.convert('L'))


def detector(image, templates):
    source = ink(image)
    # Staff-line evidence localizes the search. No OMR coordinates enter detection.
    _, binary = cv2.threshold(source, 0, 1, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    kernel = np.ones((1, max(45, round(image.width * .025))), np.uint8)
    horizontal = cv2.morphologyEx(binary, cv2.MORPH_OPEN, kernel)
    line_rows = np.flatnonzero(horizontal.sum(axis=1) > image.width * .04)
    rows = [float(np.mean(group)) for group in np.split(line_rows, np.flatnonzero(np.diff(line_rows) > 1) + 1) if len(group)]
    staff = []
    for i in range(len(rows) - 4):
        space = (rows[i + 4] - rows[i]) / 4
        if 7 <= space <= 28 and all(abs(rows[i + j] - rows[i] - space * j) <= 1.1 for j in (1, 2, 3)):
            staff.append((rows[i], rows[i + 4], space))
    candidates = []
    for template in templates:
        h, w = template.shape
        scores = cv2.matchTemplate(source, template, cv2.TM_CCOEFF_NORMED)
        peaks = (scores >= .79) & (scores == cv2.dilate(scores, np.ones((5, 5), np.uint8)))
        for y, x in zip(*np.nonzero(peaks)):
            cy, cx = y + h // 2, x + w // 2
            if any(top - 3 * space <= cy <= bottom + 3 * space and
                   abs((bottom - cy) * 2 / space - round((bottom - cy) * 2 / space)) <= .38
                   for top, bottom, space in staff):
                candidates.append((float(scores[y, x]), float(cx), float(cy)))
    heads = []
    for _, x, y in sorted(candidates, reverse=True):
        if all(dist((x, y), other) > 5 for other in heads):
            heads.append((x, y))
    return heads, staff


def calibrate(folder):
    pdf, truth = engraving(folder, 'calibration', 'Bravura', calibration=True)
    image = page_image(pdf, 200)
    source = ink(image)
    templates = []
    for (x, y), _, _ in truth:
        x, y = round(x * image.width), round(y * image.height)
        templates.append(source[y - 6:y + 7, x - 8:x + 9].copy())
    return templates


def segmentation_model(checkpoint):
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(checkpoint), sess_options=options, providers=['CPUExecutionProvider'])
    input_, output = session.get_inputs()[0], session.get_outputs()[0]
    if input_.type != 'tensor(uint8)' or input_.shape[-1] != 3 or output.shape[-1] != 4:
        raise ValueError('Expected the four-class scoredit small symbol model')

    def infer(image):
        rgb = np.asarray(image.convert('RGB'))
        height, width = rgb.shape[:2]
        window, stride = 256, 192
        rgb = np.pad(rgb, ((0, max(0, window - height)), (0, max(0, window - width)), (0, 0)),
                     constant_values=255)
        h, w = rgb.shape[:2]
        def positions(size):
            return sorted({min(p, size - window) for p in range(0, size, stride)})
        sums = np.zeros((h, w, 4), np.float32)
        for y in positions(h):
            for x in positions(w):
                tile = rgb[y:y + window, x:x + window]
                if tile.min() >= 245:
                    sums[y:y + window, x:x + window, 0] += 1
                    continue
                scores, = session.run([output.name], {input_.name: np.ascontiguousarray(tile[None])})
                sums[y:y + window, x:x + window] += scores[0]
        mask = (sums[:height, :width].argmax(axis=2) == 2).astype(np.uint8)
        _, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        return [(float(x + w / 2), float(y + h / 2)) for x, y, w, h, area in stats[1:]
                if 7 <= w <= 38 and 5 <= h <= 27 and area >= 27]
    return infer


def match(a, b, tolerance):
    pairs = sorted((dist(x, y), i, j) for i, x in enumerate(a) for j, y in enumerate(b) if dist(x, y) <= tolerance)
    result, seen = {}, set()
    for _, i, j in pairs:
        if i not in result and j not in seen:
            result[i] = j
            seen.add(j)
    return result


def omr(image, folder, reference, replay=None):
    folder.mkdir()
    png = folder / 'page-001.png'
    if replay is None:
        image.save(png)
        lab = adapter.lab_root()
        checkout = lab / 'copisteria'
        started = perf_counter()
        adapter.invoke([str(lab / 'env/Scripts/python.exe'), str(Path(importer.__file__).with_name('copisteria-locate.py')),
                        str(png), '--out', str(folder), '--device', 'cpu'], checkout, folder / 'copisteria.log',
                       folder / 'cancel', started + 120, {**os.environ, 'HF_HUB_OFFLINE': '1', 'PYTHONUTF8': '1',
                                                           'PYTHONPATH': str(checkout / 'src')})
        seconds = perf_counter() - started
    else:
        with Image.open(replay / folder.name / png.name) as cached:
            if cached.size != image.size or cached.convert('RGB').tobytes() != image.tobytes():
                raise ValueError(f'{folder.name}: cached pixels do not match this preparation')
        png = replay / folder.name / png.name
        seconds = 0
    xml = png.with_suffix('.musicxml')
    result = importer.read_score(xml)
    part, = result.findall('part')
    regions = adapter.copisteria_note_boxes(result, xml, png, 1)[part.get('id')]
    options = SimpleNamespace(title='Synthetic raster benchmark', part=None, level=3, meter=None, key=None,
                              pickup=None, tempo=None, pages=None, review_source=True)
    report = {'warnings': [], 'measures': [], 'source_note_boxes': {part.get('id'): regions}}
    error = None
    started = perf_counter()
    try:
        draft = folder / 'draft.json'
        importer.write_json(draft, importer.convert(result, options, report))
        importer.validate(draft)
    except importer.IMPORT_ERRORS as exc:
        error = str(exc)
    notes = []
    for i, measure in enumerate(part.findall('measure')):
        for j, n in enumerate(measure.findall('note')):
            if n.find('pitch') is None:
                continue
            region = regions[i].get(str(j))
            point = None
            if region:
                left, top, w, h = region['box']
                dx, dy, dw, dh = region['highlight']
                point = ((left + (dx + dw / 2) * w) * image.width, (top + (dy + dh / 2) * h) * image.height)
            step, octave = n.findtext('pitch/step'), n.findtext('pitch/octave')
            notes.append((point, int(n.findtext('staff', '1')),
                          int(octave) * 7 + STEPS.index(step) if step in tuple(STEPS) and octave else None))
    return {'recognition_s': round(seconds, 3), 'replayed': replay is not None,
            'interpretation_s': round(perf_counter() - started, 3),
            'draft_error': error, 'fidelity': compare(reference, result)}, notes


def evidence(truth, heads, exported, tolerance):
    written_to_heads = match(truth, heads, tolerance)
    boxed = [point for point in exported if point is not None]
    written_to_export = match(truth, boxed, tolerance)
    linked = match(boxed, heads, tolerance)
    used_heads = set(linked.values())
    actual_missing = set(range(len(truth))) - written_to_export.keys()
    eligible = len(boxed) == len(exported) and bool(linked)
    alerts = set(range(len(heads))) - used_heads if eligible else set()
    hits = alerts.intersection(written_to_heads[i] for i in actual_missing if i in written_to_heads)
    # Missing detector support is not proof of a false note: score these candidates separately.
    unsupported = set(range(len(boxed))) - linked.keys() if heads else set()
    extra_hits = unsupported - set(written_to_export.values())
    return {'truth': len(truth), 'heads': len(heads), 'head_tp': len(written_to_heads),
            'head_fp': len(heads) - len(written_to_heads), 'export_without_box': len(exported) - len(boxed),
            'written_without_export_box': len(actual_missing), 'export_boxes_without_written_head': len(boxed) - len(written_to_export),
            'omission_alerts': len(alerts), 'omission_hits': len(hits), 'omission_false_alerts': len(alerts - hits),
            'omission_abstained': not eligible, 'unsupported_export_boxes': len(unsupported),
            'unsupported_real_extra': len(extra_hits), 'unsupported_correct_export': len(unsupported - extra_hits)}


def visual_pitch(point, staff, staves):
    if staff not in (1, 2) or len(staves) != 2:
        return None
    _, bottom, space = staves[staff - 1]
    offset = (bottom - point[1]) * 2 / space
    slot = round(offset)
    # Outside the staff, validated line/clef association is needed for a pitch claim.
    return (30 if staff == 1 else 18) + slot if abs(offset - slot) <= .20 and 0 <= slot <= 8 else None


def pitch_control(oracle, truth, heads, staves, exported=None):
    """Only known treble/bass in one system, with no accidentals inferred."""
    if any(staff not in (1, 2) for _, staff, _ in oracle) or len(staves) != 2:
        return {'eligible': False}
    links = match(truth, heads, 7)
    correct, wrong, abstain = 0, 0, len(truth) - len(links)
    for i, j in links.items():
        _, staff, expected = oracle[i]
        visual = visual_pitch(heads[j], staff, staves)
        if visual is None:
            abstain += 1
            continue
        correct += visual == expected
        wrong += visual != expected
    result = {'eligible': True, 'correct_written_pitches': correct, 'false_pitch_alerts': wrong, 'abstentions': abstain,
              'injected_octaves_detected': correct, 'injected_octaves_tested': len(truth)}
    if exported is None:
        return result
    boxed = [(point, staff, pitch) for point, staff, pitch in exported if point is not None]
    points = [point for point, _, _ in boxed]
    natural = Counter(paired=0, pitch_errors=0, detected=0, fp=0, abstentions=0, alternate_staff_alerts=0)
    linked = match(points, heads, 7)
    for i, j in match(truth, points, 7).items():
        _, staff, pitch = boxed[j]
        _, _, expected = oracle[i]
        natural['paired'] += 1
        wrong = pitch != expected
        natural['pitch_errors'] += wrong
        point = heads[linked[j]] if j in linked else None
        visual = visual_pitch(point, staff, staves) if point is not None else None
        if visual is None and point is not None and staff in (1, 2):
            alternative = visual_pitch(point, 3 - staff, staves)
            if alternative is not None and pitch is not None and abs(alternative - pitch) >= 7:
                visual = alternative
                natural['alternate_staff_alerts'] += 1
        if visual is None:
            natural['abstentions'] += 1
        elif visual != pitch:
            natural['detected' if wrong else 'fp'] += 1
    result['natural'] = natural
    return result


def public_excerpt(source, folder, bars=6):
    reference = importer.read_score(source)
    part, = reference.findall('part')
    for measure in part.findall('measure')[bars:]:
        part.remove(measure)
    for measure in part.findall('measure'):
        for mark in measure.findall('print'):
            measure.remove(mark)
    xml, pdf = folder / 'public.musicxml', folder / 'public.pdf'
    importer.ET.ElementTree(reference).write(xml, encoding='utf-8', xml_declaration=True)
    heads = []
    if render(xml, pdf, {'font': 'Bravura'}, heads) != 1:
        raise ValueError('The authorized excerpt must fit one page')
    return pdf, [(point, None, None) for point in heads]


def degraded_image(image):
    stream = BytesIO()
    ImageEnhance.Contrast(image.filter(ImageFilter.GaussianBlur(1.2))).enhance(.40).save(
        stream, format='JPEG', quality=42)
    stream.seek(0)
    with Image.open(stream) as degraded:
        return degraded.convert('RGB')


def natural_excerpt(folder, public, bars, replay, model):
    vector, oracle = public_excerpt(public, folder, bars)
    reference = importer.read_score(vector.with_suffix('.musicxml'))
    image = page_image(vector, 200)
    templates = calibrate(folder)
    neural = segmentation_model(model) if model else None
    truth = [(x * image.width, y * image.height) for (x, y), _, _ in oracle]
    results = {}
    for label, raster in (('render-200', image), ('degraded-200', degraded_image(image))):
        report, exported = omr(raster, folder / label, reference, replay)
        boxes = [point for point, _, _ in exported]
        start = perf_counter()
        heads, _ = detector(raster, templates)
        entry = {'omr': report, 'templates': {'seconds': round(perf_counter() - start, 4),
                                               **evidence(truth, heads, boxes, 7)}}
        if neural:
            start = perf_counter()
            heads = neural(raster)
            entry['neural'] = {'seconds': round(perf_counter() - start, 4), **evidence(truth, heads, boxes, 7)}
        results[label] = entry
    return results


def run(folder, run_omr, public=None, replay=None, model=None, recognize_degraded=False):
    templates = calibrate(folder)
    neural = segmentation_model(model) if model is not None else None
    results = {}
    controls = [(font, *engraving(folder, font, font)) for font in ('Bravura', 'Leipzig')]
    if public is not None:
        controls.append(('public', *public_excerpt(public, folder)))
    for font, vector, oracle in controls:
        original = page_image(vector, 200)
        with degraded_image(original) as degraded:
            started = perf_counter()
            heads, staves = detector(degraded, templates)
            truth = [(x * degraded.width, y * degraded.height) for (x, y), _, _ in oracle]
            results[f'{font}-degraded'] = {'detector_s': round(perf_counter() - started, 4),
                                          'staff_groups': len(staves), **evidence(truth, heads, [], 7)}
            masks = None
            if neural:
                started = perf_counter()
                masks = neural(degraded)
                results[f'{font}-degraded']['neural'] = {
                    'seconds': round(perf_counter() - started, 4), **evidence(truth, masks, [], 7)}
            if recognize_degraded:
                report, exported = omr(degraded.convert('RGB'), folder / f'{font}-degraded', importer.read_score(
                    vector.with_suffix('.musicxml')))
                boxes = [point for point, _, _ in exported]
                results[f'{font}-degraded'].update(omr=report, natural=evidence(truth, heads, boxes, 7))
                if masks is not None:
                    results[f'{font}-degraded']['neural']['natural'] = evidence(truth, masks, boxes, 7)
        sources = {'vector': vector}
        for case, settings in [('plain', {}), ('masked', {'mask': True}), ('hybrid', {'mask': True, 'overlay': True}),
                               ('rotated-image', {'rotate': True})]:
            path = folder / f'{font}-{case}.pdf'
            make_pdf(path, original, **settings)
            sources[case] = path
        reference = importer.read_score(vector.with_suffix('.musicxml'))
        cache = {}
        for case, pdf in sources.items():
            started = perf_counter()
            with pymupdf.open(pdf) as doc:
                page = doc[0]
                info = layout(page)
                placements = image_placements(page, info[1])
                native = native_image(doc, page, info)
            analysis_s = perf_counter() - started
            started = perf_counter()
            baseline = page_image(pdf, 200)
            render_s = perf_counter() - started
            delta = np.abs(ink(original).astype(int) - ink(native).astype(int)).mean() if native else None
            if case in ('plain', 'masked') and (delta is None or delta > .05):
                raise ValueError(f'{case}: native reconstruction did not preserve the source pixels ({delta})')
            if case in ('hybrid', 'rotated-image') and native is not None:
                raise ValueError(f'{case}: extraction would lose placement or overlays')
            if case == 'hybrid' and np.count_nonzero(ink(baseline)[-120:]) < 100:
                raise ValueError('Hybrid render lost the independent overlays')
            expected_kind = {'vector': 'vector', 'hybrid': 'hybrid'}.get(case, 'raster')
            if info[0] != expected_kind:
                raise ValueError(f'{case}: unexpected PDF classification {info[0]}')
            results[f'{font}-{case}'] = dict(kind=info[0], native_available=bool(native), native_error=delta,
                                           images=placements,
                                           raster_200_size=baseline.size, analysis_and_extraction_s=round(analysis_s, 4),
                                           render_200_s=round(render_s, 4))
            if case not in ('plain', 'masked', 'hybrid'):
                continue
            variants = {'render-200': baseline, 'render-300': page_image(pdf, 300)}
            if native:
                variants['native'] = native
            for variant, image in variants.items():
                scaled = image if variant != 'render-300' else image.resize(baseline.size, Image.Resampling.LANCZOS)
                truth = [(x * scaled.width, y * scaled.height) for (x, y), _, _ in oracle]
                started = perf_counter()
                heads, staves = detector(scaled, templates)
                duration = perf_counter() - started
                data = {'detector_s': round(duration, 4), 'staff_groups': len(staves)}
                exported = None
                if run_omr:
                    digest = sha256(image.tobytes()).digest()
                    label = f'{font}-{case}-{variant}'
                    if digest not in cache:
                        cache[digest] = (label, *omr(image, folder / label, reference, replay))
                    origin, report, exported = cache[digest]
                    exported = [(None if point is None else (point[0] * scaled.width / image.width,
                                                              point[1] * scaled.height / image.height), staff, pitch)
                                for point, staff, pitch in exported]
                    data.update(omr=report, identical_to=origin if origin != label else None,
                                natural=evidence(truth, heads, [point for point, _, _ in exported], 7))
                data['detector'] = evidence(truth, heads, [], 7)['head_tp'], len(truth), len(heads)
                data['pitch_control'] = pitch_control(oracle, truth, heads, staves, exported)
                control = truth[:1] + truth[2:]
                data['injected_omission_with_ideal_boxes'] = evidence(truth, heads, control, 7)
                extra_control = truth + [(scaled.width * .8, scaled.height * .9)]
                data['injected_extra_with_ideal_boxes'] = evidence(truth, heads, extra_control, 7)
                if neural and case == 'plain' and variant == 'render-200':
                    started = perf_counter()
                    masks = neural(scaled)
                    data['neural'] = {'seconds': round(perf_counter() - started, 4),
                                      'heads': evidence(truth, masks, [], 7),
                                      'injected_omission': evidence(truth, masks, control, 7),
                                      'injected_extra': evidence(truth, masks, extra_control, 7),
                                      'pitch_control': pitch_control(oracle, truth, masks, staves, exported)}
                    if exported is not None:
                        data['neural']['natural'] = evidence(truth, masks, [point for point, _, _ in exported], 7)
                results[f'{font}-{case}'][variant] = data
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--copisteria', action='store_true', help='Run local Copisteria on each distinct preparation')
    modes.add_argument('--replay', type=Path, help='Use stored Copisteria exports after checking their input pixels')
    parser.add_argument('--public', type=Path, help='Authorized single-part reference MusicXML; engrave the first six measures')
    parser.add_argument('--natural-bars', type=int, metavar='N',
                        help='Only compare clean and degraded 200 DPI recognition of the first N public measures')
    parser.add_argument('--model', type=Path, help='Local scoredit-symbols-small.onnx; optionally compare its notehead masks')
    parser.add_argument('--recognize-degraded', action='store_true', help='Run Copisteria also on three low-contrast JPEG controls')
    args = parser.parse_args()
    if args.natural_bars is not None and (args.natural_bars < 1 or not args.public or
                                        not (args.copisteria or args.replay) or args.recognize_degraded):
        parser.error('--natural-bars requires N >= 1, --public, and --copisteria or --replay; omit --recognize-degraded')
    args.output.mkdir()
    result = (natural_excerpt(args.output.resolve(), args.public, args.natural_bars, args.replay, args.model)
              if args.natural_bars is not None else
              run(args.output.resolve(), args.copisteria or args.replay is not None, args.public, args.replay, args.model,
                  args.recognize_degraded))
    (args.output / 'results.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(args.output / 'results.json')
