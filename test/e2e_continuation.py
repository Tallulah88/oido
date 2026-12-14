"""End-to-end return to a specific route and unscored work on a link. Synthetic data only."""
import json
from pathlib import Path
import subprocess
import tempfile

from playwright.sync_api import sync_playwright
from e2e_songs import choose_song, home, start
from e2e_pieces import press, report, set_select, wait_phase

ROOT = Path(__file__).resolve().parent.parent


def persist(page):
    page.evaluate('() => oido.store.save(true)')
    page.wait_for_function('() => !oido.store.pending && !oido.store.inFlight')
    page.reload()
    page.wait_for_selector('#card-songs')


def complete(page, wrong):
    page.evaluate("""wrong => {
      const t=oido.trainer;
      t.q.source='midi';
      t.take.played=t.take.compiled.perf.map((e,i)=>({t:1000+60000*e.beat/t.take.bpm,midi:e.notes[0]+(wrong && i===4 ? 1:0)}));
      return t.finishTake();
    }""", wrong)
    return report(page)


def visit(page):
    return page.evaluate("""() => {
        const {q,take}=oido.trainer, m=q.material;
        return [q.item,m.hand,m.section.id,m.tempo,m.transport.key,m.transport.semitones,
            q.route.bars.map(b=>b.visit),take.mode,!!take.click,!!take.accomp,!!take.guide];
    }""")


def continuity(page, directory):
    assert not page.locator('#btn-resume').count()
    page.click('#btn-open-songs')
    assert page.evaluate('document.activeElement.matches("[data-song]")')
    choose_song(page, 8363)
    for name, value in [('songHand','right'),('songSection','0v2'),('songMode','tempo'),('songTempo','80')]:
        set_select(page, f'[data-practice-setting="{name}"]', value)
    page.locator('[data-practice-setting="songClick"]').uncheck()
    page.select_option('[data-song-key]', 'D')
    start(page)
    expected = [8363, 'right', '0v2', 80, 'D', 2, [2,2], 'tempo', False, True, False]
    assert visit(page) == expected, visit(page)
    r = complete(page, True)
    assert any('Ensayar enlace' in b for b in r['buttons']), r
    evidence = 'oido.store.data.exercises.songs.total'
    assert page.evaluate(evidence) == 1
    page.get_by_role('button', name='Ensayar enlace').click()
    wait_phase(page, 'answering')
    assert page.evaluate("oido.trainer.take.purpose === 'bridge' && !oido.trainer.take.scored")
    for notes in page.evaluate('oido.trainer.take.compiled.perf.map(p=>p.notes)'):
        press(page, notes)
    assert 'Ensayo del enlace' in report(page)['title']
    assert page.evaluate(evidence) == 1
    page.get_by_role('button', name='Volver al pasaje original').click()
    wait_phase(page, 'answering')
    assert visit(page) == expected, visit(page)
    assert complete(page, False)['title'].startswith('✓')
    assert page.evaluate(evidence) == 2
    home(page)
    # A home preview of the same edition breaks the cold interval, but creates no trial.
    page.evaluate("""() => {
        const d=oido.store.data, k=d.exercises.songs.trials.at(-1).trace.material;
        const seen=d.ledger.exposures[k]; seen.at-=86400000*8; seen.day='2026-01-01';
    }""")
    before=page.evaluate('oido.store.data.ledger.checks.length')
    page.locator('.song-preview summary').click()
    page.wait_for_function("""() => {
        const d=oido.store.data, k=d.exercises.songs.trials.at(-1).trace.material;
        return Date.now()-d.ledger.exposures[k].at<10000;
    }""")
    assert before==page.evaluate('oido.store.data.ledger.checks.length')
    assert page.evaluate(evidence)==2
    page.locator('.song-preview summary').click()
    choose_song(page, 0)
    set_select(page, '[data-practice-setting="songMode"]','study')
    persist(page)
    assert page.locator('[data-song]').input_value() == '0'
    assert 'Visitas' in page.inner_text('#btn-resume')
    assert len(page.evaluate('oido.store.data.passages[0].takes')) == 2
    for width,height in [(320,700),(1366,768)]:
        page.set_viewport_size(dict(width=width,height=height))
        size = page.evaluate("""() => ({
            resume:document.querySelector('#btn-resume').getBoundingClientRect().bottom,
            songs:document.querySelector('#btn-open-songs').getBoundingClientRect().bottom,
            width:document.documentElement.scrollWidth})""")
        print(width, size, flush=True)
        assert size['resume'] <= height and size['songs'] <= height, size
    page.click('#btn-resume')
    wait_phase(page, 'answering')
    assert visit(page) == expected, visit(page)
    press(page, [62])
    home(page)
    persist(page)
    assert page.locator('[data-song]').input_value() == '0'
    assert 'principio' in page.inner_text('#btn-resume')
    assert page.evaluate(evidence) == 2
    page.click('#btn-resume')
    wait_phase(page, 'answering')
    assert visit(page) == expected[:7]+['study',False,False,False], visit(page)
    assert page.evaluate('oido.trainer.take.follower.i') == 0
    home(page)
    song = directory / 'songs' / 'visitas.json'
    row = json.loads(song.read_text(encoding='utf-8'))
    row['title'] = 'Otro nombre'
    song.write_text(json.dumps(row), encoding='utf-8')
    persist(page)
    assert 'Otro nombre' in page.inner_text('#btn-resume')
    row['rh'] = row['rh'].replace('C4q','E4q')
    song.write_text(json.dumps(row), encoding='utf-8')
    persist(page)
    assert not page.locator('#btn-resume').count()
    assert page.locator('#home-plan-note').is_visible()
    assert page.evaluate(evidence) == 2


def run(url, directory):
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
        continuity(page, directory)
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='oido-continuity-') as tmp:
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
            run(url, Path(tmp))
            print('Continuation and bridge practice OK')
        finally:
            server.terminate()
            server.wait(timeout=10)
