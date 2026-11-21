import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,ChildProcess} from 'node:child_process';
import {nativeRunStatus,withNativeRunChange} from '../stage/terminal-chat/native-run-guard.mjs';
import {nativeIdentity,prepareNativeCli} from '../stage/terminal-chat/native-identity.mjs';
import {root,cleanupRoot,evidence,pause,until,alive,fixture,ownCleanup,send} from './m6-cli-phases-fixture.mjs';
test('resident send seals unknown promptly without depending on a never-exiting child',async()=>{
 const f=await fixture(),running=send(f,['send','target','message']);running.catch(()=>{});
 try{await until(()=>fs.existsSync(f.entered));const at=Date.now();f.period.abort();const r=await Promise.race([running.then(()=>assert.fail('expected unknown'),error=>error),pause(800).then(()=>{throw Error('send still waits for child completion');})]);assert.equal(r.code,'NATIVE_SEND_RESULT_UNKNOWN');assert.equal(r.receipt.result,'unknown');await assert.rejects(()=>send(f,['send','target','message']),{code:'NATIVE_RUN_SEND_UNRESOLVED'});assert.equal(fs.existsSync(f.wire),false);await until(()=>r.cleanup.status==='closed');assert.equal(alive(r.receipt.childPid),false);evidence.push({kind:'resident-cancel',elapsed:Date.now()-at,cleanup:r.cleanup,receipt:r.receipt});
 }finally{await ownCleanup(f);}
});

test('failed cleanup is observable and bounded without replacing the original admission error',async()=>{
 const f=await fixture(),kill=ChildProcess.prototype.kill;ChildProcess.prototype.kill=function(...args){return this.spawnargs.includes(f.entry)?false:Reflect.apply(kill,this,args);};const running=send(f,['send','target','message']);
 try{await until(()=>fs.existsSync(f.entered));f.period.abort();const r=await running.then(()=>assert.fail('expected unknown'),error=>error);assert.equal(r.code,'NATIVE_SEND_RESULT_UNKNOWN');await assert.rejects(()=>send(f,['send','target','message']),{code:'NATIVE_RUN_SEND_UNRESOLVED'});await until(()=>r.cleanup.timedOut);assert.equal(r.cleanup.status,'kill-failed');assert.equal(alive(r.receipt.childPid),true);assert.equal(fs.existsSync(f.wire),false);assert.equal(nativeRunStatus(f.context)[0].result,'unknown');evidence.push({kind:'cleanup-failed',error:r.code,cleanup:{...r.cleanup}});}finally{ChildProcess.prototype.kill=kill;await ownCleanup(f);}
});

test('spawned cancellation before any verified gate stays unknown even after own child cleanup',async()=>{
 const f=await fixture('pre-ready'),outcome=send(f,['send','target','message']).then(value=>({value}),error=>({error}));
 try{await until(()=>fs.existsSync(f.entered));f.period.abort();const r=await outcome;assert.equal(r.error.code,'NATIVE_CLI_CANCELLED');assert.equal(r.error.receipt.phase,'unknown');assert.equal(fs.existsSync(f.wire),false);}finally{await ownCleanup(f);}assert.equal(nativeRunStatus(f.context)[0].phase,'unknown');await assert.rejects(()=>withNativeRunChange(f.context,()=>assert.fail('unexpected run change')),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
});

test('standalone cancellation at journal publication retains unknown when its spawned observer lacks admission proof',async()=>{
 const f=await fixture(),rename=fs.renameSync;fs.renameSync=(from,to)=>{const r=rename(from,to);if(String(to).includes('native-send-receipts')){const row=JSON.parse(fs.readFileSync(to,'utf8'));if(row.phase==='in-flight'&&!row.childPid)f.period.abort();}return r;};
 try{
  await assert.rejects(send(f,['send','target','message']),{code:'NATIVE_CLI_CANCELLED'});
  const [receipt]=nativeRunStatus(f.context);
  assert.ok(receipt.childPid>0);assert.equal(receipt.phase,'unknown');
  assert.equal(fs.existsSync(f.wire),false);
  await assert.rejects(withNativeRunChange(f.context,()=>assert.fail('unexpected new writer')),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 }finally{fs.renameSync=rename;await ownCleanup(f);}
});

for(const mode of ['cancel','timeout'])test(`standalone OS parent returns nonzero on ready-before-request ${mode} and closes only its child`,async()=>{
 const f=await fixture(),cfg={...f.runtime,...f.context,identity:f.identity,command:{...f.runtime.command,userArgs:['send','target','message']},signal:undefined,stdio:['ignore','ignore','ignore'],timeoutMs:mode==='timeout'?800:5000},config=f.file('config.json'),parentFile=f.file('parent.mjs'),exitFile=f.file('parent-exit.json');fs.writeFileSync(config,JSON.stringify(cfg));
 const url=new URL('../stage/terminal-chat/native-cli-admission.mjs',import.meta.url).href;fs.writeFileSync(parentFile,`import fs from 'node:fs';import {runObservedNativeCli} from ${JSON.stringify(url)};const c=JSON.parse(fs.readFileSync(process.argv[2],'utf8')),abort=new AbortController();process.on('exit',code=>fs.writeFileSync(${JSON.stringify(exitFile)},JSON.stringify({code,at:Date.now()})));${mode==='cancel'?`const poll=setInterval(()=>{if(fs.existsSync(${JSON.stringify(f.entered)})){clearInterval(poll);abort.abort();}},10);`:''}async function run(){try{const r=await runObservedNativeCli({...c,assertCurrent:()=>{},signal:abort.signal});if(r.error)console.error(r.error.code);process.exitCode=r.code;}catch(e){console.error(e.code);process.exitCode=1;}}run();`);
 const child=spawn(process.execPath,[parentFile,config],{stdio:['ignore','pipe','pipe']});let stderr='';child.stderr.on('data',d=>stderr+=d);const end=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve(code));});
 try{const code=await Promise.race([end,pause(6000).then(()=>{throw Error('standalone parent stalled');})]);assert.equal(code,1,stderr);assert.match(stderr,/NATIVE_SEND_RESULT_UNKNOWN/);const row=nativeRunStatus(f.context)[0];assert.equal(row.result,'unknown');await assert.rejects(()=>send(f,['send','target','message']),{code:'NATIVE_RUN_SEND_UNRESOLVED'});assert.equal(alive(row.childPid),false);assert.equal(fs.existsSync(f.wire),false);evidence.push({kind:'standalone-'+mode,parent:JSON.parse(fs.readFileSync(exitFile,'utf8')),childAlive:false,receipt:row});}finally{if(child.exitCode===null)child.kill('SIGKILL');await ownCleanup(f);}
});

test('actual generated runner returns timeout failure without zero exit or unsettled TLA',{timeout:42000},async()=>{
 const f=await fixture(),job={registry:f.directory,state:'running',agentId:f.identity.agentId,acpSessionId:f.identity.sessionId,runId:f.identity.runId,epoch:f.identity.epoch,workspaceId:'project',terminalWorkspaceId:'hidden',cwd:f.directory,url:'ws://127.0.0.1:9/ws',paseoCli:f.cli,env:{NATIVE_PHASE_BLOCK:''}};job.nativeIdentity=nativeIdentity({binding:job,daemonEnv:{PASEO_AGENT_ID:job.agentId,PASEO_WORKSPACE_ID:job.workspaceId,PASEO_AGENT_CWD:job.cwd},url:job.url});
 fs.mkdirSync(f.file('managed'));fs.writeFileSync(path.join(f.file('managed'),job.acpSessionId+'.json'),JSON.stringify(job));const jobFile=f.file('job.json');fs.writeFileSync(jobFile,JSON.stringify(job));const bin=prepareNativeCli(job,jobFile),d=JSON.parse(fs.readFileSync(path.join(bin,'paseo-command.json'),'utf8')),fd=fs.openSync(f.file('runner.stderr'),'w'),parent=spawn(d.program,[...d.args,'send','target','message'],{env:{...process.env,...d.env},stdio:['ignore',fd,fd]});const started=Date.now();
 try{const code=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{parent.kill('SIGKILL');reject(Error('generated runner did not finish'));},38000);parent.once('error',reject);parent.once('exit',code=>{clearTimeout(timer);resolve(code);});});assert.equal(code,1);assert.match(fs.readFileSync(f.file('runner.stderr'),'utf8'),/NATIVE_SEND_RESULT_UNKNOWN/);const row=nativeRunStatus(f.context)[0];assert.equal(row.result,'unknown');await assert.rejects(()=>send(f,['send','target','message']),{code:'NATIVE_RUN_SEND_UNRESOLVED'});await until(()=>!alive(row.childPid));assert.equal(fs.existsSync(f.wire),false);evidence.push({kind:'generated-runner',code,elapsed:Date.now()-started,receipt:row,childAlive:false});}finally{fs.closeSync(fd);if(parent.exitCode===null)parent.kill('SIGKILL');await ownCleanup(f);}
});

test.after(()=>{fs.writeFileSync(path.join(root,'rework2-phases-process-evidence.json'),JSON.stringify(evidence,null,2));cleanupRoot();});
