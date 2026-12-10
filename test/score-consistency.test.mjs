import test from 'node:test';
import assert from 'node:assert/strict';
import { repeatedBarSuspicions, unwrittenTimeSuspicions } from '../lib/score-consistency.mjs';

function bar(changes = {}, label = 1) {
  return { oido: label, notes: ['C', 'E', 'G', 'B', 'A', 'D', 'G', 'F'].map((step, index) => ({
    index, staff: index < 4 ? '1' : '2', voice: '1', onset: index % 4, duration: 1,
    step, octave: index < 4 ? 4 : 3, ...changes[index],
  })) };
}

test('a single local rhythm or voice discrepancy navigates to the first differing note', () => {
  const controls = [bar({}, 3), bar({}, 7), bar({}, 12)];
  const cases = [
    [{ 1: { duration: 0.5 } }, 1, 'duración'],
    [{ 1: { onset: 0 } }, 1, 'acorde'],
    [{ 5: { voice: '2' } }, 5, 'voces'],
  ];
  for (const [changes, event, aspect] of cases) {
    const [finding, ...rest] = repeatedBarSuspicions([...controls, bar(changes, 14)]);
    assert.deepEqual(rest, []);
    assert.equal(finding.index, 3);
    assert.equal(finding.event, event);
    assert.match(finding.message, new RegExp(`${aspect}.*variante escrita`, 'u'));
    assert.match(finding.message, /por ejemplo, el 3/u);
    assert.ok(!finding.proposal);
  }
});

test('no majority is manufactured from relabeled voices, changed music, edited bars, or competing readings', () => {
  const normal = bar(), other = bar({ 1: { duration: 0.5 } });
  const renamed = bar(Object.fromEntries(normal.notes.map(({ index }) => [index, { voice: '6' }])));
  const ambiguous = [
    [normal, normal, normal, renamed],
    [normal, normal, normal, bar({ 1: { step: 'F', duration: 0.5 } })],
    [normal, normal, normal, bar({ 1: { duration: 0.5 }, 5: { onset: 0 } })],
    [normal, normal, normal, other, other],
    [normal, normal, normal, other, bar({ 1: { onset: 0 } })],
    [normal, normal, { ...normal, notes_truncated: true }, other],
  ];
  for (const measures of ambiguous) assert.deepEqual(repeatedBarSuspicions(measures), []);
  for (const excluded of [new Set([0]), new Set([3])]) {
    assert.deepEqual(repeatedBarSuspicions([normal, normal, normal, other], excluded), []);
  }
});

const figure = (staff, voice, onset, duration, extra = {}) => ({ staff, voice, onset, duration, step: 'C', octave: 4, ...extra });
const accompaniment = [0, 1, 2, 3].map((onset) => figure('2', '5', onset, 1));

test('a figure lost inside a bar that still adds up is reported with its unwritten span', () => {
  // Dotted quarter, missing eighth (MusicXML <forward>), half: 3.5 written quarters in 4/4.
  const bar = { oido: 21, notes: [figure('1', '1', 0, 1.5), figure('1', '1', 2, 2), ...accompaniment] };
  const [finding, ...rest] = unwrittenTimeSuspicions([bar]);
  assert.deepEqual(rest, []);
  assert.equal(finding.index, 0);
  assert.equal(finding.staff, '1');
  assert.equal(finding.event, undefined);
  assert.match(finding.message, /superior.*entre 1 ½ y 2 negras/u);
  const triplet = { notes: [figure('1', '1', 0, 1 / 3, { attack_exact: [0, 1], duration_exact: [1, 3] }),
    figure('1', '1', 2 / 3, 10 / 3, { attack_exact: [2, 3], duration_exact: [10, 3] }), ...accompaniment] };
  assert.match(unwrittenTimeSuspicions([triplet])[0].message, /entre ⅓ y ⅔ negras/u);
  const late = { notes: [figure('1', '1', 0, 3), ...accompaniment] };
  assert.match(unwrittenTimeSuspicions([late])[0].message, /entre 3 y 4 negras/u);
});

test('written rests, other voices, cross-staff writing, edited bars and truncated lists are not reported', () => {
  const complete = { notes: [figure('1', '1', 0, 1.5), figure('1', '1', 1.5, 0.5, { rest: true }), figure('1', '1', 2, 2), ...accompaniment] };
  const covered = { notes: [figure('1', '1', 0, 1.5), figure('1', '1', 2, 2), figure('1', '2', 0, 4), ...accompaniment] };
  const sameVoiceCrossing = { notes: [figure('1', '1', 0, 1.5), figure('2', '1', 1.5, 0.5), figure('1', '1', 2, 2), ...accompaniment] };
  // The lower staff carries an extra voice only while the upper one is blank: visiting cross-staff notes.
  const visiting = { notes: [figure('1', '1', 0, 1.5), figure('1', '1', 2, 2), ...accompaniment, figure('2', '6', 1.5, 0.5)] };
  const grace = { notes: [figure('1', '1', 0, 2), figure('1', '1', 2, 0.25, { grace: true }), figure('1', '1', 2, 2), ...accompaniment] };
  const lone = { notes: [figure('1', '1', 0, 4)] };
  for (const bar of [complete, covered, sameVoiceCrossing, visiting, grace, lone]) {
    assert.deepEqual(unwrittenTimeSuspicions([bar]), [], JSON.stringify(bar.notes));
  }
  const gap = { notes: [figure('1', '1', 0, 1.5), figure('1', '1', 2, 2), ...accompaniment] };
  assert.deepEqual(unwrittenTimeSuspicions([gap], new Set([0])), []);
  assert.deepEqual(unwrittenTimeSuspicions([{ ...gap, notes_truncated: true }]), []);
  assert.deepEqual(unwrittenTimeSuspicions([{ notes: [{ ...gap.notes[0], onset: NaN }, ...gap.notes.slice(1)] }]), []);
});
