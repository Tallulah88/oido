"""JSON song import in Edge. Reject unsupported files, preview and listen, preserve identity, undo, drop, paste and download the kit.
python test/e2e_song_import.py [--headed]
"""
import argparse
import io
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from browser_lab import edge, isolated_context
from playwright.sync_api import sync_playwright
import fixtures

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'test' / 'out'
OUT.mkdir(exist_ok=True)
sys.stdout.reconfigure(encoding='utf-8')

NOCHE = {'title': 'Noche de paz', 'composer': 'Franz Gruber', 'arranger': 'Prueba', 'level': 1, 'key': 'C', 'time': [3, 4], 'bpm': 72,
         'rh': 'G4q. A4e G4q | E4h. | G4q. A4e G4q | E4h.', 'lh': 'C3h. | C3h. | C3h. | C3h.'}
VERSION = {**NOCHE, 'rh': 'G4q. A4e G4q | E4h. | G4q. A4e G4q | E4h.', 'lh': '[C3 G3]h. | C3h. | [C3 G3]h. | C3h.',
           'notes': 'Revisada con el PDF.'}
BROKEN = {'title': 'Rota', 'key': 'C', 'time': [4, 4], 'bpm': 80, 'rh': 'C4q D4q | E4w', 'lh': 'C3w | C3w'}
EXAMPLE = ROOT / 'docs' / 'ia' / 'ejemplos' / '05-expresion-swing-pedal.json'
FORMAT3_EXAMPLE = ROOT / 'docs' / 'ia' / 'ejemplos' / '06-ligaduras-opcionales-y-cierre-libre.json'
PDF = b'%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'


def song_options(page):
    return page.evaluate('[...document.querySelectorAll("[data-song] option")].map(o => ({id: +o.value, text: o.textContent}))')


def cards(page):
    return page.evaluate('''[...document.querySelectorAll('.song-import-item')].map(li => ({
        key: li.dataset.key ?? null, state: li.dataset.state, text: li.innerText,
        choice: li.querySelector('[data-choice]')?.value ?? null }))''')


def run(url, data, headed=False):
    errors = []
    with sync_playwright() as p:
        browser = edge(p, headed)
        ctx = isolated_context(browser, viewport={'width': 1280, 'height': 900}, accept_downloads=True)
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.goto(url)
        page.wait_for_function('() => window.oido && document.querySelector("#card-songs")')
        noche_id = next(o['id'] for o in song_options(page) if o['text'].startswith('Noche de paz'))

        # The AI kit is one click away on the songs card.
        with page.expect_download() as dl:
            page.click('#card-songs a[href="/api/ai-kit"]')
        kit = zipfile.ZipFile(io.BytesIO(Path(dl.value.path()).read_bytes()))
        names = kit.namelist()
        assert {'Oido-especificacion-IA.md', 'oido-validar.mjs', 'Prompt-transcripcion.txt', 'VERSION.json'} <= set(names), names
        assert any(n.startswith('ejemplos/') for n in names)
        version = json.loads(kit.read('VERSION.json'))
        assert version['formato'] == 3 and version['formatosAceptados'] == [1, 2, 3], version

        # Reject mixed selections before processing the JSON batch.
        page.get_by_role('button', name='Importar canciones (JSON)').click()
        page.wait_for_selector('#song-import[open]')
        folder = Path(data) / 'in'
        folder.mkdir()
        (folder / 'noche-de-paz-revisada.json').write_text(json.dumps(VERSION, ensure_ascii=False), encoding='utf-8')
        (folder / 'rota.json').write_text(json.dumps(BROKEN), encoding='utf-8')
        (folder / EXAMPLE.name).write_text(EXAMPLE.read_text(encoding='utf-8'), encoding='utf-8')
        (folder / FORMAT3_EXAMPLE.name).write_text(FORMAT3_EXAMPLE.read_text(encoding='utf-8'), encoding='utf-8')
        (folder / '05-expresion-swing-pedal.pdf').write_bytes(PDF)
        page.set_input_files('[data-song-import-files]', [str(folder / EXAMPLE.name), str(folder / '05-expresion-swing-pedal.pdf')])
        page.wait_for_function('() => document.querySelector("[data-song-import-message]").textContent.includes("Solo se importan")')
        assert page.locator('.song-import-item').count() == 0
        assert page.locator('[data-asset],[data-pages]').count() == 0
        page.set_input_files('[data-song-import-files]', [str(folder / n) for n in ['noche-de-paz-revisada.json', 'rota.json', EXAMPLE.name, FORMAT3_EXAMPLE.name]])
        page.wait_for_function('() => document.querySelectorAll(".song-import-item:not([data-state=checking])").length === 4')
        found = cards(page)
        assert [c['state'] for c in found] == ['ok', 'error', 'ok', 'ok'], found
        assert found[0]['choice'] == 'update:noche.json', found[0]
        assert 'Otra versión de «Noche de paz»' in found[0]['text']
        assert 'compás 1' in found[1]['text'] and 'dura 2 pulsos' in found[1]['text'], found[1]['text']
        for feature in ['Swing', 'Pedal', 'Arpegio entre los dos pentagramas', 'Notas opcionales']:
            assert feature in found[2]['text'], feature
        for feature in ['Ligaduras entre notas opcionales y obligatorias', 'Paréntesis editoriales', 'Final libre dentro del compás', 'Acorde de cierre extendido']:
            assert feature in found[3]['text'], feature
        assert page.inner_text('[data-song-import-count]').startswith('3 para importar')

        # Look and listen before deciding.
        page.click('.song-import-item[data-key="3"] [data-preview]')
        page.wait_for_selector('[data-svg="3"] svg')
        assert page.locator('[data-svg="3"] .pedal-down').count() >= 2
        assert page.locator('[data-svg="3"] .arpeggio-joint').count() == 1
        assert page.locator('[data-svg="3"] .optional-note').count() >= 1
        page.click('[data-play="3"]')
        page.wait_for_function('() => document.querySelector("[data-play=\'3\']").textContent.includes("Parar")')
        page.click('[data-play="3"]')
        page.wait_for_function('() => document.querySelector("[data-play=\'3\']").textContent.includes("Escuchar")')
        format3_key = found[3]['key']
        page.click(f'.song-import-item[data-key="{format3_key}"] [data-preview]')
        page.wait_for_selector(f'[data-svg="{format3_key}"] svg')
        assert page.locator(f'[data-svg="{format3_key}"] .editorial-parenthetical').count() >= 1
        assert page.locator(f'[data-svg="{format3_key}"] .free-ending').count() == 2
        page.screenshot(path=OUT / 'song-import-batch.png', full_page=False)
        assert page.evaluate('() => document.querySelector("#song-import").scrollWidth <= document.querySelector("#song-import").clientWidth + 1')

        page.click('[data-song-import-install]')
        page.wait_for_selector('.song-import-done')
        done = page.inner_text('.song-import-done')
        assert '3 canciones importadas' in done and 'actualizada (se conserva el progreso)' in done, done
        page.screenshot(path=OUT / 'song-import-done.png')
        new = next(o for o in song_options(page) if o['text'].startswith('Expresión, swing y pedal'))
        assert next(o['id'] for o in song_options(page) if o['text'].startswith('Noche de paz')) == noche_id, 'the update keeps the id'
        saved = json.loads((Path(data) / 'songs' / 'noche.json').read_text(encoding='utf-8'))
        assert saved['lh'] == VERSION['lh']

        # Practice keeps working without any link to an external document.
        page.click(f'[data-practice="{new["id"]}"]')
        page.wait_for_selector('#song-import', state='hidden')
        assert page.input_value('[data-song]') == str(new['id'])
        page.locator('#card-songs').screenshot(path=OUT / 'song-import-card.png')
        assert page.locator('#card-songs .song-originals, a[href*="song-library/asset"]').count() == 0
        assert not (Path(data) / 'song-assets').exists()
        page.select_option('[data-song-key]', 'D')
        page.click('[data-song-restore]')
        assert page.locator('#card-songs [data-practice-setting="songRepeats"]').count() == 0  # no repeats in this example

        # Undo the whole import: the version goes back, the new song leaves the library.
        page.get_by_role('button', name='Importar canciones (JSON)').click()
        page.wait_for_selector('#song-import[open]')
        page.click('[data-song-import-history] summary')
        page.once('dialog', lambda d: d.accept())
        page.click('[data-song-import-log] [data-reverse]')
        page.get_by_text('Importación deshecha', exact=True).wait_for(timeout=5000)
        page.click('[data-song-import-close]')
        assert json.loads((Path(data) / 'songs' / 'noche.json').read_text(encoding='utf-8')) == NOCHE

        # JSON dropped on the home screen opens the import with it; a pasted JSON (inside a ``` block) works too.
        page.reload()
        page.wait_for_function('() => window.oido && document.querySelector("#card-songs")')
        assert not any(o['text'].startswith('Expresión, swing y pedal') for o in song_options(page))
        page.evaluate('''text => {
            const dt = new DataTransfer();
            dt.items.add(new File([text], 'soltada.json', { type: 'application/json' }));
            document.querySelector('#home').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        }''', EXAMPLE.read_text(encoding='utf-8'))
        page.wait_for_selector('#song-import[open] .song-import-item[data-state="ok"]')
        page.click('[data-song-import-paste-box] summary')
        page.fill('[data-song-import-paste]', '```json\n' + json.dumps({**NOCHE, 'title': 'Pegada', 'arranger': 'Otra'}) + '\n```')
        page.click('[data-song-import-paste-add]')
        page.wait_for_function('() => document.querySelectorAll(".song-import-item[data-state=ok]").length === 2')
        assert 'Se han quitado las marcas' in page.text_content('#song-import')
        page.set_viewport_size({'width': 700, 'height': 900})
        page.wait_for_timeout(200)
        page.screenshot(path=OUT / 'song-import-narrow.png')
        assert page.evaluate('() => document.querySelector("#song-import").scrollWidth <= document.querySelector("#song-import").clientWidth + 1'), 'dialog overflows at 700px'
        page.click('[data-song-import-install]')
        page.wait_for_selector('.song-import-done')
        assert '2 canciones importadas' in page.inner_text('.song-import-done')
        page.click('[data-song-import-close]')
        # A manual, byte-identical rename remains independent until the user chooses the history.
        before = Path(data) / 'songs' / 'noche.json'
        after = before.with_name('traslado.json')
        original = before.read_bytes()
        before.rename(after)
        page.reload()
        page.wait_for_selector('#card-songs')
        def current_id():
            return next(o['id'] for o in song_options(page) if o['text'].startswith('Noche de paz'))
        detached=current_id()
        assert detached!=noche_id
        page.click('[data-song-import]')
        page.click('[data-song-import-history] summary')
        for action,wanted in [('Recuperar historial',noche_id),('Deshacer asociación',detached)]:
            page.once('dialog',lambda d:d.accept())
            page.get_by_role('button',name=action).click()
            page.wait_for_function("""n=>[...document.querySelectorAll('[data-song] option')].some(
                e=>e.textContent.startsWith('Noche de paz') && +e.value===n)""",arg=wanted,timeout=5000)
            assert current_id()==wanted
            assert after.read_bytes()==original and not before.exists()
        browser.close()
    unexpected = [e for e in errors if 'favicon' not in e]
    assert not unexpected, unexpected
    print('SONG IMPORT E2E OK: JSON-only batch, preview, playback, update keeping id, undo, drop, paste and reversible associations')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--headed', action='store_true')
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='oido-e2e-import-') as data:
        (Path(data) / 'songs').mkdir()
        (Path(data) / 'songs' / 'noche.json').write_text(json.dumps(NOCHE, ensure_ascii=False), encoding='utf-8')
        extra = []
        if not fixtures.private_assets_present():
            fixtures.make_assets(Path(data) / 'assets')
            extra = ['--assets-dir', str(Path(data) / 'assets')]
        server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--port', '0', '--no-pianoteq', '--data-dir', data, *extra],
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
        try:
            url = None
            for _ in range(20):
                line = server.stdout.readline()
                if 'Oído at ' in line:
                    url = line.strip().split('Oído at ')[1]
                    break
            if not url:
                raise RuntimeError('Isolated server did not start')
            run(url, data, options.headed)
        finally:
            server.terminate()
            server.wait(10)
