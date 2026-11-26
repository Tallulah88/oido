"""Real Edge integration, synthetic piano answers, isolated on-disk progress and IRs.
Default starts an isolated server without Pianoteq. --url uses an existing *test* server.
No microphone recording, no user's browser profile or progress. python test/e2e.py [--headed]
"""
import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'test' / 'out'
OUT.mkdir(exist_ok=True)
sys.stdout.reconfigure(encoding='utf-8')


def wait_phase(page, phase, timeout=20):
    page.wait_for_function('(phase) => window.oido.trainer.phase === phase', arg=phase, timeout=timeout * 1000)


def introductions(page):
    for _ in range(40):
        phase = page.evaluate('window.oido.trainer.phase')
        if phase == 'answering':
            return
        if phase == 'overlay':
            page.keyboard.press('Enter')
        page.wait_for_timeout(150)
    wait_phase(page, 'answering')


def play_answer(page, notes):
    chord = page.evaluate('window.oido.trainer.ex?.inputMode === "chord"')
    before = page.evaluate('({phase:oido.trainer.phase,n:oido.trainer.session.n,attempts:oido.trainer.q.attempts})')
    for n in notes:
        page.evaluate('(n) => window.oido.midi.simulate("noteon", {note:n,vel:80})', n)
        page.wait_for_timeout(35)
    if chord:
        page.wait_for_function('''(before) => { const t=window.oido.trainer;
          return t.phase !== before.phase || t.session.n !== before.n || t.q.attempts !== before.attempts;
        }''', arg=before, timeout=5000)
    else:
        page.wait_for_timeout(200)
    for n in notes:
        page.evaluate('(n) => window.oido.midi.simulate("noteoff", {note:n})', n)


def run(url, headed=False):
    errors = []
    http_errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='msedge', headless=not headed, args=['--autoplay-policy=no-user-gesture-required'])
        ctx = browser.new_context(viewport={'width': 1280, 'height': 800}, permissions=['midi', 'midi-sysex', 'microphone'])
        page = ctx.new_page()
        page.add_init_script('''new MutationObserver(function(_, observer) {
          if (document.querySelector("#cards .card")) {
            window.cardsBeforeAudio = !window.oido?.sound.current?.ready;
            observer.disconnect();
          }
        }).observe(document, {childList:true,subtree:true});''')
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('response', lambda r: http_errors.append((r.url, r.status)) if r.status >= 400 else None)
        page.goto(url)
        page.wait_for_function('() => window.oido && document.querySelector("#cards .card")')
        page.wait_for_function('() => window.oido.sound.samples?.ready')
        page.wait_for_function('() => window.oido.midi.status !== "init"')
        page.evaluate('''() => { const m=window.oido.midi;
          for (const port of m.inputs) port.onmidimessage=null;
          if(m.access) m.access.onstatechange=null;
        }''')
        assert page.evaluate('window.cardsBeforeAudio')
        print('Input discovery:', page.inner_text('#pill-midi'), '| audio:', page.inner_text('#pill-sound'))
        page.screenshot(path=OUT / 'home.png')
        assert page.locator('[data-start]').count() == 5
        page.evaluate('document.querySelector("#home").scrollTop = 200')
        assert page.evaluate('document.querySelector("#home").scrollTop') > 0
        for exercise in ['functional', 'intervals', 'chords', 'absolute']:
            page.click(f'[data-start="{exercise}"]')
            introductions(page)
            q = page.evaluate('window.oido.trainer.q')
            target = q.get('targets', [q['target']])
            if exercise in ['functional', 'absolute']:
                target = [target[0] + 12]
            play_answer(page, target)
            assert 'ok' in page.get_attribute('#p-feedback', 'class'), exercise
            wait_phase(page, 'answering')
            q = page.evaluate('window.oido.trainer.q')
            wrong = q.get('targets', [q['target']]).copy()
            wrong[0] += 1
            for _ in range(3):
                play_answer(page, wrong)
                if page.evaluate('window.oido.trainer.phase') == 'playing':
                    wait_phase(page, 'answering')
                page.wait_for_timeout(100)
            wait_phase(page, 'confirm')
            assert page.evaluate('window.oido.trainer.session.n') == 2
            assert page.evaluate('window.oido.trainer.session.ok') == 1
            play_answer(page, q.get('targets', [q['target']]))
            wait_phase(page, 'answering')
            page.screenshot(path=OUT / f'{exercise}-question.png')
            page.keyboard.press('Escape')
            assert page.evaluate('document.querySelector("#home").scrollTop') == 0
            print(exercise, 'correct + three errors + confirmation OK')

        # A complete phrase, not a chord or partial note match; ignore keys during listening.
        page.click('[data-start="melodies"]')
        introductions(page)
        q = page.evaluate('window.oido.trainer.q')
        page.evaluate('window.oido.trainer.repeat()')
        wait_phase(page, 'playing')
        play_answer(page, q['targets'])
        assert page.evaluate('window.oido.trainer.session.n') == 0
        wait_phase(page, 'answering')
        for i, note in enumerate(q['targets']):
            play_answer(page, [note])
            if i < len(q['targets']) - 1:
                assert page.evaluate('window.oido.trainer.session.n') == 0
                assert 'ok' not in page.get_attribute('#p-feedback', 'class')
        assert page.evaluate('window.oido.trainer.session.n') == 1
        wait_phase(page, 'answering')
        q = page.evaluate('window.oido.trainer.q')
        wrong = q['targets'].copy(); wrong[1] += 1
        play_answer(page, wrong)
        assert 'Nota 2:' in page.inner_text('#p-feedback')
        wait_phase(page, 'answering')
        assert page.evaluate('window.oido.trainer.q.responseNotes.length') == 0
        page.keyboard.press('p'); wait_phase(page, 'paused')
        page.keyboard.press('p'); wait_phase(page, 'answering')
        play_answer(page, q['targets'][:1])
        page.keyboard.press('p'); wait_phase(page, 'paused')
        assert page.evaluate('window.oido.trainer.q.responseNotes.length') == 0
        page.keyboard.press('Escape')
        print('melodies: whole listening, ordered phrase, precise error and pause cancellation OK')

        # Daily blocks advance exactly once and retain each block's session record.
        page.evaluate('''() => {
          for (const es of Object.values(window.oido.store.data.exercises)) {
            es.introduced = Object.keys(es.items).map(Number).concat([0,1,2,3,4,7,12]);
          }
          window.oido.trainer.startPlan();
        }''')
        introductions(page)
        sessions_before = page.evaluate('window.oido.store.data.sessions.length')
        plan_ids = page.evaluate('window.oido.trainer.plan.blocks.map(b=>b.id)')
        for block in range(len(plan_ids)):
            introductions(page)
            for i in range(6):
                wait_phase(page, 'answering')
                q = page.evaluate('window.oido.trainer.q')
                notes = q.get('targets', [q['target']])
                if page.evaluate('window.oido.trainer.ex.inputMode') == 'sequence':
                    for n in notes:
                        play_answer(page, [n])
                else:
                    play_answer(page, notes)
                if i < 5:
                    wait_phase(page, 'answering')
            wait_phase(page, 'overlay')
            assert page.evaluate('window.oido.store.data.sessions.length') == sessions_before + block + 1
            page.keyboard.press('Enter')
        page.wait_for_function('() => !window.oido.trainer.active && document.querySelector("#home").classList.contains("active")')
        assert page.evaluate('window.oido.store.data.sessions.length') == sessions_before + len(plan_ids)
        print('daily practice: three bounded blocks, pedal/Enter continuation, no duplicate logging OK')

        # Regression: the summary must stay visible, be logged only once, and allow continuing.
        page.evaluate('window.oido.store.data.settings.sessionLength = 5')
        page.click('[data-start="absolute"]')
        introductions(page)
        sessions_before = page.evaluate('window.oido.store.data.sessions.length')
        for i in range(5):
            wait_phase(page, 'answering')
            play_answer(page, [page.evaluate('window.oido.trainer.q.target')])
            if i < 4:
                wait_phase(page, 'answering')
        wait_phase(page, 'overlay')
        assert page.locator('#overlay').is_visible()
        assert page.locator('#ov-more').is_visible()
        assert page.evaluate('window.oido.store.data.sessions.length') == sessions_before + 1
        page.screenshot(path=OUT / 'summary.png')
        page.keyboard.press('Enter')
        wait_phase(page, 'answering')
        assert page.evaluate('window.oido.trainer.session.n') == 0
        page.keyboard.press('Escape')
        assert page.evaluate('window.oido.store.data.sessions.length') == sessions_before + 1

        # Superseded intro/start must not resume after leaving or replace the later exercise.
        page.evaluate('''async () => {
          await Promise.all([window.oido.trainer.start('absolute'), window.oido.trainer.start('intervals')]);
        }''')
        introductions(page)
        assert page.inner_text('#p-title') == 'Intervalos al piano'
        page.evaluate('window.oido.midi._emit("disconnect", {inputs:["simulated-loss"]})')
        wait_phase(page, 'paused')
        count = page.evaluate('window.oido.trainer.session.n')
        play_answer(page, [60])
        assert page.evaluate('window.oido.trainer.session.n') == count
        page.keyboard.press('p')
        wait_phase(page, 'answering')
        assert page.evaluate('window.oido.trainer.q.assisted')
        page.keyboard.press('Escape')

        # Supersede an unfinished introduction with the same exercise.
        page.evaluate('''() => { window.oido.store.data.exercises.absolute.introduced=[];
          window.firstStart=window.oido.trainer.start('absolute'); }''')
        wait_phase(page, 'overlay')
        page.evaluate("() => { window.secondStart=window.oido.trainer.start('absolute'); }")
        wait_phase(page, 'overlay')
        page.wait_for_timeout(250)
        assert page.evaluate('window.oido.trainer.phase') == 'overlay'
        introductions(page)
        page.evaluate('Promise.all([window.firstStart,window.secondStart])')
        assert page.evaluate('window.oido.trainer.session.n') == 0
        page.keyboard.press('Escape')

        # Pedals: start, introduction, repeat, pause/resume and hold-to-reveal.
        page.evaluate('window.oido.store.data.exercises.functional.introduced=[]')
        pedal = lambda cc, down: page.evaluate('(p)=>window.oido.midi.simulate("pedal",p)', {'cc': cc, 'down': down})
        pedal(66, True); pedal(66, False)
        introductions(page)
        assert page.evaluate('!!window.oido.trainer.plan')
        pedal(67, True); pedal(67, False)
        assert page.evaluate('window.oido.trainer.q.assisted')
        page.focus('#btn-pause'); page.keyboard.press('Enter'); wait_phase(page, 'paused')
        page.keyboard.press('Enter'); wait_phase(page, 'answering')
        assert page.evaluate('window.oido.trainer.session.n') == 0
        page.locator('body').click(position={'x': 5, 'y': 5})
        page.keyboard.press('p'); wait_phase(page, 'paused')
        pedal(66, True); pedal(66, False)
        wait_phase(page, 'answering')
        pedal(66, True)
        wait_phase(page, 'confirm')
        pedal(66, False)
        assert page.evaluate('window.oido.trainer.session.n') == 1
        page.keyboard.press('p'); wait_phase(page, 'paused')
        pedal(66, True); pedal(66, False)
        wait_phase(page, 'confirm')
        page.keyboard.press('Escape')
        page.click('[data-start="absolute"]')
        introductions(page)
        pedal(66, True)
        page.keyboard.press('Escape')
        page.click('[data-start="absolute"]')
        introductions(page)
        page.wait_for_timeout(1000)
        assert page.evaluate('window.oido.trainer.phase') == 'answering'
        assert page.evaluate('window.oido.trainer.session.n') == 0
        pedal(66, False)
        page.keyboard.press('Escape')
        assert page.evaluate('document.querySelector("#home").scrollTop') == 0

        # Deliberately stop during an introduction and prove that no deferred question appears.
        page.evaluate('''() => { window.oido.store.data.exercises.chords.introduced=[];
          window.oido.trainer.start('chords'); }''')
        wait_phase(page, 'overlay')
        page.keyboard.press('Escape')
        page.wait_for_timeout(400)
        assert not page.evaluate('window.oido.trainer.active')
        assert page.locator('#home').is_visible()

        page.click('[data-go="stats"]')
        page.screenshot(path=OUT / 'stats.png')
        page.click('[data-go="settings"]')
        page.screenshot(path=OUT / 'settings-pc.png')
        page.click('#out-switch [data-output="piano"]')
        page.wait_for_function('() => !window.oido.sound.switching')
        real_output = page.evaluate('!!window.oido.sound.pianoDevice()')
        if not real_output:
            assert page.evaluate('window.oido.sound.where') == 'pc'
            assert page.evaluate('!!window.oido.sound.problem')
            page.evaluate('window.oido.sound.pianoDevice = () => ({deviceId:"",label:"Simulated output"})')
        page.select_option('select[name="correction"]', 'ir/clp825.wav')
        page.wait_for_function('() => window.oido.sound.samples.correction === "ir/clp825.wav"')
        assert page.evaluate('window.oido.sound.where') == 'piano'
        page.screenshot(path=OUT / 'settings-piano.png')
        ir = ROOT / 'public' / 'ir' / 'clp825.wav'
        page.set_input_files('#file-ir', files=[{'name': 'E2E room.wav', 'mimeType': 'audio/wav', 'buffer': ir.read_bytes()}])
        page.wait_for_function('() => window.oido.sound.samples.correction.startsWith("user-ir/")')
        page.on('dialog', lambda d: d.accept())
        page.click('#btn-ir-del')
        page.wait_for_function('() => window.oido.sound.samples.correction === "ir/clp825-bass-boost.wav"')
        page.set_input_files('#file-ir', files=[{'name': 'bad.wav', 'mimeType': 'audio/wav', 'buffer': b'not audio'}])
        page.wait_for_function('() => document.querySelector("#sink-info").textContent.includes("No se pudo")')
        # UI contract for the live bridge, not a physical/plugin measurement.
        live = {'state': 'off', 'available': True, 'info': None}
        virtual_midi = []
        def live_api(route):
            op = route.request.url.split('/api/live/')[1].split('?')[0]
            if op == 'configure':
                config = route.request.post_data_json
                live.update(state='ready', info={'config': {'device': config['device'],
                  'ir': {'verified': True} if config['correction'] else None}})
            elif op == 'close':
                live.update(state='off')
            elif op == 'midi':
                virtual_midi.extend(route.request.post_data_json['bytes'])
            route.fulfill(json=live if op in ('status', 'configure') else {'ok': True})
        page.route('**/api/live/**', live_api)
        page.evaluate('window.oido.sound.samples.live([0x90,60,32])')
        page.select_option('select[name="speakerEngine"]', 'auto')
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.sound.current === window.oido.sound.direct')
        assert page.evaluate('window.oido.sound.samples.voices.size === 0 && window.oido.sound.samples.held.size === 0')
        assert 'en vivo' in page.inner_text('#pill-sound')
        outputs = page.evaluate('window.oido.sound.outputs')
        page.evaluate('() => { oido.sound.outputs = []; oido.show("settings"); }')
        assert 'Line (Clavinova)' in page.inner_text('#sel-sink option:checked')
        page.evaluate('(outputs) => { oido.sound.outputs = outputs; }', outputs)
        page.evaluate('''() => { for(const note of [60,64,67]) oido.midi.simulate("noteon",{note,vel:90}); }''')
        page.wait_for_function('() => !window.oido.sound.direct._busy')
        assert virtual_midi == [0x9f, 60, 97, 0x9f, 64, 97, 0x9f, 67, 97]
        page.evaluate('''() => { for(const note of [60,64,67]) oido.midi.simulate("noteoff",{note}); }''')
        page.wait_for_function('() => !window.oido.sound.direct._busy')
        assert virtual_midi[-9:] == [0x8f, 60, 0, 0x8f, 64, 0, 0x8f, 67, 0]
        page.select_option('select[name="correction"]', '')
        page.wait_for_function('() => !window.oido.sound.switching && !window.oido.sound.direct.info.info.config.ir')
        page.click('[data-go="home"]')
        page.click('[data-start="melodies"]')
        introductions(page)
        scored = page.evaluate('window.oido.trainer.session.n')
        page.evaluate('window.oido.sound.direct.onError(new Error("Fallo de salida inyectado"))')
        wait_phase(page, 'paused')
        page.wait_for_function('() => window.oido.sound.current === window.oido.sound.samples')
        assert page.evaluate('window.oido.trainer.session.n') == scored
        assert page.evaluate('window.oido.sound.samples.correction') == ''
        page.keyboard.press('Escape')
        page.click('[data-go="settings"]')
        page.select_option('select[name="speakerEngine"]', 'samples')
        page.wait_for_function('() => !window.oido.sound.switching')
        page.unroute('**/api/live/**', live_api)
        print('Live UI contract: corrected/dry mode, failure pause and honest sample fallback OK (mock protocol)')
        # Rapid switches must finish in the latest requested route with no stale convolution.
        page.evaluate('''() => { for(let i=0;i<10;i++){
          document.querySelector('#out-switch [data-output="pc"]').click();
          document.querySelector('#out-switch [data-output="piano"]').click();
        } document.querySelector('#out-switch [data-output="pc"]').click(); }''')
        page.wait_for_function('() => window.oido.sound.where === "pc" && !window.oido.sound.samples.correction', timeout=15000)
        page.click('#btn-diagnostics')
        page.wait_for_function('() => document.querySelector("#diagnostics").textContent.includes("progressRevision")')
        assert 'progressRevision' in page.inner_text('#diagnostics')
        awaitable = page.evaluate('window.oido.store.save(true)')
        assert not page.evaluate('window.oido.store.conflict')
        assert not page.evaluate('window.oido.store.pending')
        assert not errors, errors
        assert not http_errors, http_errors
        current = ctx.request.get(url + '/api/progress')
        remote = current.json(); remote['settings']['volume'] = 0.23
        assert ctx.request.put(url + '/api/progress', data=json.dumps(remote),
                               headers={'If-Match': current.headers['etag']}).status == 200
        page.evaluate('''async () => { window.oido.store.data.settings.volume=0.91;
          await window.oido.store.save(true); }''')
        assert page.evaluate('window.oido.store.conflict')
        for _ in range(2):
            page.reload()
            page.wait_for_function('() => window.oido && document.querySelector("#cards .card")')
            assert page.evaluate('window.oido.store.conflict && window.oido.store.data.settings.volume === 0.91')
            assert ctx.request.get(url + '/api/progress').json()['settings']['volume'] == 0.23
        page.click('[data-go="settings"]')
        with page.expect_download() as exported:
            page.click('#btn-load-server')
        exported.value.save_as(OUT / 'conflict-export.json')
        assert json.loads((OUT / 'conflict-export.json').read_text())['settings']['volume'] == 0.91
        page.wait_for_function('() => !window.oido.store.conflict && window.oido.store.data.settings.volume === 0.23')
        assert ctx.request.get(url + '/api/progress').json()['settings']['volume'] == 0.23
        assert http_errors == [(url + '/api/progress', 409)], http_errors
        assert all(e == 'Failed to load resource: the server responded with a status of 409 (Conflict)' for e in errors), errors
        page.evaluate('''() => { const s=window.oido.sound; s.play([{t:0,notes:[60],dur:5}]); s.stop(); }''')
        page.wait_for_timeout(250)
        assert page.evaluate('window.oido.sound.samples.voices.size') == 0
        # Smaller window: important actions remain reachable and no horizontal page overflow.
        page.set_viewport_size({'width': 800, 'height': 600})
        page.screenshot(path=OUT / 'compact-settings.png')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        browser.close()
    print('E2E OK: real Edge/sample graph; simulated answers/disconnect/pedals; protected conflict export; isolated files; no unexpected console errors')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--headed', action='store_true')
    parser.add_argument('--url', help='Existing isolated test server, not the daily-use server')
    options = parser.parse_args()
    if options.url:
        run(options.url, options.headed)
    else:
        with tempfile.TemporaryDirectory(prefix='oido-e2e-') as data:
            server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--port', '0', '--no-pianoteq', '--data-dir', data], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
            try:
                url = None
                for _ in range(20):
                    line = server.stdout.readline()
                    if 'Oído at ' in line:
                        url = line.strip().split('Oído at ')[1]
                        break
                if not url:
                    raise RuntimeError('Isolated server did not start')
                run(url, options.headed)
            finally:
                server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait(timeout=5)
