import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { apply, applyMaterial, APPLY_PIECES, optionOrder, auralSignature } from '../public/js/apply.js';
import { rng } from '../public/js/theory.js';
import { materialKeys } from '../public/js/learning-evidence.js';
import { reflect, normalizeReflections } from '../public/js/interpretation.js';
import { normalizeProgress, normalizeProgressBackup } from '../public/js/model.js';

test('cada una de las seis permutaciones ocupa exactamente una de las seis regiones del sorteo',()=>{
  const results=new Set();
  for(let i=0;i<3;i++) for(let j=0;j<2;j++) {
    const values=[(i+.5)/3,(j+.5)/2];
    results.add(optionOrder(3,()=>values.shift()).join(''));
    assert.equal(values.length,0);
  }
  assert.equal(results.size,6);
  const rand=rng(5), positions=[0,0,0];
  for(let i=0;i<20000;i++) positions[optionOrder(3,rand).indexOf(0)]++;
  for(const n of positions) assert.ok(Math.abs(n-20000/3)<260,positions);
});

test('dos motivos por pieza, solo una respuesta auditiva y la misma partitura preparada',async()=>{
  for (const [item,p] of APPLY_PIECES.entries()) {
    const choices=[];
    for(const alt of [false,true]) {
      const m=applyMaterial(item,alt);
      assert.equal(m.target.voice,p.rh.split('|')[m.motif].trim());
      assert.equal(new Set(m.options.map(o=>auralSignature(o.compiled))).size,3);
      assert.equal(m.pattern,m.target.compiled);
      const q=apply.newQuestion({items:[item],pick:items=>items[0],rand:()=>alt?.25:.75});
      assert.equal(q.material.motif,m.motif);
      assert.equal(q.order.filter(i=>q.material.options[i]===q.material.target).length,1);
      choices.push(await materialKeys('apply',q,'same',false,webcrypto));
    }
    const [a,b]=choices;
    assert.equal(a.material,b.material);
    assert.equal(a.family,b.family);
    assert.notEqual(a.contract,b.contract);
  }
});

test('la reflexión puede rectificarse sin alterar el progreso ni duplicar o desalojar observaciones',()=>{
  const data=normalizeProgress({});
  const initial=structuredClone(data);
  const q={apply:true,item:1,goal:'melody',trace:{id:'test'}};
  reflect(data,q,'own');
  assert.deepEqual(initial,data);
  q.recorded=true;
  for(let i=1;i<=35;i++) {
    q.trace.id='trial-'+i;
    reflect(data,q,'hint',i);
  }
  reflect(data,q,'own',40);
  reflect(data,q,'?');
  const {reflections,...unchanged}=normalizeProgressBackup(data);
  assert.deepEqual(initial,unchanged);
  assert.equal(reflections.length,32);
  assert.deepEqual(reflections.at(-1),{id:'trial-35',item:1,goal:'melody',note:'own',at:40});
  assert.equal(reflections[0].id,'trial-4');
  assert.deepEqual(normalizeReflections([{...reflections[0],note:'constructor'}]),[]);
});
