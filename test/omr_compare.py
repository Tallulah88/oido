"""Benchmark Oído's three offline comparison adapters on a matched PDF/MusicXML pair."""
import argparse
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

from omr_reference_probe import compare, importer

spec = importlib.util.spec_from_file_location('score_compare', Path(importer.__file__).with_name('score-compare.py'))
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pdf', type=Path)
    parser.add_argument('reference', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    missing = [name for name, available in adapter.capabilities(importer).items() if not available]
    if missing:
        parser.error(f"Missing offline engines: {', '.join(missing)}")
    args.output.mkdir()
    reference = importer.read_score(args.reference)
    results = {}
    for engine in adapter.ENGINES:
        folder = args.output / engine
        folder.mkdir()
        options = SimpleNamespace(compare_engine=engine, pages=None, title=None, part=None, level=2,
                                  meter=None, key=None, pickup=None, tempo=None, review_source=True,
                                  override_header=True, compare_recognize=lambda *a: adapter.recognize(importer, *a))
        try:
            importer.make_draft(args.pdf.resolve(), options, folder.resolve())
        except (importer.ImportError, ValueError):
            pass  # The failed conversion and reason are recorded by make_draft.
        report = json.loads((folder / 'revision.json').read_text(encoding='utf-8'))
        result = {key: report.get(key) for key in ('image_sha256', 'recognition_seconds', 'pages',
                  'draft_valid', 'error', 'homr_header_candidates')}
        if report.get('musicxml'):
            result['musicxml'] = compare(reference, importer.read_score(folder / report['musicxml']))
        results[engine] = result
    hashes = [tuple(result['image_sha256'] or ()) for result in results.values()]
    if not hashes[0] or len(set(hashes)) != 1:
        raise ValueError('The three engines did not receive identical images.')
    (args.output / 'results.json').write_text(json.dumps(results, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
