"""Offline OMR benchmark. Supply pinned public reference files separately; no private inputs."""

import argparse
from collections import Counter, defaultdict
from contextlib import closing
import json
from pathlib import Path
from random import Random
import subprocess
from time import monotonic
from types import SimpleNamespace

import pypdfium2
from PIL import ImageEnhance, ImageFilter
from pypdf import PdfReader

from import_score_test import ATTR, note
from omr_reference_probe import align_bars, compare, importer, render


def synthetic(path, seed, page_count):
    rng = Random(seed)
    compound = seed % 2 == 0
    stress = seed == 9
    pulse = 12 if stress else 4
    eighth = pulse // 2
    meter = '6</beats><beat-type>8' if compound else '4</beats><beat-type>4'
    attributes = (ATTR.replace('2</beats><beat-type>4', meter).replace('<fifths>0', f'<fifths>{seed % 5 - 2}')
                  .replace('<divisions>4', f'<divisions>{pulse}'))
    size = pulse * (3 if compound else 4)
    bars = []
    if stress:
        accidental = note('F4', pulse, 'quarter').replace('<octave>', '<alter>1</alter><octave>')
        bars.append(f'<measure number="0" implicit="yes">{attributes}{accidental}</measure>')
    for n in range(8 * page_count):
        pieces = ['<print new-page="yes"/>' if n and not n % 8 else '']
        if n == 0:
            pieces += [attributes,
                       '<direction><direction-type><metronome><beat-unit>quarter</beat-unit>'
                       '<per-minute>96</per-minute></metronome></direction-type><sound tempo="96"/></direction>',
                       '<barline location="left"><repeat direction="forward"/></barline>']
        elif n == 10:
            pieces.append('<attributes><clef number="1"><sign>F</sign><line>4</line></clef></attributes>')
        elif n == 12:
            pieces.append('<attributes><clef number="1"><sign>G</sign><line>2</line></clef></attributes>')
        if n % 8 == 2:
            pieces.append('<direction placement="below"><direction-type><dynamics><p/></dynamics></direction-type><staff>1</staff></direction>')
        if n % 8 == 4:
            pieces.append('<harmony><root><root-step>C</root-step></root><kind>minor</kind><staff>1</staff></harmony>')
        if n % 8 == 5:
            pieces.append('<note><grace/><pitch><step>D</step><octave>5</octave></pitch><voice>1</voice><type>eighth</type><staff>1</staff></note>')
        length = size // pulse
        for i in range(length):
            pitch = rng.choice(('C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'C5', 'D5', 'E5'))
            if stress and i == 0 and n % 8 == 0:
                triplet = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>'
                for j, member in enumerate(('C5', 'D5', 'E5')):
                    mark = ('<notations><tuplet type="start"/></notations>' if j == 0 else
                            '<notations><tuplet type="stop"/></notations>' if j == 2 else '')
                    pieces.append(note(member, pulse // 3, 'eighth', other=triplet + mark))
            elif i == 0 and n % 8 == 0:
                pieces.append(note(pitch, pulse, 'quarter', other='<notations><technical><fingering>2</fingering></technical></notations>'))
                pieces.append(note('F5', pulse, 'quarter').replace('<note>', '<note><chord/>'))
            elif i == 1 and n % 8 == 2:
                pieces.append(f'<note><rest/><duration>{pulse}</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>')
            elif i == 0 and n % 8 == 3:
                pieces.append(note(pitch, pulse, 'quarter', other='<notations><ornaments><trill-mark/></ornaments></notations>'))
            elif i == 0 and n % 8 == 6:
                pieces.append(note(pitch, pulse, 'quarter').replace('</note>', '<lyric><syllabic>single</syllabic><text>la</text></lyric></note>'))
            else:
                pieces.append(note(pitch, pulse, 'quarter'))
        pieces.append(f'<backup><duration>{size}</duration></backup>')
        for i in range(size // eighth):
            pieces.append(note(rng.choice(('C3', 'D3', 'E3', 'F3', 'G3', 'A3')), eighth, 'eighth', 2, 5))
        if n % 8 == 1:
            pieces.append(f'<backup><duration>{size}</duration></backup>')
            pieces.append(note('C3', size, 'half' if compound else 'whole', 2, 6, '<dot/>' if compound else ''))
        if n == 7:
            pieces.append('<barline location="right"><repeat direction="backward"/></barline>')
        bars.append(f'<measure number="{n + 1}">{"".join(pieces)}</measure>')
    path.write_text('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>'
                    f'<part id="P1">{"".join(bars)}</part></score-partwise>', encoding='utf-8')


def rasterize(pdf, folder, scan):
    images = []
    with pypdfium2.PdfDocument(pdf) as source:
        for index in range(len(source)):
            with closing(source[index]) as page, closing(page.render(scale=(240 if scan else 300) / 72)) as bmp:
                image = bmp.to_pil().convert('RGB')
                if scan:
                    image = ImageEnhance.Contrast(image.filter(ImageFilter.GaussianBlur(.65))).enhance(.54)
                    image = image.rotate(0.55, resample=3, expand=False, fillcolor=(224, 224, 224))
                path = folder / f'page-{index + 1:03}.png'
                image.save(path)
                images.append(path)
    return images


def independent_pages(images, engine, executable, folder):
    # Benchmark-only join of disjoint input pages; failures are counted, never hidden.
    root = importer.ET.Element('score-partwise')
    merged = importer.ET.SubElement(root, 'part', id='P1')
    failed = []
    for number, image in enumerate(images, 1):
        if engine == 'oemer':
            command = [executable, str(image), '-o', str(folder)]
        else:
            command = [executable, str(image)]
        output = image.with_suffix('.musicxml')
        try:
            with (folder / f'page-{number}.log').open('wb') as log:
                subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, timeout=180, check=True)
            score = importer.read_score(output if engine != 'oemer' else folder / output.name)
            parts = score.findall('part')
            if len(parts) != 1 or not parts[0].findall('measure'):
                raise ValueError(f'{len(parts)} parts, or no measures')
            merged.extend(parts[0].findall('measure'))
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, *importer.IMPORT_ERRORS) as exc:
            failed.append({'page': number, 'error': str(exc)})
    return root, failed


def model_notes(reference, draft):
    program = """
import fs from 'node:fs';
import { songPiece, validateSong } from './public/js/songs.js';
import { compilePiece } from './public/js/score.js';
const song = compilePiece(songPiece(validateSong(JSON.parse(fs.readFileSync(0, 'utf8')))));
const bars = Array.from({length: song.bars}, () => []);
const round = x => Math.round(x * 1e6);
for (const staff of song.staves) for (const e of staff.events) for (const n of e.notes) {
  bars[e.bar].push([round(e.inBar - (!e.bar && song.pickup ? song.barLens[0] - song.pickup : 0)),
    round(e.dur), staff.hand === 'right' ? 1 : 2, n.midi]);
}
console.log(JSON.stringify(bars));
"""
    compiled = subprocess.run(['node', '--input-type=module', '-e', program], cwd=importer.ROOT,
                              input=draft.read_bytes(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    observed = [list(map(tuple, bar)) for bar in json.loads(compiled.stdout)]
    _, bars = importer.musical_structure(reference)
    steps = dict(zip('CDEFGAB', (0, 2, 4, 5, 7, 9, 11)))
    expected = [[(round(at * 10**6), round(duration * 10**6), int(staff),
                  12 * (int(octave) + 1) + steps[step] + int(alter))
                 for at, duration, staff, _, step, alter, octave in bar if step in steps] for bar in bars]
    pairs = align_bars(expected, observed)
    return [sum((Counter(expected[i]) & Counter(observed[j])).total() for i, j in pairs),
            sum(map(len, expected)), sum(map(len, observed))]


def benchmark(case, folder, engines):
    name, split, scan, reference, page_count = case
    folder.mkdir()
    if reference is None:
        reference = folder / 'synthetic.musicxml'
        seed = int(name.rsplit('-', 1)[1])
        synthetic(reference, seed, page_count)
        settings = {'breaks': 'encoded', 'font': 'Leipzig' if seed % 2 else 'Bravura'}
    else:
        settings = None
    printed = folder / 'printed.pdf'
    pages = render(reference, printed, settings)
    if pages != len(PdfReader(printed).pages):
        raise ValueError('Renderer and PDF disagree on page count')
    images = rasterize(printed, folder, scan)
    source = printed
    if scan:
        from PIL import Image
        source = folder / 'scan.pdf'
        bitmaps = [Image.open(image) for image in images]
        try:
            bitmaps[0].save(source, save_all=True, append_images=bitmaps[1:], resolution=240, quality=77)
        finally:
            for bitmap in bitmaps:
                bitmap.close()
        images = rasterize(source, folder, False)
    expected = importer.read_score(reference)
    for engine, executable in engines.items():
        attempt = folder / engine
        attempt.mkdir()
        started = monotonic()
        failures = []
        report = {'warnings': [], 'measures': []}
        score = importer.ET.Element('score-partwise')
        options = SimpleNamespace(title=name, part=None, level=3, meter=None, key=None, pickup=None, tempo=None,
                                  pages=None, adaptive=True, exhaustive=engine == 'audiveris-all',
                                  audiveris=executable, review_source=True)
        try:
            if engine.startswith('audiveris'):
                if engine in ('audiveris-all', 'audiveris-budget'):
                    export = importer.adaptive_recognition(source, options, executable, attempt, report)
                else:
                    export, _ = importer.run_audiveris(source, None, executable, attempt, report=report)
                score = importer.read_score(export)
                failures = [{'page': p, 'error': 'no systems'} for p in report.get('failed_pages', [])]
            else:
                local_images = []
                for image in images:
                    target = attempt / image.name
                    target.write_bytes(image.read_bytes())
                    local_images.append(target)
                score, failures = independent_pages(local_images, engine, executable, attempt)
        except importer.IMPORT_ERRORS as exc:
            failures = [{'page': p, 'error': 'no systems'} for p in report.get('failed_pages', [])]
            failures.append({'error': str(exc)})
        elapsed = round(monotonic() - started, 2)
        importer.ET.ElementTree(score).write(attempt / 'evaluated.xml', encoding='utf-8')
        metrics = compare(expected, score)
        correct, reference_count, emitted = metrics['notes']
        imported = None
        try:
            model = importer.convert(score, options, {'warnings': [], 'measures': []})
            draft = attempt / 'draft.json'
            importer.write_json(draft, model)
            importer.validate(draft)
            imported = {'against_export': model_notes(score, draft), 'against_reference': model_notes(expected, draft)}
            blocker = None
        except importer.IMPORT_ERRORS as exc:
            blocker = str(exc)
        yield {'case': name, 'split': split, 'scan': scan, 'pages': pages, 'engine': engine,
               'seconds': elapsed, 'failures': failures, 'metrics': metrics, 'blocker': blocker,
               'systems': report.get('systems_per_page'), 'strategies': report.get('strategies'),
               'missing_notes': reference_count - correct, 'extra_notes': emitted - correct, 'compiled_notes': imported}


def summarize(rows):
    totals = defaultdict(lambda: [0] * 7)
    for row in rows:
        t = totals[row['split'], row['engine']]
        for i, n in enumerate([row['pages'], *row['metrics']['notes'], row['metrics']['exact_bars'],
                               row['metrics']['bars'][0], row['seconds']]):
            t[i] += n
    return [{'split': split, 'engine': engine, 'pages': p, 'exact_notes': tp, 'reference_notes': ref,
             'recognized_notes': out, 'precision': tp / out if out else None, 'recall': tp / ref if ref else None,
             'f1': 2 * tp / (out + ref) if out + ref else None, 'exact_bars': exact, 'reference_bars': bars,
             'seconds': round(seconds, 2)}
            for (split, engine), (p, tp, ref, out, exact, bars, seconds) in totals.items()]


def replay_budget(archive, references):
    """Apply the production stopping rule to saved exhaustive trials, without invoking a motor."""
    for line in (archive / 'results.jsonl').read_text(encoding='utf-8').splitlines():
        previous = json.loads(line)
        if previous['engine'] != 'audiveris-all':
            continue
        name = previous['case']
        workspace = archive / name
        reference = importer.read_score(references.get(name, workspace / 'synthetic.musicxml'))
        candidates = []
        elapsed = 0
        plan = ['vector']
        for mode in plan:
            folder = workspace / 'audiveris-all' / f'omr-{mode}'
            trial = json.loads((folder / 'revision.json').read_text(encoding='utf-8'))
            if mode == 'vector':
                if 'transcription_failed_pages' not in trial:
                    log = (folder / 'audiveris.log').read_text(encoding='utf-8', errors='replace')
                    trial['transcription_failed_pages'] = importer.transcription_failures(log, 'seleccion', trial['pages'])
                plan.extend(importer.recovery_modes(trial))
            entry = folder / trial['musicxml'] if trial.get('musicxml') else None
            score = importer.read_score(entry) if entry else importer.ET.Element('score-partwise')
            _, signature = importer.musical_structure(score)
            elapsed += trial['elapsed_seconds']
            candidates.append({'mode': mode, 'entry': entry, 'valid': trial['draft_valid'], 'report': trial,
                               'structure': trial['structure'], 'score': score, 'signature': signature})
            winner = importer.choose_recognition(candidates)
            if importer.usable_recognition(winner):
                break
        metrics = compare(reference, winner['score'])
        yield {'case': name, 'split': 'smoke' if name == 'mozart' else previous['split'], 'pages': previous['pages'],
               'engine': 'audiveris-budget-replay', 'mode': winner['mode'], 'seconds': round(elapsed, 2),
               'attempts': len(candidates), 'metrics': metrics}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--bach', required=True, type=Path)
    parser.add_argument('--mozart', required=True, type=Path)
    parser.add_argument('--homr')
    parser.add_argument('--oemer')
    parser.add_argument('--all-audiveris', action='store_true')
    parser.add_argument('--budget-audiveris', action='store_true')
    parser.add_argument('--no-vector', action='store_true', help='Skip the single-pass baseline')
    parser.add_argument('--replay-budget', type=Path, help='Re-use all saved trials in an exhaustive output directory')
    parser.add_argument('--quick', action='store_true', help='Public smoke cases only, not acceptance evidence')
    parser.add_argument('--split', choices=('tune', 'holdout', 'smoke', 'stress'))
    args = parser.parse_args()
    args.output.mkdir()
    if args.replay_budget:
        precomputed = list(replay_budget(args.replay_budget, {'bach': args.bach, 'mozart': args.mozart}))
        importer.write_json(args.output / 'replay.json', precomputed)
        print(json.dumps(summarize(precomputed), indent=2))
        raise SystemExit
    cases = [('bach', 'tune', False, args.bach, 0), ('mozart', 'smoke', False, args.mozart, 0)]
    if not args.quick:
        cases += [(f'original-{n}', 'tune' if n <= 4 else 'holdout', n in (2, 3, 6, 7), None, 4) for n in range(1, 9)]
        cases.append(('original-9', 'stress', False, None, 2))
    audiveris = importer.find_audiveris()
    engines = {} if args.no_vector else {'audiveris-vector': audiveris}
    if args.all_audiveris:
        engines['audiveris-all'] = audiveris
    if args.budget_audiveris:
        engines['audiveris-budget'] = audiveris
    if args.homr:
        engines['homr'] = args.homr
    if args.oemer:
        engines['oemer'] = args.oemer
    if not engines:
        parser.error('Select at least one engine.')
    rows = []
    with (args.output / 'results.jsonl').open('w', encoding='utf-8') as log:
        for case in cases:
            if args.split and case[1] != args.split:
                continue
            for row in benchmark(case, args.output / case[0], engines):
                rows.append(row)
                print(json.dumps(row, ensure_ascii=False), file=log, flush=True)
                print(row['case'], row['engine'], row['pages'], row['metrics']['notes'], row['seconds'], flush=True)
    print(json.dumps(summarize(rows), indent=2))
