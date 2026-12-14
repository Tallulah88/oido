"""Opt-in, bounded real-engine probe. Requires the daily server on :8765.
Uses isolated browser progress; never records a microphone. Terminates ONLY Oído's identified
private Pianoteq process once to check crash recovery. Peaks are digital Windows endpoint peaks,
not acoustic levels or end-to-end latency. python test/hardware.py
"""
import hashlib
import json
import os
import statistics
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
URL = 'http://127.0.0.1:8765'  # Avoid Windows' IPv6 localhost retry in urllib's timing measurements.
sys.stdout.reconfigure(encoding='utf-8')


def api(route, body=None):
    req = urllib.request.Request(URL + route, data=None if body is None else json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=8) as r:
        return json.load(r)


def main():
    original = Path(os.environ['APPDATA']) / 'Modartt' / 'Pianoteq93.prefs'
    progress = ROOT / 'data' / 'progress.json'
    before = hashlib.sha256(original.read_bytes()).digest()
    progress_before = progress.read_bytes() if progress.exists() else None
    result = {}
    with sync_playwright() as p:
        b = p.chromium.launch(channel='msedge', headless=False, args=['--autoplay-policy=no-user-gesture-required'])
        ctx = b.new_context(permissions=['midi', 'midi-sysex', 'microphone'])
        page = ctx.new_page()
        # This probe exercises the standalone engine (owned process, crash recovery); live has its own tests.
        profiles = [{'id': 'pc', 'name': 'Pianoteq', 'engine': 'standalone'},
                    {'id': 'piano', 'name': 'Clavinova', 'engine': 'samples', 'device': 'Clavinova', 'correction': 'ir/clp825.wav', 'gainDb': -9}]
        page.route('**/api/progress', lambda r: r.fulfill(headers={'ETag': '"0"'}, json={'settings': {'profiles': profiles, 'profile': 'pc'},
                                                              'exercises': {'reading': {'total': 0}}, 'daily': {}, 'sessions': []})
                   if r.request.method == 'GET' else r.fulfill(json={'ok': True, 'revision': 0}))
        page.goto(URL)
        page.wait_for_function('() => window.oido && document.querySelector("#cards .card")')
        page.wait_for_function('() => oido.sound.current === oido.sound.pianoteq && !oido.sound.busy', timeout=65000)
        assert api('/api/diagnostics')['pianoteq']['owned']
        # Commands originate from the owner document. A diagnostic GET cannot borrow its output.
        times = page.evaluate("""async () => {
          const times = [];
          for (let i=0; i<100; i++) {
            const start = performance.now();
            await oido.sound.pianoteq.request('/api/pianoteq/midi', {bytes:[0x81,60,0]});
            times.push(performance.now()-start);
          }
          return times;
        }""")
        result['requestAckMs'] = {'median': round(statistics.median(times), 3),
                                  'p95': round(sorted(times)[94], 3), 'max': round(max(times), 3)}
        result['note'] = 'Browser + HTTP + MIDI JSON-RPC acknowledgement, NOT audible latency'
        result['midiDiscovery'] = page.inner_text('#pill-midi')
        page.select_option('#out-profile', 'piano')
        page.wait_for_function('() => !window.oido.sound.switching')
        if page.evaluate('!!window.oido.sound.browserDevice(window.oido.store.data.settings.profiles[1])'):
            meter = subprocess.Popen(['powershell', '-NoProfile', '-File', str(ROOT / 'tools' / 'audio-meter.ps1'),
                                      '-Seconds', '6'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            assert meter.stdout.readline().strip() == 'ready'
            page.evaluate('window.oido.sound.play([{t:0,notes:[36,48,55,64],dur:1.4,vel:1}])')
            output, error = meter.communicate(timeout=10)
            assert meter.returncode == 0, error
            result['speakerEndpoint'] = json.loads(output)
            peaks = result['speakerEndpoint']['peak']
            assert peaks['Clavinova'] > 0.001
            assert peaks['Clavinova'] < 1
            # Other system audio may use TOPPING concurrently: expose it, do not infer ownership.
            result['activeIR'] = page.evaluate('window.oido.sound.samples.correction')
        else:
            result['speakersNotAvailable'] = page.evaluate('window.oido.sound.problem')
        page.select_option('#out-profile', 'pc')
        page.wait_for_function('() => !window.oido.sound.switching')
        page.evaluate('''() => { const t=window.oido.trainer;
          window.oido.store.data.exercises.absolute.introduced=[0,6]; t.start('absolute'); }''')
        for _ in range(60):  # session-start introductions need a click, as in e2e.introductions
            phase = page.evaluate('window.oido.trainer.phase')
            if phase == 'answering':
                break
            if phase == 'overlay':
                page.locator('#ov-go').click()
            page.wait_for_timeout(250)
        page.wait_for_function('() => window.oido.trainer.phase === "answering"')
        # Identify the target using the private prefs path, never a process-name wildcard.
        command = """Get-CimInstance Win32_Process | Where-Object {
          $_.Name -like 'Pianoteq*' -and $_.CommandLine -like '*Oido*runtime*pianoteq-8766.prefs*'
        } | Select-Object -ExpandProperty ProcessId"""
        found = subprocess.check_output(['powershell', '-NoProfile', '-Command', command], text=True).strip().split()
        assert len(found) == 1, found
        pid = int(found[0])
        subprocess.check_call(['powershell', '-NoProfile', '-Command', f'Stop-Process -Id {pid}'])
        for _ in range(30):
            if api('/api/pianoteq/status')['state'] == 'unavailable':
                break
            page.wait_for_timeout(100)
        page.evaluate('window.oido.sound.play([{t:0,notes:[60],dur:0.2,vel:0.4}]).catch(() => {})')
        # Either the server's supervisor already restarted Pianoteq (usually ~1 s) or warm samples took over.
        page.wait_for_function('''() => { const s = window.oido.sound; return window.oido.trainer.phase === "paused" && !s.busy &&
          ((s.samples && s.current === s.samples) || (s.current === s.pianoteq && s.pianoteq.ready)); }''', timeout=15000)
        assert page.evaluate('window.oido.trainer.session.n') == 0
        result['crashRecovery'] = ('Owned process killed; same question paused, no score added; now on ' +
                                  page.evaluate('window.oido.sound.name'))
        meter = subprocess.Popen(['powershell', '-NoProfile', '-File', str(ROOT / 'tools' / 'audio-meter.ps1'),
                                  '-Seconds', '4'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        assert meter.stdout.readline().strip() == 'ready'
        page.evaluate('window.oido.sound.play([{t:0,notes:[60,64,67],dur:1,vel:0.7}])')
        output, error = meter.communicate(timeout=8)
        assert meter.returncode == 0, error
        result['fallbackEndpoint'] = json.loads(output)
        device = api('/api/pianoteq/status').get('device') or ''
        if any(device.lower() in name.lower() or name.lower() in device.lower() for name in result['fallbackEndpoint']['peak']):
            assert max(result['fallbackEndpoint']['peak'].values()) > 0.001
        else:  # ASIO output bypasses the Windows endpoint meter: nothing digital to compare here
            result['fallbackEndpoint']['unmeteredDriver'] = device
        page.click('#pill-sound')
        for _ in range(60):
            if api('/api/pianoteq/status')['state'] == 'ready':
                break
            page.wait_for_timeout(250)
        assert api('/api/pianoteq/status')['state'] == 'ready'
        page.evaluate('window.oido.sound.choose()')
        assert page.evaluate('window.oido.sound.current === window.oido.sound.pianoteq')
        page.evaluate('window.oido.trainer.finish(); window.oido.sound.stop()')
        b.close()
    assert hashlib.sha256(original.read_bytes()).digest() == before
    assert (progress.read_bytes() if progress.exists() else None) == progress_before
    assert api('/api/diagnostics')['pianoteq']['scheduled'] == 0
    result['preserved'] = 'Original preferences and real progress byte-identical; no scheduled notes remain'
    (ROOT / 'test' / 'out' / 'hardware-result.json').write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding='utf-8')
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == '__main__':
    main()
