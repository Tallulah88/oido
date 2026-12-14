"""Power-cycle recovery of the live engine in real Edge (mock live protocol, no Pianoteq, no sound).
The piano switches off (its USB audio output and MIDI port disappear), stays off long enough for the
automatic retries to back off, and switches on again: MIDI appears first, its audio endpoint a moment later.
python test/e2e_recovery.py [--headed]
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
sys.stdout.reconfigure(encoding='utf-8')
DEVICE = 'Line (Test piano)'
MISSING = 'Chosen output missing/ambiguous; no default-device fallback'


def run(url, headed=False, audio_delay=1.0, slow_ms=0, host_lag=0.0):
    errors = []
    with sync_playwright() as p:
        browser = edge(p, headed)
        ctx = isolated_context(browser, viewport={'width': 1280, 'height': 900})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        piano = {'audio': True}
        devices = [{'api': 'wasapi', 'name': 'Speakers (Test DAC)', 'isDefault': True}, {'api': 'wasapi', 'name': DEVICE}]
        live = {'state': 'off', 'available': True, 'info': None, 'devices': devices, 'midiPorts': []}
        configured = []

        def live_api(route):
            op = route.request.url.split('/api/live/')[1].split('?')[0]
            if op == 'configure':
                prof = route.request.post_data_json['profile']
                configured.append((time.perf_counter(), piano['audio']))
                if not piano['audio'] and prof['device'] == DEVICE:
                    live.update(state='off', info=None)
                    return route.fulfill(status=500, json={'error': MISSING})
                live.update(state='ready', configurationId=f'stream-{len(configured)}', info={'active': True,
                  'effective': {'api': prof['api'], 'exclusive': prof['exclusive'], 'device': prof['device'], 'rate': prof['rate'],
                                'block': prof['block'], 'reportedOutputLatencyMs': 10.0, 'correction': bool(prof['correction'])},
                  'midiInput': {'native': False, 'open': [], 'missing': [], 'dropped': {}}})
            elif op == 'close':
                live.update(state='off', info=None)
            elif op in ('gain', 'bypass'):
                return route.fulfill(json={'applied': True})
            route.fulfill(json=live if op in ('status', 'configure') else {'ok': True})

        page.route('**/api/live/**', live_api)
        if slow_ms:  # a host takes a while to give up on a missing endpoint
            page.add_init_script(f'''(() => {{ const f = window.fetch; window.fetch = async (u, o) => {{ const r = await f(u, o); if (String(u).includes('/api/live/configure') && !r.ok) await new Promise((ok) => setTimeout(ok, {slow_ms})); return r; }}; }})()''')
        page.goto(url)
        page.wait_for_function('() => window.oido && document.querySelector("#cards .card") && window.oido.midi.status !== "init"')
        page.evaluate('''() => { const m=oido.midi; for (const port of m.inputs) port.onmidimessage=null; if(m.access) m.access.onstatechange=null; }''')
        page.evaluate('async () => { await oido.sound.direct.refresh(); oido.show("settings"); }')
        page.select_option('#sel-engine', 'live')
        page.wait_for_function('() => !oido.sound.switching')
        page.select_option('#sel-route', f'wasapi::{DEVICE}')
        page.wait_for_function('(d) => !oido.sound.switching && oido.sound.current === oido.sound.direct && oido.sound.direct.info.info?.effective?.device === d', arg=DEVICE)
        page.click('[data-go="home"]')

        # Switched off: the stream dies, the endpoint and the MIDI port are gone.
        piano['audio'] = False
        live.update(state='ready', info={**live['info'], 'active': False})
        page.evaluate('() => { oido.midi.inputs = []; oido.midi._set("nodevice"); }')
        page.wait_for_function('() => oido.sound.current !== oido.sound.direct && oido.sound.failures >= 1', timeout=15000)
        # A long time off: the automatic retries have backed off to their 30 s step.
        page.wait_for_function('() => !oido.sound.switching')
        page.evaluate('() => { oido.sound.failures = 6; oido.sound.fail("salida interrumpida"); }')
        assert page.evaluate('oido.sound.retryAt - Date.now()') > 25000
        routed_before = page.evaluate('oido.sound.direct.info.info?.effective?.device ?? null')

        # Switched on: MIDI first, the audio endpoint a moment later (Windows enumerates them separately).
        on = time.perf_counter()
        page.evaluate('''() => { oido.midi.inputs = [{ id: 'test-piano', name: 'Test piano MIDI', onmidimessage: null }]; oido.midi._set("connected"); }''')
        page.wait_for_timeout(audio_delay * 1000)
        if not host_lag:
            piano['audio'] = True
        page.evaluate('() => navigator.mediaDevices.dispatchEvent(new Event("devicechange"))')
        if host_lag:  # Edge lists the endpoint before the host can open it
            page.wait_for_timeout(host_lag * 1000)
            piano['audio'] = True
        try:
            page.wait_for_function('(d) => oido.sound.current === oido.sound.direct && oido.sound.direct.info.info?.effective?.device === d', arg=DEVICE, timeout=45000)
            back = time.perf_counter() - on
        except Exception:
            back = None
        attempts = [(round(t - on, 2), ok) for t, ok in configured if t >= on]
        state = page.evaluate('() => ({ failures: oido.sound.failures, retryIn: Math.round((oido.sound.retryAt - Date.now())/1000), problem: oido.sound.problem })')
        # A forced browser shutdown bypasses pagehide. Release explicitly before the next browser starts.
        page.click('header [data-go="settings"]')
        page.click('#btn-release-audio')
        page.wait_for_function('() => oido.sound.held && !oido.sound.releasing')
        browser.close()
    return {'secondsToLiveAfterPowerOn': back and round(back, 2), 'audioDelay': audio_delay, 'slowFailMs': slow_ms, 'hostLag': host_lag, 'attemptsAfterOn': attempts,
            'routedWhileOff': routed_before, 'state': state, 'errors': errors}


def check_asio_rate(url, headed):
    asio = 'Test piano ASIO'
    unsupported = 'La salida no admite la frecuencia de muestreo solicitada (PortAudio -9997)'
    devices = [
        {'name': DEVICE, 'api': 'wasapi', 'isDefault': True, 'defaultRate': 48000},
        {'name': asio, 'api': 'asio', 'isDefault': False, 'defaultRate': 44100},
        {'name': 'Test DAC ASIO', 'api': 'asio', 'isDefault': False, 'defaultRate': 48000},
        {'name': 'Strict ASIO', 'api': 'asio', 'isDefault': False, 'defaultRate': 48000},
    ]
    only = {asio: 44100, 'Strict ASIO': 48000}  # the rate each ASIO driver accepts ('Test DAC ASIO' accepts any)
    live = {'state': 'off', 'available': True, 'info': None, 'devices': devices, 'midiPorts': []}
    rates = []

    def live_api(route):
        op = route.request.url.rsplit('/', 1)[-1]
        if op == 'configure':
            prof = route.request.post_data_json['profile']
            rates.append((prof['device'], prof['rate'], prof['correction']))
            if prof['api'] == 'asio' and only.get(prof['device'], prof['rate']) != prof['rate']:
                live.update(state='off', info=None)
                return route.fulfill(status=500, json={'error': unsupported})
            live.update(state='ready', configurationId='test-rate', info={'active': True,
                        'effective': {**prof, 'reportedOutputLatencyMs': 10, 'correction': bool(prof['correction'])}})
        elif op == 'detect':
            prof = route.request.post_data_json['profile']
            if prof['api'] == 'asio':
                assert prof['device'] == asio and prof['rate'] in (44100, 48000) and prof['correction'] == 'ir/clp825.wav'
                best = {'api': 'asio', 'device': asio, 'rate': 44100, 'block': 64, 'exclusive': False, 'ok': True, 'reportedLatencyMs': 10}
                failed = {**best, 'rate': 48000, 'ok': False, 'error': unsupported}
                return route.fulfill(json={'results': [failed, best], 'best': best})
            best = {'api': 'wasapi', 'device': DEVICE, 'rate': 48000, 'block': 0, 'exclusive': False, 'ok': True, 'reportedLatencyMs': 12}
            return route.fulfill(json={'results': [best], 'best': best})
        elif op == 'close':
            live.update(state='off', info=None)
        route.fulfill(json=live if op in ('status', 'configure', 'devices') else {'ok': True})

    with sync_playwright() as p:
        browser = edge(p, headed)
        page = isolated_context(browser).new_page()
        page.route('**/api/live/**', live_api)
        page.goto(url)
        page.wait_for_function('() => window.oido?.sound.current === window.oido?.sound.direct && !!window.oido')
        page.click('header [data-go="settings"]')
        page.select_option('#sel-route', f'asio::{asio}')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.direct.info.info?.effective?.rate === 44100')
        page.select_option('#sel-ir', 'ir/clp825.wav')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.direct.info.info?.effective?.correction')
        page.select_option('#sel-rate', '48000')
        # A hand-picked rate the driver refuses goes back to the one that was playing, with an explanation.
        page.wait_for_function("() => document.querySelector('#sound-notice').textContent.includes('no admite 48 kHz') && !oido.sound.switching && oido.sound.current === oido.sound.direct")
        assert ('Test piano ASIO', 48000, 'ir/clp825.wav') in rates and rates[-1] == (asio, 44100, 'ir/clp825.wav'), rates
        assert page.input_value('#sel-rate') == '44100'
        assert page.evaluate('oido.sound.direct.info.info.effective.correction')
        page.click('#btn-detect')
        page.wait_for_function('() => !oido.sound.detecting && oido.sound.current === oido.sound.direct')
        assert page.input_value('#sel-route') == f'asio::{asio}'
        assert page.input_value('#sel-rate') == '44100'
        assert page.input_value('#sel-ir') == 'ir/clp825.wav'
        assert '48000 Hz' in page.inner_text('#profile-info') and '44100 Hz' in page.inner_text('#profile-info')
        # Choosing a 44.1 kHz correction on an output Oído clocks itself moves the output to the correction's rate...
        page.select_option('#sel-route', 'asio::Test DAC ASIO')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.direct.info.info?.effective?.device === "Test DAC ASIO"')
        page.select_option('#sel-rate', '48000')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.direct.info.info?.effective?.rate === 48000')
        page.select_option('#sel-ir', 'ir/clp825.wav')
        page.wait_for_function("() => !oido.sound.switching && oido.sound.direct.info.info?.effective?.rate === 44100 && document.querySelector('#ir-summary').textContent.includes('cambiada a 44,1 kHz')")
        assert rates[-1] == ('Test DAC ASIO', 44100, 'ir/clp825.wav'), rates
        assert page.input_value('#sel-rate') == '44100'
        # ...and an output that refuses it goes back to the rate that worked, still corrected (resampled).
        page.select_option('#sel-route', 'asio::Strict ASIO')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.direct.info.info?.effective?.device === "Strict ASIO"')
        page.select_option('#sel-rate', '48000')
        page.wait_for_function('() => !oido.sound.switching && oido.sound.direct.info.info?.effective?.rate === 48000')
        page.select_option('#sel-ir', 'ir/clp825.wav')
        page.wait_for_function("() => !oido.sound.switching && oido.sound.direct.info.info?.effective?.correction && oido.sound.direct.info.info.effective.rate === 48000")
        assert ('Strict ASIO', 44100, 'ir/clp825.wav') in rates and rates[-1] == ('Strict ASIO', 48000, 'ir/clp825.wav'), rates
        assert page.input_value('#sel-rate') == '48000'
        assert "no admitió 44,1 kHz" in page.inner_text('#ir-summary'), page.inner_text('#ir-summary')
        browser.close()
    print('ASIO mock: exact device rate, real failure message, no browser fallback, filter kept after detection, rate aligned to the correction or kept when refused')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--headed', action='store_true')
    options = parser.parse_args()
    results = []
    for delay in ((0.0, 0), (1.0, 0), (3.0, 0), (1.0, 1500), (1.0, 3000), (1.0, 0, 1.5)):
      with tempfile.TemporaryDirectory(prefix='oido-recovery-') as data:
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
            results.append(run(url, options.headed, *delay))
            if len(results) == 1:
                check_asio_rate(url, options.headed)
        finally:
            server.terminate()
            server.wait(10)
    for r in results:
        print(r)
    for r in results:
        assert r['secondsToLiveAfterPowerOn'] is not None and r['secondsToLiveAfterPowerOn'] <= max(r['audioDelay'] + 0.5, r['slowFailMs'] / 1000) + (r['hostLag'] and 5) + 2, r
        assert not r['errors'], r['errors']
    print('RECOVERY E2E OK: after a long power-off, the live engine returns within seconds of the piano\'s audio output (mock protocol)')


if __name__ == '__main__':
    main()
