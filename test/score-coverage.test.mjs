import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { reviewCoverage, setReviewCoverage } from '../lib/score-coverage.mjs';
import { captureFigureEdits, documentFigureEdits, projectFigureEdits } from '../lib/score-measure-edit.mjs';

const draft = { rh: 'C4h | D4h | E4h', lh: 'C3h | D3h | E3h', time: [2, 4], key: 'C', bpm: 80 };

test('translates pitch edits only with matching written figure identities and exact time', () => {
  const note = { id: 'm1:n2', step: 'C', octave: '4', staff: '1', voice: 'voice-a',
    attack_exact: [0, 1], duration_exact: [2, 1] };
  const report = { review_document: { sha256: 'source', part: 'P1' }, measures: [
    { oido: 1, id: 'm1', practice_lanes: { rh: { staff: 1, voice: 'voice-a' } },
      figure_sources: { rh: [1] }, notes: [{ rest: true }, note] },
  ] };
  const capture = (rh) => captureFigureEdits(draft, report, { rh }).operations;
  const onlyPitch = capture('F#4h | D4h | E4h');
  assert.deepEqual(documentFigureEdits(draft, report, onlyPitch), [{
    target: { sha256: 'source', part: 'P1', id: 'm1' },
    changes: [{ id: 'm1:n2', before: { step: 'C', octave: 4, alter: 0 },
      after: { step: 'F', octave: 4, alter: 1 } }],
  }]);
  assert.deepEqual(documentFigureEdits(draft, report, capture('F4q G4q | D4h | E4h')), []);
  assert.deepEqual(documentFigureEdits(draft, report, capture('F4h%accent | D4h | E4h')), []);
  note.attack_exact = [1, 48];
  assert.deepEqual(documentFigureEdits(draft, report, onlyPitch), []);
  note.attack_exact = [0, 1];
  note.tie_next = { id: 'm2:n1' };
  assert.deepEqual(documentFigureEdits(draft, report, onlyPitch), []);
});

test('binds local rhythm changes to exact written attacks without treating rests as notes', () => {
  const piece = { ...draft, time: [4, 4], rh: 'C4h D4q rq' };
  const report = { review_document: { sha256: 'source', part: 'P1' }, measures: [
    { oido: 1, id: 'm1', practice_lanes: { rh: { staff: 1, voice: '1' } },
      figure_sources: { rh: [0, 1, null] },
      notes: ['C', 'D'].map((step, i) => ({
        id: `m1:n${i + 1}`, step, octave: '4', staff: '1', voice: '1',
        attack_exact: [2 * i, 1], duration_exact: [2 - i, 1],
      })) },
  ] };
  const translate = (rh) => documentFigureEdits(piece, report, captureFigureEdits(piece, report, { rh }).operations);
  assert.deepEqual(translate('C4q D4h rq')[0].changes.map(({ id, timing }) =>
    [id, timing.before.at, timing.before.ticks, timing.after.at, timing.after.ticks]),
  [['m1:n1', 0, 96, 0, 48], ['m1:n2', 96, 48, 48, 96]]);
  assert.deepEqual(translate('C4q D4q rh'), []);
});

test('replays one chord pitch by written identity even when the change reorders the chord', () => {
  const piece = { ...draft, rh: '[G4 C4]h' };
  const report = { review_document: { sha256: 'source', part: 'P1' }, measures: [
    { oido: 1, id: 'm1', practice_lanes: { rh: { staff: 1, voice: '1' } },
      figure_sources: { rh: [[0, 1]] },
      notes: ['G', 'C'].map((step, i) => ({
        id: `m1:n${i + 1}`, step, octave: '4', staff: '1', voice: '1', chord: !!i,
        attack_exact: [0, 1], duration_exact: [2, 1],
      })) },
  ] };
  const translate = (rh) => documentFigureEdits(piece, report, captureFigureEdits(piece, report, { rh }).operations);
  assert.deepEqual(translate('[G4 A4]h')[0].changes, [{
    id: 'm1:n2', before: { step: 'C', octave: 4, alter: 0 }, after: { step: 'A', octave: 4, alter: 0 },
  }]);
  assert.deepEqual(translate('[D4 A4]h'), []);
  report.measures[0].figure_sources.rh[0] = null;
  assert.deepEqual(translate('[G4 A4]h'), []);
});

test('binds a voice exchange only when a written rest and note swap at the same attack', () => {
  const piece = { ...draft, rh: 'C4q D4q', rh2: 'rq F4q' };
  const report = { review_document: { sha256: 'source', part: 'P1' }, measures: [
    { oido: 1, id: 'm1', practice_lanes: { rh: { staff: 1, voice: '1' }, rh2: { staff: 1, voice: '2' } },
      figure_sources: { rh: [0, null], rh2: [1, null] },
      notes: [
        { id: 'm1:n1', step: 'C', octave: '4', staff: '1', voice: '1', attack_exact: [0, 1], duration_exact: [1, 1] },
        { id: 'm1:n2', rest: true, staff: '1', voice: '2', attack_exact: [0, 1], duration_exact: [1, 1] },
      ] },
  ] };
  const translate = (edits) => documentFigureEdits(piece, report, captureFigureEdits(piece, report, edits).operations);
  const edits = { rh: 'rq D4q', rh2: 'C4q F4q' };
  assert.deepEqual(translate(edits), [{ target: { sha256: 'source', part: 'P1', id: 'm1' },
    exchange: { note: 'm1:n1', rest: 'm1:n2', staff: 1, from: '1', to: '2', at: 0, ticks: 48,
      pitch: { step: 'C', octave: 4, alter: 0 } } }]);
  assert.deepEqual(translate({ ...edits, rh2: 'D4q F4q' }), []);
  report.measures[0].figure_sources.rh2[0] = null;
  assert.deepEqual(translate(edits), []);
});

test('captures only the changed voice sequence, preserving unrelated checks and rejecting another source', () => {
  const report = { review_document: { sha256: 'source', part: 'P1' }, measures: [1, 2, 3].map((oido) =>
    ({ oido, id: `m${oido}`, practice_lanes: { rh: { staff: 1, voice: 'A:1' }, lh: { staff: 2, voice: 'bass' } } })) };
  const state = { folder: 'original' };
  for (const bar of [0, 1, 2]) state.coverage = setReviewCoverage(draft, state, report, bar, true);
  const edit = { rh: 'C4h | D4q F4e G4e | E4h' };
  const { overrides, operations } = captureFigureEdits(draft, report, edit);
  assert.deepEqual(overrides, {});
  const [op] = operations;
  assert.deepEqual([op.target.id, op.staff, op.voice, op.events.map((e) => [e.at, e.ticks])],
    ['m2', 1, 'A:1', [[0, 48], [48, 24], [72, 24]]]);
  const projected = projectFigureEdits(draft, report, operations);
  assert.deepEqual(projected, edit);
  assert.deepEqual(reviewCoverage(draft, { ...state, edits: projected }, report), [0, 2]);
  assert.throws(() => projectFigureEdits(draft, { ...report, review_document: { ...report.review_document, part: 'P2' } },
    operations), /otra lectura/);
  report.measures[1].practice_lanes.rh2 = { staff: 1, voice: 'A:1', reason: 'mixed-duration-chord' };
  assert.deepEqual(captureFigureEdits(draft, report, edit), { overrides: edit, operations: [] });

  const mixed = { rh: 'F4h | D4q F4e G4e | E4h' };
  const captured = captureFigureEdits(draft, report, mixed);
  assert.deepEqual(captured.overrides, edit);
  assert.deepEqual(captured.operations.map(({ target }) => target.id), ['m1']);
  const reopened = projectFigureEdits(draft, report, captured.operations, captured.overrides);
  assert.deepEqual(reopened, mixed);
  assert.deepEqual(captureFigureEdits(draft, report, reopened), captured);
  assert.deepEqual(projectFigureEdits(draft, report, captured.operations), { rh: 'F4h | D4h | E4h' });
  assert.deepEqual(reviewCoverage(draft, { ...state, edits: reopened }, report), [2]);
  const incomplete = { rh: 'C4h | F4h' };
  assert.deepEqual(captureFigureEdits(draft, report, incomplete), { overrides: incomplete, operations: [] });
});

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
