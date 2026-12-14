import test from 'node:test';
import assert from 'node:assert/strict';
import { LineInput } from '../public/js/line-input.js';

function setup() {
  const timers = new Map(), events = [];
  let key = 0;
  const line = new LineInput({ delay(fn) { timers.set(++key,fn); return key; }, clear(id) { timers.delete(id); } });
  const play = (midi, t) => line.press(midi,t,(event) => events.push(event));
  const settle = () => { for (const fn of timers.values()) fn(); };
  return { line, play, settle, events, timers };
}

test('simultaneous notes have no reliable order, including a chord at the end of a phrase', () => {
  for (const block of [[60,63,67],[67,63,60],[60,62,64]]) {
    const { play, settle, events } = setup();
    block.forEach((note,i) => play(note, 100+i*10));
    settle();
    assert.equal(events.length,1);
    assert.ok(events[0].ambiguous);
    play(60,200); play(62,280); play(64,360); play(67,360); settle();
    assert.deepEqual(events.slice(1).map((e) => e.ambiguous), [false,false,true]);
  }
});

test('overlapping notes keep their attack times even in delayed batches, and a released key can repeat', () => {
  const { line, play, settle, events } = setup();
  play(60,500); play(63,535); play(67,615); line.release(67); play(67,619);
  settle();
  assert.deepEqual(events.map((e) => [e.note,e.time,e.ambiguous]), [[60,500,false],[63,535,false],[67,615,false],[67,619,false]]);
});

test('a late timer cannot respond to another question', () => {
  const { line, play, settle, events, timers } = setup();
  play(60,200);
  const old = [...timers.values()][0];
  line.cancel(); play(62,201); old();
  assert.equal(events.length,0);
  settle();
  assert.deepEqual(events.map((e) => e.note),[62]);
});
