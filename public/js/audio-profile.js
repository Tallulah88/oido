// Audio output profiles shared by the browser (settings) and the server (validation, detection).
// Nothing here knows a particular piano, DAC or computer: devices are matched by name affinity.

export const BLOCKS = [0, 32, 64, 128, 256, 512];
export const RATES = [44100, 48000];
export const ENGINES = { pc: ['live', 'standalone', 'samples'], piano: ['live', 'samples'] };
export const PROFILE_DEFAULTS = {
  pc: { engine: 'live', api: '', device: '', block: 64, rate: 44100, exclusive: false, correction: '', gain: 1 },
  piano: { engine: 'live', api: '', device: '', block: 64, rate: 44100, exclusive: false, correction: '', gain: 0.12 },
};
const bounded = (v, lo, hi, fallback) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const CORRECTION = /^(?:|(?:ir|user-ir)\/[^/\\]+\.wav)$/i;

export function normalizeProfile(raw, target) {
  const d = PROFILE_DEFAULTS[target];
  const p = { ...d, ...(object(raw) ? raw : {}) };
  if (!ENGINES[target].includes(p.engine)) p.engine = d.engine;
  if (!['', 'asio', 'wasapi'].includes(p.api)) p.api = '';
  p.device = typeof p.device === 'string' ? p.device.slice(0, 200) : '';
  if (!p.device) p.api = '';
  if (!BLOCKS.includes(p.block)) p.block = d.block;
  if (!RATES.includes(p.rate)) p.rate = d.rate;
  p.exclusive = p.exclusive === true && p.api === 'wasapi';
  if (p.exclusive) p.block = 0; // fixed-size exclusive callbacks failed clock pacing on real hardware
  if (typeof p.correction !== 'string' || !CORRECTION.test(p.correction)) p.correction = d.correction;
  p.gain = Math.round(bounded(p.gain, 0, MAX_GAIN[target], d.gain) * 1000) / 1000;
  return Object.fromEntries(Object.keys(d).map((k) => [k, p[k]]));
}

/** Linear output gain caps: the piano's own amplifier is far louder than headphone levels. */
export const MAX_GAIN = { pc: 1, piano: 0.2 };
/** Sample-peak safety ceiling applied after gain inside the host. */
export const CEILING = { pc: 1, piano: 0.25 };

/** Words that identify hardware, without generic audio vocabulary. */
const GENERIC = new Set(['audio', 'device', 'devices', 'usb', 'asio', 'driver', 'speakers', 'speaker', 'line', 'output', 'out', 'the',
  'high', 'definition', 'digital', 'analog', 'stereo', 'headphones', 'headphone', 'realtek', 'microsoft', 'windows', 'wasapi',
  'steinberg', 'generic', 'low', 'latency', 'dac', 'amp', 'interface', 'port', 'midi', 'input', 'corporation', 'inc', 'ltd', 'co']);
export function tokens(name) {
  return new Set(String(name ?? '').toLowerCase().normalize('NFKD').split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !GENERIC.has(w) && !/^\d+$/.test(w)));
}
const shares = (a, b) => [...tokens(a)].some((w) => tokens(b).has(w));
/** Wrapper drivers that sit on top of WASAPI/WDM rather than speaking to one interface. */
const WRAPPER = /asio4all|flexasio|asio2wasapi|asio ?link|voicemeeter|realtek asio|generic low latency/i;

/**
 * Ordered candidate configurations for a target.
 * pc: the system default output, its matching ASIO driver, then shared WASAPI (never exclusive by default: it would
 *     silence every other application while practising).
 * piano: the endpoint named like the MIDI instrument (hints), its ASIO driver if any, exclusive and shared WASAPI.
 */
export function candidates(devices, target, hints = []) {
  const wasapi = devices.filter((d) => d.api === 'wasapi');
  const endpoint = target === 'pc'
    ? wasapi.find((d) => d.isDefault) ?? wasapi[0]
    : wasapi.find((d) => hints.some((h) => shares(d.name, h)));
  if (!endpoint) return [];
  const names = [endpoint.name, ...hints];
  const asio = devices.filter((d) => d.api === 'asio' && !WRAPPER.test(d.name) && names.some((n) => shares(d.name, n)));
  return [
    ...asio.map((d) => ({ api: 'asio', device: d.name, block: 64, exclusive: false })),
    ...(target === 'piano' ? [{ api: 'wasapi', device: endpoint.name, block: 0, exclusive: true }] : []),
    { api: 'wasapi', device: endpoint.name, block: 0, exclusive: false },
  ];
}

/** The native (host) MIDI port that corresponds to a browser MIDI input name, if exactly identifiable. */
export function matchPort(webName, ports) {
  const key = (n) => String(n).replace(/\s+\d+$/, '').trim().toLowerCase();
  const exact = (ports ?? []).filter((p) => key(p) === key(webName));
  if (exact.length) return exact[0];
  const similar = (ports ?? []).filter((p) => shares(p, webName));
  return similar.length === 1 ? similar[0] : null;
}

/** Rate that the device can be asked for without resampling, else the IR/sample native 44.1 kHz. */
export function preferredRate(devices, profile) {
  const d = devices.find((x) => x.api === profile.api && x.name === profile.device);
  return RATES.includes(d?.defaultRate) ? d.defaultRate : 44100;
}

export const describe = (p) => !p.device ? 'detección automática'
  : `${p.api === 'asio' ? 'ASIO' : p.exclusive ? 'WASAPI exclusivo' : 'WASAPI compartido'} · ${p.device}`;
