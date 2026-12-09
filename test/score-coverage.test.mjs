import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { reviewCoverage, setReviewCoverage } from '../lib/score-coverage.mjs';

const draft = { rh: 'C4h | D4h | E4h', lh: 'C3h | D3h | E3h', time: [2, 4], key: 'C', bpm: 80 };

test('upgrades old confirmations and invalidates only the edited measure', () => {
  const state = { folder: 'original' };
  state.coverage = { version: createHash('sha256').update(JSON.stringify([state.folder, null])).digest('hex'), bars: [0, 1, 2] };
  state.coverage = setReviewCoverage(draft, state);
  state.edits = { rh: 'C4h | F4h | E4h', rhClef: 'treble', lhClef: 'bass', dynamics: [], repeats: [], slurs: [], wedges: [] };
  assert.deepEqual(reviewCoverage(draft, state), [0, 2]);
  assert.deepEqual(reviewCoverage(draft, { ...state, folder: 'different-reading' }), []);
});

test('invalidates inherited signatures and both sides of a tie without touching unrelated measures', () => {
  const tied = { ...draft, rh: 'C4h~ | C4h | E4h' };
  const state = { folder: 'original' };
  for (const bar of [0, 1, 2]) state.coverage = setReviewCoverage(tied, state, bar, true);
  state.edits = { rh: 'C4h~ | C4q D4q | E4h' };
  assert.deepEqual(reviewCoverage(tied, state), [2]);
  state.edits = { changes: [{ bar: 2, key: 'G' }] };
  assert.deepEqual(reviewCoverage(tied, state), [0]);
});
