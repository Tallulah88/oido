"""Accelerated real-Edge resource/event stress. Isolated files; synthetic MIDI, not hours of human practice."""
import argparse
import json
from fixtures import synthetic_ir
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.stdout.reconfigure(encoding='utf-8')

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--fixture-samples', action='store_true', help='Use generated WAV fixtures instead of the synth')
args = parser.parse_args()
with tempfile.TemporaryDirectory(prefix='oido-soak-') as folder:
    assets = Path(folder) / 'assets'
    if args.fixture_samples:
        samples = assets / 'samples' / 'skex-warm'
        # Identical short test impulses are enough to exercise fetch, decoding and reuse.
        for note in range(48, 72):
            synthetic_ir(samples / f'{note}.wav')
        (samples / 'manifest.json').write_text(json.dumps({'low': 48, 'high': 71, 'format': 'wav'}), encoding='utf-8')
    server = subprocess.Popen(['node', str(ROOT / 'server.mjs'), '--port', '0', '--no-pianoteq', '--data-dir', folder, '--assets-dir', str(assets)],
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
                                        '--mute-audio', '--enable-precise-memory-info', '--js-flags=--expose-gc'])
            context = browser.new_context()
            context.add_init_script("""Object.defineProperty(navigator, 'requestMIDIAccess',
                {configurable:true, value:async () => ({inputs:new Map(), outputs:new Map()})})""")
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
              const cycles=[];
              const sample=() => {
                if(window.gc) window.gc();
                return {heap:window.gc && performance.memory?.usedJSHeapSize || null,
                  buffers:engine.buffers.size, rate:engine.ctx.sampleRate,
                  bytes:[...engine.buffers.values()].reduce((s,b)=>s+b.length*b.numberOfChannels*4,0),
                  voices:engine.voices.size, tails:engine.tails.size, held:engine.held?.size ?? 0,
                  pending:!!(store.pending || store.inFlight), conflict:store.conflict};
              };
              const cold=sample();
              const started=performance.now();
              // One cold cycle and five repeats of exactly the same working set.
              for (let cycle=0;cycle<6;cycle++){
                for(let batch=0;batch<40;batch++){
                  for(let i=0;i<100;i++){
                    const note=48+i%24;
                    engine.live([144,note,70]); engine.live([128,note,0]);
                    midi.simulate('noteon',{note,vel:70});
                    midi.simulate('noteoff',{note});
                  }
                  await engine.play([{t:0,notes:[60,64,67],dur:0.05}]);
                  engine.stopAll();
                  store.data.daily['2026-11-26']={n:cycle*40+batch+1,ok:cycle*40+batch+1};
                  await store.save(true);
                  await new Promise(r=>setTimeout(r,25));
                }
                engine.stopAll();
                await new Promise(r=>setTimeout(r,600));
                const progress=await (await fetch('/api/progress')).json();
                cycles.push({...sample(),saved:progress.daily['2026-11-26'].n});
              }
              return {syntheticMidiEvents:48000,liveAudioNotes:24000,scriptCancellations:240,saves:240,
                elapsedMs:Math.round(performance.now()-started),cold,cycles,synthetic:!!engine.synthetic,
                physicalMidiMessages:midi.diagnostics.messages};
            }''')
            assert result['physicalMidiMessages'] == 0, 'Synthetic MIDI must not look like physical hardware evidence'
            assert not errors, errors
            assert result['synthetic'] != args.fixture_samples, result
            warm = result['cycles'][0]
            assert warm['buffers'] == 24 and warm['bytes'] > 0, result
            if result['synthetic']:
                assert warm['bytes'] == 24 * 4 * warm['rate'] * 4, result
            for n, cycle in enumerate(result['cycles'], start=1):
                assert cycle['saved'] == n * 40 and not cycle['pending'] and not cycle['conflict'], result
                assert cycle['voices'] == cycle['tails'] == cycle['held'] == 0, result
                assert cycle['buffers'] == warm['buffers'] and cycle['bytes'] == warm['bytes'], result
            # Bound only GC-backed JS heap growth for an already populated cache.
            if any(row['heap'] is None for row in result['cycles']):
                raise RuntimeError('JS heap with explicit GC unavailable. Growth was not measured.')
            result['heapDelta'] = result['cycles'][-1]['heap'] - warm['heap']
            assert max(row['heap'] - warm['heap'] for row in result['cycles']) < 8 * 1024 * 1024, result
            browser.close()
        output = ROOT / 'test' / 'out' / ('soak-wav-result.json' if args.fixture_samples else 'soak-result.json')
        output.parent.mkdir(exist_ok=True)
        output.write_text(json.dumps(result, indent=2), encoding='utf-8')
        print(json.dumps(result, ensure_ascii=False))
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill(); server.wait(timeout=5)
