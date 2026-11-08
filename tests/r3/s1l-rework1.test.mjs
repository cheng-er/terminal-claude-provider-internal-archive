// S1-L rework 1: F1 controlled argv vs recorded effectiveOptions, F2 receipt path/binding
// consistency, F3 isolated deleted-prefix injection, explicit null claudeProgramArgs.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import fsp from 'node:fs/promises';import path from 'node:path';import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {load,tempDir,binding,UUID,SUT} from './s1l-common.mjs';
const A=await load('launch-args.mjs'),S=await load('launch-spec.mjs'),C=await load('managed-contract.mjs'),V=await load('cli-version.mjs');
const rehash=s=>({...s,specHash:A.specDigest(s)});
const sha=s=>createHash('sha256').update(s).digest('hex');

// A prefix script that records the argv it was really launched with.
async function recordingSpec(t,{sessionId=null}={}){
 const directory=await tempDir(t,'rw1');await fsp.mkdir(path.join(directory,'launch'));
 const script=path.join(directory,'record-argv.mjs');fs.writeFileSync(script,"import fs from 'node:fs';fs.writeFileSync(process.argv[1]+'.'+process.env.TERMINAL_CHAT_MANAGED_RUN+'.argv.json',JSON.stringify(process.argv.slice(2)));\n");
 const runtime={claudePath:process.execPath,claudeProgramArgs:[script],url:'ws://127.0.0.1:1/ws'};
 const spec=await S.buildLaunchSpec({directory,runtime,binding:binding(directory,{effectiveOptions:C.defaults()}),sessionId});
 return {directory,script,spec};
}
function launch(job,directory){
 const file=path.join(directory,'launch',job.runId+'.json');fs.writeFileSync(file,JSON.stringify(job));
 return spawnSync(process.execPath,[path.join(SUT,'managed-launcher.mjs'),file],{encoding:'utf8',windowsHide:true,timeout:20000,env:{...process.env,PASEO_TERMINAL_ID:'s1l-terminal',PASEO_WORKSPACE_ID:job.terminalWorkspaceId}});
}
const at=(args,flag)=>args.indexOf(flag);
function tamper(spec,kind){
 const args=[...spec.args],o=spec.effectiveOptions;
 switch(kind){
  case 'change-mode':args[at(args,'--permission-mode')+1]='bypassPermissions';return rehash({...spec,args});
  case 'change-model':{const other=C.catalog.find(m=>m.id!==o.model);args[at(args,'--model')+1]=other.id;return rehash({...spec,args});}
  case 'options-drift':return rehash({...spec,effectiveOptions:{...o,mode:'plan'}});
  case 'reorder':{const m=at(args,'--model'),e=at(args,'--effort');const mv=args.slice(m,m+2),ev=args.slice(e,e+2);args.splice(m,2,...ev);args.splice(e,2,...mv);return rehash({...spec,args});}
  case 'add-resume':return rehash({...spec,args:[...args,'--resume',UUID]});
  case 'add-mode-twice':return rehash({...spec,args:[...args,'--permission-mode',o.mode]});
  case 'delete-effort':{const e=at(args,'--effort');args.splice(e,2);return rehash({...spec,args});}
  case 'delete-mode':{const p=at(args,'--permission-mode');args.splice(p,2);return rehash({...spec,args});}
 }
}
const KINDS=['change-mode','change-model','options-drift','reorder','add-resume','add-mode-twice','delete-effort','delete-mode'];

test('S1L-R1-01 F1 verifyLaunchSpec rederives model/effort/permission-mode from recorded effectiveOptions (change/add/delete/reorder)',async t=>{
 const {spec}=await recordingSpec(t),resumed=(await recordingSpec(t,{sessionId:UUID})).spec;
 assert.doesNotThrow(()=>S.verifyLaunchSpec(spec));assert.doesNotThrow(()=>S.verifyLaunchSpec(resumed));
 for(const kind of KINDS)assert.throws(()=>S.verifyLaunchSpec(tamper(spec,kind)),e=>e.name==='LaunchArgsError'||/effective|option|Unsupported/i.test(e.message),kind);
 // resumed spec: changing the recorded session or dropping --resume is also a controlled drift
 assert.throws(()=>S.verifyLaunchSpec(rehash({...resumed,claudeSessionId:'22222222-2222-4222-8222-222222222222'})),'session drift');
 // the expectation comes from the builder's own option rules: an unsupported recorded option is rejected too
 assert.throws(()=>S.verifyLaunchSpec(rehash({...spec,effectiveOptions:{...spec.effectiveOptions,mode:'yolo'}})),/Unsupported mode/);
});

test('S1L-R1-02 F1 real launcher refuses rehashed controlled drift before spawn; untampered spec launches with exactly the builder argv',async t=>{
 const {directory,script,spec}=await recordingSpec(t);
 const ok=launch(spec,directory);assert.equal(ok.status,0,ok.stderr);
 assert.deepEqual(JSON.parse(fs.readFileSync(script+'.'+spec.runId+'.argv.json','utf8')),spec.args.slice(1));
 for(const kind of ['change-mode','options-drift','reorder','delete-mode','add-mode-twice']){
  const job={...tamper(spec,kind),runId:'t-'+kind};const signed=rehash(job);const r=launch(signed,directory);
  assert.notEqual(r.status,0,kind);assert.ok(!fs.existsSync(script+'.t-'+kind+'.argv.json'),kind+': CLI never spawned');
  assert.ok(!fs.existsSync(path.join(directory,'launch','t-'+kind+'.exit.json')),kind+': no exit receipt');
 }
});

// Receipt carrying its own binding fields; digest consistent unless overridden.
const receipt=(b,over={})=>{const fields={program:b.program,size:b.size,mtimeMs:b.mtimeMs,envDigest:b.envDigest,...over.fields};
 return {schema:1,source:'banner',version:'2.1.320',program:fields.program,binding:fields,bindingDigest:sha(A.canonicalJson(fields)),runId:'r',observedAt:'2026-11-06T00:00:00Z',evidenceDigest:'e'.repeat(64),...over.receipt};};
test('S1L-R1-03 F2 current-binding branch: a receipt from another program path that copies the current digest is invalid, with a reason',async t=>{
 const b=await V.programBinding({program:process.execPath,launcherEnv:{}});
 const spoofDigest=V.selectCliVersion({receipts:[receipt(b,{receipt:{program:'C:\\other\\claude.exe'}})],binding:b});
 assert.notEqual(spoofDigest.state,'known','receipt.program differs from launch program');assert.equal(spoofDigest.rejectedReceipts?.['binding-inconsistent'],1,JSON.stringify(spoofDigest));
 // an honest receipt from another path (own fields, own digest) is rejected as program-mismatch
 const honestOther=V.selectCliVersion({receipts:[receipt(b,{fields:{program:'C:\\other\\claude.exe'}})],binding:b});assert.notEqual(honestOther.state,'known');assert.equal(honestOther.rejectedReceipts?.['program-mismatch'],1);
 const spoofFields=V.selectCliVersion({receipts:[receipt(b,{fields:{program:'C:\\other\\claude.exe'},receipt:{bindingDigest:b.digest}})],binding:b});
 assert.notEqual(spoofFields.state,'known','fields do not hash to the copied digest');assert.ok(Object.keys(spoofFields.rejectedReceipts??{}).length>=1);
 const noFields=V.selectCliVersion({receipts:[{schema:1,source:'banner',version:'2.1.320',program:b.program,bindingDigest:b.digest}],binding:b});
 assert.notEqual(noFields.state,'known','receipt without binding fields cannot prove the binding');assert.equal(noFields.rejectedReceipts?.['binding-incomplete'],1);
 const otherEnv=V.selectCliVersion({receipts:[receipt(b,{fields:{envDigest:'0'.repeat(64)},receipt:{bindingDigest:b.digest}})],binding:b});
 assert.notEqual(otherEnv.state,'known');
 // valid same-launch receipt, program spelled with different case/separators (Windows paths compare case-insensitively)
 const spelled=process.platform==='win32'?b.program.toUpperCase().replaceAll('\\','/'):b.program;
 const good=V.selectCliVersion({receipts:[receipt(b)],binding:b});assert.equal(good.state,'known');assert.equal(good.version,'2.1.320');
 const goodCase=V.selectCliVersion({receipts:[{...receipt(b),program:spelled}],binding:b});assert.equal(goodCase.state,'known','normalized case-insensitive program match');
});

test('S1L-R1-04 F2 both branches share the same path criterion; spoofed receipts never feed inference; spec records rejections',async t=>{
 const b=await V.programBinding({program:process.execPath,launcherEnv:{}});
 const stale={size:b.size+1};
 const inferred=V.selectCliVersion({receipts:[receipt(b,{fields:stale})],binding:b});assert.equal(inferred.state,'inferred-monotonic','consistent stale same-path receipt still infers');
 const spoofHistory=V.selectCliVersion({receipts:[receipt(b,{fields:stale,receipt:{program:'C:\\other\\claude.exe'}})],binding:b});
 assert.equal(spoofHistory.state,'unknown');assert.equal(spoofHistory.rejectedReceipts?.['binding-inconsistent'],1);
 const otherHistory=V.selectCliVersion({receipts:[receipt(b,{fields:{...stale,program:'C:\\other\\claude.exe'}})],binding:b});assert.equal(otherHistory.state,'unknown');assert.equal(otherHistory.reason,'no-history-for-program');assert.equal(otherHistory.rejectedReceipts?.['program-mismatch'],1);
 const caseHistory=V.selectCliVersion({receipts:[{...receipt(b,{fields:stale}),program:process.platform==='win32'?b.program.toUpperCase():b.program}],binding:b});
 assert.equal(caseHistory.state,'inferred-monotonic','same normalized path criterion as the current branch');
 const directory=await tempDir(t,'rw1-spec');await V.appendReceipt(directory,receipt(b,{receipt:{program:'C:\\other\\claude.exe'}}));
 const spec=await S.buildLaunchSpec({directory,runtime:{claudePath:process.execPath,url:'ws://127.0.0.1:1/ws'},binding:binding(directory,{effectiveOptions:C.defaults()})});
 assert.equal(spec.cliVersion.state,'unknown');assert.equal(spec.profileId,'unknown-baseline-v1');assert.equal(spec.cliVersion.rejectedReceipts?.['binding-inconsistent'],1,'rejection reason recorded in the digested spec');
 assert.ok(A.specLogSummary(spec).versionRejectedReceipts,'rejections reach the audit log');
});

test('S1L-R1-05 F3 deleted prefix file with a correctly rehashed spec reaches the launcher lstat check',async t=>{
 const {directory,script,spec}=await recordingSpec(t);
 const gone=rehash({...spec,runId:'gone'});assert.doesNotThrow(()=>S.verifyLaunchSpec(gone),'digest valid: failure must come from the file check');
 fs.rmSync(script);const r=launch(gone,directory);
 assert.notEqual(r.status,0);assert.match(r.stderr,/ENOENT|not a regular file/,'rejected by the prefix lstat check');assert.doesNotMatch(r.stderr,/digest mismatch/);
 for(const s of ['.exit.json','.settings.json','.program.json'])assert.ok(!fs.existsSync(path.join(directory,'launch','gone'+s)),s);
});

test('S1L-R1-06 explicit null / non-array claudeProgramArgs rejected; only an absent key means []',async t=>{
 const directory=await tempDir(t,'rw1-null'),o=C.defaults(),base={claudePath:process.execPath,url:'ws://127.0.0.1:1/ws'};
 assert.deepEqual(S.launchArguments({directory,runtime:base,effectiveOptions:o}).slice(0,2),['--add-dir',path.join(directory,'attachments')],'absent key => []');
 for(const bad of [null,undefined,'D:\\x.mjs',{},7,true])assert.throws(()=>S.launchArguments({directory,runtime:{...base,claudeProgramArgs:bad},effectiveOptions:o}),e=>e.code==='not-array'&&e.source==='runtime.claudeProgramArgs',String(bad));
 assert.throws(()=>A.validateProgramArgs(null),e=>e.code==='not-array');
 const spec=await S.buildLaunchSpec({directory,runtime:base,binding:binding(directory,{effectiveOptions:o})});
 assert.throws(()=>S.verifyLaunchSpec(rehash({...spec,programArgs:null})),/program prefix/);
});
