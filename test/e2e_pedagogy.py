"""Regression cases for learning decisions, with local fixtures and no physical MIDI or audio."""
import json
from pathlib import Path
import subprocess
import tempfile

from playwright.sync_api import sync_playwright
from e2e import introductions
from e2e_songs import choose_song, home, start
from e2e_pieces import press, report, set_select, phase, wait_phase

ROOT = Path(__file__).resolve().parent.parent


def feedback(page):
    choose_song(page, 8362)
    for i, (wrong, helped) in enumerate([(0, True), (2, True), (0, False), (1, False)]):
        page.locator('[data-practice-setting="songGuide"]').set_checked(i == 0)
        start(page)
        for _ in range(wrong):
            press(page, [63])
        if wrong == 2:
            assert 'Do4' in page.inner_text('#p-feedback')
        for n in (60, 62, 64, 65):
            press(page, [n])
        r = report(page)
        assert ('con ayuda' in r['title']) == helped, r
        assert page.evaluate('oido.trainer.session.independentN') == (0 if helped else 1)
        if i == 2:
            page.keyboard.press('Space')
            page.wait_for_function('() => !!oido.trainer.demonstration')
            assert not page.evaluate('!!oido.trainer.q.assisted')
        home(page)
    page.evaluate('() => oido.store.save(true)')
    page.wait_for_function('() => !oido.store.pending && !oido.store.inFlight')
    page.reload()
    page.wait_for_selector('#card-songs')
    card = page.inner_text('#card-songs')
    assert '4 intentos · 2 sin ayuda · 1 superado sin ayuda' in card, card
    rows = page.evaluate('oido.store.data.exercises.songs.trials.map(t=>[t.ok,t.assisted])')
    assert rows == [[1, True], [0, True], [1, False], [0, False]], rows
    daily = page.evaluate('Object.values(oido.store.data.daily)[0]')
    assert daily == dict(n=4, ok=2, independentN=2, independentOk=1), daily
    page.click('[data-go="stats"]')
    page.select_option('#stats-filter', 'songs')
    assert 'sin ayuda · 2 preguntas' in page.inner_text('#stats-body')
    page.click('[data-go="home"]')


def route_and_model(page):
    choose_song(page, 8363)
    section = '[data-practice-setting="songSection"]'
    repeats = '[data-practice-setting="songRepeats"]'
    set_select(page, '[data-practice-setting="songHand"]', 'right')
    set_select(page, section, '0v2')
    start(page)
    assert page.evaluate('oido.trainer.q.route.bars.map(b=>b.visit)') == [2,2]
    page.click('#btn-required')
    page.wait_for_function('() => !!oido.trainer.demonstration')
    result = page.evaluate('''() => {
        const t=oido.trainer;
        return [t.playback.events.slice(4).map(e=>e.notes[0]),t.q.assisted,document.querySelector("#p-prompt").textContent];
    }''')
    assert result[:2] == [[60,62,64,65,67,69,71,72], True], result
    assert 'mano derecha' in result[2]
    home(page)
    set_select(page, repeats, 'written')
    assert page.locator('[data-start="songs"]').is_disabled()
    assert 'no está disponible' in page.inner_text('#card-songs')
    set_select(page, section, 'all')
    start(page)
    assert page.locator('#btn-form').is_visible()
    page.click('#btn-repeat')
    page.wait_for_function('() => !!oido.trainer.demonstration')
    assert page.evaluate('oido.trainer.playback.events.length') == 4 + 9 + 3
    home(page)
    start(page)
    page.click('#btn-form')
    page.wait_for_function('() => !!oido.trainer.demonstration')
    assert page.evaluate('oido.trainer.playback.events.length') == 4 + 17 + 5
    home(page)
    set_select(page, '[data-practice-setting="songHand"]', 'both')


def lessons(page):
    for level in range(4, 8):
        set_select(page, '[data-level="rhythm"]', str(level))
        page.click('[data-start="rhythm"]')
        page.wait_for_selector('#ov-go:visible')
        facts = page.evaluate("""() => {
          const t = oido.trainer, c = t.ex.pieceIntro(t.items[0],t.level).compiled, es = c.staves[0].events;
          return [c.bars, es.some(e=>e.rest), es.some(e=>e.notes.some(n=>n.tieIn)), es.some(e=>e.dur===0.25)];
        }""")
        assert facts == [4 if level == 7 else 2, level in (4, 7), level in (5, 7), level >= 6], facts
        assert page.locator('#overlay svg').count()
        page.click('#ov-go')
        home(page)
    assert page.evaluate('oido.store.data.exercises.rhythm.total') == 0


def harmony(page):
    before = page.evaluate('oido.store.data.exercises.progressions')
    page.set_viewport_size(dict(width=640, height=600))
    page.click('#btn-contrast')
    page.wait_for_selector('#contrast-short')
    assert not page.locator('#contrast-names').is_visible()
    page.click('#contrast-short')
    page.evaluate('oido.trainer.interruptLesson()')
    assert not page.evaluate('Number.isFinite(oido.trainer.lesson.readyAt)')
    page.click('#contrast-hint')
    page.wait_for_function('() => Number.isFinite(oido.trainer.lesson?.readyAt)')
    target = page.evaluate('oido.trainer.lesson.targets[0]')
    wrong = 60 if target == 62 else 62
    key = lambda n: page.locator(f'#ov-kb .key[data-note="{n}"] rect')
    key(wrong).click(delay=45)
    page.wait_for_function('() => document.querySelector("#ov-check").textContent.includes("voz de A")')
    assert not page.locator('#contrast-names').is_visible()
    key(target+12).click(delay=45)
    page.wait_for_selector('#contrast-names:visible')
    page.click('[data-chord="5"]' if target == 62 else '[data-chord="14"]')
    assert 'acorde de A' in page.inner_text('#ov-check')
    assert 'preparan la dominante' in page.inner_text('#contrast-why')
    assert page.evaluate('document.querySelector("#overlay-card").scrollWidth <= document.querySelector("#overlay-card").clientWidth')
    page.click('#contrast-next')
    assert 'Sol mayor' in page.inner_text('#overlay-card')
    page.click('#contrast-short')
    page.wait_for_function('() => Number.isFinite(oido.trainer.lesson?.readyAt)')
    target = page.evaluate('oido.trainer.lesson.targets[0]')
    press(page, [target])
    page.wait_for_selector('#contrast-names:visible')
    page.click('[data-chord="5"]' if target == 67 else '[data-chord="14"]')
    assert 'Sí.' in page.inner_text('#ov-check')
    page.click('#ov-replay')
    page.keyboard.press('Escape')
    page.wait_for_timeout(300)
    assert page.evaluate('!oido.trainer.active && !oido.trainer.playback && !oido.trainer.lesson')
    assert before == page.evaluate('oido.store.data.exercises.progressions')
    page.set_viewport_size(dict(width=1280, height=800))


def monophony(page):
    for exercise, target in [('absolute', [60]), ('melodies', [60, 63, 67])]:
        page.click(f'[data-start="{exercise}"]')
        introductions(page)
        page.evaluate("""target=>{
          const {q}=oido.trainer;
          if(target.length>1) Object.assign(q,{targets:target,anchor:target[0]});
          else Object.assign(q,{item:0,target:60});
          window.emitLine=(keys,times)=>{
            const t=performance.now()+1, input={id:'synthetic',name:'Synthetic piano'};
            const event=(type,n,delay)=>oido.midi._msg({data:[type,n,80],timeStamp:t+delay},input);
            keys.forEach((n,i)=>event(144,n,times[i]));
            keys.forEach((n,i)=>event(128,n,150+times[i]));
          };
        }""", target)
        for chord in [[60, 62, 64], [60, 63, 67], [67, 63, 60]]:
            page.evaluate("notes=>emitLine(notes,[0,0,0])", chord)
            page.wait_for_timeout(60)
            assert page.evaluate('oido.trainer.session.n === 0 && !oido.trainer.q.responseNotes.length')
            assert 'una nota cada vez' in page.inner_text('#p-feedback')
        if exercise == 'melodies':
            page.evaluate('emitLine([60,63,67,72],[0,35,80,80])')
            page.wait_for_timeout(60)
            assert page.evaluate('oido.trainer.session.n === 0 && !oido.trainer.q.responseNotes.length')
        page.evaluate("target=>emitLine(target,[0,35,115])", target)
        page.wait_for_function('() => oido.trainer.session.n === 1', timeout=1500)
        assert page.evaluate('oido.trainer.session.ok') == 1
        home(page)
    page.click('[data-start="absolute"]')
    introductions(page)
    page.evaluate('() => { emitLine([oido.trainer.q.target],[0]); oido.trainer.pause(); }')
    page.wait_for_timeout(60)
    assert page.evaluate('oido.trainer.session.n === 0 && oido.trainer.phase === "paused"')
    home(page)


def assessment(page):
    # The long case has one wrong attack so the linear fast path cannot conceal a blocked UI.
    stats = page.evaluate("""async () => {
      const {assessAsync,assess} = await import('/js/assessment.js');
      const n = 512, perf = Array.from({length:n}, (_,i) => ({beat:i,bar:Math.floor(i/4),inBar:i%4,notes:[60+i%4]}));
      const played = perf.map((e,i) => ({midi:i===256?72:e.notes[0],t:1100+i*500}));
      const input = {score:{perf,totalBeats:n,barBeats:4},played,bpm:120};
      const runs=[];
      for(let i=0;i<3;i++){
        const start=performance.now();
        let last=start,ticks=0,delay=0;
        const timer=setInterval(()=>{const t=performance.now();delay=Math.max(delay,t-last-50);last=t;ticks++;},50);
        const result = await assessAsync(input,{token:i});
        clearInterval(timer);
        runs.push({elapsed:performance.now()-start,ticks,maxDelay:Math.max(delay,performance.now()-last-50),
                   pitch:result.pitchScore,missed:result.missed,extras:result.extras.length});
      }
      return runs;
    }""")
    print('Edge assessment, 512 attacks', stats, flush=True)
    assert all(r['pitch'] == 511/512 and r['ticks'] > 0 and not r['missed'] and not r['extras'] for r in stats)
    assert sorted(r['maxDelay'] for r in stats)[1] < 100

    choose_song(page, 8362)
    set_select(page, '[data-practice-setting="songMode"]', 'tempo')
    start(page)
    count = page.evaluate('oido.store.data.exercises.songs.total')
    page.evaluate("""() => {
      const t=oido.trainer;
      t.take.played=Array.from({length:3001},(_,i)=>({t:i*100,midi:60}));
      t.feedTake(64,301000);
      if(t.take.played[0].t!==0 || t.take.played.length!==3002)throw new Error('truncated');
      t.finishTake();
      t.finishTake();
      document.querySelector('#btn-cancel-assessment').click();
    }""")
    assert report(page)['title'] == 'Toma sin calificar'
    assert page.evaluate('oido.store.data.exercises.songs.total') == count
    home(page)
    start(page)
    page.evaluate("""() => {
      const t=oido.trainer, n=32768;
      t.take.played=Array.from({length:n},(_,i)=>({t:i*50,midi:60}));
      t.feedTake(62,n*50);
    }""")
    assert report(page)['title'] == 'Toma sin calificar'
    assert page.evaluate('oido.store.data.exercises.songs.total') == count
    home(page)
    start(page)
    page.evaluate("""() => {
      const t=oido.trainer;
      t.q.source='midi';
      t.take.played=t.take.compiled.perf.map((e,i)=>({t:1000+60000*e.beat/t.take.bpm,midi:e.notes[0]}));
      t.finishTake();
      t.finishTake();
    }""")
    assert report(page)['title'].startswith('✓')
    assert page.evaluate('oido.store.data.exercises.songs.total') == count + 1
    home(page)
    # Screen, mixed sources, interruption and an empty response remain rehearsals.
    for source in ['screen','mixed','pause','empty']:
        start(page)
        if source=='pause':
            press(page,[60])
            page.keyboard.press('p')
            wait_phase(page,'paused')
            page.keyboard.press('p')
            wait_phase(page,'answering')
            press(page,[62])
        elif source in ('screen','mixed'):
            page.evaluate("""() => {
                oido.midi.simulate('noteon',{note:60,vel:80});
                oido.midi.simulate('noteoff',{note:60});
            }""")
            if source=='mixed':
                press(page,[62])
        page.click('#btn-reveal')
        r=report(page)
        assert r['title']=='Ensayo sin calificar',(source,r)
        assert page.evaluate('oido.store.data.exercises.songs.total')==count+1
        home(page)


def rhythm_features(page):
    # Fix only the item draw and the generator seed. The player taps through every written tie.
    page.evaluate("""async () => {
        const {rhythm} = await import('./js/musical.js');
        const real = rhythm.newQuestion;
        let n = 0;
        rhythm.newQuestion = function(ctx) {
            const i = n++;
            if (i >= 12) return real.call(this, ctx);
            const item = 6+i%3, seed = 1+Math.floor(i/3);
            return real.call(this, {...ctx, pick:()=>item, rand:()=>(seed-0.5)/(2**31)});
        };
    }""")
    set_select(page, '[data-level="rhythm"]', '5')
    set_select(page, '#card-rhythm [data-practice-setting="rhythmMode"]', 'read')
    set_select(page, '#card-rhythm [data-practice-setting="rhythmBpm"]', '80')
    for n in range(12):
        if n % 6 == 0:
            page.click('[data-start="rhythm"]')
            for _ in range(60):
                if phase(page) == 'answering':
                    break
                if phase(page) == 'overlay':
                    page.locator('#ov-go').click()
                page.wait_for_timeout(150)
        wait_phase(page, 'answering')
        actual = page.evaluate("""async () => {
            const t = oido.trainer, events = t.take.compiled.staves[0].events;
            const start = performance.now() + 40;
            for (const e of events.filter(e=>!e.rest)) {
                await new Promise(ok=>setTimeout(ok, Math.max(0, start+e.beat*750-performance.now())));
                oido.midi.simulate("noteon", {note:60, vel:80});
                await new Promise(ok=>setTimeout(ok, 55));
                oido.midi.simulate("noteoff", {note:60});
            }
            return [t.q.item, t.q.seed, events.filter(e=>e.notes.some(n=>n.tieIn)).length];
        }""")
        assert actual[:2] == [6+n%3, 1+n//3], actual
        result = report(page)
        if actual[2]:
            assert 'Ligadura sin reataque · 0 de' in page.inner_text('#p-report'), result
            assert 'sin volver a atacar' in result['action'], result
            assert 'Practicar' in page.inner_text('#p-report button.primary')
        if n == 5:
            home(page)
        else:
            page.locator('#p-report button').filter(has_text='Siguiente').first.click()
    page.wait_for_timeout(300)
    page.evaluate('() => oido.store.save(true)')
    page.wait_for_function('() => !oido.store.pending && !oido.store.inFlight')
    page.reload()
    page.wait_for_selector('#card-rhythm')
    state = page.evaluate('oido.store.data.exercises.rhythm')
    trials = state['trials'][-12:]
    assert sum(t['ok'] for t in trials) == 12, trials
    assert sum(t['score']['features'].get('tie', {}).get('wrong', 0) for t in trials) == 4, trials
    assert state['level'] == 5 and 5 not in state.get('masteredLevels', []), state['level']
    assert 'Ligadura sin reataque' in page.inner_text('#card-rhythm')
    print('Rhythm persistence OK (12/12 whole phrases, 0/4 ties, no promotion)', flush=True)


def protected_progress(page, url, directory):
    path = directory / 'progress.json'
    page.set_viewport_size(dict(width=320, height=610))
    for raw, mode in [('{"version":"7"}', 'version'), ('{"version":99}', 'version'), ('{truncated', 'damaged')]:
        path.write_text(raw, encoding='utf-8')
        page.goto(url)
        page.wait_for_selector('#recovery-panel', timeout=5000)
        assert page.evaluate('oido.store.blocked') == mode
        assert not page.locator('#card-songs').count()
        assert bool(page.locator('#btn-restore').count()) == (mode == 'damaged')
        assert path.read_text(encoding='utf-8') == raw
    valid = dict(settings={}, exercises=dict(reading=dict(total=25)), daily={}, sessions=[])
    page.locator('#restore-file').set_input_files(dict(name='historial.json', mimeType='application/json',
                                                      buffer=json.dumps(valid).encode('utf-8')))
    page.wait_for_selector('#restore-dialog')
    assert '25 respuestas' in page.inner_text('#restore-incoming')
    page.click('#btn-restore-confirm')
    page.wait_for_selector('#card-songs')
    assert page.evaluate('oido.store.data.exercises.reading.total') == 25
    assert any(p.read_bytes() == b'{truncated' for p in (directory / 'backups').glob('antes-de-restaurar-*'))
    page.set_viewport_size(dict(width=1280, height=800))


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
        protected_progress(page, url, directory)
        page.wait_for_function('() => window.oido?.sound.samples?.ready && document.querySelector("#card-songs")')
        feedback(page)
        route_and_model(page)
        lessons(page)
        harmony(page)
        monophony(page)
        assessment(page)
        rhythm_features(page)
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='oido-pedagogy-') as tmp:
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
            print('Learning decisions and introductions OK')
        finally:
            server.terminate()
            server.wait(timeout=10)
