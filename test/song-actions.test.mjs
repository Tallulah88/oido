import test from 'node:test';
import assert from 'node:assert/strict';
import { songActions, freeSongBar } from '../public/js/song-actions.js';

const controls=Object.fromEntries(['repeat','listen','home','slower','faster','bar','link','timed','section','plan']
  .map(label=>[label,Object.freeze({label,fn:()=>label})]));
const {repeat,listen,home,slower,faster,bar,link,timed,section,plan}=controls;
const base={repeat,listen,home};
const issue={ok:true,kind:'bar',focusBar:1,passage:{arrival:{bar:1}}};
function check(report,actions,first) {
  const options=songActions(report,{...base,...actions});
  assert.equal(options.filter(b=>b.primary).length,1);
  assert.equal(options[0].fn(),first);
  assert.equal(new Set(options.map(b=>b.fn)).size,options.length);
  return options;
}

test('the recommendation takes precedence over a global pass, without hiding the next tempo', () => {
  const options=check(issue,{faster,link,bar},'link');
  assert.equal(options[0].repair,'el enlace');
  assert.ok(options.some(b=>b.fn() === 'faster'));
  check({...issue,focusBar:2},{section,faster,link,bar},'bar');
  check({...issue,kind:'slower',ok:false},{slower,link,bar},'slower');
  check({...issue,kind:'tempo',ok:false},{link,bar},'repeat');
  check({ok:true,focusBar:0},{timed,bar},'bar');
  assert.equal(freeSongBar({...issue,problems:[{bar:0,kind:'pitch'}]},1),false);
  for (const kind of ['pitch','missed','timing','extra']) {
    assert.equal(freeSongBar({...issue,problems:[{bar:1,kind}]},1),['pitch','missed'].includes(kind));
  }
});

test('successful takes offer a musical next step within the selected song',()=>{
  const report={kind:'next',ok:true};
  for (const [lead,options,match] of [
    ['section',{section,faster},/sección/],['faster',{faster},/tempo/],
    ['timed',{timed},/ritmo/],['repeat',{},/voz/],
  ]) assert.match(check(report,options,lead)[0].advice,match);
  const a=check({...issue,unscored:true,advisory:true},{section,faster,bar},'repeat');
  assert.equal(a[0].advice,undefined);
  assert.ok(!a.some(b=>b.label==='faster'));
});

test('time-limited plans keep repairs optional and never offer changes to the persistent song selection',()=>{
  const options=check(issue,{plan,link,bar,faster,section,slower},'plan');
  assert.match(options[0].advice,/enlace/);
  assert.deepEqual(options.map(b=>b.label),['plan','link','bar','repeat','listen']);
});
