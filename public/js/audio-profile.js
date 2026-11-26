// Audio output profiles shared by the browser (settings) and the server (validation, detection).
// Nothing here knows a particular piano, DAC or computer: devices are matched by name affinity.

export const BLOCKS = [0, 32, 64, 128, 256, 512];
export const RATES = [44100, 48000];
/**
 * live: Pianoteq VST hosted natively (lowest latency) · standalone: the Pianoteq application with its own audio setup ·
 * samples: recorded notes in the browser (no Pianoteq needed) · midi: the notes are sent to a MIDI instrument's own sound.
 */
export const ENGINES = ['live', 'standalone', 'samples', 'midi'];
/** Output gain in dB, applied after the acoustic correction (live host and browser samples alike). */
export const GAIN_DB = { min: -40, max: 12, step: 0.5 };
export const MAX_PROFILES = 8;
/**
 * Default output gain without correction: the SK-EX Warm already reaches full scale in plausible ff playing (8-10 note
 * chords, fast octaves); -3 dB leaves every plausible scenario unclipped with true peaks <= -1.7 dBTP (docs/PHASE7.md).
 */
export const DEFAULT_GAIN_DB = -3;
export const PROFILE_DEFAULTS = {
  id: 'main', name: 'Salida principal', engine: 'live', api: '', device: '', block: 64, rate: 44100, exclusive: false,
  correction: '', gainDb: DEFAULT_GAIN_DB, monitor: true,
};
const bounded = (v, lo, hi, fallback) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const CORRECTION = /^(?:|(?:ir|user-ir)\/[^/\\]+\.wav)$/i;
export const PROFILE_ID = /^[a-z0-9-]{1,24}$/;
export const dbToGain = (db) => 10 ** (db / 20);
export const gainToDb = (gain) => gain > 0 ? 20 * Math.log10(gain) : GAIN_DB.min;
export const formatDb = (db) => `${db > 0 ? '+' : db < 0 ? '−' : ''}${Math.abs(db).toFixed(1).replace('.', ',')} dB`;

/** One output profile: what sounds (engine), where (driver and device), how (buffer, rate, correction, gain). */
export function normalizeProfile(raw, fallbackId = PROFILE_DEFAULTS.id) {
  const d = PROFILE_DEFAULTS;
  const p = { ...d, ...(object(raw) ? raw : {}) };
  p.id = typeof p.id === 'string' && PROFILE_ID.test(p.id) ? p.id : fallbackId;
  p.name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 40) : d.name;
  if (!ENGINES.includes(p.engine)) p.engine = d.engine;
  if (!['', 'asio', 'wasapi'].includes(p.api)) p.api = '';
  p.device = typeof p.device === 'string' ? p.device.slice(0, 200) : '';
  if (!p.device) p.api = '';
  if (!BLOCKS.includes(p.block)) p.block = d.block;
  if (!RATES.includes(p.rate)) p.rate = d.rate;
  p.exclusive = p.exclusive === true && p.api === 'wasapi';
  if (p.exclusive) p.block = 0; // fixed-size exclusive callbacks failed clock pacing on real hardware
  if (typeof p.correction !== 'string' || !CORRECTION.test(p.correction)) p.correction = d.correction;
  p.gainDb = Math.round(bounded(p.gainDb, GAIN_DB.min, GAIN_DB.max, d.gainDb) * 2) / 2;
  if (typeof p.monitor !== 'boolean') p.monitor = d.monitor;
  return Object.fromEntries(Object.keys(d).map((k) => [k, p[k]]));
}

/** A non-empty list of uniquely identified profiles and a valid active id. */
export function normalizeProfiles(list, active) {
  const seen = new Set();
  const profiles = (Array.isArray(list) ? list : []).slice(0, MAX_PROFILES).map((raw, i) => normalizeProfile(raw, `p${i + 1}`))
    .map((p) => { let id = p.id; for (let i = 2; seen.has(id); i++) id = `${p.id.slice(0, 20)}-${i}`; seen.add(id); return { ...p, id }; });
  if (!profiles.length) profiles.push(normalizeProfile({}));
  return { profiles, profile: profiles.some((p) => p.id === active) ? active : profiles[0].id };
}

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
 * Ordered candidate configurations for one physical output: the profile's device (any driver name that identifies it),
 * or the system default output when the profile has none. ASIO drivers named like that device — or like the MIDI
 * instrument when the output belongs to the instrument itself (hints) — come first. Exclusive WASAPI is only tried for
 * a dedicated device, never for the system default output, where it would silence every other application.
 */
export function candidates(devices, { device = '', hints = [] } = {}) {
  const wasapi = devices.filter((d) => d.api === 'wasapi');
  const endpoint = device
    ? wasapi.find((d) => d.name === device) ?? wasapi.find((d) => shares(d.name, device))
    : wasapi.find((d) => d.isDefault) ?? wasapi[0];
  const asioOnly = devices.find((d) => d.api === 'asio' && d.name === device && !WRAPPER.test(d.name));
  if (!endpoint) return asioOnly ? [{ api: 'asio', device: asioOnly.name, block: 64, exclusive: false }] : [];
  const related = hints.filter((h) => shares(endpoint.name, h));
  const names = [endpoint.name, device, ...(related.length ? hints : [])].filter(Boolean);
  const asio = devices.filter((d) => d.api === 'asio' && !WRAPPER.test(d.name) && names.some((n) => shares(d.name, n)));
  return [
    ...asio.map((d) => ({ api: 'asio', device: d.name, block: 64, exclusive: false })),
    ...(endpoint.isDefault ? [] : [{ api: 'wasapi', device: endpoint.name, block: 0, exclusive: true }]),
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

export const describe = (p) => p.engine === 'midi' ? 'instrumento MIDI' : !p.device ? 'detección automática'
  : `${p.api === 'asio' ? 'ASIO' : p.exclusive ? 'WASAPI exclusivo' : 'WASAPI compartido'} · ${p.device}`;
