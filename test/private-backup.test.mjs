import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { zip } from '../lib/ai-kit.mjs';
import { acquireDataOwner } from '../lib/data-owner.mjs';
import { inventory, outsideSources, sameInventory, MANIFEST } from '../lib/private-inventory.mjs';
import { normalizeProgress } from '../public/js/model.js';

const project=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
function folders(t) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'oido-verify-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const root=path.join(temp,'mi copia'), destination=path.join(temp,'copias'),local=path.join(temp,'local');
  const progress=normalizeProgress({});
  progress.exercises.reading.total=31;
  const paths={
    'data/progress.json':JSON.stringify(progress),
    'data/songs/Canción.json':JSON.stringify({title:'Estudio',bpm:72,format:3,level:0,rh:'C4w'}),
    'data/operations/op.json':'{}','data/old/partitura.bin':'archivo conservado',
    'public/ir/synthetic.wav':'synthetic IR','public/samples/synthetic.ogg':'synthetic sample',
    'data/empty':'',
  };
  for (const [file,body] of Object.entries(paths)) {
    const full=path.join(root,file);
    fs.mkdirSync(path.dirname(full),{recursive:true}); fs.writeFileSync(full,body);
  }
  fs.mkdirSync(path.join(local,'Oido/runtime/live-warm'),{recursive:true});
  fs.writeFileSync(path.join(local,'Oido/runtime/live-warm/private.txt'),'simulado');
  return {temp,root,destination,local,paths};
}

test('inventory includes empty and legacy files, rejects an occupied path, junction or duplicate',async t=>{
  const {root,local,temp}=folders(t);
  const a=await inventory(root,{local});
  assert.equal(a.files.length,7);
  assert.equal(a.areas['localappdata/Oido/runtime/live-warm'],'excluded');
  assert.equal(a.files.find(f=>f.path==='data/empty').bytes,0);
  assert.equal((await inventory(root,{local,includeLicensed:true})).files.length,8);
  assert.throws(()=>outsideSources(root,path.join(root,'data','copy'),local));
  assert.throws(()=>sameInventory([...a.files,a.files[0]],a.files));
  assert.throws(()=>sameInventory([{...a.files[0],path:'data/../another'}],a.files));
  const link=path.join(root,'data','linked');
  fs.symlinkSync(local,link,process.platform==='win32'?'junction':'dir');
  await assert.rejects(inventory(root,{local}),/enlace/);
  const dest=path.join(temp,'linked-dest');
  fs.symlinkSync(root,dest,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>outsideSources(root,path.join(dest,'copies'),local));
});

test('Windows private archive verifies all hashes, never overwrites, recognizes old archives and boots a second copy',
  {skip:process.platform!=='win32',timeout:120000},async t=>{
    const {root,local,destination,temp,paths}=folders(t);
    const original=await inventory(root,{local});
    for (const dir of ['lib','public/js']) fs.cpSync(path.join(project,dir),path.join(root,dir),{recursive:true});
    for (const name of ['package.json','tools/backup-private.ps1','tools/private-backup.mjs','tools/private-zip.ps1']) {
      const file=path.join(root,name);
      fs.mkdirSync(path.dirname(file),{recursive:true}); fs.copyFileSync(path.join(project,name),file);
    }
    const opts={windowsHide:true,encoding:'utf8',env:{...process.env,LOCALAPPDATA:local},cwd:root,timeout:30000};
    const run=(...args)=>JSON.parse(execFileSync(process.execPath,['tools/private-backup.mjs',...args],{...opts,stdio:['ignore','pipe','pipe']}));
    const fail=(...args)=>{
      const result=spawnSync(process.execPath,['tools/private-backup.mjs',...args],opts);
      assert.equal(result.status,1,result.stderr);
      return result.stderr;
    };
    const owner=await acquireDataOwner(path.join(root,'data'));
    try {
      assert.match(fail('create',destination),/usando esta carpeta/);
      assert.ok(!fs.existsSync(destination));
    } finally { owner.close(); await once(owner,'close'); }
    const made=run('create',destination);
    assert.ok(made.verified); assert.equal(made.files,7);
    assert.equal(fs.readdirSync(destination).length,1);
    const recovered=path.join(temp,'recuperada');
    const result=run('verify',made.archive,recovered);
    assert.ok(result.verified && result.compatible);
    assert.equal(result.files,7);
    sameInventory((await inventory(recovered,{local})).files,original.files);
    assert.match(fail('verify',made.archive,recovered),/carpeta nueva/);
    const zipBytes=fs.readFileSync(made.archive);
    const old=path.join(temp,'old.zip'),wrong=path.join(temp,'mismatch.zip'),short=path.join(temp,'short.zip');
    const legacy=[{name:'data/old.bin',data:Buffer.from('test')}];
    fs.writeFileSync(old,zip(legacy));
    assert.deepEqual(run('verify',old).inventory,[{path:'data/old.bin',bytes:4}]);
    fail('verify',old,path.join(temp,'older'));
    fs.writeFileSync(short,zipBytes.subarray(0,zipBytes.length-17)); fail('verify',short);
    const changed=Object.entries(paths).map(([name,value])=>({name,data:Buffer.from(value)}));
    changed[0].data[0]^=1;
    fs.writeFileSync(wrong,zip([...changed,{name:MANIFEST,data:Buffer.from(JSON.stringify(original))}]));
    assert.match(fail('verify',wrong),/SHA-256/);
    const ps=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','tools/backup-private.ps1'];
    const created=execFileSync('powershell.exe',[...ps,'-Destination',destination,'-IncludeLicensed'],opts);
    assert.match(created,/8 archivos/);
    assert.equal(fs.readdirSync(destination).length,2);
    assert.deepEqual(fs.readFileSync(made.archive),zipBytes);
    sameInventory((await inventory(root,{local})).files,original.files);
    const disposable=path.join(temp,'sandbox');
    fs.cpSync(path.join(recovered,'data'),disposable,{recursive:true});
    const p=spawn(process.execPath,[path.join(project,'server.mjs'),'--no-pianoteq','--data-dir',disposable,
      '--assets-dir',path.join(temp,'empty-assets'),'--port','0'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    try {
      const addr=await new Promise((resolve,reject)=>{
        const id=setTimeout(()=>reject(new Error('The isolated server did not start')),10000);
        p.stdout.on('data',chunk=>{
          const match=String(chunk).match(/Oído at http:\/\/localhost:(\d+)/);
          if (match) { clearTimeout(id); resolve('http://127.0.0.1:'+match[1]); }
        });
      });
      const data=await (await fetch(addr+'/api/progress')).json();
      assert.equal(data.exercises.reading.total,31);
      const songs=await (await fetch(addr+'/api/songs')).json();
      assert.equal(songs.songs.length,1);
    } finally {
      if (p.exitCode===null) { const finished=once(p,'exit'); p.kill(); await finished; }
    }
    sameInventory((await inventory(recovered,{local})).files,original.files);
  });
