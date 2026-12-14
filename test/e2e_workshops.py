"""Optional reading, inner pulse and production activities, using fixed draws on simulated MIDI."""
import json
from pathlib import Path
import subprocess
import tempfile

from playwright.sync_api import sync_playwright
from e2e_pieces import press

ROOT = Path(__file__).resolve().parent.parent


def open_task(page, ex, task, draw=.25):
    page.evaluate('n => { Math.random=()=>n; }',draw)
    menu=page.locator('#card-'+ex+' .workshop-pick')
    if not menu.evaluate('el=>el.open'):
        menu.locator('summary').click()
    menu.locator('select').select_option(task)
    menu.locator('[data-workshop]').click()
    page.wait_for_selector('#ws-begin')


def answer(page):
    page.click('#ws-begin')
    page.wait_for_function('() => document.querySelector("#ov-check")?.textContent.includes("Tu turno")')


def done(page):
    page.wait_for_selector('#ws-next')
    return page.inner_text('#ov-check')


def leave(page):
    page.click('#ws-stop')
    page.wait_for_selector('#home.active')


def workshops(page):
    page.evaluate("""() => {
        Object.assign(oido.store.data.settings,{fixedKey:'E',readingBpm:120,rhythmBpm:120});
        oido.store.save(true);
    }""")
    open_task(page,'functional','produce-2',.88)
    assert 'Sol♯' not in page.inner_text('#overlay-card')
    answer(page)
    press(page,[68])
    assert 'Sol♯' in done(page)
    assert page.evaluate('oido.store.data.exercises.functional.total')==0
    assert page.evaluate('oido.store.data.workshops.rows[0].ok')
    page.click('#ws-again')
    page.wait_for_function('() => document.querySelector("#ov-check").textContent.includes("Tu turno")')
    press(page,[67])
    done(page)
    assert page.evaluate('oido.store.data.workshops.rows.length')==1
    leave(page)
    open_task(page,'functional','minor',.1)
    answer(page)
    page.click('#ws-begin')
    page.wait_for_function('() => document.querySelector("#ov-check").textContent.includes("Tu turno")')
    press(page,[67])
    press(page,[69])
    assert 'Sol → La' in done(page)
    assert page.evaluate('oido.store.data.workshops.rows.at(-1).assisted')
    leave(page)
    summary=page.inner_text('[data-workshop-summary="functional"]')
    assert '1 con ayuda' in summary and '0/0' not in summary,summary
    open_task(page,'rhythm','pulse-1')
    page.click('#ws-begin')
    page.click('#ws-interrupt')
    assert 'pausa' in page.inner_text('#ov-check')
    assert page.evaluate('oido.store.data.workshops.rows.length')==2
    leave(page)
    open_task(page,'rhythm','pulse-1')
    answer(page)
    page.evaluate("""async () => {
        let start=performance.now()+240;
        for (const beat of [0,1,3]) {
          await new Promise(ok=>setTimeout(ok,Math.max(0,start+beat*500-performance.now())));
          oido.midi.simulate('noteon',{note:60,vel:80});
          oido.midi.simulate('noteoff',{note:60});
        }
    }""")
    assert 'Reentrada' in done(page)
    assert page.evaluate('oido.store.data.workshops.rows.at(-1).facets.return')==1
    leave(page)
    open_task(page,'rhythm','silence')
    assert not page.locator('#ws-score svg').count()
    page.click('#ws-begin')
    page.click('[data-answer="0"]')
    assert 'hueco está en A' in done(page)
    assert page.locator('#ws-score svg').count()==2
    leave(page)
    open_task(page,'reading','read-treble-rest')
    assert 'Primera lectura' in page.inner_text('#ws-kind')
    assert not page.locator('#ws-score .note-label').count()
    page.click('#ws-model')
    page.wait_for_selector('#ws-begin')
    assert 'preparada' in page.inner_text('#ws-kind')
    answer(page)
    page.evaluate("""async () => {
        const {shortReading} = await import('./js/short-reading.js');
        const c = shortReading(1+2**29,'treble','rest').compiled;
        let start=performance.now()+200;
        for (const {beat,notes} of c.perf) {
          await new Promise(ok=>setTimeout(ok,Math.max(0,start+beat*500-performance.now())));
          for(const note of notes) {
            oido.midi.simulate('noteon',{note,vel:80});
            oido.midi.simulate('noteoff',{note});
          }
        }
    }""")
    assert 'Alturas 100 %' in done(page)
    assert page.evaluate('oido.store.data.workshops.rows.at(-1).assisted')
    leave(page)
    page.evaluate('oido.store.save(true)')
    page.wait_for_function('() => !oido.store.inFlight && !oido.store.pending')
    page.reload()
    page.wait_for_selector('#btn-resume')
    assert 'Taller' in page.inner_text('#btn-resume')
    assert page.evaluate('oido.store.data.workshops.rows.length')==5
    assert page.evaluate('oido.store.data.exercises.reading.total')==0
    page.evaluate('Math.random=()=>.25')
    page.click('#btn-resume')
    page.wait_for_selector('#ws-begin')
    assert 'Frase practicada' in page.inner_text('#ws-kind')
    page.keyboard.press('Escape')
    page.wait_for_selector('#home.active')
    assert page.evaluate('oido.store.data.workshops.rows.length')==5


def run(url, directory, check):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True,
                                     args=['--mute-audio', '--autoplay-policy=no-user-gesture-required'])
        ctx = browser.new_context()
        ctx.add_init_script("""Object.defineProperty(navigator,'requestMIDIAccess',
            {configurable:true,value:async()=>({inputs:new Map(),outputs:new Map()})})""")
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda error: (errors.append(str(error)), print('Page error', error, flush=True)))
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.samples?.ready && document.querySelector("#card-songs")')
        check(page)
        assert not errors, errors
        browser.close()


def isolated(check):
    with tempfile.TemporaryDirectory(prefix='oido-workshops-') as tmp:
        songs = Path(tmp) / 'songs'
        songs.mkdir()
        (songs / 'solo.json').write_text(json.dumps(dict(title='Cuatro', id=8362, format=3, level=1,
                                                         bpm=180, rh='C4q D4q E4q F4q')), encoding='utf-8')
        (songs / 'visitas.json').write_text(json.dumps(dict(title='Visitas', id=8363, format=3, level=1,
            bpm=240, rh='C4q D4q E4q F4q | G4q A4q B4q C5q | C4w', lh='C3w | G2w | C3w',
            repeats=[{'from': 1, 'to': 2, 'times': 2, 'explicitStart': True}],
            sections=[{'name': 'Tema', 'from': 1, 'to': 2}]
        )), encoding='utf-8')
        server = subprocess.Popen(['node', str(ROOT/'server.mjs'), '--port', '0', '--no-pianoteq',
                                   '--data-dir', tmp, '--assets-dir', str(Path(tmp) / 'assets')],
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
        try:
            url = next(line.strip().split('Oído at ')[1] for line in server.stdout if 'Oído at ' in line)
            run(url, Path(tmp), check)
        finally:
            server.terminate()
            server.wait(timeout=10)

if __name__ == '__main__':
    isolated(workshops)
    print('Short workshops OK')
