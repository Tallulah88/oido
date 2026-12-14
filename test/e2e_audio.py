"""Two independent documents, one simulated instrument. The real server never touches audio hardware."""
import json
import io
import struct
import wave
from pathlib import Path
import subprocess
import tempfile
import time

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parent.parent
PROFILE = dict(id='test', name='Prueba', engine='live', api='wasapi', device='Prueba', rate=48000)


def offline_correction(page):
    # A long response exercises the real worker path. No hardware, sound or proprietary assets.
    impulse = io.BytesIO()
    with wave.open(impulse, 'wb') as wav:
        wav.setnchannels(2)
        wav.setsampwidth(2)
        wav.setframerate(44100)
        wav.writeframes(struct.pack('<hh', 16384, -8192)+bytes(44100*4))
    page.route('**/filter.wav', lambda r: r.fulfill(body=impulse.getvalue(),content_type='audio/wav'))
    result = page.evaluate("""async () => {
        const {SampleEngine} = await import('/js/audio.js');
        const started = performance.now(), values = [];
        for (const bypass of [false,true]) {
          const ctx = new OfflineAudioContext(2,8192,48000);
          const engine = Object.assign(Object.create(SampleEngine.prototype),
              {ctx,master:ctx.createGain(),pre:ctx.createGain(),correction:''});
          engine.pre.connect(ctx.destination);
          await engine.setCorrection('filter.wav');
          engine.setBypass(bypass);
          const input = ctx.createBufferSource();
          input.buffer = ctx.createBuffer(2,8192,48000);
          for (let i=0;i<2;i++) input.buffer.getChannelData(i)[0]=1;
          input.connect(engine.master);
          input.start(0);
          const out = await ctx.startRendering();
          for (let i=0;i<2;i++) {
             const data = out.getChannelData(i);
             let peak = 0, sum = 0;
             for (let j=0;j<data.length;j++) {
                if (Math.abs(data[j])>Math.abs(data[peak])) peak=j;
                sum+=data[j];
             }
             values.push([peak,sum,engine.irDelay*48000]);
          }
        }
        return {values,ms:performance.now()-started};
    }""")
    print('Offline stereo transfer', result, flush=True)
    for (peak, actual, delay), wanted in zip(result['values'], [.5,-.25,1,1]):
        assert peak == delay == 32 and abs(actual-wanted) < .0002, (actual,wanted)


def run(browser, url):
    def context():
        ctx = browser.new_context()
        ctx.add_init_script("""Object.defineProperty(navigator,'requestMIDIAccess',
            {configurable:true,value:async()=>({inputs:new Map(),outputs:new Map()})})""")
        return ctx
    ctx = context()
    status = lambda: ctx.request.get(url + '/api/diagnostics').json()['audio']
    errors = []
    calls = []
    info = dict(available=True, state='off', info=None, devices=[
        dict(name='Prueba', api='wasapi', isDefault=True, defaultRate=48000)], midiPorts=[])

    def tab(ctx, name):
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        def route(r):
            op = r.request.url.split('/api/live/')[1].split('?')[0]
            if r.request.method == 'POST':
                headers = r.request.headers
                assert headers.get('x-oido-window') and headers.get('x-oido-generation')
                calls.append((name, op))
            if op == 'detect':
                return r.fulfill(json=dict(best={**PROFILE, 'exclusive':False, 'rate':44100, 'block':0}, results=[], restored=True))
            if op == 'configure':
                info.update(state='ready', configurationId=str(len(calls)), info=dict(active=True,
                    effective=dict(api='wasapi', device='Prueba', rate=48000, exclusive=False, block=64)))
            r.fulfill(json=info if op in ('configure','status') else dict(ok=True))
        page.route('**/api/live/**', route)
        page.goto(url)
        page.wait_for_function('() => window.oido && !oido.sound.busy && (oido.sound.held || !!oido.sound.current)')
        return page

    def live(page):
        page.wait_for_function('() => !oido.sound.busy && !oido.sound.switching && oido.sound.current === oido.sound.direct')
        assert status()['state'] == 'in_use'

    def wait_free(limit):
        start = time.monotonic()
        while status()['state'] != 'free':
            assert time.monotonic() - start < limit, status()
            time.sleep(0.15)
        assert status()['lastRelease'] == 'closed'

    one = tab(ctx, 'one')
    live(one)
    offline_correction(one)
    two = tab(context(), 'two')
    assert two.evaluate('oido.sound.held')
    assert 'Otra ventana' in two.inner_text('#sound-notice')
    assert all(name == 'one' for name, op in calls)
    assert ctx.request.post(url+'/api/live/stop?all').status == 409
    one.click('header [data-go="settings"]')
    one.evaluate("""() => {
        const original = window.fetch;
        window.fetch = async (url, opts) => {
            const response = await original(url, opts);
            if (url === '/api/live/detect') await new Promise(resolve=>setTimeout(resolve,600));
            return response;
        };
    }""")
    one.click('#btn-detect')
    one.click('#btn-detect')
    one.wait_for_function('() => !oido.sound.detecting')
    assert 'cancelada' in one.inner_text('#profile-info')
    assert not one.is_visible('#btn-probe-accept')
    assert one.input_value('#sel-rate') == '48000'
    one.click('#btn-release-audio')
    one.wait_for_function('() => oido.sound.held && !oido.sound.releasing')
    wait_free(1)
    one.reload()
    one.wait_for_selector('#card-songs')
    assert one.evaluate('oido.sound.held && !oido.sound.current')
    assert status()['state'] == 'free'
    two.click('#pill-sound')
    live(two)
    assert ('two', 'configure') in calls
    one.close()
    assert status()['state'] == 'in_use'
    two.reload()
    two.wait_for_selector('#card-songs')
    live(two)
    two.goto('about:blank')
    wait_free(3.5)
    three = tab(context(), 'three')
    live(three)
    three.evaluate("""() => {
        Object.defineProperty(navigator,'sendBeacon',{value:()=>true});
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
    }""")
    # Emulate lost beacon and no new heartbeat. Diagnostics must never count as a renewal.
    assert status()['state'] == 'in_use'
    wait_free(21.5)
    assert not errors, errors


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='oido-audio-') as tmp:
        (Path(tmp)/'progress.json').write_text(json.dumps(dict(settings=dict(profiles=[PROFILE],profile='test'),
            exercises=dict(reading=dict(total=0)), daily={}, sessions=[])), encoding='utf-8')
        server = subprocess.Popen(['node', str(ROOT/'server.mjs'), '--port', '0', '--no-pianoteq',
                                   '--data-dir', tmp, '--assets-dir', str(Path(tmp)/'assets')],
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
        try:
            url = next(line.strip().split('Oído at ')[1] for line in server.stdout if 'Oído at ' in line)
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
                run(browser,url)
                browser.close()
            print('Audio ownership, handover, reload, missing beacon and expiry OK')
        finally:
            server.terminate()
            server.wait(timeout=10)
