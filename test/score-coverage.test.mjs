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
  for (const bar of [0, 1, 2]) state.coverage = setReviewCoverage(tied, state, null, bar, true);
  state.edits = { rh: 'C4h~ | C4q D4q | E4h' };
  assert.deepEqual(reviewCoverage(tied, state), [2]);
  state.edits = { changes: [{ bar: 2, key: 'G' }] };
  assert.deepEqual(reviewCoverage(tied, state), [0]);
});

test('a cross-staff tie keeps both endpoint measures in the same review context', () => {
  const tied = { ...draft, lh: 'C3h | C4h | E3h',
    crossStaffTies: [{ pitch: 'C4', start: { bar: 1, beat: 1, lane: 'rh' }, end: { bar: 2, beat: 1, lane: 'lh' } }] };
  const state = { folder: 'original' };
  for (const bar of [0, 1, 2]) state.coverage = setReviewCoverage(tied, state, null, bar, true);
  state.edits = { lh: 'C3h | C4q E3q | E3h' };
  assert.deepEqual(reviewCoverage(tied, state), [2]);
});

test('only explicit reuse of the same export and part transfers unchanged confirmations across attempts', () => {
  const report = { musicxml_sha256: 'same-bytes', preview_part: 'P1' };
  const state = { folder: 'original' };
  for (const bar of [0, 1, 2]) state.coverage = setReviewCoverage(draft, state, report, bar, true);
  state.folder = 'reinterpreted';
  const corrected = { ...draft, rh: 'C4h | F4h | E4h' };
  const reused = { ...report, reused_musicxml: true, review_origin: 'original' };
  assert.deepEqual(reviewCoverage(corrected, state, reused), [0, 2]);
  assert.deepEqual(reviewCoverage(corrected, state, report), []);
  assert.deepEqual(reviewCoverage(corrected, state, { ...reused, review_origin: 'other-run' }), []);
  assert.deepEqual(reviewCoverage(corrected, state, { ...reused, preview_part: 'P2' }), []);
});
