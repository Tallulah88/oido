"""End-to-end smoke test in real Microsoft Edge (Playwright). Requires the server running on :8765.
Simulates answers through window.oido (no physical key presses). Usage: python test/e2e.py [--headed]
"""
import sys, time, json
from pathlib import Path
from playwright.sync_api import sync_playwright

URL = 'http://localhost:8765'
OUT = Path(__file__).parent / 'out'; OUT.mkdir(exist_ok=True)
errors = []

def wait_phase(page, phase, timeout=15):
    t = time.time()
    while time.time() - t < timeout:
        if page.evaluate('window.oido.trainer.phase') == phase: return True
        time.sleep(0.05)
    raise AssertionError(f'phase {phase!r} not reached (now {page.evaluate("window.oido.trainer.phase")})')

def run(headed=False):
    with sync_playwright() as p:
        b = p.chromium.launch(channel='msedge', headless=not headed, args=['--autoplay-policy=no-user-gesture-required'])
        ctx = b.new_context(viewport={'width': 1280, 'height': 800}, permissions=['midi', 'midi-sysex', 'microphone'])
        page = ctx.new_page()
        page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        page.on('pageerror', lambda e: errors.append(str(e)))
        # isolate from the real user's progress
        page.route('**/api/progress', lambda r: r.fulfill(json={}) if r.request.method == 'GET' else r.fulfill(json={'ok': True}))
        page.goto(URL)
        page.wait_for_function('window.oido && document.querySelector("#cards .card")')
        time.sleep(1.5)
        print('MIDI pill :', page.inner_text('#pill-midi'))
        print('Sound pill:', page.inner_text('#pill-sound'))
        page.screenshot(path=OUT / 'home.png')

        # monitoring: raw piano MIDI is forwarded (batched, in order) to live Pianoteq
        sent = []
        page.route('**/api/pianoteq/midi', lambda r: (sent.append(json.loads(r.request.post_data)['bytes']), r.fulfill(json={'ok': True})))
        page.evaluate('''() => { const m = window.oido.midi;
            for (const d of [[0x90,60,70],[0xb0,64,127],[0x80,60,0],[0xb0,64,0]]) m._emit('raw', {data: d, source: 'midi'}); }''')
        page.wait_for_timeout(800)
        flat = [b for batch in sent for b in batch]
        if page.evaluate('window.oido.sound.current === window.oido.sound.pianoteq'):
            assert flat == [0x90,60,70,0xb0,64,127,0x80,60,0,0xb0,64,0], flat
            print('monitoring -> Pianoteq OK in', len(sent), 'request(s)')
        page.unroute('**/api/pianoteq/midi')

        for ex in ['functional', 'absolute']:
            page.click(f'[data-start="{ex}"]')
            # intro overlays
            for _ in range(4):
                time.sleep(0.6)
                if page.evaluate('window.oido.trainer.phase') == 'overlay': page.keyboard.press('Enter')
            t0 = time.time(); wait_phase(page, 'answering', 20)
            print(f'[{ex}] first question ready after {time.time()-t0:.1f}s; prompt:', page.inner_text('#p-prompt'))
            page.screenshot(path=OUT / f'{ex}-question.png')
            # correct answer
            tgt = page.evaluate('window.oido.trainer.q.target')
            # damper pedal while answering must not trigger anything
            page.evaluate('window.oido.midi._emit("pedal", {cc: 64, down: true})'); time.sleep(0.2)
            assert page.evaluate('window.oido.trainer.phase') == 'answering'
            page.evaluate(f'window.oido.midi.simulate("noteon", {{note: {tgt}+12, vel: 80}})')
            time.sleep(0.2)
            print(f'[{ex}] correct ->', page.inner_text('#p-feedback'))
            assert 'ok' in page.get_attribute('#p-feedback', 'class')
            page.screenshot(path=OUT / f'{ex}-correct.png')
            wait_phase(page, 'answering', 20)
            # wrong x3 -> reveal -> confirm
            tgt = page.evaluate('window.oido.trainer.q.target')
            for k in range(3):
                page.evaluate(f'window.oido.midi.simulate("noteon", {{note: {tgt}+1, vel: 80}})'); time.sleep(0.6)
            print(f'[{ex}] after 3 wrong ->', page.inner_text('#p-feedback'), '| phase', page.evaluate('window.oido.trainer.phase'))
            page.screenshot(path=OUT / f'{ex}-reveal.png')
            assert page.evaluate('window.oido.trainer.phase') == 'confirm'
            page.evaluate(f'window.oido.midi.simulate("noteon", {{note: {tgt}, vel: 80}})')
            wait_phase(page, 'answering', 20)
            s = page.evaluate('window.oido.trainer.session')
            print(f'[{ex}] session n={s["n"]} ok={s["ok"]}')
            assert s['n'] == 2 and s['ok'] == 1
            page.keyboard.press('Escape'); time.sleep(0.3)

        page.click('[data-go="stats"]'); time.sleep(0.3); page.screenshot(path=OUT / 'stats.png')
        page.click('[data-go="settings"]'); time.sleep(0.3); page.screenshot(path=OUT / 'settings-pc.png')
        assert page.evaluate('window.oido.sound.where') == 'pc'
        print('IRs:', [i['name'] for i in page.evaluate('window.oido.sound.irs')])

        # piano speakers: with the Clavinova's audio output use it; without it, fall back to the PC and say why
        page.click('#out-switch [data-output="piano"]'); page.wait_for_timeout(1500)
        real_piano_out = page.evaluate('!!window.oido.sound.pianoDevice()')
        print('piano mode ->', page.inner_text('#pill-sound'), '| where:', page.evaluate('window.oido.sound.where'), '| problem:', page.evaluate('window.oido.sound.problem'), '| real output:', real_piano_out)
        page.screenshot(path=OUT / 'settings-piano.png')
        if not real_piano_out:
            assert page.evaluate('window.oido.sound.where') == 'pc' and page.evaluate('window.oido.sound.problem')
            # pretend the default output is the piano, to exercise the corrected path
            page.evaluate('''() => { const s = window.oido.sound; s.pianoDevice = () => ({ deviceId: '', label: 'Fake Clavinova' }); }''')
        page.select_option('select[name="correction"]', 'ir/clp825.wav'); page.wait_for_timeout(2500)
        assert page.evaluate('window.oido.sound.where') == 'piano'
        assert page.evaluate('window.oido.sound.samples.correction') == 'ir/clp825.wav'
        print('corrected ->', page.inner_text('#pill-sound'))

        # add a new correction file, select it, remove it
        ir = Path(__file__).parent.parent / 'public' / 'ir' / 'clp825.wav'
        page.set_input_files('#file-ir', files=[{'name': 'Prueba sala.wav', 'mimeType': 'audio/wav', 'buffer': ir.read_bytes()}])
        page.wait_for_function('window.oido.store.data.settings.correction.startsWith("user-ir/")', timeout=10000); page.wait_for_timeout(1500)
        assert page.evaluate('window.oido.sound.samples.correction') == page.evaluate('window.oido.store.data.settings.correction')
        print('added ->', page.inner_text('#pill-sound'))
        page.screenshot(path=OUT / 'settings-ir-added.png')
        page.on('dialog', lambda d: d.accept())
        page.click('#btn-ir-del'); page.wait_for_timeout(1500)
        assert not any(not i['builtin'] for i in page.evaluate('window.oido.sound.irs'))
        assert page.evaluate('window.oido.sound.samples.correction') == 'ir/clp825-bass-boost.wav'
        # a non-WAV file is rejected
        page.set_input_files('#file-ir', files=[{'name': 'x.wav', 'mimeType': 'audio/wav', 'buffer': b'hola'}]); page.wait_for_timeout(800)
        print('bad file ->', page.inner_text('#sink-info'))
        assert 'No se pudo' in page.inner_text('#sink-info')

        # back to headphones: correction must be gone
        page.click('#out-switch [data-output="pc"]'); page.wait_for_timeout(1500)
        assert page.evaluate('window.oido.sound.where') == 'pc'
        assert page.evaluate('!window.oido.sound.samples || window.oido.sound.samples.correction === ""')
        print('headphones ->', page.inner_text('#pill-sound'))
        b.close()
    print('console errors:', errors or 'none')
    assert not errors

if __name__ == '__main__':
    run('--headed' in sys.argv)
    print('E2E OK')
