"""Songs (repertoire) in real Edge: the card, the local library (valid and broken files), study mode that waits forever,
tempo mode at a reduced tempo with click and the other hand sounding, sections, pause/resume keeping progress, the scrolling
score of a long song and the report's next steps. Isolated server without Pianoteq, synthetic MIDI answers.
python test/e2e_songs.py [--headed]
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
from e2e_pieces import phase, wait_phase, take, press, play_tempo, play_study, report, set_select

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'test' / 'out'
OUT.mkdir(exist_ok=True)
sys.stdout.reconfigure(encoding='utf-8')

# A long library song (32 bars, two hands, written sections) and a broken file: both must reach the card.
LONG = {
    'title': 'Canción larga de prueba', 'composer': 'Prueba', 'arranger': 'Oído', 'level': 1, 'key': 'C', 'time': [4, 4], 'bpm': 90,
    'rh': ' | '.join(['C4q D4q E4q F4q', 'G4h G4h', 'A4q G4q F4q E4q', 'D4w'] * 8),
    'lh': ' | '.join(['C3w', 'C3w', 'F3w', 'G3w'] * 8),
    'chords': ' | '.join(['C', 'C', 'F', 'G'] * 8),
    'sections': [{'name': 'Primera mitad', 'from': 1, 'to': 16}, {'name': 'Segunda mitad', 'from': 17, 'to': 32}],
}
REST = {'title': 'Silencio escrito', 'level': 1, 'bpm': 260, 'rh': 'C4q rh. | ' + 'rw | ' * 5 + 'D4w'}
TEMPO = {'title': 'Cambio de tempo', 'level': 1, 'bpm': 120, 'rh': 'C4q D4q E4q F4q | G4q A4q B4q C5q',
         'tempoChanges': [{'bar': 1, 'beat': 3, 'bpm': 60}, {'bar': 2, 'bpm': 240}],
         'sections': [{'name': 'Final', 'from': 2, 'to': 2}]}
EXPRESSION = {'title': 'Frase expresiva', 'level': 1, 'bpm': 120,
              'rh': 'C4q D4q E4q F4q | G4q A4q B4q C5q | D5q E5q F5q G5q',
              'expression': [{'kind': 'rit', 'from': 2, 'to': 3}]}
SLOW = {'title': 'Toma sin guia', 'level': 1, 'bpm': 240, 'rh': ' | '.join(['C4q D4q E4q F4q'] * 8)}
HOLD = {'title': 'Calderón de prueba', 'level': 1, 'bpm': 240, 'rh': 'C4q D4q^ E4q F4q'}
DIRECTION = {'title': 'Dirección sin metrónomo', 'level': 1, 'bpm': 240, 'rh': 'C4q D4q E4q F4q | G4q A4q B4q C5q',
             'tempoDirections': [{'bar': 1, 'kind': 'moltoRubato'}, {'bar': 2, 'kind': 'aTempo'}]}
ENDING = {'title': 'Cierre flexible de prueba', 'level': 1, 'bpm': 120, 'rh': 'C5w^', 'lh': '[C3 E3 G3]w^', 'freeEnding': True}
GUIDE = {'title': 'Ayuda de notas de prueba', 'level': 1, 'bpm': 120,
         'rh': 'C#4h~ C#4h', 'lh': '[F2 Ab2 C3]h!down G2q [G2 C#4]q'}
FORMAT3 = {'title': 'Ligaduras opcionales y cierre libre', 'level': 1, 'format': 3, 'key': 'C', 'time': [4, 4], 'bpm': 72,
           'rh': '(C4)q~ C4q~ ((C4))q~ C4q | C5q D5q [C5 E5 G5 B5 D6]q rq',
           'lh': 'C3w | C3q C3q [C3 E3 G3]q rq', 'chords': 'C | Cmaj9',
           'pedal': [{'start': {'bar': 1, 'beat': 1}, 'end': {'bar': 1, 'beat': 4}}], 'freeEnding': True}


def song_ids(page):
    return page.evaluate('[...document.querySelectorAll("[data-song] option")].map(o => ({id: +o.value, text: o.textContent}))')


def choose_song(page, song_id):
    page.select_option('[data-song]', str(song_id))
    page.wait_for_timeout(150)


def start(page):
    page.click('[data-start="songs"]')
    for _ in range(60):
        if phase(page) == 'answering':
            return
        if phase(page) == 'overlay':
            page.keyboard.press('Enter')
        page.wait_for_timeout(150)
    wait_phase(page, 'answering')


def home(page):
    page.keyboard.press('Escape')
    page.wait_for_selector('#home.active')


def run(url, headed=False):
    errors = []
    with sync_playwright() as p:
        browser = edge(p, headed)
        ctx = isolated_context(browser, viewport={'width': 1280, 'height': 900})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.goto(url)
        page.wait_for_function('() => window.oido && document.querySelector("#cards .card")')
        page.wait_for_function('() => window.oido.sound.samples?.ready')
        page.wait_for_function('() => window.oido.midi.status !== "init"')
        assert page.evaluate('oido.store.data.settings.pauseOnFocusLoss') is True, 'new and migrated users pause on focus loss by default'
        page.evaluate('''() => { const m=oido.midi; for (const port of m.inputs) port.onmidimessage=null; if(m.access) m.access.onstatechange=null; }''')

        # The card: built-ins grouped by level, the library song marked, the broken file reported by name.
        card = page.locator('#card-songs')
        assert card.count() == 1
        card.scroll_into_view_if_needed()
        ids = song_ids(page)
        assert len(ids) >= 13, ids
        assert any('biblioteca' in o['text'] for o in ids), ids
        assert page.locator('#card-songs .song-errors').count() == 1
        assert 'rota.json' in page.locator('#card-songs .song-errors').text_content()
        assert page.locator('#card-songs [data-practice-setting="songTempo"]').count() == 0, 'study mode has no tempo choice'
        card.screenshot(path=OUT / 'songs-card.png')

        # Study mode: nothing happens while you think; a wrong key is marked, the right one moves on.
        choose_song(page, 1)
        start(page)
        t = take(page)
        assert t['mode'] == 'study' and t['bars'] == 12, t
        page.wait_for_timeout(5100)
        assert phase(page) == 'answering', 'study mode waits as long as needed'
        assert page.evaluate('oido.trainer.take.follower.i') == 0
        play_study(page, t, wrong_at=3)
        r = report(page)
        assert any('Probar con ritmo' in b for b in r['buttons']), r
        print('study (Estrellita): waited 5.1 s untouched, then', r['title'], r['kpis'])
        page.screenshot(path=OUT / 'songs-study-report.png')
        # «Probar con ritmo» switches the saved mode and starts the song at tempo.
        page.click('#p-report button:has-text("Probar con ritmo")')
        for _ in range(40):
            if phase(page) == 'answering':
                break
            page.wait_for_timeout(150)
        wait_phase(page, 'answering')
        assert page.evaluate('oido.store.data.settings.songMode') == 'tempo'
        assert take(page)['mode'] == 'tempo'
        home(page)

        # The next attack follows a written silence longer than the old inactivity timer.
        choose_song(page, next(o['id'] for o in ids if 'Silencio escrito' in o['text']))
        start(page)
        t = take(page)
        play_tempo(page, t)
        assert phase(page) == 'answering', 'the written last note and the rest of its bar are still in progress'
        page.wait_for_selector(f'#p-score .bar-current[data-score-bar="{t["bars"] - 1}"]')
        assert report(page)['title'].startswith('✓')
        home(page)

        choose_song(page, next(o['id'] for o in ids if 'Cambio de tempo' in o['text']))
        start(page)
        assert page.locator('#p-score .tempo-mark').all_text_contents() == ['♩ = 120', '♩ = 60', '♩ = 240']
        t = take(page)
        started = time.perf_counter()
        for attack, offset in zip(t['perf'], (0, 0.5, 1, 2, 3, 3.25, 3.5, 3.75), strict=True):
            time.sleep(max(0, started + offset - time.perf_counter()))
            press(page, attack['notes'], 25)
        assert report(page)['title'].startswith('✓'), report(page)
        home(page)
        set_select(page, '#card-songs [data-practice-setting="songSection"]', '0')
        assert '240 pulsos/min' in page.locator('#card-songs [data-practice-setting="songTempo"] option:checked').text_content()

        choose_song(page, next(o['id'] for o in ids if 'Frase expresiva' in o['text']))
        assert 'guía sonora' in card.text_content()
        page.uncheck('#card-songs [data-practice-setting="songClick"]')
        assert 'Desplaza la partitura a mano' in card.text_content()
        start(page)
        assert page.locator('#p-score .expression-mark').all_text_contents() == ['rit.']
        assert page.locator('#p-score [data-score-bar]').count() == 0
        started = time.perf_counter()
        offsets = (0, 0.5, 1, 1.5, 2, 2.56, 3.16, 3.80, 4.46, 5.14, 5.83, 6.55)
        for attack, offset in zip(take(page)['perf'], offsets, strict=True):
            time.sleep(max(0, started + offset - time.perf_counter()))
            press(page, attack['notes'], 25)
        r = report(page)
        assert r['title'].startswith('✓') and '100 %Ritmo' in r['kpis'], r
        home(page)

        choose_song(page, next(o['id'] for o in ids if 'Toma sin guia' in o['text']))
        start(page)
        t = take(page)
        assert t['bpm'] == 240 and len(t['perf']) == 32
        offsets = [i * 0.2775 for i in range(32)]
        started = time.perf_counter()
        for attack, offset in zip(t['perf'], offsets, strict=True):
            time.sleep(max(0, started + offset - time.perf_counter()))
            assert phase(page) == 'answering', 'the input must stay open through the slightly slower last attack'
            press(page, attack['notes'], 25)
        page.keyboard.press('Enter')
        assert report(page)['title'].startswith('✓'), report(page)
        home(page)
        choose_song(page, next(o['id'] for o in ids if 'Calderón de prueba' in o['text']))
        start(page)
        started = time.perf_counter()
        for attack, offset in zip(take(page)['perf'], (0, 0.25, 3.5, 3.75), strict=True):
            time.sleep(max(0, started + offset - time.perf_counter()))
            assert phase(page) == 'answering', 'an internal fermata must outlast the ordinary song deadline'
            press(page, attack['notes'], 25)
        page.keyboard.press('Enter')
        r = report(page)
        assert r['title'].startswith('✓') and '100 %Ritmo' in r['kpis'], r
        home(page)
        choose_song(page, next(o['id'] for o in ids if 'Dirección sin metrónomo' in o['text']))
        start(page)
        assert page.locator('#p-score .tempo-direction').all_text_contents() == ['Molto rubato', 'A tempo']
        assert 'mantén el pedal central' in page.locator('#p-prompt').text_content()
        started = time.perf_counter()
        offsets = (0, 0.25, 0.80, 1.05, 1.30, 1.55, 1.80, 2.05)
        for attack, offset in zip(take(page)['perf'], offsets, strict=True):
            time.sleep(max(0, started + offset - time.perf_counter()))
            press(page, attack['notes'], 25)
        assert phase(page) == 'answering'
        count = page.evaluate('oido.trainer.session.n')
        page.evaluate('oido.midi.simulate("pedal", { cc: 66, down: true })')
        r = report(page)
        page.evaluate('oido.midi.simulate("pedal", { cc: 66, down: false })')
        assert r['title'] == 'Revisión de la toma' and 'subdivisión' in page.locator('#p-report').text_content().lower(), r
        assert page.evaluate('oido.trainer.session.n') == count, 'a qualitative review must not count as a failed take'
        home(page)
        page.check('#card-songs [data-practice-setting="songClick"]')

        # Tempo mode with a pickup, at 70 %, both hands, click on: aligned and passed; the report offers the next tempo.
        choose_song(page, 12)
        set_select(page, '#card-songs [data-practice-setting="songTempo"]', '70')
        assert page.locator('#card-songs [data-practice-setting="songClick"]').is_checked()
        start(page)
        t = take(page)
        assert t['mode'] == 'tempo' and t['bpm'] == 70, t
        play_tempo(page, t)
        r = report(page)
        assert r['title'].startswith('✓'), r
        assert any(b.startswith('Subir tempo (80 %)') for b in r['buttons']), r
        print('tempo with pickup (Cumpleaños feliz 70 %):', r['title'], r['kpis'])
        # Subir tempo: next take at 80 %.
        page.click('#p-report button:has-text("Subir tempo")')
        wait_phase(page, 'answering')
        assert take(page)['bpm'] == 80
        assert page.evaluate('oido.store.data.settings.songTempo') == 80
        home(page)

        # One hand while the other sounds, on a section: only that hand's notes are expected.
        choose_song(page, 10)
        set_select(page, '#card-songs [data-practice-setting="songHand"]', 'left')
        assert page.locator('#card-songs [data-practice-setting="songAccomp"]').count() == 1
        sections = page.evaluate('[...document.querySelectorAll("#card-songs [data-practice-setting=songSection] option")].map(o => o.value)')
        assert len(sections) > 2, sections
        set_select(page, '#card-songs [data-practice-setting="songSection"]', sections[1])
        set_select(page, '#card-songs [data-practice-setting="songTempo"]', '100')
        start(page)
        t = take(page)
        assert all(n < 60 for pf in t['perf'] for n in pf['notes']), 'left hand only'
        assert page.evaluate('!!oido.trainer.take.spec.accomp'), 'the right hand sounds as accompaniment'
        play_tempo(page, t)
        r = report(page)
        assert r['title'].startswith('✓'), r
        assert r['buttons'][0].startswith('Siguiente:'), r
        print('left hand with the right sounding, section', sections[1], '->', r['buttons'][0])
        home(page)

        # A long library song in study mode: the score scrolls inside its box and follows the cursor; pausing keeps progress.
        long_id = next(o['id'] for o in ids if 'larga' in o['text'])
        choose_song(page, long_id)
        set_select(page, '#card-songs [data-practice-setting="songMode"]', 'study')
        set_select(page, '#card-songs [data-practice-setting="songHand"]', 'both')
        set_select(page, '#card-songs [data-practice-setting="songSection"]', 'all')
        start(page)
        t = take(page)
        assert t['bars'] == 32
        box = page.evaluate('(() => { const b=document.querySelector("#p-score"); return {cls:b.className, sh:b.scrollHeight, ch:b.clientHeight, top:b.scrollTop}; })()')
        assert 'song' in box['cls'] and box['sh'] > box['ch'] + 50, box
        page.screenshot(path=OUT / 'songs-long-start.png')
        half = len(t['perf']) // 2
        svg = page.locator('#p-score svg').element_handle()
        first = t['perf'][0]['notes']
        assert len(first) == 2
        press(page, first[:1])
        press(page, first[1:])
        assert page.evaluate('oido.trainer.take.follower.i') == 0, 'released notes cannot complete a chord'
        for pf in t['perf'][:half]:
            press(page, pf['notes'])
            page.wait_for_timeout(60)
        assert svg.evaluate('(el) => el === document.querySelector("#p-score svg")'), 'study updates marks without rebuilding the score'
        page.wait_for_timeout(700)
        scrolled = page.evaluate('document.querySelector("#p-score").scrollTop')
        assert scrolled > 0, 'the score followed the cursor down'
        page.keyboard.press('p')
        page.wait_for_function('oido.trainer.phase === "paused"')
        page.keyboard.press('p')
        wait_phase(page, 'answering')
        assert page.evaluate('oido.trainer.take.follower.i') == half, 'resuming a study take keeps its progress'
        for pf in t['perf'][half:]:
            press(page, pf['notes'])
            page.wait_for_timeout(60)
        r = report(page)
        assert r['title'].startswith('✓'), r
        print('long library song: score scrolled to', scrolled, 'px; pause/resume kept the cursor; ', r['title'])
        home(page)

        # Long song at tempo: the view follows the beat on its own.
        set_select(page, '#card-songs [data-practice-setting="songMode"]', 'tempo')
        set_select(page, '#card-songs [data-practice-setting="songTempo"]', '125')
        start(page)
        t = take(page)
        started = time.perf_counter()
        play_tempo(page, t)
        r = report(page)
        assert r['title'].startswith('✓'), r
        print(f'long song at 125 % ({t["bpm"]} bpm, {len(t["perf"])} attacks) played and scored in {time.perf_counter() - started:.1f} s:', r['kpis'])
        home(page)

        # A free ending is different from ordinary study chords: notes can be released during a roll.
        choose_song(page, next(o['id'] for o in ids if 'Cierre flexible de prueba' in o['text']))
        set_select(page, '#card-songs [data-practice-setting="songMode"]', 'study')
        start(page)
        assert page.locator('#p-score .free-ending').count() == 2
        for midi in (55, 64, 72):
            press(page, [midi])
        ending_state = page.evaluate('''() => {
          const t = oido.trainer, f = t.take?.follower;
          return {mode:t.take?.mode, phase:t.phase, takeDone:t.take?.done, i:f?.i, done:f?.done,
            got:[...(f?.got ?? [])], current:f?.current, compiledEnd:t.take?.compiled?.perf.at(-1),
            errors:f?.errors?.slice(-1), readyAt:t.take?.readyAt, now:performance.now(),
            midiStatus:oido.midi.status};
        }''')
        assert ending_state['done'], ending_state
        assert report(page)['title'].startswith('✓')
        home(page)
        for hand in ('right', 'left'):
            set_select(page, '#card-songs [data-practice-setting="songHand"]', hand)
            start(page)
            assert page.locator('#p-score .free-ending').count() == 1
            press(page, [67])
            assert report(page)['title'].startswith('✓')
            home(page)

        choose_song(page, next(o['id'] for o in ids if 'Ayuda de notas' in o['text']))
        set_select(page, '#card-songs [data-practice-setting="songHand"]', 'both')
        page.check('[data-practice-setting="songGuide"]')
        start(page)
        def targets():
            return sorted(page.locator('#kb .key.target').evaluate_all('els => els.map(e => +e.dataset.note)'))
        assert targets() == [41, 44, 48, 61]
        assert page.locator('#p-score .ev-cursor .guide-label:visible').count() == 2
        assert page.locator('#p-score .score-event:not(.ev-cursor) .guide-label:visible').count() == 3
        assert page.locator('#p-score .arpeggio[data-direction=down]').count() == 1
        page.keyboard.press('Space')
        page.wait_for_function('() => oido.trainer.demonstration && !document.querySelector("#kb .key.model")')
        source_ref, continuation_ref = page.evaluate('() => oido.trainer.take.tieChains[0].segments.map(s => s.ref)')
        source_head = page.locator(f'#p-score [data-note-ref="{source_ref}"]')
        continuation_head = page.locator(f'#p-score [data-note-ref="{continuation_ref}"]')
        page.wait_for_function('(ref) => document.querySelector(`[data-note-ref="${ref}"].tie-sounding`)', arg=source_ref)
        assert 'tie-pending' in continuation_head.get_attribute('class')
        page.wait_for_selector('#kb .key.model[data-note="61"]')
        page.wait_for_selector('#p-score [data-score-bar="0"].bar-current')
        assert page.locator('#p-score .ev-cursor').count() == 2
        assert not page.locator('#kb .key.model[data-note="88"], #kb .key.model[data-note="84"]').count()
        page.wait_for_selector('#kb .key.model[data-note="43"]')
        assert page.locator('#kb .key.model[data-note="61"]').count() == 1, 'the tied key stays lit'
        sharp = page.locator('#kb .key[data-note="61"] .model-attack')
        page.wait_for_function('''() => {
            const animations = document.querySelector('#kb .key[data-note="61"] .model-attack')?.getAnimations() ?? [];
            return animations.length === 1 && animations[0].startTime !== null;
        }''')
        initial_strike = sharp.evaluate('el => el.getAnimations()[0].startTime')
        page.wait_for_function('(ref) => document.querySelector(`[data-note-ref="${ref}"].tie-sounding`)', arg=continuation_ref)
        assert sharp.evaluate('el => el.getAnimations()[0]?.startTime') == initial_strike, 'the tied continuation is not a second strike'
        assert 'tie-complete' in source_head.get_attribute('class')
        page.evaluate('() => window.dispatchEvent(new Event("blur"))')
        page.wait_for_function('() => oido.trainer.phase === "paused" && oido.trainer.playback?.paused')
        paused_at = page.evaluate('oido.trainer.playback.offset')
        assert paused_at > 2.5, paused_at
        page.wait_for_timeout(200)
        assert abs(page.evaluate('oido.trainer.playbackElapsed(oido.trainer.playback)') - paused_at) < 0.01
        page.keyboard.press('p')
        page.wait_for_function('() => oido.trainer.phase === "playing" && oido.trainer.playback && !oido.trainer.playback.paused')
        page.wait_for_function('(t) => oido.trainer.playbackElapsed(oido.trainer.playback) > t + 0.1', arg=paused_at)
        page.evaluate('() => window.dispatchEvent(new Event("blur"))')
        page.wait_for_function('() => oido.trainer.phase === "paused" && oido.trainer.playback?.paused')
        paused_again = page.evaluate('oido.trainer.playback.offset')
        assert paused_again > paused_at, (paused_at, paused_again)
        page.keyboard.press('p')
        page.wait_for_function('() => oido.trainer.phase === "playing" && oido.trainer.playback && !oido.trainer.playback.paused')
        wait_phase(page, 'answering')
        assert page.locator('#kb .key.model').count() == 0
        assert targets() == [41, 44, 48, 61]
        page.keyboard.press('Space')
        # Observe the 150 ms strike and the sounding key atomically; two browser round-trips can outlive the pulse.
        page.wait_for_function('''() => {
            const key = document.querySelector('#kb .key.model[data-note="61"]');
            return key && key.querySelector('.model-attack').getAnimations().length === 1;
        }''')
        page.keyboard.press('p')
        wait_phase(page, 'paused')
        assert page.locator('#kb .key.model').count() == 0
        assert sharp.evaluate('el => el.getAnimations().length') == 0
        page.keyboard.press('p')
        wait_phase(page, 'answering')
        assert targets() == [41, 44, 48, 61]
        page.evaluate('(n) => oido.midi.simulate("noteon", {note: n, source: "screen"})', 61)
        assert 'tie-sounding' in source_head.get_attribute('class')
        assert 'tie-pending' in continuation_head.get_attribute('class'), 'future tie heads remain pending while the first key is held'
        page.evaluate('(n) => oido.midi.simulate("noteoff", {note: n, source: "screen"})', 61)
        assert 'tie-released' in source_head.get_attribute('class')
        page.evaluate('() => oido.midi.simulate("pedal", {cc: 64, down: true})')
        assert 'tie-released' in source_head.get_attribute('class'), 'a late pedal cannot revive the released key'
        page.evaluate('() => oido.midi.simulate("pedal", {cc: 64, down: false})')
        press(page, [62])
        assert targets() == [41, 44, 48, 61]
        press(page, [48])
        assert targets() == [41, 44, 61]
        page.keyboard.press('p')
        page.wait_for_function('oido.trainer.phase === "paused"')
        assert targets() == []
        page.keyboard.press('p')
        wait_phase(page, 'answering')
        assert targets() == [41, 44, 48, 61]
        page.evaluate('() => oido.midi.simulate("pedal", {cc: 64, down: true})')
        for midi in (48, 44, 41, 61):
            press(page, [midi])
        assert targets() == [43], 'the tied C sharp is not a new target'
        assert 'tie-pedal' in source_head.get_attribute('class'), 'CC64 sustains sound but does not pretend the key is held'
        page.evaluate('() => oido.midi.simulate("pedal", {cc: 64, down: false})')
        assert 'tie-released' in source_head.get_attribute('class')
        source_errors = page.evaluate('() => oido.trainer.take.follower.errors[oido.trainer.take.follower.i]')
        press(page, [61])
        assert page.evaluate('() => oido.trainer.take.follower.i') == 1, 'a redundant tied-note attack is guidance, not a counted study error'
        assert page.evaluate('() => oido.trainer.take.follower.errors[1]') == source_errors
        assert 'tie-reattack' in source_head.get_attribute('class')
        press(page, [43])
        assert targets() == [43, 61], 'only the independent attack asks for C sharp again'
        press(page, [43, 61])
        report(page)
        assert targets() == []
        home(page)

        # Tempo practice advances each tied head by its score clock and preserves it when manual focus-pause interrupts accompaniment.
        set_select(page, '#card-songs [data-practice-setting="songMode"]', 'tempo')
        set_select(page, '#card-songs [data-practice-setting="songHand"]', 'right')
        page.select_option('#card-songs [data-song-key]', 'D')
        page.check('#card-songs [data-practice-setting="songAccomp"]')
        start(page)
        t = take(page)
        assert page.evaluate('() => oido.trainer.take.timing.followClock')
        tie_midi = page.evaluate('() => oido.trainer.take.tieChains[0].midi')
        assert tie_midi == 63, 'the tie map follows the transported score'
        source_ref, continuation_ref = page.evaluate('() => oido.trainer.take.tieChains[0].segments.map(s => s.ref)')
        # A silent take has a written cursor but cannot claim a single observed held or completed segment.
        page.wait_for_function('(ref) => document.querySelector(`[data-note-ref="${ref}"][data-tie-position="active"]`)', arg=continuation_ref)
        assert page.locator('#p-score .tie-sounding, #p-score .tie-complete, #p-score .tie-pedal').count() == 0
        home(page)
        start(page)
        page.wait_for_function('() => performance.now() >= oido.trainer.take.entryTime')
        page.evaluate('(n) => oido.midi.simulate("noteon", {note: n, vel: 80, source: "screen"})', tie_midi)
        page.wait_for_function('(ref) => document.querySelector(`[data-note-ref="${ref}"].tie-sounding`)', arg=source_ref)
        page.wait_for_function('(ref) => document.querySelector(`[data-note-ref="${ref}"].tie-sounding`)', arg=continuation_ref)
        page.evaluate('() => oido.midi.simulate("pedal", {cc: 64, down: true})')
        page.evaluate('(n) => oido.midi.simulate("noteoff", {note: n, source: "screen"})', tie_midi)
        assert 'tie-pedal' in page.locator(f'#p-score [data-note-ref="{continuation_ref}"]').get_attribute('class')
        page.evaluate('() => oido.midi.simulate("pedal", {cc: 64, down: false})')
        assert 'tie-released' in page.locator(f'#p-score [data-note-ref="{continuation_ref}"]').get_attribute('class')
        page.evaluate('() => window.dispatchEvent(new Event("blur"))')
        page.wait_for_function('() => oido.trainer.phase === "paused" && oido.trainer.playback?.paused')
        musical_time = page.evaluate('oido.trainer.playback.offset')
        page.keyboard.press('p')
        page.wait_for_function('() => oido.trainer.phase === "answering" && oido.trainer.playback && !oido.trainer.playback.paused')
        assert page.evaluate('oido.trainer.take.entryTime') > 0
        assert page.evaluate('oido.trainer.take.played.length') == 1
        assert page.evaluate('oido.trainer.playback.offset') == musical_time
        home(page)
        page.click('[data-song-restore]')
        set_select(page, '#card-songs [data-practice-setting="songHand"]', 'both')
        set_select(page, '#card-songs [data-practice-setting="songMode"]', 'study')

        # The global focus preference is editable, saved across reloads, and truly disables auto-pause.
        page.locator('button[data-go="settings"]').click()
        focus_pause = page.locator('#settings-form [name="pauseOnFocusLoss"]')
        assert focus_pause.is_checked()
        focus_pause.uncheck()
        page.wait_for_function('() => oido.store.data.settings.pauseOnFocusLoss === false && !oido.store.pending && !oido.store.inFlight')
        page.reload()
        page.wait_for_function('() => window.oido && oido.sound.samples?.ready && oido.store.data.settings.pauseOnFocusLoss === false')
        page.locator('button[data-go="settings"]').click()
        assert not page.locator('#settings-form [name="pauseOnFocusLoss"]').is_checked()
        page.locator('button[data-go="home"]').click()
        page.wait_for_selector('#home.active')
        choose_song(page, next(o['id'] for o in ids if 'Ayuda de notas' in o['text']))
        start(page)
        page.keyboard.press('Space')
        page.wait_for_function('() => oido.trainer.phase === "playing" && oido.trainer.playback')
        page.evaluate('() => window.dispatchEvent(new Event("blur"))')
        page.wait_for_timeout(250)
        assert phase(page) == 'playing', 'disabling the setting lets the model continue when the window blurs'
        wait_phase(page, 'answering')
        home(page)

        # Screenshots: both themes, wide and narrow; no horizontal overflow.
        for theme in ('light', 'dark'):
            page.evaluate('(t) => { oido.store.data.settings.theme = t; document.documentElement.dataset.theme = t; }', theme)
            for width in (1280, 400):
                page.set_viewport_size({'width': width, 'height': 900})
                page.wait_for_timeout(200)
                page.locator('#card-songs').screenshot(path=OUT / f'songs-card-{theme}-{width}.png')
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'home overflows at {width}'
                start(page)
                page.wait_for_timeout(300)
                page.screenshot(path=OUT / f'songs-practice-{theme}-{width}.png')
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'practice overflows at {width}'
                home(page)

        # Format 3: an optional-only tied onset can be played without becoming a required attack or losing its head refs.
        format3_id = next(o['id'] for o in ids if 'Ligaduras opcionales y cierre libre' in o['text'])
        set_select(page, '#card-songs [data-practice-setting="songMode"]', 'study')
        set_select(page, '#card-songs [data-practice-setting="songHand"]', 'both')
        choose_song(page, format3_id)
        assert '(( )) es editorial' in card.text_content()
        start(page)
        assert page.locator('#p-score .editorial-parenthetical').count() == 1
        assert page.locator('#p-score .free-ending').count() == 2
        source_ref = page.evaluate('() => oido.trainer.take.tieChains.find(c => c.midi === 60).segments[0].ref')
        source_head = page.locator(f'#p-score [data-note-ref="{source_ref}"]')
        page.evaluate('() => oido.midi.simulate("pedal", {cc:64,down:true})')
        page.evaluate('(n) => oido.midi.simulate("noteon", {note:n,source:"screen"})', 60)
        assert 'tie-sounding' in source_head.get_attribute('class')
        assert page.evaluate('() => oido.trainer.take.follower.i') == 0, 'the optional tied onset does not complete the required bass attack'
        page.evaluate('(n) => oido.midi.simulate("noteoff", {note:n,source:"screen"})', 60)
        assert 'tie-pedal' in source_head.get_attribute('class'), 'CC64 prolongs sound but does not replace the held key'
        page.evaluate('() => oido.midi.simulate("pedal", {cc:64,down:false})')
        assert 'tie-released' in source_head.get_attribute('class')
        tie_errors = page.evaluate('() => oido.trainer.take.follower.errors[oido.trainer.take.follower.i]')
        press(page, [60])
        assert 'tie-reattack' in source_head.get_attribute('class'), 'a played optional chain still must not be reattacked'
        assert page.evaluate('() => oido.trainer.take.follower.errors[oido.trainer.take.follower.i]') == tie_errors
        press(page, [48])
        assert page.evaluate('() => oido.trainer.take.follower.i') == 1, 'the optional chain can be omitted without delaying the next attack'
        home(page)

        # With a score clock, the optional source is accepted once and a second onset inside the tie is guidance.
        set_select(page, '#card-songs [data-practice-setting="songMode"]', 'tempo')
        page.check('#card-songs [data-practice-setting="songClick"]')
        start(page)
        page.wait_for_function('() => oido.trainer.take.timing.followClock')
        page.evaluate('''() => {
          const t=oido.trainer, midi=t.take.tieChains.find(c=>c.midi===60).midi;
          const delay=Math.max(0,t.take.entryTime-performance.now())+20;
          setTimeout(() => {
            oido.midi.simulate("noteon",{note:midi,source:"screen"});
            setTimeout(() => oido.midi.simulate("noteoff",{note:midi,source:"screen"}),50);
            setTimeout(() => oido.midi.simulate("noteon",{note:midi,source:"screen"}),170);
            setTimeout(() => oido.midi.simulate("noteoff",{note:midi,source:"screen"}),220);
          },delay);
        }''')
        page.wait_for_function('(ref) => document.querySelector(`[data-note-ref="${ref}"].tie-reattack`)', arg=source_ref)
        assert page.evaluate('() => oido.trainer.take.tieReattacks.length') == 1
        home(page)
        browser.close()
    unexpected = [e for e in errors if 'favicon' not in e]
    assert not unexpected, unexpected
    print('SONGS E2E OK: simulated MIDI on real Edge; no console errors')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--headed', action='store_true')
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='oido-e2e-songs-') as data:
        (Path(data) / 'songs').mkdir()
        (Path(data) / 'songs' / 'larga.json').write_text(json.dumps(LONG, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'silencio.json').write_text(json.dumps(REST, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'tempo.json').write_text(json.dumps(TEMPO, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'hold.json').write_text(json.dumps(HOLD, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'direction.json').write_text(json.dumps(DIRECTION, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'cierre.json').write_text(json.dumps(ENDING, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'ayuda.json').write_text(json.dumps(GUIDE, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'format3.json').write_text(json.dumps(FORMAT3, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'expresion.json').write_text(json.dumps(EXPRESSION, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'toma-sin-guia.json').write_text(json.dumps(SLOW, ensure_ascii=False), encoding='utf-8')
        (Path(data) / 'songs' / 'rota.json').write_text('{"title": "rota"', encoding='utf-8')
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
            run(url, options.headed)
        finally:
            server.terminate()
            server.wait(10)
