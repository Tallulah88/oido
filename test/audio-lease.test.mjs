import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import { AudioLease } from '../lib/audio-lease.mjs';

const windowKey = () => ({windowId:randomUUID()});
function rig() {
  let ms = 0;
  const closed = [], log = [];
  const lease = new AudioLease(async () => closed.push(ms), {now:() => ms, log:(event) => log.push(event)});
  return {lease, closed, log, advance:value => { ms += value; }};
}

test('one owner, no secondary control and no revival of stale generations', async () => {
  const {lease, advance, closed} = rig();
  const a = await lease.acquire(windowKey()), b = windowKey();
  assert.throws(() => lease.require(b), {code:'audio_busy'});
  await assert.rejects(lease.acquire(b), {code:'audio_busy'});
  assert.equal(lease.depart(b, true), false);
  assert.throws(() => lease.renew(b), {code:'audio_busy'});
  const next = await lease.acquire(a);
  assert.notEqual(a.generation, next.generation);
  assert.equal(lease.depart(a, true), false);
  assert.throws(() => lease.require(a), {code:'audio_expired'});
  advance(19000);
  lease.renew(next); advance(19000);
  assert.equal(await lease.sweep(), false);
  assert.deepEqual(closed, []);
  assert.equal(lease.depart(next, true), true);
  assert.equal(await lease.sweep(), true);
  assert.equal(await lease.sweep(), false);
  await assert.rejects(lease.acquire(a), {code:'audio_expired'});
  assert.deepEqual(closed, [38000]);
});

test('a document that disappears with or without a beacon releases exactly once despite diagnostic traffic', async () => {
  for (const [beacon, limit] of [[true,2000],[false,20000]]) {
    const {lease, advance, closed} = rig();
    const key = await lease.acquire(windowKey());
    if (beacon) lease.depart(key);
    for (let i=0;i<limit/1000;i++) {
      assert.notEqual(lease.snapshot().state, 'free');
      if (beacon) lease.depart(key); // duplicate must not extend grace
      assert.equal(await lease.sweep(), false);
      advance(1000);
    }
    assert.throws(() => lease.renew(key), {code:'audio_expired'});
    assert.equal(await lease.sweep(), true);
    assert.deepEqual(closed, [limit]);
    assert.deepEqual(lease.snapshot(), {state:'free',lastRelease:'closed'});
  }
});

test('a queued timeout rechecks ownership, including a reload during grace and late beacon', async () => {
  const {lease, closed, advance} = rig();
  const a = await lease.acquire(windowKey());
  lease.depart(a); advance(135);
  const b = await lease.acquire(windowKey());
  advance(2000);
  assert.equal(lease.depart(a, true),false);
  assert.equal(await lease.sweep(),false);
  lease.require(b);
  assert.deepEqual(closed, [135]);
  lease.close = async () => { throw new Error('test failure'); };
  lease.depart(b,true);
  await assert.rejects(lease.sweep(),/test failure/);
  assert.deepEqual(lease.snapshot(), {state:'free', lastRelease:'unconfirmed'});
});
