import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPreset, presetCatalog, validPreset, loadVerified, DEFAULT_PRESET } from '../lib/pianoteq-presets.mjs';

// A Pianoteq stand-in that follows the documented RPC shapes (getListOfPresets, loadPreset, getInfo).
function fakePianoteq({ silentLoader = false, brokenDefault = false } = {}) {
  const presets = [
    { name: 'Shigeru Kawai SK-EX Warm', bank: '', instr: 'Grand Shigeru Kawai SK-EX', license_status: 'ok', file: '(builtin)', author: 'Modartt' },
    { name: 'Shigeru Kawai SK-EX Recording 1', bank: '', instr: 'Grand Shigeru Kawai SK-EX', license_status: 'ok', file: '(builtin)' },
    { name: 'Shigeru Kawai SK-EX Warm', bank: 'My Presets', instr: 'Grand Shigeru Kawai SK-EX', license_status: 'ok', file: 'C:\\Users\\someone\\x.fxp' },
    { name: 'Steinway D Prelude', bank: '', instr: 'Grand Steinway D', license_status: 'demo', file: '(builtin)' },
  ];
  const state = { current: { name: 'Shigeru Kawai SK-EX Warm', bank: '' }, modified: false, loads: [] };
  const rpc = async (method, params = []) => {
    if (method === 'getListOfPresets') return presets;
    if (method === 'getInfo') return [{ current_preset: { ...state.current, instrument: 'x' }, modified: state.modified }];
    if (method === 'loadPreset') {
      const [name, bank] = params; state.loads.push([name, bank]);
      if (brokenDefault && name === DEFAULT_PRESET.name) throw new Error('broken');
      if (!presets.some((p) => p.name === name && p.bank === bank)) throw new Error('Preset not found');
      if (!silentLoader) { state.current = { name, bank }; state.modified = false; }
      return null;
    }
    throw new Error(`unexpected ${method}`);
  };
  return { rpc, state };
}

test('preset selection loads and verifies by name and bank, distinguishing a user copy with the same name', async () => {
  const { rpc, state } = fakePianoteq();
  const r = await applyPreset(rpc, { name: 'Shigeru Kawai SK-EX Recording 1', bank: '' });
  assert.equal(r.effective.name, 'Shigeru Kawai SK-EX Recording 1'); assert.equal(r.note, '');
  const mine = await applyPreset(rpc, { name: 'Shigeru Kawai SK-EX Warm', bank: 'My Presets' }, r.effective);
  assert.equal(mine.effective.bank, 'My Presets');
  assert.deepEqual(state.loads.at(-1), ['Shigeru Kawai SK-EX Warm', 'My Presets']);
});

test('demo, missing or unverifiable presets recover the previous verified preset, then the default Warm', async () => {
  const previous = { name: 'Shigeru Kawai SK-EX Recording 1', bank: '' };
  let { rpc, state } = fakePianoteq(); state.current = previous;
  const demo = await applyPreset(rpc, { name: 'Steinway D Prelude', bank: '' }, previous);
  assert.equal(demo.effective.name, previous.name); assert.match(demo.note, /no tiene licencia/);
  assert.ok(!state.loads.some(([n]) => n === 'Steinway D Prelude'), 'a demo preset is never loaded');
  const missing = await applyPreset(rpc, { name: 'Gone', bank: 'Old' }, previous);
  assert.equal(missing.effective.name, previous.name); assert.match(missing.note, /no está en esta instalación/);
  const noPrevious = await applyPreset(rpc, { name: 'Gone', bank: '' });
  assert.deepEqual([noPrevious.effective.name, noPrevious.effective.bank], [DEFAULT_PRESET.name, '']);
  // A loader that accepts the call without changing the sound (seen before with a preset file) is not trusted.
  ({ rpc, state } = fakePianoteq({ silentLoader: true }));
  const silent = await applyPreset(rpc, { name: 'Shigeru Kawai SK-EX Recording 1', bank: '' });
  assert.equal(silent.effective.name, DEFAULT_PRESET.name); assert.match(silent.note, /No se pudo verificar/);
});

test('an edited preset is reloaded, and nothing verifiable throws instead of claiming the default', async () => {
  const { rpc, state } = fakePianoteq(); state.modified = true;
  assert.ok(await loadVerified(rpc, DEFAULT_PRESET)); assert.equal(state.loads.length, 1); assert.equal(state.modified, false);
  const broken = fakePianoteq({ silentLoader: true, brokenDefault: true }); broken.state.current = { name: 'Other', bank: '' };
  await assert.rejects(applyPreset(broken.rpc, { name: 'Gone', bank: '' }), /SK-EX Warm original/);
});

test('catalogue hides file paths and authors; input validation', async () => {
  const list = await presetCatalog(fakePianoteq().rpc);
  assert.deepEqual(Object.keys(list[2]).sort(), ['bank', 'instrument', 'licensed', 'name']);
  assert.equal(list.filter((p) => p.licensed).length, 3);
  assert.deepEqual(validPreset({ name: 'A' }), { name: 'A', bank: '' });
  for (const bad of [null, {}, { name: '' }, { name: 'x'.repeat(201) }, { name: 'A', bank: 3 }, 'A']) assert.equal(validPreset(bad), null);
});
