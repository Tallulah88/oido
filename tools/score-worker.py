"""Private subprocess protocol for the Oído import panel."""
import argparse
import contextlib
import importlib.util
import json
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location('import_score', Path(__file__).with_name('import-score.py'))
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)


def run(action, directory, value):
    source = next(p for p in directory.iterdir()
                  if p.stem == 'source' and p.suffix in ('.pdf', '.xml', '.musicxml', '.mxl'))
    if action in ('inspect', 'page'):
        if source.suffix != '.pdf':
            importer.read_score(source)
            return {'pages': 0}
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(source) as pdf:
            if action == 'inspect':
                return {'pages': len(pdf)}
            number = int(value)
            if not 1 <= number <= len(pdf):
                raise ValueError('Página fuera del documento.')
            with contextlib.closing(pdf[number - 1]) as page:
                with contextlib.closing(page.render(scale=min(2, 1000 / max(page.get_size())))) as bitmap:
                    bitmap.to_pil().save(directory / f'page-{number}.png')
            return {}
    job = json.loads((Path(value) / 'job.json').read_text(encoding='utf-8'))
    workspace = Path(value)
    options = argparse.Namespace(**job, audiveris=importer.find_audiveris(), pickup=None,
                                 review_source=source.suffix != '.pdf')
    importer.make_draft(source, options, workspace)
    return {}


try:
    action, folder, *extra = sys.argv[1:]
    print(json.dumps(run(action, Path(folder), extra[0] if extra else None), ensure_ascii=True))
except Exception as exc:
    print(json.dumps({'error': str(exc)}, ensure_ascii=True))
    sys.exit(1)
