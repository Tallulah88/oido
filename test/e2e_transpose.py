"""Transport controls, actual Web Audio, simulated MIDI practice and isolated private-library regression.
Use --library only for local authorized files; they are copied to a temporary directory, never changed or published.
"""
import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from browser_lab import edge, isolated_context
from playwright.sync_api import sync_playwright, expect
import fixtures
from e2e_pieces import phase, take, press, play_study, play_tempo, report, wait_phase
from e2e_songs import start, home, choose_song, song_ids

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'test' / 'out'
OUT.mkdir(exist_ok=True)
sys.stdout.reconfigure(encoding='utf-8')
CONTROL = {'id': 998001, 'title': 'Control de transporte', 'key': 'Bb', 'format': 2, 'bpm': 240,
           'rh': 'Bb4q C5q D5q Eb5q', 'lh': 'Bb2w', 'chords': 'Bb', 'time': [4, 4], 'level': 1}
COMPOUND = {'id': 998002, 'title': 'Control de repeticion larga', 'key': 'C', 'format': 2, 'time': [6, 8], 'bpm': 98,
            'rh': ' | '.join(['C4e D4e E4e F4e G4e A4e'] * 30), 'lh': ' | '.join(['C3h.'] * 30),
            'repeats': [{'from': 3, 'to': 30, 'times': 3, 'explicitStart': True}]}
MINOR = {'id': 998003, 'title': 'Control menor', 'key': 'Am', 'bpm': 240, 'rh': 'A4w', 'lh': 'A2w'}


def material(page):
    return page.evaluate('''async () => {
      const {currentSong,songMaterial}=await import('/js/songs.js');
      const {practiceScope}=await import('/js/practice.js');
      const s=oido.store.data.settings, song=currentSong(s), m=songMaterial(song,s);
      return {key:m.compiled.key, notes:m.compiled.perf.map(e=>e.notes), scope:practiceScope('songs',s,song.level),
        variant:m.transport.scope, bars:m.model.bars};
    }''')


def set_semitones(page, n):
    field = page.locator('[data-song-semitones]')
    field.fill(str(n))
    field.press('Tab')
    expect(page.locator('[data-song-semitones]')).to_have_value(str(n))


def run(url):
    errors = []
    with sync_playwright() as p:
        browser = edge(p)
        context = isolated_context(browser, viewport={'width': 1280, 'height': 1000})
        page = context.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(url)
        page.wait_for_function('() => window.oido && oido.sound.samples?.ready && document.querySelector("[data-song-key]")')
        page.evaluate('''() => { const m=oido.midi; for(const port of m.inputs) port.onmidimessage=null;
          if(m.access) m.access.onstatechange=null; }''')
        ids = song_ids(page)
        choose_song(page, 998001)
        original = material(page)
        expect(page.locator('[data-song-key]')).to_have_value('Bb')
        page.locator('.song-preview summary').click()
        expect(page.locator('.song-preview svg')).to_be_visible()
        page.select_option('[data-song-key]', 'C')
        shifted = material(page)
        assert shifted['key'] == 'C'
        assert shifted['notes'] == [[n + 2 for n in group] for group in original['notes']]
        assert shifted['scope'] != original['scope']
        expect(page.locator('[data-song-semitones]')).to_have_value('2')
        expect(page.locator('[data-song-transport-status]')).to_contain_text('+2 semitonos')
        page.locator('#card-songs').screenshot(path=OUT / 'transpose-card.png')
        # The keyboard, score and waiting follower all use the transported model.
        start(page)
        t = take(page)
        assert t['perf'][0]['notes'] == [48, 72], t['perf'][0]
        play_study(page, t)
        assert report(page)['title'].startswith('✓')
        home(page)
        assert '1 intento' in page.locator('#card-songs .level-detail').text_content()
        page.locator('[data-song-restore]').click()
        assert material(page)['scope'] == original['scope']
        detail = page.locator('#card-songs .level-detail').text_content()
        assert 'Sin intentos comparables en esta selección' in detail and '1 intento' not in detail, detail
        page.select_option('[data-practice-setting="songMode"]', 'tempo')
        page.select_option('[data-practice-setting="songHand"]', 'right')
        page.select_option('[data-song-key]', 'C')
        # Accompaniment transposes as well; simulated MIDI is evaluated against the new pitches.
        start(page)
        assert page.evaluate('oido.trainer.take.accomp.perf[0].notes[0]') == 48
        t = take(page)
        play_tempo(page, t)
        assert report(page)['title'].startswith('✓')
        home(page)
        set_semitones(page, 87)
        expect(page.locator('.song-range-warning')).to_be_visible()
        expect(page.locator('[data-start="songs"]')).to_be_disabled()
        page.locator('[data-song-restore]').click()
        expect(page.locator('[data-start="songs"]')).to_be_enabled()
        page.select_option('[data-practice-setting="songMode"]', 'study')
        page.select_option('[data-practice-setting="songHand"]', 'both')
        # UI-local transport survives a reload, without ever writing the source song.
        set_semitones(page, -2)
        page.reload()
        page.wait_for_function('() => window.oido && document.querySelector("[data-song-key]")')
        expect(page.locator('[data-song-semitones]')).to_have_value('-2')
        page.locator('[data-song-restore]').click()
        assert material(page)['notes'] == original['notes']
        page.select_option('[data-song-key]', 'Db')
        start(page)
        press(page, [70])
        press(page, [70])
        assert page.evaluate('oido.trainer.take.follower.i') == 0, 'original pitches cannot advance a transposed score'
        expect(page.locator('#kb [data-note="73"] .lbl')).to_have_text('Re♭5')
        home(page)
        choose_song(page, 998003)
        assert page.locator('[data-song-key] option').evaluate_all("els => els.every(e => e.value.endsWith('m'))")
        page.select_option('[data-song-key]', 'Bm')
        assert material(page)['key'] == 'Bm'
        expect(page.locator('[data-song-semitones]')).to_have_value('2')
        page.locator('[data-song-restore]').click()
        assert material(page)['key'] == 'Am'

        # First real case: the user's Bohemian Rhapsody; private notes are not copied into a test fixture.
        bohemian = next((o for o in ids if 'Bohemian' in o['text']), None)
        if bohemian:
            choose_song(page, bohemian['id'])
            a = material(page)
            assert a['key'] == 'Bb'
            page.select_option('[data-song-key]', 'C')
            b = material(page)
            assert b['notes'] == [[n + 2 for n in group] for group in a['notes']]
            page.locator('.song-preview summary').click() if not page.locator('.song-preview').get_attribute('open') else None
            start(page)
            assert take(page)['perf'][0]['notes'] == b['notes'][0]
            press(page, b['notes'][0])
            assert page.evaluate('oido.trainer.take.follower.i') >= 1
            page.locator('#btn-repeat').click()
            page.wait_for_timeout(2400)
            assert phase(page) == 'playing', phase(page)
            home(page)
            print('Bohemian: Bb -> C (+2), written score, model, keyboard and study OK')

        # Repeated compound metre used to be silent. Check sound at the beginning, not just a finite event list.
        repeat = next((o for o in ids if 'Hallelujah' in o['text']), None)
        target = repeat['id'] if repeat else 998002
        for n in (0, 2):
            choose_song(page, target)
            set_semitones(page, n)
            start(page)
            first_music = page.evaluate('''async () => {
              const {pieceQuestionScript}=await import('/js/piece-session.js');
              const t=oido.trainer;
              return pieceQuestionScript({...t.take,compiled:t.q.material.model,mode:'tempo',accomp:null},
                {model:true}).demonstration.notes[0].t;
            }''')
            # Read the actual browser audio graph AFTER the musical entrance, not a count-in click.
            page.evaluate('''() => { const s=oido.sound.samples,a=s.ctx.createAnalyser();a.fftSize=2048;s.master.connect(a);
              window.samplePower=()=>{const b=new Float32Array(a.fftSize);a.getFloatTimeDomainData(b);
                return Math.sqrt(b.reduce((t,v)=>t+v*v,0)/b.length);}; }''')
            page.click('#btn-repeat')
            # Align to the render clock. A fixed delay after clicking includes score layout,
            # voice creation and any pending route change, and can sample the count-in silence.
            page.wait_for_function('() => Number.isFinite(oido.trainer.playback?.startAt)')
            samples = page.evaluate("""async first => {
                const s=oido.sound.samples,t=oido.trainer.playback.startAt+first;
                const end=performance.now()+1000*(first+2), rms=[];
                while (performance.now()<end) {
                    const relative=s.ctx.currentTime-t;
                    if (relative>.25) break;
                    if (relative>=.055) rms.push(samplePower());
                    await new Promise(resolve=>setTimeout(resolve,12));
                }
                return rms;
            }""",first_music)
            assert phase(page) == 'playing', phase(page)
            assert len(samples)>=3, 'Could not observe the first attack on the render clock'
            power=sorted(samples)[len(samples)//2]
            assert power > 1e-5, f'No actual audio at start of model ({n} semitones): {power}'
            assert material(page)['bars'] == 86
            home(page)
            print(f'Repeated 6/8: actual Web Audio at start, transpose {n}, RMS {power:.6f}')

        # Model preparation errors must be visible, not an unhandled promise leaving the trainer playing forever.
        choose_song(page, 998001)
        start(page)
        page.evaluate('''() => {window.goodPlay=oido.sound.samples.play;
          oido.sound.samples.play=async()=>{throw new Error('Prueba: guion no reproducible');};}''')
        page.click('#btn-repeat')
        wait_phase(page, 'paused')
        expect(page.locator('#sound-notice')).to_contain_text('guion no reproducible')
        page.evaluate('() => {oido.sound.samples.play=window.goodPlay;}')
        home(page)

        # One batched responsive inspection, keeping the application's incumbent visual identity.
        for width in (1280, 360):
            page.set_viewport_size({'width': width, 'height': 1000})
            page.select_option('[data-song-key]', 'C')
            page.locator('#card-songs').screenshot(path=OUT / f'transpose-{width}.png')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        assert not errors, errors
        browser.close()
        print('TRANSPOSE E2E OK: key/semitones/restore, separate progress, study, tempo, accompaniment, audio and errors')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--library', type=Path)
    parser.add_argument('--install-root', type=Path, default=ROOT)
    args = parser.parse_args()
    files = list(args.library.glob('*.json')) if args.library else []
    hashes = {f: hashlib.sha256(f.read_bytes()).hexdigest() for f in files}
    with tempfile.TemporaryDirectory(prefix='oido-transpose-') as directory:
        data = Path(directory)
        (data / 'songs').mkdir()
        for f in files:
            shutil.copyfile(f, data / 'songs' / f.name)
        for name, song in [('control.json', CONTROL), ('compuesta.json', COMPOUND), ('menor.json', MINOR)]:
            (data / 'songs' / name).write_text(json.dumps(song), encoding='utf-8')
        fixtures.make_assets(data / 'assets')
        server = subprocess.Popen(['node', str(args.install_root / 'server.mjs'), '--port', '0', '--no-pianoteq',
                                   '--data-dir', str(data), '--assets-dir', str(data / 'assets')],
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
        try:
            for _ in range(30):
                line = server.stdout.readline()
                if 'Oído at ' in line:
                    run(line.strip().split('Oído at ')[1])
                    break
            else:
                raise RuntimeError('No isolated server')
        finally:
            server.terminate()
            server.wait(10)
    assert hashes == {f: hashlib.sha256(f.read_bytes()).hexdigest() for f in files}, 'Original library changed'
