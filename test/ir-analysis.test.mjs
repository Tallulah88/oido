import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWav, analyzeIr, irWarnings, midiHz } from '../public/js/ir-analysis.js';

/** Minimal WAV writer: PCM 16/24 or float 32, optionally WAVE_FORMAT_EXTENSIBLE. */
function wav(channels, rate, { bits = 16, float = false, extensible = false } = {}) {
  const n = channels[0].length, ch = channels.length, bytes = bits / 8;
  const fmtSize = extensible ? 40 : 16, data = n * ch * bytes;
  const buf = new ArrayBuffer(12 + 8 + fmtSize + 8 + data), v = new DataView(buf);
  const tag = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  tag(0, 'RIFF'); v.setUint32(4, buf.byteLength - 8, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, fmtSize, true);
  v.setUint16(20, extensible ? 0xfffe : float ? 3 : 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * ch * bytes, true); v.setUint16(32, ch * bytes, true); v.setUint16(34, bits, true);
  if (extensible) { v.setUint16(36, 22, true); v.setUint16(38, bits, true); v.setUint32(40, 3, true); v.setUint16(44, float ? 3 : 1, true); }
  let o = 20 + fmtSize; tag(o, 'data'); v.setUint32(o + 4, data, true); o += 8;
  for (let i = 0; i < n; i++) for (const c of channels) {
    const x = Math.max(-1, Math.min(1, c[i]));
    if (float) v.setFloat32(o, x, true);
    else if (bits === 16) v.setInt16(o, Math.round(x * 32767), true);
    else { const q = Math.round(x * 8388607); v.setUint8(o, q & 255); v.setUint8(o + 1, (q >> 8) & 255); v.setUint8(o + 2, (q >> 16) & 255); }
    o += bytes;
  }
  return buf;
}

const impulse = (n, at = 0, gain = 1) => { const a = new Float32Array(n); a[at] = gain; return a; };

test('WAV parser reads PCM 16/24, float and extensible files without resampling', () => {
  for (const opts of [{}, { bits: 24 }, { bits: 32, float: true }, { bits: 24, extensible: true }, { bits: 32, float: true, extensible: true }]) {
    const w = parseWav(wav([impulse(8, 1, 0.5), impulse(8, 2, -0.25)], 44100, opts));
    assert.equal(w.rate, 44100, JSON.stringify(opts));
    assert.equal(w.channels.length, 2);
    assert.ok(Math.abs(w.channels[0][1] - 0.5) < 1e-3 && Math.abs(w.channels[1][2] + 0.25) < 1e-3, JSON.stringify(opts));
  }
  assert.throws(() => parseWav(new ArrayBuffer(10)));
  assert.throws(() => parseWav(new TextEncoder().encode('RIFF\0\0\0\0WAVEjunk').buffer));
});

test('a flat impulse measures 0 dB everywhere; a gain shows at every C and in boost/cut', () => {
  const flat = analyzeIr(parseWav(wav([impulse(4096)], 48000, { bits: 32, float: true })));
  assert.equal(flat.rate, 48000); assert.equal(flat.channels, 1);
  for (const p of flat.curve) assert.ok(Math.abs(p.db[0]) < 0.1, `${p.f} Hz ${p.db[0]}`);
  assert.ok(irWarnings(flat, 48000).some((w) => /mono/.test(w.text)));
  const loud = analyzeIr({ rate: 44100, channels: [impulse(4096, 0, 2), impulse(4096, 0, 0.5)] });
  for (const n of loud.notes) {
    assert.ok(Math.abs(n.db[0] - 6.02) < 0.1 && Math.abs(n.db[1] + 6.02) < 0.1, `${n.midi}`);
  }
  assert.ok(Math.abs(loud.boost.db - 6.02) < 0.1 && Math.abs(loud.cut.db + 6.02) < 0.1);
  assert.ok(irWarnings(loud, 44100).some((w) => w.level === 'warn' && /realza/.test(w.text)));
});

test('a bass shelf is located at the low Cs; late peaks and rate mismatches are reported', () => {
  const rate = 44100, n = 1 << 14, ir = new Float32Array(n);
  // one-pole low-pass added to the direct sound: +~9.5 dB at the low end, ~0 dB above 1 kHz
  const a = Math.exp(-2 * Math.PI * 80 / rate);
  for (let i = 0; i < n; i++) ir[i] = (i === 0 ? 1 : 0) + 2 * (1 - a) * a ** i;
  const r = analyzeIr({ rate, channels: [ir, ir] });
  const at = (midi) => r.notes.find((x) => x.midi === midi).db[0];
  assert.ok(at(24) > 7, `Do1 ${at(24)}`);
  assert.ok(at(36) > at(48) && at(48) > at(72), 'boost decreases with pitch');
  assert.ok(Math.abs(at(96)) < 0.5, `Do7 ${at(96)}`);
  assert.ok(r.boost.f < 60);
  assert.equal(Math.round(midiHz(60) * 100), 26163);
  assert.ok(irWarnings(r, 48000).some((w) => /44,1 kHz/.test(w.text) && /48 kHz/.test(w.text)));
  assert.ok(!irWarnings(r, 44100).some((w) => /kHz/.test(w.text)));
  const late = analyzeIr({ rate, channels: [impulse(4096, Math.round(rate * 0.03)), impulse(4096, Math.round(rate * 0.03))] });
  assert.ok(irWarnings(late, rate).some((w) => /30 ms/.test(w.text)));
});
