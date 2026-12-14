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
from browser_lab import edge, isolated_context
from playwright.sync_api import sync_playwright
import fixtures

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'test' / 'out'
UPLOAD_IR = ROOT / 'public' / 'ir' / 'clp825.wav'
OUT.mkdir(exist_ok=True)
sys.stdout.reconfigure(encoding='utf-8')


def wait_phase(page, phase, timeout=20):
    try:
        page.wait_for_function('(phase) => window.oido.trainer.phase === phase', arg=phase, timeout=timeout * 1000)
    except Exception:
        print('Phase failure:', phase, page.evaluate('''() => {const t=oido.trainer;return {
          active:t.active,phase:t.phase,ex:t.ex?.id,resumePhase:t.resumePhase,token:t.token,
          n:t.session?.n,attempts:t.q?.attempts,feedback:document.querySelector("#p-feedback").textContent,
          prompt:document.querySelector("#p-prompt").textContent,notice:document.querySelector("#sound-notice").textContent
        }}'''))
        raise


def introductions(page):
    for _ in range(40):
        phase = page.evaluate('window.oido.trainer.phase')
        if phase == 'answering':
            return
        if phase == 'overlay':
            page.locator('#ov-go').click()
        page.wait_for_timeout(150)
    wait_phase(page, 'answering')


def play_answer(page, notes):
    if page.evaluate('window.oido.trainer.ex?.inputMode === "rhythm"'):
        return play_rhythm(page, page.evaluate('window.oido.trainer.q.onsets'))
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

def play_rhythm(page, onsets, lesson=False):
    beat = page.evaluate('(oido.trainer.lesson ?? oido.trainer.q).beatMs' if lesson else 'oido.trainer.q.beatMs') / 1000
    before = page.evaluate('({n:oido.trainer.session.n,attempts:oido.trainer.q?.attempts})')
    started = time.perf_counter()
    for onset in onsets:
        time.sleep(max(0, started + onset * beat - time.perf_counter()))
        page.evaluate('oido.midi.simulate("noteon", {note:60,vel:80})')
        page.wait_for_timeout(20)
        page.evaluate('oido.midi.simulate("noteoff", {note:60})')
    if lesson:
        page.wait_for_function('() => document.querySelector("#ov-check").textContent.includes("✓")')
    else:
        page.wait_for_function('''(b) => oido.trainer.session.n !== b.n || oido.trainer.q.attempts !== b.attempts''', arg=before)


def run(url, headed=False):
    errors = []
    http_errors = []
    with sync_playwright() as p:
        browser = edge(p, headed)
        ctx = isolated_context(browser, viewport={'width': 1280, 'height': 800})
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
        assert page.locator('[data-start]').count() == 10
        page.evaluate('oido.store.data.settings.rhythmBpm = 160')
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
                    wait_phase(page, 'confirm' if page.evaluate('oido.trainer.q.attempts >= 3') else 'answering')
                page.wait_for_timeout(100)
            wait_phase(page, 'confirm')
            assert page.evaluate('window.oido.trainer.session.n') == 2
            assert page.evaluate('window.oido.trainer.session.ok') == 1
            play_answer(page, q.get('targets', [q['target']]))
            wait_phase(page, 'answering')
            page.screenshot(path=OUT / f'{exercise}-question.png')
            if exercise == 'functional':
                # Releasing a note key while Shift is held changes e.key ("2" → "@"): the note must still stop.
                page.evaluate('''() => { window.simCalls = []; const m = window.oido.midi, orig = m.simulate.bind(m);
                    m.simulate = (type, data) => { window.simCalls.push([type, data.note]); return orig(type, data); }; }''')
                page.keyboard.down('2'); page.keyboard.down('Shift'); page.keyboard.up('2'); page.keyboard.up('Shift')
                page.wait_for_timeout(50)
                calls = page.evaluate('window.simCalls')
                assert calls[:1] == [['noteon', 61]] and ['noteoff', 61] in calls, calls
                page.evaluate('() => { delete window.oido.midi.simulate; }')
            page.keyboard.press('Escape')
            assert page.evaluate('document.querySelector("#home").scrollTop') == 0
            print(exercise, 'correct + three errors + confirmation OK')

        page.evaluate('oido.store.data.exercises.chords.level=4;oido.store.data.settings.inversions="mixed"')
        page.click('[data-start="chords"]')
        introductions(page)
        page.evaluate('() => {oido.trainer.session.reviewItems=[6];oido.trainer.next();}')
        wait_phase(page, 'answering')
        q = page.evaluate('oido.trainer.q')
        assert len(q['targets']) == 4
        partial = q['targets'][:3] + [q['targets'][0] + 12]
        for note in partial:
            page.evaluate('(note)=>oido.midi.simulate("noteon",{note,vel:85})', note)
        page.wait_for_timeout(250)
        assert page.evaluate('oido.trainer.session.n') == 0
        page.evaluate('(note)=>oido.midi.simulate("noteon",{note,vel:85})', q['targets'][3])
        page.wait_for_function('() => oido.trainer.session.n === 1')
        assert page.evaluate('oido.trainer.session.ok') == 1
        for note in partial + q['targets'][3:]:
            label = page.locator(f'#kb [data-note="{note}"] .lbl').text_content()
            assert label and 'Séptima' not in label, label
        for note in partial + q['targets'][3:]:
            page.evaluate('(note)=>oido.midi.simulate("noteoff",{note})', note)
        page.screenshot(path=OUT / 'phase4-seventh.png')
        page.keyboard.press('Escape')
        page.evaluate('oido.store.data.exercises.chords.level=0;oido.store.data.settings.inversions="root"')
        print('sevenths: four classes, actual holding, octave duplicates do not prematurely score OK')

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

        # Harmony: interactive lesson, the bass line in another octave, a named error and the bass-line correction.
        page.click('[data-start="progressions"]')
        wait_phase(page, 'overlay')
        assert 'tónica' in page.inner_text('#overlay')
        page.wait_for_function('() => Number.isFinite(oido.trainer.lesson?.readyAt)')
        for note in page.evaluate('oido.trainer.lesson.targets'):
            page.locator(f'#ov-kb .key[data-note="{note}"] rect').click(delay=45)
        # A lesson uses the same short note-group window as a scored melodic answer.
        page.wait_for_function('() => document.querySelector("#ov-check")?.textContent.includes("✓")',timeout=2000)
        introductions(page)
        assert 'Tonalidad:' in page.inner_text('#p-context')
        q = page.evaluate('window.oido.trainer.q')
        for note in q['targets']:
            play_answer(page, [note + 12])
        assert 'ok' in page.get_attribute('#p-feedback', 'class')
        assert 'cadencia' in page.inner_text('#p-feedback') or 'final abierto' in page.inner_text('#p-feedback')
        wait_phase(page, 'answering')
        q = page.evaluate('window.oido.trainer.q')
        wrong = q['targets'].copy(); wrong[-1] += 2
        for attempt in range(3):
            for note in wrong:
                play_answer(page, [note])
            if attempt == 0:
                assert f'Acorde {len(wrong)}:' in page.inner_text('#p-feedback'), page.inner_text('#p-feedback')
            wait_phase(page, 'confirm' if attempt == 2 else 'answering', timeout=30)
        assert page.inner_text('#p-feedback').startswith('Era ')
        assert page.locator('#kb .key.target').count() >= len(set(q['targets']))
        for note in q['targets']:
            play_answer(page, [note])
        wait_phase(page, 'answering', timeout=30)
        assert page.evaluate('[oido.trainer.session.n, oido.trainer.session.ok]') == [2, 1]
        page.screenshot(path=OUT / 'progressions-question.png')
        page.keyboard.press('Escape')
        print('progressions: lesson, bass line in any octave, named chord error and reveal OK')

        # Inversions: answering with the root of an inverted chord names the real bass in the visible feedback.
        saved = page.evaluate('''() => { const e = oido.store.data.exercises.progressions, saved = [e.level, e.maxLevel];
          e.level = 5; e.maxLevel = Math.max(e.maxLevel ?? 0, 5); oido.show("home"); return saved; }''')
        page.click('[data-start="progressions"]')
        introductions(page)
        for _ in range(20):
            q = page.evaluate('window.oido.trainer.q')
            if any(d >= 12 for d in q['degrees']):
                break
            page.evaluate('oido.trainer.next()')
            introductions(page)
        inverted = next(i for i, d in enumerate(q['degrees']) if d >= 12)
        root = q['tonic'] + q['degrees'][inverted] % 12
        assert (root - q['targets'][inverted]) % 12, q
        for i, note in enumerate(q['targets']):
            play_answer(page, [root if i == inverted else note])
        feedback = page.inner_text('#p-feedback')
        assert feedback.startswith('✗') and f'Acorde {inverted + 1}:' in feedback and 'el bajo era' in feedback, feedback
        assert page.locator('#p-feedback').is_visible()
        wait_phase(page, 'answering', timeout=30)
        page.keyboard.press('Escape')
        page.evaluate('''([level, maxLevel]) => { const e = oido.store.data.exercises.progressions;
          e.level = level; if (maxLevel == null) delete e.maxLevel; else e.maxLevel = maxLevel; oido.store.save(true); oido.show("home"); }''', saved)
        print('progressions: inverted chord answered with its root shows the real bass OK')

        # Actual engraved notation and interactive teaching, not an auditory hint in reading assessment.
        page.select_option('[data-practice-setting="readingClef"]', 'bass')
        page.click('[data-learn="reading"]')
        wait_phase(page, 'overlay')
        page.wait_for_function('() => Number.isFinite(oido.trainer.lesson?.readyAt)')
        lesson = page.evaluate('oido.trainer.lesson')
        assert page.evaluate('document.fonts.check("64px OidoMusic")')
        page.locator(f'#ov-kb .key[data-note="{lesson["target"]}"] rect').click()
        # A lesson uses the same short note-group window as a scored melodic answer.
        page.wait_for_function('() => document.querySelector("#ov-check")?.textContent.includes("✓")',timeout=2000)
        assert page.evaluate('oido.trainer.session.n') == 0
        page.locator(f'#ov-kb .key[data-note="{lesson["target"]}"]').press('Space')
        assert page.locator(f'#ov-kb .key[data-note="{lesson["target"]}"].down').count() == 0
        assert page.locator('#ov-go').bounding_box()['y'] + page.locator('#ov-go').bounding_box()['height'] <= 800
        page.screenshot(path=OUT / 'phase4-reading-lesson.png')
        introductions(page)
        assert page.locator('#p-score svg').is_visible()
        for control in ['#btn-repeat', '#btn-reveal', '#btn-pause']:
            box = page.locator(control).bounding_box()
            assert 0 <= box['y'] and box['y'] + box['height'] <= 800, (control, box)
        page.evaluate('''() => {
          window.readingSounds=0; window.originalPlay=oido.sound.play.bind(oido.sound);
          oido.sound.play=(...args)=>{window.readingSounds++;return window.originalPlay(...args)};
          oido.trainer.next();
        }''')
        wait_phase(page, 'answering')
        q = page.evaluate('oido.trainer.q')
        play_answer(page, [q['target'] + 12])
        wait_phase(page, 'answering')
        assert page.evaluate('window.readingSounds') == 0
        assert page.evaluate('oido.trainer.session.n') == 1
        assert 'octava' in page.inner_text('#p-feedback')
        play_answer(page, q['targets'])
        wait_phase(page, 'answering')
        count = page.evaluate('oido.trainer.session.n')
        page.evaluate('''oido.midi._emit("noteon",{note:oido.trainer.q.target,time:oido.trainer.q.readyAt-1,source:"midi"})''')
        assert page.evaluate('oido.trainer.session.n') == count
        page.screenshot(path=OUT / 'phase4-reading.png')
        page.evaluate('() => { oido.sound.play=window.originalPlay; }')
        page.keyboard.press('Escape')
        page.evaluate('oido.store.data.exercises.reading.level=3')
        page.click('[data-start="reading"]')
        introductions(page)
        q = page.evaluate('oido.trainer.q')
        assert len(q['targets']) == 3
        for note in q['targets']:
            play_answer(page, [note])
        assert page.evaluate('oido.trainer.session.ok') == 1
        page.screenshot(path=OUT / 'phase4-reading-phrase.png')
        page.keyboard.press('Escape')
        page.evaluate('oido.store.data.exercises.reading.level=0')
        print('reading: real font, bass staff, keyboard teaching, silent assessment, exact octave and ordered phrases OK')

        # Timed takes finish the whole bar, including extra attacks; interrupted takes never score.
        page.click('[data-learn="rhythm"]')
        wait_phase(page, 'overlay')
        page.wait_for_function('() => Number.isFinite(oido.trainer.lesson?.readyAt)')
        play_rhythm(page, page.evaluate('oido.trainer.lesson.onsets'), lesson=True)
        assert page.evaluate('oido.trainer.session.n') == 0
        page.screenshot(path=OUT / 'phase4-rhythm-lesson.png')
        introductions(page)
        assert not page.locator('#p-score').is_visible()
        play_rhythm(page, [0, 1, 2, 3, 3.5])
        assert page.evaluate('oido.trainer.es.trials.at(-1).timing.issue') == 'count'
        wait_phase(page, 'answering')
        page.keyboard.press('Escape')
        page.click('[data-start="rhythm"]')
        introductions(page)
        page.evaluate('oido.midi.simulate("noteon",{note:60,vel:80});oido.midi.simulate("noteoff",{note:60})')
        page.keyboard.press('p'); wait_phase(page, 'paused')
        assert page.evaluate('oido.trainer.q.responseTimes.length') == 0
        page.wait_for_timeout(1900)
        assert page.evaluate('oido.trainer.session.n') == 0
        page.keyboard.press('p'); wait_phase(page, 'answering')
        play_answer(page, [60])
        assert page.evaluate('oido.trainer.session.n') == 1
        assert page.evaluate('oido.trainer.session.independentN') == 0
        page.keyboard.press('Escape')
        page.select_option('[data-practice-setting="rhythmMode"]', 'read')
        page.click('[data-start="rhythm"]')
        introductions(page)
        assert page.locator('#p-score svg').is_visible()
        page.screenshot(path=OUT / 'phase4-rhythm-read.png')
        page.evaluate('''() => {
          window.originalRhythmPlay=oido.sound.play.bind(oido.sound);
          oido.sound.play=async (...args) => {
            const result=await window.originalRhythmPlay(...args);
            window.rhythmDownbeat=performance.now()+(result.targetLead??0)*1000+4*oido.trainer.q.beatMs;
            return result;
          };
          oido.trainer.next();
        }''')
        wait_phase(page, 'answering')
        assert page.evaluate('performance.now() < window.rhythmDownbeat - 40'), 'Read entry must open before the downbeat'
        page.evaluate('''async () => {
          const t=oido.trainer, start=window.rhythmDownbeat-30;
          for (const onset of t.q.onsets) {
            const at=start+onset*t.q.beatMs;
            await new Promise(r=>setTimeout(r,Math.max(0,at-performance.now())));
            oido.midi._emit("noteon",{note:60,vel:80,time:at,source:"screen"});
            oido.midi._emit("noteoff",{note:60,source:"screen"});
          }
        }''')
        page.wait_for_function('() => oido.trainer.session.n === 1')
        assert page.evaluate('oido.trainer.es.trials.at(-1).timing.issue') == 'none'
        wait_phase(page, 'answering')
        page.evaluate('oido.midi.simulate("noteon", {note:60,vel:80})')
        assert page.evaluate('oido.trainer.q.responseTimes.length') == 1
        page.evaluate('oido.midi.simulate("noteoff", {note:60})')
        page.evaluate('() => {oido.trainer.repeat();}')
        assert page.evaluate('oido.trainer.q.responseTimes.length === 0 && !oido.trainer.rhythmTimer')
        wait_phase(page, 'answering')
        assert page.evaluate('performance.now() < window.rhythmDownbeat - 40'), 'Replayed count-in must not close early entry'
        page.evaluate('''() => {
          oido.midi.simulate("noteon",{note:60,vel:80});
          oido.midi.simulate("noteoff",{note:60});
          oido.trainer.q.takeExpiresAt=Date.now()-1;
        }''')
        wait_phase(page, 'paused', timeout=5)
        assert page.evaluate('oido.trainer.session.n === 1 && !oido.trainer.q.responseTimes.length')
        assert 'interrumpió el compás' in page.inner_text('#p-prompt')
        page.keyboard.press('p'); wait_phase(page, 'answering')
        page.evaluate('''oido.midi._emit("noteon",{note:60,vel:80,time:performance.now(),source:"screen"});
          oido.midi._emit("noteoff",{note:60,source:"screen"})''')
        page.keyboard.press('Escape')
        page.wait_for_timeout(1900)
        assert page.evaluate('oido.store.data.exercises.rhythm.trials.at(-1).timing.issue') == 'none'
        page.evaluate('() => {oido.sound.play=window.originalRhythmPlay;}')
        page.click('[data-go="stats"]')
        page.select_option('#stats-filter', 'rhythm')
        assert 'Dificultades en ataques sin ayuda:' in page.inner_text('#stats-body')
        assert 'cantidad ×0 · tempo ×0 · subdivisión ×0' in page.inner_text('#stats-body')
        assert 'lectura · 160 pulsos/min' in page.inner_text('#stats-body')
        assert 'rhythm|read|' not in page.inner_text('#stats-body')
        page.click('[data-go="home"]')
        page.select_option('[data-practice-setting="rhythmMode"]', 'ear')
        page.click('[data-go="stats"]')
        assert 'cantidad ×1 · tempo ×0 · subdivisión ×0' in page.inner_text('#stats-body')
        page.click('[data-go="home"]')
        page.select_option('[data-practice-setting="rhythmMode"]', 'read')
        print('rhythm: teaching, full-bar/extra attacks, cancellation, early-downbeat entry and scoped error statistics OK')

        # Daily blocks advance exactly once and retain each block's session record.
        page.evaluate('''() => {
          for (const es of Object.values(window.oido.store.data.exercises)) {
            es.introduced = Object.keys(es.items).map(Number).concat([0,1,2,3,4,7,12]);
          }
          window.oido.trainer.startPlan();
        }''')
        introductions(page)
        sessions_before = page.evaluate('window.oido.store.data.sessions.length')
        counts = page.evaluate('window.oido.trainer.plan.blocks.map(b=>b.count)')
        for block, count in enumerate(counts):
            introductions(page)
            for i in range(count):
                wait_phase(page, 'answering')
                q = page.evaluate('window.oido.trainer.q')
                notes = q.get('targets', [q['target']])
                if page.evaluate('window.oido.trainer.ex.inputMode') == 'sequence':
                    for n in notes:
                        play_answer(page, [n])
                else:
                    play_answer(page, notes)
                if i < count - 1:
                    wait_phase(page, 'answering')
            wait_phase(page, 'overlay')
            assert page.evaluate('window.oido.store.data.sessions.length') == sessions_before + block + 1
            page.keyboard.press('Enter')
        page.wait_for_function('() => !window.oido.trainer.active && document.querySelector("#home").classList.contains("active")')
        assert page.evaluate('window.oido.store.data.sessions.length') == sessions_before + len(counts)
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
        assert page.evaluate('window.oido.trainer.q.assisted'), page.evaluate('''() => {
          const t = oido.trainer, p = t.playback;
          return {ex:t.ex.id, phase:t.phase, pausedPhase:t.pausedPhase, piece:t.q?.piece, apply:t.q?.apply,
            assisted:t.q?.assisted, token:t.token, playback:p && {paused:p.paused, cancelled:p.cancelled,
              waitResolved:p.waitResolved, offset:p.offset, generation:p.pauseGeneration, audioPause:p.audioPause},
            pauseMode:t.audioPause?.mode};
        }''')
        page.keyboard.press('Escape')

        # Supersede an unfinished introduction with the same exercise.
        page.evaluate('''() => { window.oido.store.data.exercises.absolute.introduced=[];
          window.firstStart=window.oido.trainer.start('absolute', {teach:true}); }''')
        wait_phase(page, 'overlay')
        page.evaluate("() => { window.secondStart=window.oido.trainer.start('absolute', {teach:true}); }")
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
        assert page.evaluate('window.oido.trainer.q.assisted'), page.evaluate('''() => {
          const t = oido.trainer, p = t.playback;
          return {ex:t.ex.id, phase:t.phase, pausedPhase:t.pausedPhase, piece:t.q?.piece, apply:t.q?.apply,
            assisted:t.q?.assisted, token:t.token, playback:p && {paused:p.paused, cancelled:p.cancelled,
              waitResolved:p.waitResolved, offset:p.offset, generation:p.pauseGeneration, audioPause:p.audioPause},
            pauseMode:t.audioPause?.mode};
        }''')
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
        # Asking for the answer counts as a skipped item. It must not invent a failed attempt.
        assert page.evaluate('oido.trainer.session.n === 0 && oido.trainer.session.skipped === 1 && oido.trainer.q.recorded')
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

        page.click('[data-start="absolute"]')
        introductions(page)
        page.evaluate('''() => {
          const {trainer:t, midi:m, store:s} = oido;
          s.data.settings.autoNext = false;
          m.simulate("noteon", {note:t.q.target,vel:80});
          m.simulate("noteoff", {note:t.q.target});
        }''')
        wait_phase(page, 'resolving')
        page.keyboard.press('p'); wait_phase(page, 'paused')
        page.keyboard.press('p'); wait_phase(page, 'idle')
        assert page.evaluate('oido.trainer.session.n === 1 && oido.trainer.q.recorded')
        page.keyboard.press('p'); wait_phase(page, 'paused')
        page.keyboard.press('p'); wait_phase(page, 'idle')
        assert page.evaluate('oido.trainer.session.n') == 1
        page.evaluate('''() => {
          const {trainer:t, sound:s} = oido;
          window.oldQuestion = t.q;
          window.originalChoose = s.choose;
          s.choose = () => new Promise(resolve => { window.releaseRoute = resolve; });
          s.routeDirty = true;
          t.next();
        }''')
        wait_phase(page, 'playing')
        page.keyboard.press('p'); wait_phase(page, 'paused')
        page.evaluate('() => { oido.sound.choose = window.originalChoose; window.releaseRoute(); }')
        assert page.evaluate('oido.trainer.q === oldQuestion && oido.trainer.resumePhase === "next"')
        page.keyboard.press('p'); wait_phase(page, 'answering')
        assert page.evaluate('oido.trainer.q !== oldQuestion && oido.trainer.session.n === 1')
        page.evaluate('oido.store.data.settings.autoNext = true')
        page.keyboard.press('Escape')
        print('Interruption: answered question stays scored, and cancelling a route change resumes a new question')

        # Deliberately stop during an introduction and prove that no deferred question appears.
        page.evaluate('''() => { window.oido.store.data.exercises.chords.introduced=[];
          window.oido.trainer.start('chords', {teach:true}); }''')
        wait_phase(page, 'overlay')
        page.keyboard.press('Escape')
        page.wait_for_timeout(400)
        assert not page.evaluate('window.oido.trainer.active')
        assert page.locator('#home').is_visible()

        page.click('[data-go="stats"]')
        page.screenshot(path=OUT / 'stats.png')
        page.click('[data-go="settings"]')
        page.screenshot(path=OUT / 'settings-pc.png')
        page.locator('#piano-check summary').click()
        page.click('#btn-check-midi')
        page.evaluate('''() => {
          oido.midi.simulate("noteon", {note:60,vel:90});
          oido.midi.simulate("noteoff", {note:60});
          oido.midi.simulate("pedal", {cc:64,down:true});
          oido.midi.simulate("pedal", {cc:64,down:false});
        }''')
        assert '0/3' in page.inner_text('#check-midi') and 'derecho pendiente' in page.inner_text('#check-midi')
        page.evaluate('''() => {
          const port = {id:"injected-test",name:"Injected MIDI"};
          const send = (data) => oido.midi._msg({data,timeStamp:performance.now()},port);
          send([0x80,60,0]);
          send([0x90,60,90]); send([0x80,60,0]);
          send([0xb0,64,127]); send([0xb0,64,0]); send([0xb0,66,0]);
        }''')
        assert '1/3' in page.inner_text('#check-midi') and 'derecho ✓ · central pendiente' in page.inner_text('#check-midi')
        page.click('#btn-check-audio')
        page.wait_for_function('() => document.querySelector("#check-audio").textContent.includes("Confirma dónde la oyes")')
        # Playing-latency verdict: recorded with the engine actually sounding, plus advice for a slower engine.
        page.click('#latency-verdict [data-verdict="slight"]')
        page.wait_for_function('() => document.querySelector("#check-latency").textContent.startsWith("Anotado")')
        verdict_text = page.inner_text('#check-latency')
        assert '=>' not in verdict_text and 'más latencia' in verdict_text, verdict_text
        checks = page.evaluate('window.oido.store.data.settings.latencyChecks')
        assert len(checks) == 1 and checks[0]['verdict'] == 'slight' and checks[0]['midiToDacMs'] is None, checks
        page.screenshot(path=OUT / 'phase5-piano-check.png')
        page.locator('#piano-check summary').click()
        page.wait_for_function('() => !document.querySelector("#check-midi").textContent')
        # Profiles: a fresh install has one generic output; the header switch appears only with two or more.
        assert page.evaluate('window.oido.store.data.settings.profiles.length') == 1
        assert page.is_hidden('#out-profile')
        page.click('#btn-profile-new')
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.store.data.settings.profiles.length === 2')
        new_id = page.evaluate('window.oido.store.data.settings.profile')
        assert new_id != 'main', new_id
        page.fill('#txt-profile-name', 'Altavoces de prueba')
        page.dispatch_event('#txt-profile-name', 'change')
        assert page.is_visible('#out-profile')
        assert page.inner_text('#out-profile option:checked') == 'Altavoces de prueba'
        new_profile = page.evaluate('window.oido.store.data.settings.profiles[1]')
        assert new_profile['gainDb'] == -12 and new_profile['correction'] == '' and new_profile['device'] == '', new_profile
        page.select_option('#sel-engine', 'samples')
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.sound.current === window.oido.sound.samples')
        assert page.evaluate('window.oido.sound.samples.gainDb') == -12
        assert page.is_disabled('#sel-ir'), 'a correction must never be attached to a moving Windows default'
        # Isolated endpoint identity simulation; the Web Audio graph remains real, but no physical output is switched.
        page.evaluate('''() => {
          const s=oido.sound;
          s.originalListOutputs=s.listOutputs;
          s.listOutputs=async function() {
            return this.outputs=[{label:"Line (Test piano)",deviceId:"test-piano"}];
          };
          s.samples.originalSetSink=s.samples.setSink;
          s.samples.setSink=async function(id) { this.testSink=id; };
        }''')
        page.evaluate('async () => { await oido.sound.listOutputs(); oido.show("settings"); }')
        page.select_option('#sel-route', 'wasapi::Line (Test piano)')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.samples.testSink === "test-piano"')
        page.select_option('#sel-ir', 'ir/clp825.wav')
        page.wait_for_function('() => window.oido.sound.samples.correction === "ir/clp825.wav"')
        # The correction is analysed in the browser (graph + dB at each C) and can be compared A/B in place.
        page.wait_for_function('() => !document.querySelector("#ir-analysis").hidden && document.querySelector("#ir-plot path.ch0") && /kHz/.test(document.querySelector("#ir-summary").textContent)')
        assert page.is_enabled('#btn-ir-ab')
        page.click('#btn-ir-ab')
        page.wait_for_function('() => document.querySelector("#btn-ir-ab").getAttribute("aria-pressed") === "true"')
        page.wait_for_timeout(100)
        assert page.evaluate('oido.sound.samples.wet.gain.value < 0.01 && oido.sound.samples.dry.gain.value > 0.99')
        page.keyboard.press('b')  # shortcut back to A
        page.wait_for_function('() => document.querySelector("#btn-ir-ab").getAttribute("aria-pressed") === "false"')
        page.click('#btn-ir-ab')
        page.wait_for_function('() => document.querySelector("#btn-ir-ab").getAttribute("aria-pressed") === "true"')
        page.click('[data-go="home"]')  # leaving Ajustes always restores the correction
        page.wait_for_function('() => oido.sound.samples.wet.gain.value > 0.99')
        page.evaluate('oido.show("settings")')
        assert page.get_attribute('#btn-ir-ab', 'aria-pressed') == 'false'
        profiles = page.evaluate('window.oido.store.data.settings.profiles')
        assert [x['correction'] for x in profiles] == ['', 'ir/clp825.wav'], profiles  # corrections stay per profile
        # gain is applied in place, without reselecting the engine or touching its correction
        page.evaluate('''() => { const r = document.querySelector('#rng-gain'); r.value = '-6.5';
          r.dispatchEvent(new Event('input', {bubbles:true})); r.dispatchEvent(new Event('change', {bubbles:true})); }''')
        page.wait_for_function('() => window.oido.store.data.settings.profiles[1].gainDb === -6.5')
        assert page.evaluate('window.oido.sound.samples.gainDb') == -6.5
        assert page.inner_text('#gain-value') == '−6,5 dB', page.inner_text('#gain-value')
        page.screenshot(path=OUT / 'settings-profiles.png')
        ir = UPLOAD_IR
        page.set_input_files('#file-ir', files=[{'name': 'E2E room.wav', 'mimeType': 'audio/wav', 'buffer': ir.read_bytes()}])
        page.wait_for_function('() => window.oido.sound.samples.correction.startsWith("user-ir/")')
        page.on('dialog', lambda d: d.accept())
        page.click('#btn-ir-del')
        page.wait_for_function('() => window.oido.sound.samples.correction === "" && !window.oido.sound.switching')
        assert all(x['correction'] == '' for x in page.evaluate('window.oido.store.data.settings.profiles'))
        page.set_input_files('#file-ir', files=[{'name': 'bad.wav', 'mimeType': 'audio/wav', 'buffer': b'not audio'}])
        page.wait_for_function('() => document.querySelector("#profile-info").textContent.includes("No se pudo")')
        # A slow IR upload belongs to the endpoint present when it started, not the one selected on completion.
        page.evaluate('''() => {
          window.originalFetch=window.fetch;
          window.fetch=async (...args) => {
            if(String(args[0]).startsWith('/api/ir?') && args[1]?.method === 'POST') {
              window.uploadEntered=true;
              await new Promise(resolve=>{ window.releaseUpload=resolve; });
            }
            return originalFetch(...args);
          };
        }''')
        page.set_input_files('#file-ir', files=[{'name': 'E2E pending.wav', 'mimeType': 'audio/wav', 'buffer': ir.read_bytes()}])
        page.wait_for_function('() => window.uploadEntered')
        page.select_option('#sel-route', '')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.samples')
        page.evaluate('() => { window.fetch=window.originalFetch; window.releaseUpload(); }')
        page.wait_for_function('() => document.querySelector("#profile-info").textContent.includes("cambió durante la carga")')
        assert page.evaluate('oido.store.data.settings.profiles[1].correction === "" && oido.sound.samples.correction === ""')
        page.select_option('#sel-route', 'wasapi::Line (Test piano)')
        page.wait_for_function('() => !oido.sound.switching')
        page.evaluate('''() => { const r=document.querySelector('#rng-gain'); r.value='-6.5';
          r.dispatchEvent(new Event('input',{bubbles:true})); r.dispatchEvent(new Event('change',{bubbles:true})); }''')
        page.select_option('#sel-ir', 'ir/clp825.wav')
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.sound.samples.correction === "ir/clp825.wav"')
        # UI contract for the live bridge, not a physical/plugin measurement.
        devices = [{'api': 'asio', 'name': 'Test DAC ASIO'}, {'api': 'wasapi', 'name': 'Speakers (Test DAC)', 'isDefault': True},
                   {'api': 'wasapi', 'name': 'Line (Test piano)'}]
        live = {'state': 'off', 'available': True, 'info': None, 'devices': devices, 'midiPorts': []}
        virtual_midi, configured, gains, detected, gain_requests, bypasses = [], [], [], [], [], []
        def live_api(route):
            op = route.request.url.split('/api/live/')[1].split('?')[0]
            if op == 'configure':
                body = route.request.post_data_json
                configured.append(body)
                prof = body['profile']
                live.update(state='ready', configurationId=f"stream-{len(configured)}", requested={'rate': prof['rate']}, info={'active': True, 'outputSamplePeak': 0.5, 'ceilingClippedSamples': 3,
                  'effective': {'api': prof['api'], 'exclusive': prof['exclusive'], 'device': prof['device'], 'rate': prof['rate'],
                                'block': prof['block'], 'reportedOutputLatencyMs': 12.7, 'correction': bool(prof['correction'])},
                  'midiInput': {'native': True, 'open': [], 'missing': [], 'dropped': {}}})
            elif op == 'detect':
                detected.append(route.request.post_data_json)
                prof = route.request.post_data_json['profile']
                best = {'api': prof['api'] or 'wasapi', 'device': prof['device'] or 'Speakers (Test DAC)',
                        'block': prof['block'] if prof['api'] == 'asio' else 0,
                        'exclusive': prof['exclusive'], 'rate': 44100}
                route.fulfill(json={'results': [{**best, 'ok': True, 'reportedLatencyMs': 3.5}], 'best': best}); return
            elif op == 'gain':
                body = route.request.post_data_json
                gain_requests.append(body)
                applied = body.get('configurationId') == live.get('configurationId')
                if applied:
                    gains.append(body['gainDb'])
                route.fulfill(json={'applied': applied}); return
            elif op == 'bypass':
                body = route.request.post_data_json
                bypasses.append(body)
                applied = body.get('configurationId') == live.get('configurationId') and bool(live['info'] and live['info']['effective']['correction'])
                if applied:
                    live['info']['correctionBypassed'] = body['bypass']
                route.fulfill(json={'applied': applied}); return
            elif op == 'close':
                live.update(state='off', info=None)
            elif op == 'midi':
                virtual_midi.extend(route.request.post_data_json['bytes'])
            route.fulfill(json=live if op in ('status', 'configure') else {'ok': True})
        page.route('**/api/live/**', live_api)
        page.evaluate('async () => { await oido.sound.direct.refresh(); oido.show("settings"); }')
        page.evaluate('window.oido.sound.samples.live([0x90,60,32])')
        page.select_option('#sel-engine', 'live')
        page.wait_for_function('() => !window.oido.sound.switching')
        page.select_option('#sel-route', 'wasapi-ex::Line (Test piano)')
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.sound.current === window.oido.sound.direct && window.oido.sound.direct.info.info?.effective?.device === "Line (Test piano)"')
        assert page.evaluate('window.oido.sound.samples.voices.size === 0 && window.oido.sound.samples.held.size === 0')
        body = configured[-1]
        assert 'target' not in body and body['profile']['name'] == 'Altavoces de prueba', body
        assert body['profile']['exclusive'] is True and body['profile']['block'] == 0 and body['profile']['gainDb'] == -6.5, body
        assert body['profile']['correction'] == 'ir/clp825.wav', body  # the profile keeps its own correction
        assert 'En vivo · WASAPI excl.' in page.inner_text('#pill-sound') and '12,7 ms' in page.inner_text('#pill-sound')
        assert 'WASAPI exclusivo · Line (Test piano)' in page.inner_text('#sel-route option:checked')
        assert page.is_disabled('#sel-block'), 'Windows chooses the exclusive WASAPI period'
        info = page.inner_text('#profile-info')
        assert 'Solicitado' in info and 'Efectivo' in info and 'declarada por el controlador' in info and 'recortad' in info, info
        # a live gain change is one small request, never a reconfiguration of the audio stream
        count = len(configured)
        page.evaluate('''() => { const r = document.querySelector('#rng-gain'); r.value = '-3';
          r.dispatchEvent(new Event('input', {bubbles:true})); r.dispatchEvent(new Event('change', {bubbles:true})); }''')
        page.wait_for_function('() => window.oido.store.data.settings.profiles[1].gainDb === -3')
        page.wait_for_timeout(400)
        assert gains and gains[-1] == -3 and len(configured) == count, (gains, len(configured), count)
        assert gain_requests[-1]['configurationId'] == live['configurationId']
        # The detect button must send the stored endpoint/driver and preserve gain and correction.
        page.click('#btn-detect')
        page.wait_for_function('() => !oido.sound.detecting && !oido.sound.switching')
        assert detected[-1]['profile']['device'] == 'Line (Test piano)', detected
        assert detected[-1]['profile']['api'] == 'wasapi'
        assert detected[-1]['profile']['exclusive'] is True
        assert len(configured) == count  # the result is a proposal
        page.click('#btn-probe-ignore')
        assert len(configured) == count
        page.click('#btn-detect')
        page.click('#btn-probe-accept')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.direct')
        assert len(configured) == count + 1
        assert configured[-1]['profile']['correction'] == 'ir/clp825.wav' and configured[-1]['profile']['gainDb'] == -3
        before_gain_requests = len(gain_requests)
        page.evaluate('''() => {
          const r=document.querySelector('#rng-gain');
          r.value='-24'; r.dispatchEvent(new Event('input',{bubbles:true}));
          r.dispatchEvent(new Event('change',{bubbles:true}));
          const sel=document.querySelector('#out-profile');
          sel.value='main'; sel.dispatchEvent(new Event('change'));
        }''')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.profileId === "main"')
        page.wait_for_timeout(150)
        assert len(gain_requests) == before_gain_requests, gain_requests
        assert configured[-1]['profile']['gainDb'] == -3
        # A gain saved while the next configure is held in flight must win, without a second configure.
        page.evaluate('''(id) => {
          const s=oido.sound;
          s.originalConfigure=s.direct.configure;
          s.direct.configure=async function(fields) {
            window.configureEntered=true;
            await new Promise(resolve => { window.releaseConfigure=resolve; });
            return s.originalConfigure.call(this,fields);
          };
          const sel=document.querySelector('#out-profile');
          sel.value=id; sel.dispatchEvent(new Event('change'));
        }''', new_id)
        page.wait_for_function('() => window.configureEntered')
        assert page.is_disabled('#rng-gain')
        count = len(configured)
        midi_count = len(virtual_midi)
        page.evaluate('''() => {
          const r=document.querySelector('#rng-gain');
          r.value='-18'; r.dispatchEvent(new Event('change',{bubbles:true}));
          oido.midi.simulate("noteon",{note:60,vel:90});
          oido.midi.simulate("noteoff",{note:60});
          oido.sound.direct.configure=oido.sound.originalConfigure;
          window.releaseConfigure();
        }''')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.direct')
        assert len(configured) == count + 1 and gains[-1] == -18, (configured[-1], gains)
        assert len(virtual_midi) == midi_count
        page.evaluate('''() => { const r=document.querySelector('#rng-gain'); r.value='-3';
          r.dispatchEvent(new Event('input',{bubbles:true})); r.dispatchEvent(new Event('change',{bubbles:true})); }''')
        page.wait_for_function('() => oido.sound.direct.queue.then(() => true)')
        page.wait_for_timeout(150)
        page.evaluate('''() => { for(const note of [60,64,67]) oido.midi.simulate("noteon",{note,vel:90}); }''')
        page.wait_for_function('() => !window.oido.sound.direct._busy')
        assert virtual_midi == [0x9f, 60, 97, 0x9f, 64, 97, 0x9f, 67, 97]
        page.evaluate('''() => { for(const note of [60,64,67]) oido.midi.simulate("noteoff",{note}); }''')
        page.wait_for_function('() => !window.oido.sound.direct._busy')
        assert virtual_midi[-9:] == [0x8f, 60, 0, 0x8f, 64, 0, 0x8f, 67, 0]
        page.select_option('#sel-ir', '')
        page.wait_for_function('() => !window.oido.sound.switching && !window.oido.sound.direct.info.info.effective.correction')
        page.select_option('#sel-ir', 'ir/clp825.wav')
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.sound.direct.info.info.effective.correction')
        # Live A/B: scoped to the current stream, never stored, undone when leaving Ajustes.
        page.wait_for_function('() => !document.querySelector("#btn-ir-ab").disabled')
        configures = len(configured)
        page.click('#btn-ir-ab')
        page.wait_for_function('() => document.querySelector("#btn-ir-ab").getAttribute("aria-pressed") === "true"')
        assert bypasses[-1] == {'bypass': True, 'configurationId': live['configurationId']}, bypasses
        assert len(configured) == configures, 'A/B must not reopen the stream'
        assert 'bypass' not in str(page.evaluate('oido.store.data.settings.profiles'))
        page.click('[data-go="home"]')
        page.wait_for_timeout(300)
        assert bypasses[-1]['bypass'] is False, bypasses
        page.evaluate('oido.show("settings")')
        # the other profile is independent: switching must not carry this route, correction or gain
        page.select_option('#out-profile', 'main')
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.sound.profileId === "main" && window.oido.sound.current === window.oido.sound.direct')
        main = configured[-1]['profile']
        assert main['device'] != 'Line (Test piano)' and main['correction'] == '' and main['gainDb'] == -3, main
        page.select_option('#out-profile', new_id)
        page.wait_for_function('(id) => !window.oido.sound.switching && window.oido.sound.profileId === id && window.oido.sound.current === window.oido.sound.direct', arg=new_id)
        assert configured[-1]['profile']['correction'] == 'ir/clp825.wav' and configured[-1]['profile']['gainDb'] == -3
        page.click('[data-go="home"]')
        page.click('[data-start="melodies"]')
        introductions(page)
        scored = page.evaluate('window.oido.trainer.session.n')
        page.evaluate('window.oido.sound.direct.onError(new Error("Fallo de salida inyectado"))')
        wait_phase(page, 'paused')
        page.wait_for_function('() => window.oido.sound.current === window.oido.sound.samples')
        assert page.evaluate('window.oido.trainer.session.n') == scored
        # Fallback is allowed only on the exact same endpoint, at the same profile gain/correction.
        assert page.evaluate('window.oido.sound.samples.correction') == 'ir/clp825.wav'
        assert page.evaluate('window.oido.sound.samples.gainDb') == -3
        assert page.evaluate('window.oido.sound.degraded')
        assert 'bad' in page.get_attribute('#pill-sound', 'class'), 'strict latency mode must flag the slower engine'
        page.keyboard.press('Escape')
        page.click('[data-go="settings"]')
        page.select_option('#sel-engine', 'samples')
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.sound.current === window.oido.sound.samples && !window.oido.sound.degraded')
        assert 'WASAPI exclusivo' not in page.inner_text('#sel-route'), 'browser samples cannot promise an exclusive driver'
        # Standalone has independent output/volume: explicit only, and its owned engine is released on exit.
        standalone_ops = []
        standalone_state = {'state': 'off'}
        def standalone_api(route):
            op = route.request.url.split('/api/pianoteq/')[1].split('?')[0]
            standalone_ops.append(op)
            if op == 'activate':
                standalone_state.update(state='ready', preset='Shigeru Kawai SK-EX Warm', presetBank='', presetInstrument='Grand Shigeru Kawai SK-EX', verified=True, device='Test ASIO', bufferMs=1.5)
            elif op == 'close':
                standalone_state['state'] = 'off'
            elif op == 'presets':
                return route.fulfill(json={'presets': [
                    {'name': 'Shigeru Kawai SK-EX Warm', 'bank': '', 'instrument': 'Grand Shigeru Kawai SK-EX', 'licensed': True},
                    {'name': 'Erard Close Mic', 'bank': '', 'instrument': 'Erard (1922)', 'licensed': True}], 'unlicensed': 3})
            elif op == 'preset':
                body = route.request.post_data_json
                standalone_state.update(preset=body['name'], presetBank=body['bank'], presetInstrument='Erard (1922)', verified=True)
                return route.fulfill(json=standalone_state)
            route.fulfill(json=standalone_state if op in ('status', 'activate') else {'ok': True})
        page.route('**/api/pianoteq/**', standalone_api)
        page.select_option('#sel-engine', 'standalone')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.pianoteq')
        assert page.is_disabled('#rng-gain') and page.is_disabled('#sel-ir')
        # Timbre: licensed catalogue only, effective preset verified, choice remembered; the live engine stays on Warm.
        page.wait_for_function('() => !document.querySelector("#sel-preset").disabled && document.querySelectorAll("#sel-preset option").length == 2')
        assert 'Efectivo:' in page.inner_text('#preset-info') and 'Test ASIO' in page.inner_text('#preset-info')
        page.select_option('#sel-preset', label='Erard Close Mic')
        page.wait_for_function('() => oido.store.data.settings.pianoteqPreset?.name === "Erard Close Mic"')
        assert 'Erard (1922)' in page.inner_text('#preset-info')
        assert page.evaluate('oido.store.data.settings.profiles[1].correction') == 'ir/clp825.wav'
        page.select_option('#sel-engine', 'samples')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.samples')
        assert 'close' in standalone_ops and standalone_state['state'] == 'off'
        standalone_activations = standalone_ops.count('activate')
        live['available'] = False
        page.select_option('#sel-engine', 'live')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.samples')
        assert standalone_ops.count('activate') == standalone_activations
        page.select_option('#sel-engine', 'samples')
        page.wait_for_function('() => !oido.sound.switching')
        # MIDI's own sound/volume is also explicit; a missing instrument never falls back to another output.
        page.evaluate('''() => {
          window.originalFindOutput=oido.midi.findOutput;
          window.testMidiBytes=[];
          const output={state:"connected",send:bytes=>testMidiBytes.push(...bytes),clear(){}};
          oido.midi.findOutput=()=>output;
        }''')
        page.select_option('#sel-engine', 'midi')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.instrument')
        assert page.is_disabled('#rng-gain')
        page.evaluate('() => { oido.sound.screen(60,true); oido.sound.screen(60,false); }')
        assert page.evaluate('window.testMidiBytes') == [0x9f, 60, 97, 0x8f, 60, 0]
        page.evaluate('''async () => {
          oido.midi.findOutput=()=>undefined;
          await oido.sound.choose().catch(e=>{window.missingMidi=e.message;});
        }''')
        assert page.evaluate('oido.sound.current === null') and 'no está conectado' in page.evaluate('window.missingMidi')
        page.evaluate('() => { oido.midi.findOutput=window.originalFindOutput; }')
        page.select_option('#sel-engine', 'samples')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.samples')
        page.unroute('**/api/pianoteq/**', standalone_api)
        # Similar names are not safe substitutes, even when only one of them is connected.
        page.evaluate('''async () => {
          oido.sound.listOutputs=async function() { return this.outputs=[{label:"Line (Test piano 2)",deviceId:"wrong"}]; };
          await oido.sound.choose().catch(e => { window.routeRejection=e.message; });
        }''')
        assert page.evaluate('oido.sound.current === null && oido.sound.samples.pre.gain.value === 0')
        assert 'inequívoca' in page.evaluate('window.routeRejection')
        assert page.evaluate('oido.sound.samples.testSink') == 'test-piano', 'never open an unrelated/default sink'
        page.evaluate('''async () => {
          oido.sound.listOutputs=async function() { return this.outputs=[{label:"Line (Test piano)",deviceId:"test-piano"}]; };
          await oido.sound.choose();
        }''')
        # A manually changed output must lose the old IR and start at a conservative level.
        page.select_option('#sel-route', '')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.samples')
        assert page.evaluate('oido.sound.samples.correction') == ''
        assert page.evaluate('oido.sound.samples.gainDb') == -12
        page.unroute('**/api/live/**', live_api)
        print('Live UI contract: profiles, in-place gain, corrected/dry mode, failure pause and honest sample fallback OK (mock protocol)')
        # Rapid switches must finish in the latest requested profile with no stale convolution.
        page.evaluate('''(id) => { const sel = document.querySelector('#out-profile');
          const pick = (v) => { sel.value = v; sel.dispatchEvent(new Event('change')); };
          for(let i=0;i<10;i++){ pick('main'); pick(id); } pick('main'); }''', new_id)
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.sound.profileId === "main" && !window.oido.sound.samples.correction', timeout=15000)
        # deleting the active profile falls back to the remaining one and hides the header switch
        page.select_option('#sel-profile', new_id)
        page.wait_for_function('(id) => !window.oido.sound.switching && window.oido.sound.profileId === id', arg=new_id)
        page.click('#btn-profile-del')
        page.wait_for_function('() => !window.oido.sound.switching && window.oido.sound.profileId === "main"')
        assert page.evaluate('window.oido.store.data.settings.profiles.map((p) => p.id)') == ['main']
        assert page.is_hidden('#out-profile') and page.is_disabled('#btn-profile-del')
        page.click('#btn-diagnostics')
        page.wait_for_function('() => document.querySelector("#diagnostics").textContent.includes("progressRevision")')
        assert 'progressRevision' in page.inner_text('#diagnostics')
        diagnostics = json.loads(page.inner_text('#diagnostics'))
        assert isinstance(diagnostics['sound']['engine'], str) and '=>' not in diagnostics['sound']['engine'], diagnostics['sound']
        assert diagnostics['sound']['latencyChecks'][0]['verdict'] == 'slight'
        assert diagnostics['sound']['activeProfile']['id'] == 'main', diagnostics['sound']
        awaitable = page.evaluate('window.oido.store.save(true)')
        assert not page.evaluate('window.oido.store.conflict')
        assert not page.evaluate('window.oido.store.pending')
        assert not errors, errors
        assert not http_errors, http_errors
        # Leave a portable default samples profile for the following reload/offline persistence checks.
        page.select_option('#sel-route', '')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.samples')
        page.select_option('#sel-engine', 'samples')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.current === oido.sound.samples')
        page.evaluate('oido.store.save(true)')
        current = ctx.request.get(url + '/api/progress')
        remote = current.json(); remote['settings']['sessionLength'] = 23
        assert ctx.request.put(url + '/api/progress', data=json.dumps(remote),
                               headers={'If-Match': current.headers['etag']}).status == 200
        page.evaluate('''async () => { window.oido.store.data.settings.sessionLength=91;
          await window.oido.store.save(true); }''')
        assert page.evaluate('window.oido.store.conflict')
        for _ in range(2):
            page.reload()
            page.wait_for_function('() => window.oido && document.querySelector("#cards .card")')
            assert page.evaluate('window.oido.store.conflict && window.oido.store.data.settings.sessionLength === 91')
            assert ctx.request.get(url + '/api/progress').json()['settings']['sessionLength'] == 23
        page.click('[data-go="settings"]')
        with page.expect_download() as exported:
            page.click('#btn-load-server')
        exported.value.save_as(OUT / 'conflict-export.json')
        assert json.loads((OUT / 'conflict-export.json').read_text())['settings']['sessionLength'] == 91
        # A browser may cancel a download. Neither a click nor a wrong file is a receipt.
        page.wait_for_selector('#draft-dialog')
        assert page.evaluate('oido.store.conflict && oido.store.data.settings.sessionLength === 91')
        assert page.is_disabled('#btn-draft-confirm')
        page.locator('#check-draft-file').set_input_files(
            dict(name='otra.json',mimeType='application/json',buffer=b'{}'))
        page.wait_for_function('() => document.querySelector("#draft-check-result").textContent.includes("No coincide")')
        assert page.is_disabled('#btn-draft-confirm')
        page.keyboard.press('Escape')
        assert page.evaluate('oido.store.conflict')
        with page.expect_download() as second:
            page.click('#btn-load-server')
        second.value.save_as(OUT / 'second-conflict-export.json')
        page.locator('#check-draft-file').set_input_files(OUT / 'second-conflict-export.json')
        page.click('#btn-draft-confirm')
        page.wait_for_function('() => !window.oido.store.conflict && window.oido.store.data.settings.sessionLength === 23')
        assert ctx.request.get(url + '/api/progress').json()['settings']['sessionLength'] == 23
        assert http_errors == [(url + '/api/progress', 409)], http_errors
        assert all(e == 'Failed to load resource: the server responded with a status of 409 (Conflict)' for e in errors), errors
        page.evaluate('''() => { const s=window.oido.sound; s.play([{t:0,notes:[60],dur:5}]); s.stop(); }''')
        page.wait_for_timeout(250)
        assert page.evaluate('window.oido.sound.samples.voices.size') == 0
        # Smaller window: important actions remain reachable and no horizontal page overflow.
        page.set_viewport_size({'width': 800, 'height': 600})
        page.screenshot(path=OUT / 'compact-settings.png')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        check_progress_restore(page, ctx, url)
        check_previous_level_review(page)
        browser.close()
    print('E2E OK: real Edge/sample graph; simulated answers/disconnect/pedals; protected conflict export; isolated files; no unexpected console errors')


def check_progress_restore(page, ctx, url):
    endpoint = url + '/api/progress'
    original = ctx.request.get(endpoint)
    local = original.json()
    incoming = original.json()
    incoming['exercises']['intervals']['total'] += 200
    incoming['settings']['rhythmBpm'] = 105
    incoming['settings']['midiIn'] = 'Otro piano'
    incoming['settings']['profiles'][0].update({'name': 'Otro ordenador', 'engine': 'midi', 'gainDb': 9})

    def select_file(data):
        page.locator('#restore-file').set_input_files({'name': 'copia de Oído.json', 'mimeType': 'application/json', 'buffer': data})

    select_file(b'{')
    page.wait_for_function("() => document.querySelector('#restore-status').textContent.includes('JSON válido')")
    select_file(b'{"name":"other"}')
    page.wait_for_function("() => document.querySelector('#restore-status').textContent.includes('copia de progreso')")
    assert not page.locator('#restore-dialog').is_visible()

    data = b'\xef\xbb\xbf' + json.dumps(incoming, ensure_ascii=False, indent=1).encode('utf-8')
    select_file(data)
    page.locator('#restore-dialog').wait_for()
    assert page.locator('#restore-current').inner_text() != page.locator('#restore-incoming').inner_text()
    assert page.evaluate("document.activeElement.id") == 'btn-restore-cancel'
    page.keyboard.press('Escape')
    page.locator('#restore-dialog').wait_for(state='hidden')
    assert ctx.request.get(endpoint).headers['etag'] == original.headers['etag']

    select_file(data)
    page.locator('#restore-dialog').wait_for()
    local['settings']['notation'] = 'en'
    assert ctx.request.put(endpoint, data=json.dumps(local), headers={'If-Match': original.headers['etag']}).status == 200
    page.click('#btn-restore-confirm')
    page.wait_for_function("() => document.querySelector('#restore-error').textContent.includes('progreso cambió')")
    assert ctx.request.get(endpoint).json() == local
    page.click('#btn-restore-cancel')

    page.reload()
    page.wait_for_function('() => window.oido?.store.data && window.oido.sound.current')
    page.click('header [data-go="settings"]')
    page.set_viewport_size({'width': 320, 'height': 700})
    select_file(data)
    page.locator('#restore-dialog').wait_for()
    assert page.locator('#restore-dialog').evaluate('(el) => el.scrollWidth <= el.clientWidth')
    page.screenshot(path=OUT / 'compact-restore.png')
    page.click('#btn-restore-confirm')
    page.wait_for_function("() => document.querySelector('#restore-status').textContent.includes('Historial restaurado')")
    assert 'antes-de-restaurar-' in page.locator('#restore-status').inner_text()
    restored = ctx.request.get(endpoint).json()
    assert restored['exercises'] == incoming['exercises']
    assert restored['settings']['rhythmBpm'] == 105
    assert restored['settings']['profiles'] == local['settings']['profiles']
    assert restored['settings']['midiIn'] == local['settings']['midiIn']
    page.reload()
    page.wait_for_function('() => window.oido?.store.data && window.oido.sound.current')
    assert page.evaluate('oido.store.data.exercises.intervals.total') == incoming['exercises']['intervals']['total']
    for screen in ['home', 'settings', 'stats']:
        page.click(f'header [data-go="{screen}"]')
        assert page.locator(f'#{screen}').evaluate('(el) => el.scrollWidth <= el.clientWidth'), screen
    page.select_option('#stats-filter', 'all')
    assert int(page.locator('#stats .kpi b').first.inner_text()) == sum(v['total'] for v in incoming['exercises'].values())
    page.select_option('#stats-filter', 'intervals')
    assert page.locator('#stats').evaluate('(el) => el.scrollWidth <= el.clientWidth'), 'exercise stats'
    print('Progress restore: preview, cancellation, stale revision, local hardware preserved, reload and 320 px reflow OK')


def check_previous_level_review(page):
    page.set_viewport_size({'width': 1000, 'height': 820})
    earlier = page.evaluate('''async () => {
      const { recordAnswer, recordExposure, setLevel } = await import('/js/progress.js');
      const { normalizeProgress } = await import('/js/model.js');
      const { practiceScope } = await import('/js/practice.js');
      const { data } = oido.store;
      // An earlier exercise in this same browser has already exposed some level-zero items today.
      // Set up an independent history: one song fragment re-heard today and another still due.
      const state = data.exercises.melodies = normalizeProgress({}).exercises.melodies;
      const scope = practiceScope('melodies', data.settings, 0);
      for (const item of [0, 1]) recordAnswer(state, {item, level:0, scope, ok:true, now:Date.now() - 40*86400000});
      recordExposure(state,0,scope,Date.now(),{defer:false});
      setLevel(state, 2);
      data.settings.autoNext = true;
      oido.show('home');
      return scope;
    }''')
    assert 'Repaso de Memoria de melodías, nivel 1' in page.inner_text('#practice-plan')
    page.click('#btn-plan')
    # Only one overdue retrieval before today's main practice, even after a long break.
    wait_phase(page, 'answering')  # audio initialization is asynchronous
    assert page.evaluate('oido.trainer.plan.blocks[0].count') == 1
    question = page.evaluate('oido.trainer.q')
    assert len(question['targets']) == 3, 'review needs the old level’s actual three-note exercise'
    assert question['item']==1, 'item 0 was heard today'
    for note in question['targets']:
        play_answer(page, [note])
    wait_phase(page, 'overlay')
    assert 'Has subido' not in page.inner_text('#overlay-card')
    result = page.evaluate('''() => {
      const data = oido.store.data;
      return { session:data.sessions.at(-1), level:data.exercises.melodies.level, trials:data.exercises.melodies.trials.slice(-1) };
    }''')
    assert result['level'] == 2
    assert result['session']['level'] == result['session']['endLevel'] == 0
    assert result['session']['mode'] == 'review' and result['session']['n'] == 1
    assert all(t['scope'] == earlier and t['level'] == 0 for t in result['trials'])
    page.click('#ov-end')
    print('Previous-level review: original melody length, excludes recent exposure, correct scope and level preserved')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--headed', action='store_true')
    parser.add_argument('--url', help='Existing isolated test server, not the daily-use server')
    parser.add_argument('--synthetic-assets', action='store_true', help='Synthetic IRs and no samples (automatic on a public clone)')
    options = parser.parse_args()
    if options.url:
        run(options.url, options.headed)
    else:
        with tempfile.TemporaryDirectory(prefix='oido-e2e-') as data:
            extra = []
            if options.synthetic_assets or not fixtures.private_assets_present():
                UPLOAD_IR = fixtures.make_assets(Path(data) / 'assets')
                extra = ['--assets-dir', str(Path(data) / 'assets')]
                print('synthetic assets: generated IRs, no Pianoteq samples (built-in synthetic piano)')
            server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--port', '0', '--no-pianoteq', '--data-dir', data, *extra], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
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
