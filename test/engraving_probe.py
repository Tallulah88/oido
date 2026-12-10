"""Compare documentary renderers on synthetic piano notation; no user data."""
import argparse
import json
from pathlib import Path
from xml.etree import ElementTree as ET

from import_score_test import ATTR


def fixture(second_staff):
    return f'''<score-partwise version="4.0">
<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">
<measure number="1">{ATTR}
<forward><duration>2</duration></forward>
<note id="n1"><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice>
<type>eighth</type><stem>up</stem><staff>1</staff><beam number="1">begin</beam></note>
<note id="n2"><pitch><step>G</step><octave>3</octave></pitch><duration>2</duration><voice>1</voice>
<type>eighth</type><stem>up</stem><staff>{second_staff}</staff><beam number="1">end</beam></note>
<note id="n3"><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><tie type="start"/>
<voice>1</voice><type>eighth</type><staff>1</staff><notations><tied type="start"/></notations></note>
<backup><duration>8</duration></backup><forward><duration>2</duration></forward>
<note id="n4"><pitch><step>C</step><octave>4</octave></pitch><duration>6</duration><voice>2</voice>
<type>quarter</type><dot/><stem>down</stem><staff>1</staff></note>
</measure><measure number="2"><print new-page="yes"/>
<note id="n5"><pitch><step>C</step><octave>4</octave></pitch><duration>8</duration><tie type="stop"/>
<voice>1</voice><type>half</type><staff>2</staff><notations><tied type="stop"/></notations></note>
</measure></part></score-partwise>'''


def verovio_probe():
    import verovio

    xmlid = '{http://www.w3.org/XML/1998/namespace}id'
    for staff in (1, 2):
        toolkit = verovio.toolkit()
        toolkit.setOptions({'breaks': 'encoded'})
        if not toolkit.loadData(fixture(staff)):
            raise RuntimeError('Verovio did not load the synthetic score')
        mei = ET.fromstring(toolkit.getMEI())
        pages = [ET.fromstring(toolkit.renderToSVG(i)) for i in range(1, toolkit.getPageCount() + 1)]
        print(json.dumps({'renderer': toolkit.getVersion(), 'staffOfSecondNote': staff,
                          'inlineBeams': [[n.get(xmlid) for n in beam.findall('.//{*}note')]
                                          for beam in mei.findall('.//{*}beam')],
                          'beamSpans': [[b.get('startid'), b.get('endid')] for b in mei.findall('.//{*}beamSpan')],
                          'renderedBeamSpans': sum('beamSpan' in n.get('class', '').split()
                                                   for page in pages for n in page.iter()),
                          'ties': [[t.get('startid'), t.get('endid')] for t in mei.findall('.//{*}tie')],
                          'svgTieGroupsByPage': [sum('tie' in n.get('class', '').split() for n in page.iter())
                                                 for page in pages],
                          'svgNoteIds': [n.get('id') for page in pages for n in page.iter()
                                         if 'note' in n.get('class', '').split()],
                          'spaces': len(mei.findall('.//{*}space')), 'rests': len(mei.findall('.//{*}rest'))}))


def osmd_probe(bundle):
    from playwright.sync_api import sync_playwright

    with sync_playwright() as playwright, playwright.chromium.launch(channel='msedge') as browser:
        page = browser.new_page()
        page.set_content('<div id="score" style="width:800px"></div>')
        page.add_script_tag(path=str(bundle.resolve()))
        for staff in (1, 2):
            result = page.evaluate('''async (xml) => {
                const element = document.getElementById('score');
                element.replaceChildren();
                const viewer = new opensheetmusicdisplay.OpenSheetMusicDisplay(element, {backend: 'svg'});
                await viewer.load(xml);
                viewer.render();
                const n = (selector) => element.querySelectorAll(selector).length;
                return {svgPages: n('svg'), svgBeams: n('.vf-beam'), svgTies: n('.vf-stavetie'),
                        svgNoteIds: [...element.querySelectorAll('.vf-stavenote')].map(note => note.id)};
            }''', fixture(staff))
            if not result['svgPages']:
                raise RuntimeError('OSMD produced no SVG')
            print(json.dumps({'renderer': 'OSMD', 'staffOfSecondNote': staff, **result}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--osmd-bundle', type=Path, help='Optional local browser bundle of the candidate release')
    args = parser.parse_args()
    verovio_probe()
    if args.osmd_bundle:
        osmd_probe(args.osmd_bundle)
