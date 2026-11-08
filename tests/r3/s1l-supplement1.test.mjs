// S1-L supplement 1: runtime.claudeProgramArgs program prefix; inferred-monotonic version on stale binding.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import fsp from 'node:fs/promises';import path from 'node:path';import {spawn,spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {load,tempDir,binding,UUID,SUT,mRoot} from './s1l-common.mjs';
const A=await load('launch-args.mjs'),S=await load('launch-spec.mjs'),C=await load('managed-contract.mjs'),H=await load('hook-settings.mjs'),V=await load('cli-version.mjs');
const NINE=['SessionStart','UserPromptSubmit','SessionEnd','MessageDisplay','Stop','StopFailure','PermissionRequest','PreToolUse','Notification'];
const rehash=s=>({...s,specHash:A.specDigest(s)});
async function scripts(t,n=1){const d=await tempDir(t,'prog');const files=[];for(let i=0;i<n;i++){const f=path.join(d,'wrapper '+i+'.mjs');fs.writeFileSync(f,'// fake wrapper '+i+'\n');files.push(f);}return {d,files};}
const runtimeWith=(extra)=>({claudePath:process.execPath,url:'ws://127.0.0.1:1/ws',...extra});

test('S1L-S1-01 claudeProgramArgs legal: placed first verbatim, outside the Claude grammar, kept by every purpose',async t=>{
 const {files}=await scripts(t,4),directory=await tempDir(t,'reg'),o=C.defaults(),root=path.join(directory,'attachments');
 // rework 1: only an absent key means []; explicit null/undefined are negatives (S1L-R1-06).
 for(const prefix of ['absent',[],files.slice(0,1),files]){
  const runtime=runtimeWith(prefix==='absent'?{claudeArgs:['--add-dir','D:\\extra']}:{claudeProgramArgs:prefix,claudeArgs:['--add-dir','D:\\extra']});const p=prefix==='absent'?[]:prefix;
  const args=S.launchArguments({directory,runtime,effectiveOptions:o,sessionId:UUID});
  assert.deepEqual(args,[...p,'--add-dir','D:\\extra','--add-dir',root,'--model',o.model,'--effort',o.effort,'--permission-mode',o.mode,'--resume',UUID]);
  const spec=await S.buildLaunchSpec({directory,runtime,binding:binding(directory,{effectiveOptions:o}),sessionId:UUID});
  assert.deepEqual(spec.programArgs,p);assert.doesNotThrow(()=>S.verifyLaunchSpec(spec));
  // takeover source guard still accepts effectiveArgs carrying the prefix
  const effective=S.launchArguments({directory,runtime,effectiveOptions:o});assert.equal(A.selectorFreeArgs(effective),true);
  assert.deepEqual(A.withResume(effective,UUID),args);
 }
 // A script path is still rejected in claudeArgs: the program prefix is its only home.
 assert.throws(()=>S.launchArguments({directory,runtime:runtimeWith({claudeArgs:[files[0]]}),effectiveOptions:o}),e=>e.code==='positional');
});

test('S1L-S1-02 claudeProgramArgs rejections: relative, missing, directory, leading -, control, >4, ~, %VAR%, .., non-array',async t=>{
 const {d,files}=await scripts(t,5),directory=await tempDir(t,'reg'),o=C.defaults(),run=list=>()=>S.launchArguments({directory,runtime:runtimeWith({claudeProgramArgs:list}),effectiveOptions:o});
 const cases=[[['fake-claude.mjs'],'invalid-value',0],[[path.join(d,'missing.mjs')],'program-file-missing',0],[[d],'program-file-missing',0],[[files[0],'-r'],'program-option',1],[['--inspect'],'program-option',0],
  [[files[0]+String.fromCharCode(10)],'control-character',0],[[path.join(d,'a'+String.fromCharCode(0x202e)+'b.mjs')],'control-character',0],[files.slice(0,5),'program-args-count',null],
  [['D:\\PROGRA~1\\x.mjs'],'invalid-value',0],[['D:\\%APPDATA%\\x.mjs'],'invalid-value',0],[[d+'\\..\\x.mjs'],'invalid-value',0],[[''],'empty-token',0],[[7],'not-string',0]];
 for(const [list,code,index] of cases)assert.throws(run(list),e=>e instanceof A.LaunchArgsError&&e.code===code&&e.index===index&&e.source==='runtime.claudeProgramArgs'&&!e.message.includes(d),code+' '+index);
 for(const bad of [files[0],{0:files[0]}])assert.throws(run(bad),e=>e.code==='not-array');
});

test('S1L-S1-03 claudeProgramArgs is digested: tamper rejects; rehashed prefix/args drift rejects',async t=>{
 const {files}=await scripts(t,2),directory=await tempDir(t,'reg'),o=C.defaults();
 const spec=await S.buildLaunchSpec({directory,runtime:runtimeWith({claudeProgramArgs:[files[0]]}),binding:binding(directory,{effectiveOptions:o})});
 const other=await S.buildLaunchSpec({directory,runtime:runtimeWith({claudeProgramArgs:[files[1]]}),binding:binding(directory,{effectiveOptions:o})});
 assert.notEqual(spec.specHash,other.specHash,'prefix part of the digest');
 assert.throws(()=>S.verifyLaunchSpec({...spec,programArgs:[files[1]]}),/digest mismatch/);
 assert.throws(()=>S.verifyLaunchSpec(rehash({...spec,programArgs:[files[1]]})),e=>e.code==='program-prefix','prefix and args disagree');
 assert.throws(()=>S.verifyLaunchSpec(rehash({...spec,programArgs:[]})),e=>e.code==='positional','dropping prefix exposes a positional');
 assert.throws(()=>S.verifyLaunchSpec(rehash({...spec,programArgs:['-x'],args:['-x',...spec.args.slice(1)]})),e=>e.code==='program-option');
 const {programArgs,...noField}=spec;assert.throws(()=>S.verifyLaunchSpec(rehash(noField)),/program prefix missing/);
});

function launcher(job,file,{input,waitFor,timeout=20000}={}){
 fs.writeFileSync(file,JSON.stringify(job));
 return new Promise(resolve=>{const child=spawn(process.execPath,[path.join(SUT,'managed-launcher.mjs'),file],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PASEO_TERMINAL_ID:'s1l-terminal',PASEO_WORKSPACE_ID:job.terminalWorkspaceId}});
  let out='',sent=false;const timer=setTimeout(()=>{child.kill();},timeout);
  const poll=setInterval(()=>{if(!sent&&waitFor&&waitFor()){sent=true;child.stdin.write(input);}},50);
  for(const s of [child.stdout,child.stderr])s.on('data',b=>out+=b);
  child.on('exit',(code,signal)=>{clearTimeout(timer);clearInterval(poll);resolve({code,signal,out,sent});});
  if(!waitFor)child.stdin.end();});
}
test('S1L-S1-04 launcher: prefix rechecked, one program record per run with path+sha256 only, missing file rejected before spawn',async t=>{
 const {files}=await scripts(t,1),directory=await tempDir(t,'reg');await fsp.mkdir(path.join(directory,'launch'));
 const spec=await S.buildLaunchSpec({directory,runtime:runtimeWith({claudeProgramArgs:[files[0]],hookPort:18460,runtimeFile:path.join(directory,'rt.json')}),binding:binding(directory,{effectiveOptions:C.defaults()})});
 const r=await launcher(spec,path.join(directory,'launch',spec.runId+'.json'));
 const exit=JSON.parse(fs.readFileSync(path.join(directory,'launch',spec.runId+'.exit.json'),'utf8'));assert.equal(exit.code,0,'node ran the wrapper script and exited 0: '+r.out);
 const recordText=fs.readFileSync(path.join(directory,'launch',spec.runId+'.program.json'),'utf8'),record=JSON.parse(recordText);
 assert.deepEqual(record.programArgs,[{path:files[0],bytes:fs.statSync(files[0]).size,sha256:createHash('sha256').update(fs.readFileSync(files[0])).digest('hex')}]);
 assert.ok(!recordText.includes('fake wrapper'),'no file contents');assert.equal(record.specHash,spec.specHash);
 await launcher(spec,path.join(directory,'launch',spec.runId+'.json'));assert.equal(fs.readFileSync(path.join(directory,'launch',spec.runId+'.program.json'),'utf8'),recordText,'one record per run');
 // rework 1 (F3): rehash so the digest is valid and the failure can only come from the launcher's prefix lstat.
 const gone=rehash({...spec,runId:'gone'});assert.doesNotThrow(()=>S.verifyLaunchSpec(gone));fs.rmSync(files[0]);const g=await launcher(gone,path.join(directory,'launch','gone.json'));
 assert.notEqual(g.code,0);assert.match(g.out,/ENOENT|not a regular file/);assert.doesNotMatch(g.out,/digest mismatch/);for(const s of ['.exit.json','.settings.json','.program.json'])assert.ok(!fs.existsSync(path.join(directory,'launch','gone'+s)),s);
 const none=await S.buildLaunchSpec({directory,runtime:runtimeWith({}),binding:binding(directory,{effectiveOptions:C.defaults(),runId:'none'})});assert.deepEqual(none.programArgs,[]);
});

test('S1L-S1-05 migrated integration fixture copy (m5-setup.s1l.mjs) launches the real fake Claude through claudeProgramArgs',async t=>{
 const out=await tempDir(t,'fixture'),fakeRoot=path.join(out,'fake');fs.mkdirSync(fakeRoot);
 const setup=spawnSync(process.execPath,[path.join(mRoot,'tests/fixtures/s1l/m5-setup.s1l.mjs'),out,SUT,fakeRoot],{encoding:'utf8',windowsHide:true});assert.equal(setup.status,0,setup.stderr);
 const {runtime:runtimeFile,registry}=JSON.parse(setup.stdout);const runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));
 assert.ok(!('claudeArgs' in runtime));assert.deepEqual(runtime.claudeProgramArgs,[path.join(mRoot,'tests/r3/fake-claude.mjs')]);
 // No daemon here (6960/18460 belong to other sessions): no hook port, and the fake's HTTP hooks point at a closed port.
 runtime.launcherEnv.M5_FAKE_HOOK_URL='http://127.0.0.1:9';fs.mkdirSync(path.join(registry,'launch'),{recursive:true});
 const cwd=path.join(out,'cwd');fs.mkdirSync(cwd);
 const spec=await S.buildLaunchSpec({directory:registry,runtime,binding:binding(cwd,{effectiveOptions:C.defaults(),runId:'fixture-run'})});
 assert.equal(spec.args[0],runtime.claudeProgramArgs[0]);
 const fakeLog=path.join(fakeRoot,'logs','fake-fixture-run.ndjson'),ready=()=>fs.existsSync(fakeLog)&&fs.readFileSync(fakeLog,'utf8').includes('"event":"ready"');
 const r=await launcher(spec,path.join(registry,'launch','fixture-run.json'),{input:'/exit\r',waitFor:ready});
 assert.equal(r.sent,true,'fake reached ready: '+r.out.slice(-400));
 const events=fs.readFileSync(fakeLog,'utf8').trim().split('\n').map(JSON.parse),readyEvent=events.find(e=>e.event==='ready');
 assert.deepEqual(readyEvent.args.slice(1),spec.args,'fake saw script + exact builder argv');
 assert.ok(events.some(e=>e.event==='exit'));
 assert.equal(JSON.parse(fs.readFileSync(path.join(registry,'launch','fixture-run.exit.json'),'utf8')).code,0);
});

// r: {version, runId?, program?, current?:true, size?}; stale unless current.
function rcpt(b,{version,runId='old',program,current=false,size}={}){
 const fields={program:program??b.program,size:current?b.size:(size??b.size+1),mtimeMs:b.mtimeMs,envDigest:b.envDigest};
 return {schema:1,source:'banner',version,program:fields.program,binding:fields,bindingDigest:V.bindingFieldsDigest(fields),runId,observedAt:'2026-11-01T00:00:00Z',evidenceDigest:'e'.repeat(64)};
}
async function inferSpec(t,receipts,{pin}={}){
 const directory=await tempDir(t,'infer'),b=await V.programBinding({program:process.execPath,launcherEnv:{}});
 // rework 1 (F2): receipts carry consistent binding fields; default is a stale binding (size changed) on the same path.
 for(const r of receipts)await V.appendReceipt(directory,rcpt(b,r));
 const spec=await S.buildLaunchSpec({directory,runtime:runtimeWith({hookPort:18460,...(pin?{claudeVersionPin:pin}:{})}),binding:binding(directory,{effectiveOptions:C.defaults()})});
 return {spec,binding:b,directory};
}
test('S1L-S1-06 stale binding + same-path monotonic history >= floor => inferred-monotonic full-v1, no chat notice, basis recorded',async t=>{
 const {spec,binding:pb}=await inferSpec(t,[{version:'2.1.318'},{version:'2.1.320',runId:'later',size:7}]);const laterDigest=rcpt(pb,{version:'2.1.320',size:7}).bindingDigest;
 assert.equal(spec.cliVersion.state,'inferred-monotonic');assert.equal(spec.cliVersion.version,'2.1.320');assert.equal(spec.profileId,'full-v1');assert.deepEqual(spec.hookEvents,NINE);assert.equal(spec.versionNotice,null);
 assert.equal(spec.cliVersion.inferredFrom.runId,'later');assert.equal(spec.cliVersion.inferredFrom.bindingDigest,laterDigest);assert.equal(spec.cliVersion.inferredFrom.receipts,2);
 assert.doesNotThrow(()=>H.verifyHookSelection(spec));assert.doesNotThrow(()=>S.verifyLaunchSpec(spec));
 assert.equal(A.specLogSummary(spec).versionInferredFrom.version,'2.1.320','logged');
 const same=await inferSpec(t,[{version:'2.1.318'},{version:'2.1.318'}]);assert.equal(same.spec.cliVersion.state,'inferred-monotonic','equal versions are not a decrease');
});

test('S1L-S1-07 inference refused: decrease (permanently), below floor, no history, other program path; pin above receipts',async t=>{
 const dec=await inferSpec(t,[{version:'2.1.320'},{version:'2.1.319'},{version:'2.1.400'}]);
 assert.equal(dec.spec.cliVersion.state,'unknown');assert.equal(dec.spec.cliVersion.reason,'version-decrease');assert.equal(dec.spec.profileId,'unknown-baseline-v1');assert.equal(dec.spec.versionNotice,H.UNKNOWN_VERSION_NOTICE);
 const low=await inferSpec(t,[{version:'2.1.300'}]);assert.equal(low.spec.cliVersion.reason,'stale-receipt');assert.equal(low.spec.profileId,'unknown-baseline-v1');
 const none=await inferSpec(t,[]);assert.equal(none.spec.cliVersion.reason,'no-evidence');assert.equal(none.spec.versionNotice,H.UNKNOWN_VERSION_NOTICE);
 const other=await inferSpec(t,[{version:'2.1.320',program:'C:\\other\\claude.exe'}]);assert.equal(other.spec.cliVersion.reason,'no-history-for-program');assert.equal(other.spec.profileId,'unknown-baseline-v1');
 // pin is above receipts: with only stale same-path receipts the pin decides (no inference)...
 const pin={version:'2.1.318',program:process.execPath,source:'manual-ledger'};
 const pinned=await inferSpec(t,[{version:'2.1.320'}],{pin});assert.equal(pinned.spec.cliVersion.state,'known');assert.equal(pinned.spec.cliVersion.source,'manual-seed');
 // ...and pin vs a current-binding receipt that disagrees => unknown.
 const b=await V.programBinding({program:process.execPath,launcherEnv:{}});
 const clash=await inferSpec(t,[{version:'2.1.400',current:true}],{pin});assert.equal(clash.spec.cliVersion.reason,'conflict');
 // pure selector: decrease on another path does not block this path (other-path receipts are rejected as program-mismatch)
 const mixed=V.selectCliVersion({receipts:[rcpt(b,{version:'2.1.400',program:'C:\\x.exe'}),rcpt(b,{version:'2.1.1',program:'C:\\x.exe'}),rcpt(b,{version:'2.1.318'})],binding:b});
 assert.equal(mixed.state,'inferred-monotonic');assert.equal(mixed.rejectedReceipts['program-mismatch'],2);
});

test('S1L-S1-08 inferred result is in specHash; rehashed basis/state tampering still rejected',async t=>{
 const first=await inferSpec(t,[{version:'2.1.320'}]),a=first.spec,u=(await inferSpec(t,[])).spec;
 // Same registry, same request; only the inference basis (receipt runId) differs.
 const line=JSON.parse(fs.readFileSync(V.receiptFile(first.directory),'utf8'));fs.writeFileSync(V.receiptFile(first.directory),JSON.stringify({...line,runId:'other-basis'})+'\n');
 const b=await S.buildLaunchSpec({directory:first.directory,runtime:runtimeWith({hookPort:18460}),binding:binding(first.directory,{effectiveOptions:C.defaults()})});
 assert.equal(b.cliVersion.inferredFrom.runId,'other-basis');assert.notEqual(a.specHash,b.specHash,'basis is digested');
 const {specHash:_a,cliVersion:_c,...restA}=a,{specHash:_b,cliVersion:_d,...restB}=b;assert.deepEqual(restA,restB,'nothing else changed');
 assert.notEqual(a.specHash,u.specHash);
 assert.throws(()=>S.verifyLaunchSpec({...a,cliVersion:{...a.cliVersion,inferredFrom:{...a.cliVersion.inferredFrom,runId:'x'}}}),/digest mismatch/);
 assert.throws(()=>H.verifyHookSelection(rehash({...a,cliVersion:{...a.cliVersion,inferredFrom:{...a.cliVersion.inferredFrom,version:'9.9.9'}}})),/inference basis/);
 assert.throws(()=>H.verifyHookSelection(rehash({...a,cliVersion:{...a.cliVersion,inferredFrom:null}})),/inference basis/);
 assert.throws(()=>H.verifyHookSelection(rehash({...u,cliVersion:{state:'inferred-monotonic',version:'2.1.300',source:'inferred-monotonic',reason:null,inferredFrom:{version:'2.1.300',bindingDigest:'f'}}})),/inference basis/,'below floor cannot claim full');
 assert.throws(()=>H.verifyHookSelection(rehash({...a,profileId:'unknown-baseline-v1'})),/selection mismatch/);
});
