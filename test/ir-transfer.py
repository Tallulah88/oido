"""Synthetic-only frequency and phase checks. No devices, plugin, presets or private corrections."""
import importlib.util
import json
from pathlib import Path
import subprocess
import time
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('dsp', ROOT/'tools'/'live-core.py')
core = importlib.util.module_from_spec(spec)
spec.loader.exec_module(core)

# Compare the actual production JS through a single Node process. Never send WAV data anywhere.
NODE = """
import fs from 'node:fs';
import { resampleIr } from './public/js/ir-resample.js';
const cases = JSON.parse(fs.readFileSync(0,'utf8'));
for (const [source, target, length, impulses] of cases) {
  const channels = [new Float32Array(length),new Float32Array(length)];
  for (const [frame,left,right] of impulses) {channels[0][frame]=left;channels[1][frame]=right;}
  const result = resampleIr({rate:source,channels}, target);
  for (const channel of result.channels) process.stdout.write(Buffer.from(channel.buffer));
}
"""


def compare():
    rates = (44100, 48000, 88200, 96000, 176400, 192000)
    fixtures = [[(i, 1, -1)] for i in [0, 1024, 4095]] + [
        [(0, 1.2, 0), (4, -.25, 0), (125, .04, 0), (400, 0, -.8), (1284, 0, -.25),
         (2001, -.15, 0), (4095, .07, .1)],
        [(0, 1, 0), (8, -1, 0), (400, 0, 1), (1208, 0, 1)]]
    cases = [(r, t, 4096, impulse) for r in rates for t in rates for impulse in fixtures]
    results = subprocess.run(['node', '--input-type=module', '-e', NODE], cwd=ROOT, check=True,
                             input=json.dumps(cases).encode(), stdout=subprocess.PIPE).stdout
    freq = np.arange(20, 20001)
    offset = 0
    worst = dict(gain=0, phase=0, nearNull=0, absNull=0, engine=0)
    for r, t, n, taps in cases:
        x = np.zeros((n, 2), dtype=np.float32)
        for i, left, right in taps:
            x[i] = [left,right]
        delay = core.ir_latency(r,t)
        y = core.resample_ir(x, r, t)
        assert r != t or y is x
        assert len(y) == int(np.ceil((n-1)*t/r))+1+2*delay
        browser = np.frombuffer(results, dtype='<f4', count=2*len(y), offset=offset).reshape(2,-1).T
        offset += y.nbytes
        difference = abs(browser-y).max()
        worst['engine'] = max(worst['engine'], difference)
        assert difference < 2e-7, (r,t,difference)
        # One bin per physical Hz. Undo only the declared resampling delay.
        reference = np.fft.rfft(x.astype(np.float64),n=r,axis=0)[freq]
        actual = np.fft.rfft(y.astype(np.float64),n=t,axis=0)[freq]
        actual *= np.exp(2j*np.pi*freq[:,None]*delay/t)
        for threshold in (.001,.1):
            keep = abs(reference) >= threshold
            ratio = actual[keep]/reference[keep]
            gain = abs(20*np.log10(abs(ratio))).max()
            phase = abs(np.angle(ratio)).max()
            if threshold == .1:
                assert gain < .05 and phase < .005, (r,t,taps,gain,phase)
                worst['gain'] = max(worst['gain'], gain)
                worst['phase'] = max(worst['phase'], phase)
            else:
                worst['nearNull'] = max(worst['nearNull'],gain)
                worst['absNull'] = max(worst['absNull'],abs(actual-reference)[np.logical_not(keep)].max(initial=0))
        if len(taps) == 1:
            outside = abs(np.arange(len(y))-delay-taps[0][0]*t/r) > delay+1e-8
            assert np.all(y[outside] == 0)
    assert offset == len(results)
    print(len(cases), 'filters, 20..20000 Hz; max errors', {k:float(v) for k,v in worst.items()})
    assert worst['absNull'] < .001


if __name__ == '__main__':
    start = time.perf_counter()
    compare()
    print('elapsed s', round(time.perf_counter()-start,2))
