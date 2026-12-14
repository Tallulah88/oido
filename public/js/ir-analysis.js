import { irLatency } from './ir-resample.js';
// Impulse-response (room/speaker correction) analysis, pure (no DOM): shared by the settings page and the tests.
// It reads the WAV exactly as stored (no resampling, unlike decodeAudioData) and reports what the correction does to
// the sound: its native sample rate and the magnitude response of each channel, with the C of every octave marked.

/** Parse a PCM (16/24/32-bit) or 32-bit float WAV, mono or stereo, including WAVE_FORMAT_EXTENSIBLE. */
export function parseWav(buffer) {
  const v = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  const text = (at) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  if (v.byteLength < 44 || text(0) !== 'RIFF' || text(8) !== 'WAVE') throw new Error('no es un WAV válido');
  let fmt = null, data = null;
  for (let at = 12; at + 8 <= v.byteLength;) {
    const size = v.getUint32(at + 4, true), start = at + 8;
    if (start + size > v.byteLength) throw new Error('WAV truncado');
    if (text(at) === 'fmt ') fmt = { at: start, size };
    if (text(at) === 'data') data = { at: start, size };
    at = start + size + (size & 1);
  }
  if (!fmt || fmt.size < 16 || !data?.size) throw new Error('WAV sin formato o muestras');
  let kind = v.getUint16(fmt.at, true);
  if (kind === 0xfffe && fmt.size >= 40) kind = v.getUint16(fmt.at + 24, true);
  const channels = v.getUint16(fmt.at + 2, true), rate = v.getUint32(fmt.at + 4, true), bits = v.getUint16(fmt.at + 14, true);
  const bytes = bits / 8, align = channels * bytes;
  if (![1, 3].includes(kind) || ![1, 2].includes(channels) || ![16, 24, 32].includes(bits) || (kind === 3 && bits !== 32) || rate < 8000) {
    throw new Error('formato no admitido: usa WAV PCM o float de 32 bits, mono o estéreo');
  }
  const frames = data.size / align;
  if (rate > 192000 || !Number.isInteger(frames) || frames > rate*10 ||
      v.getUint16(fmt.at + 12,true) !== align) throw new Error('Canales, duración o frecuencia WAV no válidos');
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const at = data.at + i * align + c * bytes;
      out[c][i] = kind === 3 ? v.getFloat32(at, true)
        : bits === 16 ? v.getInt16(at, true) / 32768
          : bits === 24 ? ((v.getUint8(at) | (v.getUint8(at + 1) << 8) | (v.getInt8(at + 2) << 16)) / 8388608)
            : v.getInt32(at, true) / 2147483648;
      if (!Number.isFinite(out[c][i])) throw new Error('La respuesta al impulso contiene valores no finitos');
    }
  }
  return { rate, channels: out, bits, float: kind === 3 };
}

/** In-place iterative radix-2 FFT. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

const MAX_FFT = 1 << 18;
/** Cumulative power spectrum of one channel, for O(1) fractional-octave band averages. */
function powerPrefix(x) {
  let n = 1024;
  while (n < x.length && n < MAX_FFT) n <<= 1;
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(x.subarray(0, n));
  fft(re, im);
  const half = n / 2, prefix = new Float64Array(half + 2);
  for (let k = 0; k <= half; k++) prefix[k + 1] = prefix[k] + re[k] * re[k] + im[k] * im[k];
  return { prefix, n };
}
function bandDb({ prefix, n }, rate, f, fraction) {
  const lo = f * 2 ** (-fraction / 2), hi = f * 2 ** (fraction / 2);
  let a = Math.max(0, Math.round(lo * n / rate)), b = Math.min(n / 2, Math.round(hi * n / rate));
  if (b < a) b = a;
  const power = (prefix[b + 1] - prefix[a]) / (b - a + 1);
  return 10 * Math.log10(power + 1e-24);
}

export const C_NOTES = [24, 36, 48, 60, 72, 84, 96, 108]; // Do1 … Do8 (scientific octaves: 60 = Do4)
export const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);

/**
 * Magnitude response (dB, 0 = unchanged) at 1/24-octave points from 20 Hz, smoothed to 1/12 octave, per channel.
 * `boost`/`cut` are the strongest changes between 20 Hz and 16 kHz; `notes` the change at each C's fundamental.
 */
export function analyzeIr({ rate, channels }) {
  const specs = channels.map(powerPrefix);
  const top = Math.min(20000, rate / 2 * 0.95);
  const curve = [];
  for (let f = 20; f <= top; f *= 2 ** (1 / 24)) curve.push({ f, db: specs.map((s) => bandDb(s, rate, f, 1 / 12)) });
  const notes = C_NOTES.filter((m) => midiHz(m) < top).map((midi) => ({ midi, f: midiHz(midi), db: specs.map((s) => bandDb(s, rate, midiHz(midi), 1 / 12)) }));
  let boost = { db: -Infinity, f: 0 }, cut = { db: Infinity, f: 0 };
  for (const p of curve) {
    if (p.f > 16000) break;
    const hi = Math.max(...p.db), lo = Math.min(...p.db);
    if (hi > boost.db) boost = { db: hi, f: p.f };
    if (lo < cut.db) cut = { db: lo, f: p.f };
  }
  const frames = channels[0].length;
  let peak = 0, peakAt = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) if (Math.abs(c[i]) > peak) { peak = Math.abs(c[i]); peakAt = i; }
  return { rate, channels: channels.length, frames, duration: frames / rate, peakMs: peakAt / rate * 1000, curve, notes, boost, cut };
}

/** Plain-language observations, worst first. `outputRate` is the rate the audio will actually run at, if known. */
export function irWarnings(a, outputRate) {
  const w = [];
  if (a.boost.db >= 6) w.push({ level: 'warn', text: `realza hasta ${a.boost.db.toFixed(1).replace('.', ',')} dB hacia ${Math.round(a.boost.f)} Hz: es un realce deliberado, no solo una corrección de sala; si los graves te suenan exagerados, prueba una versión plana` });
  if (outputRate && outputRate !== a.rate) {
    const delay = irLatency(a.rate,outputRate);
    const rates = `se diseñó a ${(a.rate / 1000).toLocaleString('es')} kHz y la salida va a ${(outputRate / 1000).toLocaleString('es')} kHz.`;
    w.push({level:delay === null ? 'warn':'info',text:delay === null
      ? rates + ' Conversión sin validar. Usa una corrección a la frecuencia de la salida.'
      : rates + ` La conversión añade ${delay} muestras (${(1000*delay/outputRate).toFixed(2).replace('.',',')} ms) en ambas posiciones de la comparación.`});
  }
  if (a.channels === 1) w.push({ level: 'info', text: 'es mono: se aplica igual a los dos canales' });
  if (a.peakMs > 20) w.push({ level: 'warn', text: `su pico está a ${Math.round(a.peakMs)} ms: añadiría ese retraso a todo lo que suene` });
  return w;
}
