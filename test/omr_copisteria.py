"""Local bench adapter: rasterize a PDF and assemble Copisteria's per-page output."""
import argparse
from contextlib import closing
import os
from pathlib import Path
import subprocess
import sys
from xml.etree import ElementTree as ET

import pypdfium2


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pdf', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--checkout', required=True, type=Path)
    parser.add_argument('--device', choices=('cpu', 'cuda'), default='cpu')
    args = parser.parse_args()
    output = args.output.resolve()
    checkout = args.checkout.resolve()
    pages = output.parent / 'copisteria-pages'
    pages.mkdir()
    images = []
    with pypdfium2.PdfDocument(args.pdf) as document:
        for index in range(len(document)):
            with closing(document[index]) as page, closing(page.render(scale=300 / 72)) as image:
                dest = pages / f'page-{index + 1:03d}.png'
                image.to_pil().save(dest)
                images.append(dest)
    subprocess.run([sys.executable, '-m', 'copisteria.pipeline', *map(str, images), '--out', str(pages),
                    '--device', args.device], cwd=checkout, env={**os.environ, 'PYTHONUTF8': '1',
                    'PYTHONPATH': str(checkout / 'src')}, check=True)
    root = None
    for page, image in enumerate(images, 1):
        current = ET.parse(image.with_suffix('.musicxml')).getroot()
        parts = current.findall('part')
        measures = parts[0].findall('measure') if len(parts) == 1 else []
        if current.tag != 'score-partwise' or not measures or not any(m.find('note') is not None for m in measures):
            raise ValueError(f'Page {page} has no unambiguous piano export; inspect the page output.')
        if root is None:
            root = current
        else:
            # Page order is known; this join is for scoring, not a continuity claim.
            first_print = measures[0].find('print')
            if first_print is None:
                first_print = ET.Element('print')
                measures[0].insert(0, first_print)
            first_print.set('new-page', 'yes')
            root.find('part').extend(measures)
    if root is None:
        raise ValueError('The PDF contains no pages.')
    with output.open('xb') as stream:
        ET.ElementTree(root).write(stream, encoding='utf-8', xml_declaration=True)


if __name__ == '__main__':
    main()
