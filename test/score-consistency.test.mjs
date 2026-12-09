import test from 'node:test';
import assert from 'node:assert/strict';
import { repeatedBarSuspicions } from '../lib/score-consistency.mjs';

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
