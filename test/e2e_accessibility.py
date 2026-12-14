"""Visible feedback, musical reading aid and input ownership. Synthetic data only."""
import json
from pathlib import Path
import subprocess
import tempfile

from playwright.sync_api import sync_playwright
from e2e_songs import choose_song, home, start
from e2e_pieces import press, report, set_select, wait_phase

ROOT = Path(__file__).resolve().parent.parent


def input_ownership(page):
    page.evaluate("""() => {
        window.moves=[];
        for (const type of ['noteon','noteoff']) oido.midi.addEventListener(type, ev=>moves.push([type,ev.detail.note]));
    }""")
    # Real pointer up also generates lostpointercapture.
    key = page.locator('#kb [data-note="60"]')
    key.click(position=dict(x=4, y=8))
    assert page.evaluate('moves.splice(0)') == [['noteon',60],['noteoff',60]]
    key.focus()
    page.keyboard.down('Enter')
    page.keyboard.down('Enter')
    page.keyboard.down('Space')
    page.keyboard.up('Enter')
    assert page.evaluate('moves.splice(0)') == [['noteon',60]]
    page.keyboard.up('Space')
    assert page.evaluate('moves.splice(0)') == [['noteoff',60]]
    page.keyboard.down('q')
    key.click(position=dict(x=5, y=8))
    page.keyboard.down('q')
    assert page.evaluate('moves.splice(0)') == [['noteon',60]]
    page.keyboard.up('q')
    assert page.evaluate('moves.splice(0)') == [['noteoff',60]]
    point = key.bounding_box()
    page.mouse.move(point['x']+3,point['y']+7)
    page.mouse.down()
    key.evaluate("""el => {
        const ids = Array.from({length:10},(_,i)=>i).filter(i=>el.hasPointerCapture(i));
        if (ids.length!==1) throw Error('pointer missing');
        el.dispatchEvent(new PointerEvent('pointercancel',{pointerId:ids[0]}));
    }""")
    page.mouse.up()
    assert page.evaluate('moves.splice(0)') == [['noteon',60],['noteoff',60]]
    page.keyboard.down('w')
    home(page)
    page.keyboard.up('w')
    assert page.evaluate('moves.splice(0)') == [['noteon',62],['noteoff',62]]


def reports(page):
    for w,h in [(1366,768),(1280,860),(800,600),(640,430),(320,700)]:
        page.set_viewport_size(dict(width=w,height=h))
        for long in (False,True):
            choose_song(page, 8363 if long else 8362)
            start(page)
            if long:
                for n in (61,61,60,62):
                    press(page,[n])
                page.evaluate('oido.trainer.finishTake()')
            else:
                for n in (60,62,64,65):
                    press(page,[n])
            rep = report(page)
            rect = page.evaluate("""() => {
              const box = document.querySelector('#practice').getBoundingClientRect();
              const primary = document.querySelector('#p-report button.primary').getBoundingClientRect();
              const focus = document.activeElement;
              return [Math.round(primary.top),Math.round(primary.bottom),Math.round(box.top),
                Math.round(box.bottom),focus.tagName,focus.closest('#p-report')!==null,
                primary.left>=box.left-1 && primary.right<=box.right+1];
            }""")
            print('Report',w,h,long,rect,flush=True)
            assert rect[0]>=rect[2] and rect[1]<=rect[3] and all(rect[5:]), (rep,rect)
            assert 'pedal central' not in page.inner_text('#practice').lower()
            assert 'Enter' in page.inner_text('#p-report .primary')
            home(page)


def accessibility(page):
    page.click('[data-go="settings"]')
    page.locator('[name=pedalControls]').uncheck()
    page.click('[data-go="home"]')
    assert 'pedal central' not in page.inner_text('#home').lower()
    assert 'pedal izquierdo' not in page.inner_text('#home').lower()
    choose_song(page,8363)
    start(page)
    input_ownership(page)
    choose_song(page,8362)
    start(page)
    page.click('#p-reader summary')
    page.wait_for_selector('#reader-notes li')
    text = page.inner_text('#reader-notes')
    assert 'Do4' in text and 'obligatoria' in text and 'voz 1' in text and 'negra' in text, text
    assert page.evaluate('oido.trainer.q.assisted')
    page.locator('#reader-bar').focus()
    page.locator('#reader-bar').press('Enter')
    page.keyboard.press('Enter')
    assert page.evaluate("oido.trainer.phase") == 'answering'
    for n in (60,62,64,65):
        press(page,[n])
    assert 'con ayuda' in report(page)['title']
    home(page)
    reports(page)
    page.set_viewport_size(dict(width=670,height=768))
    choose_song(page,8364)
    page.locator('[data-practice-setting="songGuide"]').check()
    start(page)
    page.wait_for_selector('#p-score svg[data-guides-suppressed]')
    assert 'Do4' in page.inner_text('#p-target-notes')
    assert 'Do5' in page.inner_text('#p-target-notes')
    for w in [620,320,1280]:
        page.set_viewport_size(dict(width=w,height=760))
        page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done))))')
        metrics = page.evaluate("""() => {
            const svg = document.querySelector('#p-score svg'), area = svg.getBoundingClientRect();
            const all = [...svg.querySelectorAll('.guide-label')];
            const visible = all.filter(t=>t.getClientRects().length).map(t=>t.getBoundingClientRect());
            const collisions = visible.filter((r,i)=>visible.some((s,j)=>i<j && s.top<r.bottom &&
                s.bottom>r.top && s.left<r.right && s.right>r.left));
            const clipped = visible.filter(r=>r.left<area.left||r.right>area.right||r.bottom>area.bottom||r.top<area.top);
            return [all.length,visible.length,collisions.length,clipped.length];
        }""")
        print('Guide',w,metrics,flush=True)
        assert metrics[0]==8 and metrics[2:]==[0,0],metrics
    home(page)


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
        accessibility(page)
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='oido-accessibility-') as tmp:
        songs = Path(tmp) / 'songs'
        songs.mkdir()
        (songs / 'solo.json').write_text(json.dumps(dict(title='Cuatro', id=8362, format=3, level=1,
                                                         bpm=180, rh='C4q D4q E4q F4q')), encoding='utf-8')
        (songs / 'visitas.json').write_text(json.dumps(dict(title='Visitas', id=8363, format=3, level=1,
            bpm=240, rh='C4q D4q E4q F4q | G4q A4q B4q C5q | C4w', lh='C3w | G2w | C3w',
            repeats=[{'from': 1, 'to': 2, 'times': 2, 'explicitStart': True}],
            sections=[{'name': 'Tema', 'from': 1, 'to': 2}]
        )), encoding='utf-8')
        chords = '[C4 E4 G4 C5]e [D4 F4 A4 D5]e [E4 G4 B4 E5]e [F4 A4 C5 F5]e'
        (songs / 'dense.json').write_text(json.dumps(dict(title='Denso', id=8364, format=3, level=1,
            bpm=80, rh=chords+' '+chords)), encoding='utf-8')
        server = subprocess.Popen(['node', str(ROOT/'server.mjs'), '--port', '0', '--no-pianoteq',
                                   '--data-dir', tmp, '--assets-dir', str(Path(tmp) / 'assets')],
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
        try:
            url = next(line.strip().split('Oído at ')[1] for line in server.stdout if 'Oído at ' in line)
            run(url, Path(tmp))
            print('Report, guide and virtual keys OK')
        finally:
            server.terminate()
            server.wait(timeout=10)
