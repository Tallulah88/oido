"""Accelerated real-Edge resource/event stress. Isolated files; synthetic MIDI, not hours of human practice."""
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.stdout.reconfigure(encoding='utf-8')

with tempfile.TemporaryDirectory(prefix='oido-soak-') as folder:
    server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--port', '0', '--no-pianoteq', '--data-dir', folder],
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
    try:
        url = None
        for line in server.stdout:
            if 'Oído at ' in line:
                url = line.strip().split('Oído at ')[1]
                break
        if not url:
            raise RuntimeError('Test server did not start')
        with sync_playwright() as p:
            browser = p.chromium.launch(channel='msedge', args=['--autoplay-policy=no-user-gesture-required',
                                        '--enable-precise-memory-info', '--js-flags=--expose-gc'])
            context = browser.new_context(permissions=['midi', 'midi-sysex'])
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(url)
            page.wait_for_function('() => window.oido?.sound.samples?.ready')
            # Deliberately use the real Web Audio graph, with MIDI monitoring enabled.
            result = page.evaluate('''async () => {
              const {midi,sound,store}=window.oido, engine=sound.samples;
              for(const input of midi.inputs) input.onmidimessage=null;
              sound.current=engine; sound.name='Muestras';
              store.data.settings.monitor=true;
              await engine.resume();
              if(window.gc) window.gc();
              const baseline=performance.memory?.usedJSHeapSize;
              const started=performance.now();
              for(let batch=0;batch<40;batch++){
                for(let i=0;i<100;i++){
                  const note=48+i%24;
                  engine.live([144,note,70]); engine.live([128,note,0]);
                  midi.simulate('noteon',{note,vel:70});
                  midi.simulate('noteoff',{note});
                }
                await engine.play([{t:0,notes:[60,64,67],dur:0.05}]);
                engine.stopAll();
                store.data.daily['2026-11-26']={n:batch+1,ok:batch+1};
                await store.save(true);
                await new Promise(r=>setTimeout(r,25));
              }
              engine.stopAll();
              await new Promise(r=>setTimeout(r,600));
              if(window.gc) window.gc();
              const final=performance.memory?.usedJSHeapSize;
              return {syntheticMidiEvents:8000,liveAudioNotes:4000,scriptCancellations:40,saves:40,
                elapsedMs:Math.round(performance.now()-started),baselineHeap:baseline,finalHeap:final,
                heapDelta:final-baseline,voices:engine.voices.size,held:engine.held.size,
                pending:!!store.pending,conflict:store.conflict,physicalMidiMessages:midi.diagnostics.messages};
            }''')
            assert result['voices'] == 0 and result['held'] == 0, result
            assert not result['pending'] and not result['conflict'], result
            assert result['physicalMidiMessages'] == 0, 'Synthetic MIDI must not look like physical hardware evidence'
            assert not errors, errors
            # GC-backed JS heap only; not a claim about the entire browser's native audio memory.
            assert result['heapDelta'] < 8 * 1024 * 1024, result
            saved = context.request.get(url + '/api/progress').json()
            assert saved['daily']['2026-11-26']['n'] == 40
            browser.close()
        output = ROOT / 'test' / 'out' / 'soak-result.json'
        output.parent.mkdir(exist_ok=True)
        output.write_text(json.dumps(result, indent=2), encoding='utf-8')
        print(json.dumps(result, ensure_ascii=False))
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill(); server.wait(timeout=5)
