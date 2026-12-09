"""Evaluate explicitly configured offline OMR commands on a local PDF manifest."""
import argparse
import json
from pathlib import Path
import subprocess
from time import monotonic
from types import SimpleNamespace

from pypdf import PdfReader, PdfWriter
from pypdf.errors import PdfReadError

from omr_benchmark import model_notes
from omr_reference_probe import compare, importer


def selected_pdf(source, selection, destination):
    pdf = PdfReader(source)
    pages = importer.parse_pages(selection, len(pdf.pages)) if selection else range(1, len(pdf.pages) + 1)
    writer = PdfWriter()
    for number in pages:
        writer.add_page(pdf.pages[number - 1])
    writer.write(destination)
    return len(pages)


def evaluate(pdf, folder, engine, title, reference, timeout):
    folder.mkdir()
    xml = folder / 'export.musicxml'
    diagnostics = {'warnings': [], 'measures': []}
    row = {'engine': engine['name'], 'draft_valid': False, 'metrics': None, 'error': None}
    options = SimpleNamespace(title=title, part=None, level=3, meter=None, key=None, pickup=None,
                              tempo=None, pages=None, review_source=True)
    start = monotonic()
    try:
        if engine['command']:
            with (folder / 'recognizer.log').open('wb') as log:
                command = [item.replace('{pdf}', str(pdf)).replace('{out}', str(xml)) for item in engine['command']]
                subprocess.run(command, cwd=folder, stdout=log, stderr=subprocess.STDOUT, timeout=timeout, check=True)
        elif engine['name'] == 'audiveris-vector':
            xml, _ = importer.run_audiveris(pdf, None, importer.find_audiveris(), folder, report=diagnostics)
        else:
            xml = importer.adaptive_recognition(pdf, options, importer.find_audiveris(), folder, diagnostics)
        row['recognition_seconds'] = round(monotonic() - start, 3)
        score = importer.read_score(xml)
        row['parts'] = len(score.findall('part'))
        if reference is not None and row['parts'] == 1:
            row['metrics'] = compare(reference, score)
        draft = folder / 'draft.json'
        importer.write_json(draft, importer.convert(score, options, diagnostics))
        importer.validate(draft)
        row['draft_valid'] = True
        if reference is not None:
            row['model_notes'] = model_notes(reference, draft)
    except (*importer.IMPORT_ERRORS, subprocess.SubprocessError) as error:
        row['error'] = str(error)
    row.setdefault('recognition_seconds', round(monotonic() - start, 3))
    row['warning_count'] = len(diagnostics['warnings'])
    importer.write_json(folder / 'diagnostics.json', diagnostics)
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('output', type=Path, help='New private directory outside the repository')
    parser.add_argument('--commands', type=Path, help='JSON object mapping engine names to trusted local argv arrays')
    parser.add_argument('--references', type=Path, help='Optional directory with matching <name>.musicxml references')
    parser.add_argument('--skip-audiveris', action='store_true')
    parser.add_argument('--audiveris-mode', choices=('budget', 'vector'), default='budget')
    parser.add_argument('--external-timeout', type=int, default=300)
    args = parser.parse_args()
    output = args.output.resolve()
    if output.is_relative_to(importer.ROOT.resolve()):
        parser.error('Choose an output directory outside the repository.')
    engines = [] if args.skip_audiveris else [{'name': f'audiveris-{args.audiveris_mode}', 'command': None}]
    if args.commands:
        commands = json.loads(args.commands.read_text(encoding='utf-8-sig'))
        if not isinstance(commands, dict):
            parser.error('Commands must be a JSON object.')
        for name, command in commands.items():
            if (name.startswith('audiveris-') or not importer.valid_name(name) or not isinstance(command, list)
                    or not command or not all(isinstance(item, str) for item in command)
                    or not Path(command[0]).is_absolute() or not all(any(tag in item for item in command)
                                                                    for tag in ('{pdf}', '{out}'))):
                parser.error(f'Invalid command for {name}: use an absolute executable and {{pdf}} and {{out}} arguments.')
            engines.append({'name': name, 'command': command})
    if not engines or args.external_timeout < 1:
        parser.error('Choose at least one engine and a positive timeout.')
    entries = list(importer.batch_entries(args.manifest))
    if any(suffix.suffix.lower() != '.pdf' for _, _, suffix, _ in entries):
        parser.error('Only PDF entries are supported.')
    output.mkdir()
    with (output / 'results.jsonl').open('w', encoding='utf-8') as results:
        for name, title, source, selection in entries:
            folder = output / name
            folder.mkdir()
            pdf = folder / 'selected.pdf'
            try:
                page_count = selected_pdf(source, selection, pdf)
            except (OSError, PdfReadError, ValueError) as error:
                row = {'case': name, 'stage': 'preparation', 'error': str(error)}
                print(json.dumps(row, ensure_ascii=False), file=results, flush=True)
                print(f'{name}: PDF preparation failed; see results.jsonl', flush=True)
                continue
            ground_truth = args.references / f'{name}.musicxml' if args.references else None
            reference = importer.read_score(ground_truth) if ground_truth and ground_truth.is_file() else None
            for engine in engines:
                row = evaluate(pdf, folder / engine['name'], engine, title, reference, args.external_timeout)
                row.update(case=name, pages=page_count, has_reference=reference is not None)
                print(json.dumps(row, ensure_ascii=False), file=results, flush=True)
                print(f'{name} {engine["name"]}: {row["recognition_seconds"]} s; '
                      f'{"draft ready for review" if row["draft_valid"] else "blocked"}', flush=True)


if __name__ == '__main__':
    main()
