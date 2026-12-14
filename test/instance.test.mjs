import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { runningInstance, instanceIdentity } from '../lib/instance.mjs';
import { documentInstance, identityKey, matchInstance, instanceFetch } from '../public/js/instance.js';
import { ProgressStore } from '../public/js/store.js';
import { normalizeProgress } from '../public/js/model.js';

function directory(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'oido-instance-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  for (const dir of ['public/css','public/js','lib','tools']) fs.mkdirSync(path.join(temp,dir),{recursive:true});
  for (const file of ['public/css/app.css','public/js/app.js','lib/storage.mjs','public/index.html','server.mjs','tools/live-host.py','tools/live-core.py']) {
    fs.writeFileSync(path.join(temp,file),'initial fixture');
  }
  return temp;
}
function request(key) {
  return {headers:{'sec-fetch-site':'same-origin',...(key && {'x-oido-instance':key})}};
}
test('copy and data identities are stable and separate, detect changes without Git or a write',async t => {
  const a=directory(t), b=directory(t), data=path.join(a,'data');
  const expected = await instanceIdentity(a,data), other = await instanceIdentity(b,data);
  assert.equal(fs.existsSync(data),false);
  assert.equal(other.data,expected.data);
  assert.equal(other.build,expected.build);
  assert.notEqual(other.copy,expected.copy);
  assert.equal(expected.revision,null);
  assert.ok(!JSON.stringify(expected).includes(path.basename(a)));
  fs.mkdirSync(data);
  const app = await runningInstance(a,data);
  const first = await app.inspect(), second = await (await runningInstance(a,data)).inspect();
  assert.notEqual(first.boot,second.boot);
  assert.equal(identityKey(first),identityKey(expected));
  assert.equal(matchInstance(expected,second),second);
  assert.throws(() => matchInstance(other,first),/otra instalación/);
  assert.throws(() => matchInstance(expected,{...second,version:4}),/incompatible/);
  assert.throws(() => documentInstance({querySelector:()=>null}),/servidor/);
  assert.equal(app.allows(request()),false);
  assert.equal(app.allows(request(identityKey(other))),false);
  assert.equal(app.allows(request(identityKey(expected))),true);
  fs.writeFileSync(path.join(data,'progress.json'),'{}');
  assert.equal((await app.inspect()).stale,false);
  fs.writeFileSync(path.join(a,'public/js/app.js'),'changed fixture');
  assert.throws(() => matchInstance(expected,{...first,build:'f'.repeat(64)}),/cambiado/);
  const stale = await app.inspect();
  assert.equal(stale.stale,true);
  assert.equal(app.allows(request(app.key)),false);
  fs.writeFileSync(path.join(a,'public/js/app.js'),'initial fixture');
  assert.equal((await app.inspect()).stale,true);
});

test('same origin, unrelated data, legacy draft, interruption and restart never mix or send to another copy',async t=>{
  const dir=directory(t);
  const a = await (await runningInstance(dir,path.join(dir,'A'))).inspect();
  const b = await (await runningInstance(dir,path.join(dir,'B'))).inspect();
  const original = [globalThis.fetch,globalThis.localStorage];
  t.after(()=>{ [globalThis.fetch,globalThis.localStorage] = original; });
  let active=a, puts=0, down=false;
  const old = normalizeProgress({}); old.exercises.reading.total = 17;
  const legacy=JSON.stringify({data:old,dirty:true,revision:'0'});
  const cache = new Map([['oido-progress',legacy]]);
  globalThis.localStorage={getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v)};
  globalThis.fetch=async (url,options)=>{
    if (down) throw new Error('offline');
    if (url==='/api/heartbeat') return Response.json(active);
    assert.equal(url,'/api/progress');
    if (options.method==='PUT') puts++;
    assert.equal(options.headers.get('X-Oido-Instance'),identityKey(active));
    return options.method==='PUT' ? Response.json({revision:'1'}) : Response.json(null,{headers:{etag:'"0"'}});
  };
  const first=new ProgressStore(); await first.load(a);
  assert.equal(first.data.exercises.reading.total,0);
  assert.equal(first.legacyCandidate().exercises.reading.total,17);
  first.data.exercises.reading.total=86;
  active=b; await first.save(true);
  assert.ok(first.pending); assert.match(first.status,/otra instalación/);
  assert.equal(puts,0);
  const second=new ProgressStore(); await second.load(b);
  assert.equal(second.data.exercises.reading.total,0);
  second.cache(); assert.notEqual(second.cacheKey,first.cacheKey);
  active={...a,version:4};
  await assert.rejects(instanceFetch('/api/progress',{method:'PUT'},a,true),/incompatible/);
  down=true;
  await first.flush(); assert.equal(puts,0); assert.ok(first.pending);
  active=a; down=false;
  const restart=new ProgressStore(); await restart.load(a);
  assert.equal(restart.data.exercises.reading.total,86);
  assert.throws(()=>restart.legacyCandidate(),/revisión/);
  await restart.flush();
  assert.equal(puts,1);
  assert.throws(()=>restart.legacyCandidate(),/revisión/);
  assert.equal(cache.get('oido-progress'),legacy);
});

test('Windows launcher verifies the server before opening Edge and leaves site permissions to the browser',
  {skip:process.platform!=='win32'}, () => {
    const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    const script = [
      "$ErrorActionPreference='Stop'",
      "$expected=[PSCustomObject]@{app='oido';version=5;copy='one';data='d';build='build';stale=$false;boot='f'*36}",
      "function Invoke-WebRequest {return @{Content=($global:fake | ConvertTo-Json -Compress)}}",
      fs.readFileSync(path.join(root,'tools','launcher.ps1'),'utf8').replace(/^\uFEFF/,''),
      "foreach($field in @('ok','copy','version','data','build','stale','app','boot')) {",
      "  $global:fake=$expected.PSObject.Copy()",
      "  if ($field -eq 'stale') {$global:fake.stale=$true} elseif ($field -ne 'ok') {$global:fake.$field='changed'}",
      "  try {$result=Test-OidoEndpoint -Expected $expected -Endpoint 'http://example.invalid'} catch {$result=$false}",
      "  if ($result -ne ($field -eq 'ok')) {throw $field}",
      "}",
      "$source=Get-Content -Raw -Encoding UTF8 .\\start.ps1",
      "if ($source -match 'grant-permissions|Preferences|content_settings') {throw 'profile write'}",
      "$checked=$source.LastIndexOf('if (-not (Test-OidoServer))')",
      "if ($checked -lt 0 -or $source.IndexOf('Start-Process $edge') -lt $checked) {throw 'order'}",
      "'OK'",
    ].join('\n');
    const result=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{cwd:root,windowsHide:true,encoding:'utf8'});
    assert.match(result,/OK/);
});

test('the Windows shortcut accepts only a fixed isolated check and returns its result',
  {skip:process.platform!=='win32'}, t => {
    const dir=path.join(directory(t),'ruta con espacios');
    fs.mkdirSync(dir);
    fs.copyFileSync(fileURLToPath(new URL('../Oido.vbs',import.meta.url)),path.join(dir,'Oido.vbs'));
    // No browser, profile or server, even if the script loses the switch.
    fs.writeFileSync(path.join(dir,'start.ps1'),"param([switch]$Comprobar)\nif($Comprobar){exit 43}\nexit 0\n");
    const run=(...args)=>execFileSync('cscript.exe',['//B','//nologo','Oido.vbs',...args],
      {cwd:dir,windowsHide:true,timeout:10000});
    assert.doesNotThrow(()=>run());
    assert.throws(()=>run('/comprobar'),{status:43});
    assert.throws(()=>run('/comprobar','other'),{status:2});
    assert.throws(()=>run('/unknown'),{status:2});
});
