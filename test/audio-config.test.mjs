import test from 'node:test';
import assert from 'node:assert/strict';
import { filterMusicalMidi } from '../public/js/midi-events.js';
import { candidates, matchPort, normalizeProfile } from '../public/js/audio-profile.js';
import { migrateAudio, normalizeProgress } from '../public/js/model.js';

test('a piano stream with vendor controllers is filtered, not rejected (CC88/CC19 used to kill the live engine)', () => {
  const stream = [0xb0, 88, 12, 0x90, 60, 72, 0xb0, 19, 0, 0xb0, 64, 127, 0xc0, 3, 0xb0, 7, 100, 0x80, 60, 0];
  const { bytes, dropped } = filterMusicalMidi(stream);
  assert.deepEqual(bytes, [0xb0, 88, 12, 0x90, 60, 72, 0xb0, 64, 127, 0x80, 60, 0]);
  assert.deepEqual(dropped, { cc19: 1, program: 1, cc7: 1 });
  assert.throws(() => filterMusicalMidi([0x90, 60]), /incompleto/); // structure still fails closed
  assert.throws(() => filterMusicalMidi([0xf0, 1, 0xf7]), /no admitido/);
});

test('old single-engine settings become per-output profiles without losing the speaker correction or gain', () => {
  const old = { output: 'piano', engine: 'auto', correction: 'ir/room.wav', speakerEngine: 'auto', speakerGain: 0.15, pianoOut: 'x' };
  const audio = migrateAudio(old);
  assert.equal(audio.pc.engine, 'live'); assert.equal(audio.pc.correction, ''); // the room IR never reaches headphones
  assert.equal(audio.piano.correction, 'ir/room.wav'); assert.equal(audio.piano.gain, 0.15);
  assert.equal(migrateAudio({ engine: 'samples', speakerEngine: 'samples' }).piano.engine, 'samples');
  const settings = normalizeProgress({ version: 4, settings: old }).settings;
  assert.deepEqual(settings.audio, audio);
  for (const gone of ['engine', 'correction', 'speakerEngine', 'speakerGain', 'pianoOut']) assert.equal(gone in settings, false, gone);
  // an already-migrated profile is kept, and damaged fields are repaired individually
  const kept = normalizeProgress({ version: 4, settings: { audio: { pc: { engine: 'live', api: 'asio', device: 'DAC X', block: 32 },
    piano: { engine: 'standalone', api: 'wasapi', device: 'Line', exclusive: true, block: 64, gain: 9, correction: '../x.wav' } } } }).settings.audio;
  assert.deepEqual([kept.pc.api, kept.pc.device, kept.pc.block], ['asio', 'DAC X', 32]);
  assert.deepEqual([kept.piano.engine, kept.piano.exclusive, kept.piano.block, kept.piano.gain, kept.piano.correction], ['live', true, 0, 0.2, '']);
  assert.equal(normalizeProfile({ api: 'asio', device: '' }, 'pc').api, '');
});

test('driver candidates follow the default output / the instrument name, never wrapper drivers or unrelated ASIO', () => {
  const devices = [
    { api: 'asio', name: 'ASIO4ALL v2' }, { api: 'asio', name: 'Acme Studio ASIO' }, { api: 'asio', name: 'Pianoco USB ASIO' },
    { api: 'wasapi', name: 'Speakers (Acme Studio DAC)', isDefault: true }, { api: 'wasapi', name: 'Line (Pianoco P-1)' },
  ];
  assert.deepEqual(candidates(devices, 'pc').map((c) => `${c.api}${c.exclusive ? '-ex' : ''}:${c.device}`),
    ['asio:Acme Studio ASIO', 'wasapi:Speakers (Acme Studio DAC)']);
  assert.deepEqual(candidates(devices, 'piano', ['Pianoco P-1', 'Pianoco']).map((c) => `${c.api}${c.exclusive ? '-ex' : ''}:${c.device}`),
    ['asio:Pianoco USB ASIO', 'wasapi-ex:Line (Pianoco P-1)', 'wasapi:Line (Pianoco P-1)']);
  assert.deepEqual(candidates(devices, 'piano', ['Other keyboard']), []); // no guessing: the user picks a route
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
