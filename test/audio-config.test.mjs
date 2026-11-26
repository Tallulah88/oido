import test from 'node:test';
import assert from 'node:assert/strict';
import { filterMusicalMidi } from '../public/js/midi-events.js';
import { candidates, matchPort, normalizeProfile, normalizeProfiles, MAX_PROFILES, GAIN_DB, DEFAULT_GAIN_DB, formatDb, dbToGain, gainToDb } from '../public/js/audio-profile.js';
import { migrateAudio, normalizeProgress, LEGACY_CAP_DB } from '../public/js/model.js';
import { overloadCurve, OVERLOAD_KNEE, OVERLOAD_RANGE } from '../public/js/audio.js';

test('a piano stream with vendor controllers is filtered, not rejected (CC88/CC19 used to kill the live engine)', () => {
  const stream = [0xb0, 88, 12, 0x90, 60, 72, 0xb0, 19, 0, 0xb0, 64, 127, 0xc0, 3, 0xb0, 7, 100, 0x80, 60, 0];
  const { bytes, dropped } = filterMusicalMidi(stream);
  assert.deepEqual(bytes, [0xb0, 88, 12, 0x90, 60, 72, 0xb0, 64, 127, 0x80, 60, 0]);
  assert.deepEqual(dropped, { cc19: 1, program: 1, cc7: 1 });
  assert.throws(() => filterMusicalMidi([0x90, 60]), /incompleto/); // structure still fails closed
  assert.throws(() => filterMusicalMidi([0xf0, 1, 0xf7]), /no admitido/);
});

test('phase 6 outputs become named profiles with their devices, corrections, monitoring and gains in dB', () => {
  const v4 = { output: 'pc', monitor: true, monitorPiano: false, strictLatency: true, volume: 0.8, audio: {
    pc: { engine: 'live', api: 'asio', device: 'DAC X', block: 64, rate: 44100, gain: 1 },
    piano: { engine: 'live', api: 'wasapi', device: 'Line (Pianoco)', exclusive: true, block: 0, correction: 'ir/room.wav', gain: 0.2 } } };
  const s = normalizeProgress({ version: 4, settings: v4 }).settings;
  assert.equal(s.profile, 'pc');
  const [pc, piano] = s.profiles;
  assert.deepEqual([pc.id, pc.name, pc.api, pc.device, pc.block, pc.gainDb, pc.monitor, pc.correction], ['pc', 'Auriculares', 'asio', 'DAC X', 64, DEFAULT_GAIN_DB, true, '']);
  // the old full-scale default clipped plausible ff chords; a level the user lowered is kept as it was
  assert.equal(DEFAULT_GAIN_DB, -3);
  assert.equal(migrateAudio({ output: 'pc', audio: { pc: { gain: 0.5 } } }).profiles[0].gainDb, -6);
  assert.equal(normalizeProfile({}).gainDb, DEFAULT_GAIN_DB);
  // the old 0.2 cap (with a 0.25 sample ceiling that clipped ff) becomes -9 dB with a full-scale safety net only
  assert.deepEqual([piano.id, piano.exclusive, piano.correction, piano.gainDb, piano.monitor], ['piano', true, 'ir/room.wav', LEGACY_CAP_DB, false]);
  for (const gone of ['audio', 'output', 'monitor', 'monitorPiano', 'volume']) assert.equal(gone in s, false, gone);
  assert.equal(normalizeProgress({ version: 4, settings: v4 }).version, 5);
  // a lower piano gain keeps its level; an untouched piano output is not invented
  assert.equal(migrateAudio({ output: 'piano', audio: { piano: { gain: 0.1 } } }).profiles[1].gainDb, -20);
  assert.equal(migrateAudio({ output: 'pc', audio: { pc: {}, piano: {} } }).profiles.length, 1);
  // the instrument's own sound over MIDI becomes a 'midi' profile and stays active
  const internal = migrateAudio({ output: 'piano-internal' });
  assert.equal(internal.profile, 'midi'); assert.equal(internal.profiles.find((p) => p.id === 'midi').engine, 'midi');
  // older single-engine files still keep the speaker correction away from the headphones
  const older = migrateAudio({ output: 'piano', engine: 'auto', correction: 'ir/room.wav', speakerGain: 0.15 });
  assert.deepEqual(older.profiles.map((p) => p.correction), ['', 'ir/room.wav']);
  // fresh installs get one generic profile
  assert.deepEqual(normalizeProgress({}).settings.profiles, [normalizeProfile({})]);
});

test('stored profiles are repaired individually and the list stays valid', () => {
  const { profiles, profile } = normalizeProfiles([
    { id: 'a', name: '  DAC  ', engine: 'live', api: 'asio', device: 'DAC X', block: 32, gainDb: 99 },
    { id: 'a', name: '', engine: 'nope', api: 'wasapi', device: 'Line', exclusive: true, block: 64, gainDb: -3.3, correction: '../x.wav' },
    'junk', ...Array(10).fill({ name: 'x' }),
  ], 'missing');
  assert.equal(profiles.length, MAX_PROFILES);
  assert.equal(new Set(profiles.map((p) => p.id)).size, profiles.length);
  assert.equal(profile, 'a');
  assert.deepEqual([profiles[0].name, profiles[0].gainDb, profiles[0].block], ['DAC', GAIN_DB.max, 32]);
  assert.deepEqual([profiles[1].engine, profiles[1].block, profiles[1].gainDb, profiles[1].correction], ['live', 0, -3.5, '']);
  assert.ok(profiles[1].name);
  assert.equal(normalizeProfiles([]).profiles.length, 1);
  assert.equal(normalizeProfile({ api: 'asio', device: '' }).api, '');
  assert.equal(normalizeProfile({ name: 'x'.repeat(80) }).name.length, 40);
  assert.equal(formatDb(-9), '−9,0 dB'); assert.equal(Math.round(gainToDb(dbToGain(-9)) * 10) / 10, -9);
});

test('driver candidates follow the profile device (or the default output), never wrapper drivers or unrelated ASIO', () => {
  const devices = [
    { api: 'asio', name: 'ASIO4ALL v2' }, { api: 'asio', name: 'Acme Studio ASIO' }, { api: 'asio', name: 'Pianoco USB ASIO' },
    { api: 'wasapi', name: 'Speakers (Acme Studio DAC)', isDefault: true }, { api: 'wasapi', name: 'Line (Pianoco P-1)' },
  ];
  const list = (opts) => candidates(devices, opts).map((c) => `${c.api}${c.exclusive ? '-ex' : ''}:${c.device}`);
  assert.deepEqual(list({}), ['asio:Acme Studio ASIO', 'wasapi:Speakers (Acme Studio DAC)']);
  assert.deepEqual(list({ device: 'Line (Pianoco P-1)', hints: ['Pianoco P-1'] }),
    ['asio:Pianoco USB ASIO', 'wasapi-ex:Line (Pianoco P-1)', 'wasapi:Line (Pianoco P-1)']);
  // MIDI hints alone never move the default output's search to the instrument's driver
  assert.deepEqual(list({ hints: ['Pianoco P-1'] }), ['asio:Acme Studio ASIO', 'wasapi:Speakers (Acme Studio DAC)']);
});

test('the samples overload curve is transparent below -3 dBFS and never exceeds full scale', () => {
  const curve = overloadCurve();
  const at = (x) => curve[Math.round((x + OVERLOAD_RANGE) / (2 * OVERLOAD_RANGE) * (curve.length - 1))];
  for (const x of [0, 0.1, -0.5, 0.69]) assert.ok(Math.abs(at(x) - x) < 0.01, `${x}`);
  assert.ok(curve.every((y) => Math.abs(y) <= 1));
  assert.ok(at(1) > OVERLOAD_KNEE && at(1) < 1 && at(OVERLOAD_RANGE) > 0.99);
  for (let i = 1; i < curve.length; i++) assert.ok(curve[i] >= curve[i - 1]); // monotonic: no folding distortion
});

test('browser MIDI names map to the native port only when unambiguous', () => {
  assert.equal(matchPort('Pianoco-1', ['Pianoco-1 0', 'Loop 1']), 'Pianoco-1 0');
  assert.equal(matchPort('Pianoco', ['Pianoco-1 0']), 'Pianoco-1 0');
  assert.equal(matchPort('Pianoco', ['Pianoco A 0', 'Pianoco B 1']), null);
  assert.equal(matchPort('Pianoco', []), null);
});

test('playing-latency verdicts keep only valid, bounded entries (the last 10)', () => {
  const entry = (i, extra = {}) => ({ at: `2026-01-${String(i + 1).padStart(2, '0')}`, verdict: 'slight', route: 'X', output: 'pc', midiToDacMs: 6.04, ...extra });
  const raw = [...Array(12)].map((_, i) => entry(i)).concat([entry(20, { verdict: 'great' }), 'bad', entry(21, { midiToDacMs: 'n/a' })]);
  const checks = normalizeProgress({ settings: { latencyChecks: raw } }).settings.latencyChecks;
  assert.equal(checks.length, 10);
  assert.ok(checks.every((c) => ['immediate', 'slight', 'annoying'].includes(c.verdict)));
  assert.equal(checks.at(-1).midiToDacMs, null);
  assert.equal(checks[0].midiToDacMs, 6);
  assert.deepEqual(normalizeProgress({ settings: { latencyChecks: 'x' } }).settings.latencyChecks, []);
});
