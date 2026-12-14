"""Phase-8 piece paths in real Edge: per-exercise levels, multi-bar reading (tempo and study), rhythm phrases,
the application path, placement and introductions. Isolated server without Pianoteq, synthetic MIDI answers.
python test/e2e_pieces.py [--headed] [--url URL]
"""
import argparse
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
OUT.mkdir(exist_ok=True)
sys.stdout.reconfigure(encoding='utf-8')


def phase(page):
    return page.evaluate('oido.trainer.phase')


def wait_phase(page, want, timeout=30):
    try:
        page.wait_for_function('(p) => oido.trainer.phase === p', arg=want, timeout=timeout * 1000)
    except Exception:
        print('Phase failure:', want, page.evaluate('''() => {const t=oido.trainer;return {phase:t.phase,ex:t.ex?.id,
          step:t.q?.step,prompt:document.querySelector("#p-prompt").textContent,feedback:document.querySelector("#p-feedback").textContent}}'''))
        raise


def take(page):
    return page.evaluate('''() => { const t=oido.trainer.take; return t && {mode:t.mode,bpm:t.bpm,purpose:t.purpose,
      perf:t.compiled.perf.map(p=>({beat:p.beat,bar:p.bar,notes:p.notes})), bars:t.compiled.bars} }''')


def press(page, notes, hold=60):
    for n in notes:
        page.evaluate('(n) => oido.midi.simulate("noteon", {note:n,vel:80,source:"midi"})', n)
    page.wait_for_timeout(hold)
    for n in notes:
        page.evaluate('(n) => oido.midi.simulate("noteoff", {note:n,source:"midi"})', n)


def play_tempo(page, t, wrong_at=None, skip_at=None):
    """Plays the attacks on time from now. wrong_at: index played a semitone off; skip_at: index omitted."""
    beat = 60 / t['bpm']
    first = t['perf'][0]['beat']
    started = time.perf_counter()
    for i, p in enumerate(t['perf']):
        time.sleep(max(0, started + (p['beat'] - first) * beat - time.perf_counter()))
        if i == skip_at:
            continue
        wrong = i in wrong_at if isinstance(wrong_at, (list, tuple, set, range)) else i == wrong_at
        notes = [n + 1 for n in p['notes']] if wrong else p['notes']
        press(page, notes, 40)


def play_study(page, t, wrong_at=None):
    for i, p in enumerate(t['perf']):
        if i == wrong_at:
            press(page, [p['notes'][0] + 1])
            page.wait_for_timeout(80)
        press(page, p['notes'])
        page.wait_for_timeout(80)


def report(page):
    page.wait_for_selector('#p-report:not(.hidden)')
    return page.evaluate('''() => { const r=document.querySelector("#p-report"); return {title:r.querySelector("h3").textContent,
      kpis:[...r.querySelectorAll(".kpi")].map(k=>k.textContent), problems:[...r.querySelectorAll(".problems li")].map(l=>l.textContent),
      action:r.querySelector(".next-action")?.textContent ?? "", buttons:[...r.querySelectorAll("button")].map(b=>b.textContent)} }''')


def set_select(page, selector, value):
    page.select_option(selector, value)
    page.wait_for_timeout(100)


def run(url, headed=False):
    errors = []
    actions = {'beginner': 0, 'advanced': 0}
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
        page.evaluate('''() => { const m=oido.midi; for (const port of m.inputs) port.onmidimessage=null; if(m.access) m.access.onstatechange=null; }''')
        assert page.locator('#btn-plan').is_visible()
        assert page.locator('#btn-resume').count() == 0, 'a fresh profile has nothing to resume'
        page.screenshot(path=OUT / 'p8-home-fresh.png')

        # Beginner: one action from opening the app to the first question.
        page.click('#btn-plan'); actions['beginner'] += 1
        page.wait_for_selector('#ws-begin')
        assert page.inner_text('#ws-heading') == 'Eco en el mismo registro'
        assert page.evaluate('oido.trainer.plan.blocks.every(b=>b.count===1)')
        page.click('#ws-begin')
        page.wait_for_function('() => document.querySelector("#ov-check")?.textContent.includes("Tu turno")')
        page.keyboard.press('Escape')
        page.wait_for_selector('#home.active')
        print(f'beginner: first listening task in {actions["beginner"]} click, no level awarded')

        # Advanced reader: choose level 7 (grand staff) on the card. Nothing else changes, nothing is marked as mastered.
        before = page.evaluate('JSON.stringify(Object.fromEntries(Object.entries(oido.store.data.exercises).filter(([k])=>k!=="reading").map(([k,v])=>[k,v.level])))')
        set_select(page, '[data-level="reading"]', '6'); actions['advanced'] += 1
        st = page.evaluate('({lvl:oido.store.data.exercises.reading.level, m:oido.store.data.exercises.reading.masteredLevels ?? []})')
        assert st['lvl'] == 6 and st['m'] == [], st
        assert before == page.evaluate('JSON.stringify(Object.fromEntries(Object.entries(oido.store.data.exercises).filter(([k])=>k!=="reading").map(([k,v])=>[k,v.level])))')
        assert page.locator('#card-reading [data-practice-setting="readingClef"]').count() == 0, 'grand staff has no clef choice'
        set_select(page, '#card-reading [data-practice-setting="readingMode"]', 'tempo'); actions['advanced'] += 1
        set_select(page, '#card-reading [data-practice-setting="readingBpm"]', '60')
        # The omitted-attack test needs an actual earlier attack to start the silence detector.
        # Pin the first three draws to reproducible pieces whose second bar has several attacks.
        page.evaluate("""async () => {
          const {reading}=await import('./js/musical.js');
          const draw=reading.newQuestion;
          let n=0;
          reading.newQuestion=function(ctx) {
            if (ctx.state.level !== 6 || n>=3) return draw.call(this,ctx);
            const seed=++n;
            return draw.call(this,{...ctx,rand:()=>(seed-0.5)/2**31});
          };
        }""")
        page.screenshot(path=OUT / 'p8-home-advanced.png')
        page.click('[data-start="reading"]'); actions['advanced'] += 1
        for _ in range(40):
            if phase(page) == 'answering':
                break
            if phase(page) == 'overlay':
                page.locator('#ov-go').click(); actions['advanced'] += 1
            page.wait_for_timeout(150)
        wait_phase(page, 'answering')
        print(f'advanced reader: grand-staff piece at tempo after {actions["advanced"]} actions')
        t = take(page)
        assert t['mode'] == 'tempo' and t['bpm'] == 60 and t['bars'] >= 4, t
        page.screenshot(path=OUT / 'p8-reading-tempo.png')
        play_tempo(page, t)
        r = report(page)
        assert r['title'].startswith('✓'), r
        assert any('100' in k for k in r['kpis']), r
        page.screenshot(path=OUT / 'p8-reading-pass.png')
        print('reading tempo, clean:', r['kpis'])

        # An isolated wrong pitch: one located problem, the rest of the bar stays correct.
        page.keyboard.press('Enter')
        wait_phase(page, 'answering')
        t = take(page)
        mid = len(t['perf']) // 2
        play_tempo(page, t, wrong_at=mid)
        r = report(page)
        statuses = page.evaluate('Object.values(oido.trainer.take.statuses)')
        bad = [s for s in statuses if s in ('wrong', 'missed', 'extra')]
        assert len(bad) == 1, statuses
        assert any('compás' in x for x in r['problems']), r
        assert r['action'], r
        # Passed with one located error: the suggested bar has its button, but Enter/pedal still moves on.
        passed = r['title'].startswith('✓')
        assert any(b.startswith('Practicar compás') and ('Enter' in b) != passed for b in r['buttons']), r
        assert not passed or any(b.startswith('Siguiente') and 'Enter' in b for b in r['buttons']), r
        page.screenshot(path=OUT / 'p8-reading-one-error.png')
        print('reading tempo, one wrong pitch:', r['kpis'], r['problems'][:2])
        # A whole wrong bar: the take fails and offers to practise that bar.
        count=page.evaluate('oido.trainer.session.n')
        page.click('#p-report button:has-text("Repetir")')
        wait_phase(page, 'answering')
        t = take(page)
        bar2 = [i for i, p in enumerate(t['perf']) if p['bar'] == 1]
        play_tempo(page, t, wrong_at=bar2)
        r = report(page)
        n_before = page.evaluate('oido.trainer.session.n')
        assert count==n_before and 'se conserva la primera toma' in r['title'],r
        practise = [b.replace(' Enter', '').strip() for b in r['buttons'] if b.startswith('Practicar compás')]
        assert practise == ['Practicar compás 2'], r
        if practise:
            page.click('#p-report button:has-text("Practicar compás 2")')
            wait_phase(page, 'answering')
            bt = take(page)
            assert bt['purpose'] == 'bar' and len(bt['perf']) >= 2, bt
            # Played with its last attack omitted: the report must name the written notes and the original bar number,
            # and the engraving must show the marks (phase 8 crashed here for any bar after the first).
            play_tempo(page, bt, skip_at=len(bt['perf']) - 1)
            br = report(page)
            bar_no = int(practise[0].split()[-1])
            assert any(f'compás {bar_no}' in x and 'falta' in x for x in br['problems']), (practise, br)
            assert page.locator('#p-score .ev-ok').count() > 0 and page.locator('#p-score .ev-missed').count() > 0
            print('bar practice', practise[0], '->', br['problems'][:1])
            assert page.evaluate('oido.trainer.session.n') == n_before, 'bar practice is not scored'
        # Skipped attack: counted as missed, located, not cascading.
        page.click('#p-report button:has-text("Siguiente")')
        wait_phase(page, 'answering')
        t = take(page)
        play_tempo(page, t, skip_at=2)
        r = report(page)
        statuses = page.evaluate('oido.trainer.take.statuses')
        assert sum(1 for s in statuses.values() if s == 'missed') == 1, statuses
        print('reading tempo, one omitted attack:', r['problems'][:2])
        page.keyboard.press('Escape')
        page.wait_for_selector('#home.active')

        # Study mode: the cursor waits, a wrong key is marked, first-try score drops below 100 %.
        set_select(page, '#card-reading [data-practice-setting="readingMode"]', 'study')
        page.click('[data-start="reading"]')
        wait_phase(page, 'answering')
        t = take(page)
        assert t['mode'] == 'study'
        play_study(page, t, wrong_at=1)
        r = report(page)
        assert not any('100 %' in k for k in r['kpis']), r
        page.screenshot(path=OUT / 'p8-reading-study.png')
        print('reading study, one wrong key:', r['kpis'])
        page.keyboard.press('Escape')
        page.wait_for_selector('#home.active')
        assert page.locator('#btn-resume').is_visible(), 'resume appears after a session'

        # Rhythm phrase read at tempo with an omitted attack.
        set_select(page, '[data-level="rhythm"]', '6')
        set_select(page, '#card-rhythm [data-practice-setting="rhythmMode"]', 'read')
        set_select(page, '#card-rhythm [data-practice-setting="rhythmBpm"]', '72')
        page.click('[data-start="rhythm"]')
        for _ in range(40):
            if phase(page) == 'answering':
                break
            if phase(page) == 'overlay':
                page.locator('#ov-go').click()
            page.wait_for_timeout(150)
        wait_phase(page, 'answering')
        t = take(page)
        assert t['bpm'] == 72
        play_tempo(page, t, skip_at=1)
        r = report(page)
        assert r['problems'] and r['action'], r
        page.screenshot(path=OUT / 'p8-rhythm-missing.png')
        print('rhythm phrase, one omitted attack:', r['kpis'], r['problems'][:2])
        page.keyboard.press('Escape')
        page.wait_for_selector('#home.active')

        # Application path: hear, recognise, right hand, left hand, both hands.
        page.click('[data-start="apply"]')
        for _ in range(60):
            if phase(page) == 'idle' and page.evaluate('oido.trainer.q?.step') == 0:
                break
            if phase(page) == 'overlay':
                page.locator('#ov-go').click()
            page.wait_for_timeout(150)
        wait_phase(page, 'idle')
        page.keyboard.press('Enter')
        wait_phase(page, 'choosing')
        page.screenshot(path=OUT / 'p8-apply-choices.png')
        index = page.evaluate('() => {const q=oido.trainer.q;return q.order.findIndex(i=>q.material.options[i]===q.material.target)}')
        assert 0 <= index < 3
        wrong = page.locator('.choice').nth((index+1)%3)
        wrong.click()
        assert wrong.is_disabled()
        page.wait_for_timeout(300)
        wait_phase(page, 'choosing')
        page.locator('.choice').nth(index).click()
        for hand in ['right', 'left']:
            wait_phase(page, 'answering')
            t = take(page)
            assert t['purpose'] == hand, t
            play_study(page, t)
            report(page)
            if hand == 'right':
                assert page.get_by_role('button', name='Pasar al conjunto').is_visible()
            else:
                page.select_option('.interpretation-goal select','melody')
            page.keyboard.press('Enter')
        wait_phase(page, 'answering')
        assert 'Destacar la melodía' in page.inner_text('#p-prompt')
        t = take(page)
        assert t['purpose'] == 'both' and t['mode'] == 'tempo'
        play_tempo(page, t)
        r = report(page)
        assert r['title'].startswith('✓'), r
        before = page.evaluate('oido.store.data.exercises.apply.total')
        page.locator('.interpretation-notes summary').click()
        assert 'melodía' in page.inner_text('.interpretation-notes')
        page.get_by_role('button',name='Lo elegí yo').click()
        assert page.evaluate('oido.store.data.reflections.at(-1).goal') == 'melody'
        page.screenshot(path=OUT / 'p8-apply-both.png')
        page.click('.move-example')
        page.click('#ws-begin')
        page.wait_for_function('() => document.querySelector("#ov-check")?.textContent.includes("Tu turno")')
        page.evaluate("""async () => {
            const start=performance.now();
            for(const [i,note] of [69,67,65].entries()) {
                await new Promise(resolve=>setTimeout(resolve,start+i*60000/72-performance.now()));
                oido.midi.simulate('noteon',{note,vel:80});
                oido.midi.simulate('noteoff',{note});
            }
        }""")
        page.wait_for_selector('#ws-next')
        assert page.evaluate('oido.store.data.workshops.rows.at(-1).ok'), page.inner_text('#ov-check')
        assert page.evaluate('oido.store.data.workshops.rows.at(-1).trace.kind')=='prepared'
        page.click('#ws-stop')
        wait_phase(page,'idle')
        assert page.evaluate('document.activeElement.closest("#p-report")!==null')
        assert before == page.evaluate('oido.store.data.exercises.apply.total')
        print('apply path: hear → choose (one wrong option) → right → left → both at tempo:', r['kpis'])
        page.keyboard.press('Escape')
        page.wait_for_selector('#home.active')

        # Placement: the first piece level clean, the second not → recommendation, nothing mastered.
        page.click('[data-placement="reading"]')
        wait_phase(page, 'answering')
        assert page.evaluate('oido.trainer.session.placement.level') == 4
        page.keyboard.press('Enter')
        empty = report(page)
        assert 'sin calificar' in empty['title'] and not empty['kpis'], empty
        assert 'Otra pieza de este nivel' in empty['buttons'][0], empty
        page.keyboard.press('Enter')
        wait_phase(page,'answering')
        assert page.evaluate('oido.trainer.session.placement')=={'level':4,'results':[]}
        play_study(page, take(page))
        report(page)
        page.keyboard.press('Enter')
        wait_phase(page, 'answering')
        assert page.evaluate('oido.trainer.session.placement.level') == 5
        t = take(page)
        play_study(page, t, wrong_at=0)
        page.evaluate('() => { const t=oido.trainer.take; }')
        if phase(page) != 'overlay':
            # a single slip may still pass the 90 % rule on a long piece; stop early to force the end of the test
            pass
        for _ in range(60):
            if phase(page) == 'overlay':
                break
            if phase(page) == 'idle':
                page.keyboard.press('Enter')
            if phase(page) == 'answering':
                tt = take(page)
                if tt:
                    press(page, [tt['perf'][0]['notes'][0] + 1]); press(page, [tt['perf'][0]['notes'][0] + 1])
                    page.click('#btn-reveal')
            page.wait_for_timeout(200)
        wait_phase(page, 'overlay')
        page.screenshot(path=OUT / 'p8-placement.png')
        es = page.evaluate('oido.store.data.exercises.reading')
        assert es['placement']['level'] >= 5 and es.get('masteredLevels', []) == [], es.get('placement')
        print('placement:', es['placement'])
        page.click('#ov-end') if page.locator('#ov-end').count() else page.keyboard.press('Escape')
        page.wait_for_selector('#home.active')
        assert 'recomendado' in page.inner_text('[data-level="reading"]') or page.evaluate('oido.store.data.exercises.reading.level') == es['placement']['level']

        # Introductions stay available on demand.
        page.click('[data-learn="reading"]')
        wait_phase(page, 'overlay')
        assert page.locator('.piece-example svg').count() == 1
        page.screenshot(path=OUT / 'p8-intro.png')
        page.keyboard.press('Escape')
        page.wait_for_timeout(300)

        if not page.locator('#home.active').count():
            page.keyboard.press('Escape')
            page.wait_for_selector('#home.active')

        # MIDI loss in the middle of a piece: the take pauses without scoring and resumes at its existing cursor.
        set_select(page, '#card-reading [data-practice-setting="readingMode"]', 'tempo')
        trials = page.evaluate('oido.store.data.exercises.reading.trials.length')
        page.click('[data-start="reading"]')
        for _ in range(40):
            if phase(page) == 'answering':
                break
            if phase(page) == 'overlay':
                page.locator('#ov-go').click()
            page.wait_for_timeout(150)
        wait_phase(page, 'answering')
        t = take(page)
        for p in t['perf'][:3]:
            press(page, p['notes'], 40)
        played_before_pause = page.evaluate('oido.trainer.take.played.length')
        assert played_before_pause > 0
        page.evaluate('oido.midi._emit("disconnect", {inputs:["simulated-loss"]})')
        wait_phase(page, 'paused')
        page.wait_for_timeout(300)
        assert page.evaluate('oido.store.data.exercises.reading.trials.length') == trials, 'a cut-off take must not be stored'
        page.keyboard.press('p')
        wait_phase(page, 'answering')
        assert page.evaluate('oido.trainer.take.played.length') == played_before_pause, 'the take resumes with prior attacks, but no score is posted'
        # Rapid level change while a piece is open does not leak the old take into the new level.
        page.keyboard.press('Escape')
        page.wait_for_selector('#home.active')
        set_select(page, '[data-level="reading"]', '4')
        set_select(page, '[data-level="reading"]', '6')
        assert page.evaluate('oido.store.data.exercises.reading.trials.length') == trials
        assert page.evaluate('!oido.trainer.active && !oido.trainer.take')
        print('MIDI loss mid-piece: paused, take and attacks preserved without scoring; rapid level change clean')

        # Memory: the first piece builds the sample graph; afterwards the heap must not keep growing piece after piece.
        heap = lambda: page.evaluate('performance.memory.usedJSHeapSize') / 1e6
        cdp = ctx.new_cdp_session(page)
        set_select(page, '#card-reading [data-practice-setting="readingMode"]', 'study')
        level_before = page.evaluate('oido.store.data.exercises.reading.level')
        samples, cache = [], []
        for k in range(8):
            if k == 0:
                page.click('[data-start="reading"]')
            for _ in range(40):
                if phase(page) == 'answering':
                    break
                if phase(page) == 'overlay':
                    btn = page.locator('#ov-go')
                    if not btn.count():
                        page.keyboard.press('Enter')  # session summary: «Otras 6»
                    else:
                        btn.click()
                page.wait_for_timeout(100)
            wait_phase(page, 'answering')
            play_study(page, take(page))
            report(page)
            cdp.send('HeapProfiler.collectGarbage')
            samples.append(round(heap(), 1))
            cache.append(round(page.evaluate('[...oido.sound.samples.buffers.values()].reduce((n, b) => n + b.length * b.numberOfChannels * 4, 0)') / 2**20, 1))
            page.keyboard.press('Enter')
        page.keyboard.press('Escape')
        page.wait_for_selector('#home.active')
        # A note heard for the first time costs one cached buffer (synthetic piano: generated on demand, at most 88);
        # anything beyond that cache would be sustained growth.
        growth = samples[-1] - samples[1]
        sustained = growth - (cache[-1] - cache[1])
        print(f'memory (JS heap after GC, MB) per piece: {samples}; note cache: {cache}; growth over pieces 2-8: {growth:.1f} MB, of which not explained by the note cache: {sustained:.1f} MB')
        assert sustained < 2, (samples, cache)
        es = page.evaluate('({level: oido.store.data.exercises.reading.level, m: oido.store.data.exercises.reading.masteredLevels ?? []})')
        assert es['level'] == level_before and level_before not in es['m'], ('study reads must not master a level', es)
        print('study reads (8 clean pieces) kept their own scope: the level is mastered only at tempo')

        # Progreso: brief summary, then the reading detail with separate piece scores and the learning comparison.
        page.click('[data-go="stats"]')
        page.wait_for_selector('#stats-filter')
        assert page.locator('h2', has_text='Progreso').count() == 1
        assert page.locator('[data-stats="reading"]').count() == 1
        page.screenshot(path=OUT / 'p8-progress.png', full_page=True)
        page.click('[data-stats="reading"]')
        page.wait_for_selector('#stats-body h3:has-text("Piezas")')
        body = page.inner_text('#stats-body')
        assert 'Primer día' in body and 'Repaso diferido' in body and 'alturas' in body, body[:400]
        assert page.locator('#stats-body .rows').count() == 0, 'item rows should be hidden on piece levels'
        page.screenshot(path=OUT / 'p8-progress-reading.png', full_page=True)
        page.select_option('#stats-filter', 'all')
        page.wait_for_selector('[data-stats="reading"]')
        page.click('[data-go="home"]')
        page.wait_for_selector('#home.active')

        # Narrow window and 200 % zoom equivalent: no horizontal overflow on Home.
        page.set_viewport_size({'width': 640, 'height': 800})
        page.wait_for_timeout(200)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'home overflows at 640 px'
        page.screenshot(path=OUT / 'p8-home-narrow.png', full_page=True)

        # Every visible control has an accessible name; keyboard focus is visible (WCAG 2.2: 4.1.2, 2.4.7).
        unnamed_js = '''() => [...document.querySelectorAll('button, select, input, [role=button], a[href]')]
          .filter((e) => e.offsetParent && !e.closest('.hidden'))
          .filter((e) => !(e.getAttribute('aria-label') || e.labels?.[0]?.textContent.trim() || e.closest('label')?.textContent.trim()
            || e.textContent.trim() || e.title || e.getAttribute('aria-labelledby')))
          .map((e) => e.outerHTML.slice(0, 120))'''
        for view in ['home', 'settings', 'stats']:
            page.click(f'[data-go="{view}"]')
            page.wait_for_timeout(200)
            assert not page.evaluate(unnamed_js), (view, page.evaluate(unnamed_js))
        page.click('[data-go="home"]')
        page.wait_for_selector('#home.active')
        page.keyboard.press('Tab')
        focus = page.evaluate('''() => { const e = document.activeElement, s = getComputedStyle(e);
          return { tag: e.tagName, outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2, shadow: s.boxShadow !== 'none' }; }''')
        assert focus['tag'] != 'BODY' and (focus['outline'] or focus['shadow']), focus
        # A grand-staff piece at 640 px: the score fits without horizontal scrolling.
        set_select(page, '[data-level="reading"]', '6')
        set_select(page, '#card-reading [data-practice-setting="readingMode"]', 'study')
        page.click('[data-start="reading"]')
        for _ in range(40):
            if phase(page) == 'answering':
                break
            if phase(page) == 'overlay':
                page.keyboard.press('Enter')
            page.wait_for_timeout(100)
        wait_phase(page, 'answering')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'practice overflows at 640 px'
        page.screenshot(path=OUT / 'p8-piece-narrow.png', full_page=True)
        print('accessibility: named controls on Inicio/Ajustes/Progreso, visible focus, no overflow at 640 px (home and grand-staff piece)')
        browser.close()
    unexpected = [e for e in errors if 'favicon' not in e]
    assert not unexpected, unexpected
    print('PIECES E2E OK: simulated MIDI on real Edge; no console errors')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--headed', action='store_true')
    parser.add_argument('--url')
    parser.add_argument('--synthetic-assets', action='store_true', help='No samples: built-in synthetic piano (automatic on a public clone)')
    options = parser.parse_args()
    if options.url:
        run(options.url, options.headed)
    else:
        with tempfile.TemporaryDirectory(prefix='oido-e2e8-') as data:
            extra = []
            if options.synthetic_assets or not fixtures.private_assets_present():
                fixtures.make_assets(Path(data) / 'assets')
                extra = ['--assets-dir', str(Path(data) / 'assets')]
                print('synthetic assets: no Pianoteq samples (built-in synthetic piano)')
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
