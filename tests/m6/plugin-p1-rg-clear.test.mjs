import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {projectRun} from './project-run-fixture.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {registrationCommand} from '../../stage/terminal-chat/hook-settings.mjs';
import {withRegistrationLock,registrationPath} from '../../stage/terminal-chat/registration.mjs';
import {withNativeRunLease,withNativeAdmissionRecord} from '../../stage/terminal-chat/native-run-guard.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';

async function fixture(t,options){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'rg-clear-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const run=await projectRun(directory,{hiddenTerminal:true,...options});
 t.after(()=>run.owner.drain());
 const binding=JSON.parse(await fs.readFile(run.file));
 const {runId,terminalId,acpSessionId:sessionId}=binding;
 const launch=path.join(directory,'launch');
 const receipts=async()=>(await fs.readdir(launch)).filter(n=>n.startsWith(runId+'.'+terminalId+'.clear-')&&/\.clear-[0-9a-f]{16}\.json$/.test(n)).map(n=>path.join(launch,n));
 const canonical=registrationPath(directory,terminalId),copy=registrationPath(directory,terminalId,runId);
 const records=()=>Promise.all([canonical,copy,run.file].map(f=>fs.readFile(f)));
 const end={...run.event,hook_event_name:'SessionEnd',source:undefined,reason:'clear'};
 const start={...run.event,source:'clear',session_id:randomUUID(),transcript_path:path.join(directory,'new.jsonl')};
 const send=(event,env=run.env)=>register(JSON.stringify(event),env);
 const busy=(event=end)=>withRegistrationLock(directory,terminalId,()=>send(event));
 return {...run,directory,binding,sessionId,receipts,canonical,copy,records,end,start,send,busy};
}

test('command entry publishes a complete receipt within 600 ms before it waits and survives termination',async t=>{
 const f=await fixture(t),runtime=path.join(f.directory,'runtime.json'),probe=path.join(f.directory,'observe.cjs');
 await fs.writeFile(runtime,JSON.stringify(f.runtime));
 await fs.writeFile(probe,`const fs=require('node:fs'),path=require('node:path'),open=fs.openSync;
fs.openSync=function(file,...args){
 if(file!==process.env.RG_LOCK)return open.call(this,file,...args);
 const folder=path.join(process.env.TERMINAL_MIRROR_REGISTRY,'launch');
 const files=fs.readdirSync(folder).filter(n=>/\\.clear-[a-f0-9]{16}\\.json$/.test(n));
 const content=files.length===1?fs.readFileSync(path.join(folder,files[0]),'utf8'):null;
 if(content)JSON.parse(content);
 const observed=performance.timeOrigin+performance.now();
 try{return open.call(this,file,...args);}catch(error){
  if(error.code!=='EEXIST')throw error;
  fs.writeSync(1,JSON.stringify({observed,content})+'\\n');
  process.kill(process.pid,'SIGKILL');
 }
};`);
 let end=f.end;
 for(let sample=1;sample<=5;sample++){
  const before=await f.records();
  await withNativeRunLease(f,async()=>{
   const env={...process.env,...f.env,RG_LOCK:path.join(f.directory,'terminal-writes','recovery-'+f.sessionId+'.lock'),
    NODE_OPTIONS:(process.env.NODE_OPTIONS??'')+' --require "'+probe.split(path.sep).join('/')+'"'};
   const began=performance.timeOrigin+performance.now();
   const child=spawn(registrationCommand(runtime),{shell:true,env,windowsHide:true});
   const closed=once(child,'close');let output='',stderr='';
   child.stdout.on('data',data=>{output+=data;});child.stderr.on('data',data=>{stderr+=data;});
   child.stdin.end(JSON.stringify(end));
   const [status,signal]=await closed;
   assert.ok(signal||status!==0,stderr);
   const {content,observed}=JSON.parse(output);
   const elapsed=observed-began;t.diagnostic(JSON.stringify({sample,entryToReadableMs:content?elapsed:null,entryToLockProbeMs:elapsed}));
   assert.ok(content,'complete JSON before first recovery lease attempt');assert.ok(elapsed>=0&&elapsed<=600,'entry to readable receipt: '+elapsed);
   const [file]=await f.receipts();assert.equal(await fs.readFile(file,'utf8'),content);
   assert.deepEqual(await f.records(),before);
  });
  const start={...f.start,session_id:randomUUID(),transcript_path:path.join(f.directory,sample+'.jsonl')};
  assert.equal((await f.send(start)).written,true);
  end={...end,session_id:start.session_id,transcript_path:start.transcript_path};
 }
});

for(const cleanupFails of [false,true])test('normal End publishes both records before receipt cleanup; cleanup failure='+cleanupFails,async t=>{
 const f=await fixture(t),before=await f.records();
 let file,content;
 const unlink=fs.unlink;
 const cleanup=t.mock.method(fs,'unlink',async function(target){
  if(/\.clear-[0-9a-f]{16}\.json$/.test(target)){
   file=target;content=await fs.readFile(file);
   const [a,b]=await f.records();assert.deepEqual(a,b);assert.equal(JSON.parse(a).endReason,'clear');
   await fs.access(path.join(f.directory,f.binding.terminalId+'.update-lock'));
   await fs.access(path.join(f.directory,'terminal-writes','recovery-'+f.sessionId+'.lock'));
   if(cleanupFails)throw Object.assign(Error('busy'),{code:'EBUSY'});
  }
  return unlink.call(this,target);
 });
 assert.equal((await f.send(f.end)).written,true);cleanup.mock.restore();
 assert.ok(content,'End issued a receipt');assert.deepEqual(await f.receipts(),cleanupFails?[file]:[]);
 const oldEnd=JSON.parse(await fs.readFile(f.canonical)),readFile=fs.readFile;
 let reads=0;
 const read=t.mock.method(fs,'readFile',function(target,...args){if(target===file)reads++;return readFile.call(this,target,...args);});
 assert.equal((await f.send(f.start)).written,true);assert.equal(reads,0);read.mock.restore();
 const row=JSON.parse(await fs.readFile(f.copy));
 assert.equal(row.beforeStart.sessionId,oldEnd.sessionId);assert.equal(row.beforeStart.endReason,'clear');
 assert.equal(row.generation,oldEnd.generation+1);assert.equal(row.sessionStart.source,'clear');
 if(cleanupFails){
  assert.deepEqual(await fs.readFile(file),content);
  await fs.writeFile(f.canonical,before[0]);await fs.writeFile(f.copy,before[1]);
  const now=Date.now()+5001,clock=t.mock.method(Date,'now',()=>now);
  try{assert.equal((await f.send(f.start)).written,false);assert.deepEqual(await f.records(),before);}finally{clock.mock.restore();}
 }
});

test('PTY lock loss, duplicate End, one concurrent winner and original PTY delivery',async t=>{
 const f=await fixture(t),before=await f.records();
 assert.equal((await f.busy()).written,false);
 const [file]=await f.receipts();assert.ok(file);
 const original=await fs.readFile(file);
 assert.equal((await f.busy()).written,false);
 assert.deepEqual(await fs.readFile(file),original);
 assert.deepEqual(await f.records(),before);
 const other={...f.start,session_id:randomUUID(),transcript_path:path.join(f.directory,'other.jsonl')};
 await Promise.all([f.start,other].map(event=>fs.writeFile(event.transcript_path,'')));
 const results=await Promise.all([f.send(f.start),f.send(other)]);
 assert.equal(results.filter(r=>r.written).length,1);
 const winner=results[0].written?f.start:other;
 const [canonical,copy]=await f.records();assert.deepEqual(canonical,copy);
 const row=JSON.parse(copy),old=JSON.parse(before[0]);
 assert.equal(row.generation,old.generation+1);assert.notEqual(row.startId,old.startId);
 assert.equal(row.beforeStart.ended,true);assert.equal(row.beforeStart.endReason,'clear');
 assert.equal(row.beforeStart.sessionId,old.sessionId);assert.equal(row.ended,false);assert.equal(row.endReason,null);
 assert.equal(row.sessionId,winner.session_id);assert.equal(row.transcriptPath,winner.transcript_path);
 assert.deepEqual(row.sessions.map(s=>s.sessionId),[old.sessionId,row.sessionId]);
 assert.deepEqual(await f.receipts(),[]);
 await f.tick();
 assert.equal(JSON.parse(await fs.readFile(f.file)).claudeSessionId,row.sessionId);
 const writes=[],queue=new DeliveryQueue({directory:f.directory,terminalId:f.binding.terminalId,runId:f.binding.runId,
  inspect:async()=>{const reg=JSON.parse(await fs.readFile(f.canonical));return {ready:!reg.ended,sessionId:reg.sessionId,transcriptPath:reg.transcriptPath};},
  write:async(pty,data)=>{assert.equal(pty,f.binding.terminalId);writes.push(data);},pause:async()=>{},emit(){}});
 queue.kick=()=>{};t.after(()=>queue.close());
 const [entry]=queue.enqueue({messageId:randomUUID(),prompt:[{type:'text',text:'after clear'}]});
 await queue.step();assert.equal(entry.sessionId,row.sessionId);assert.equal(entry.state,'verifying');assert.deepEqual(writes,['\x1b[200~after clear\x1b[201~','\r']);
});

test('a real End in only the run copy recovers, conflicting identities and content refuse',async t=>{
 const f=await fixture(t);
 const old=await fs.readFile(f.canonical);
 assert.equal((await f.send(f.end)).written,true);
 const actual=await fs.readFile(f.copy);
 await fs.writeFile(f.canonical,old);
 for(const delta of [{startId:randomUUID()},{event:'SessionStart'},{endReason:'resume'},{sessions:[]},{managedAgentId:randomUUID()}]){
  await fs.writeFile(f.copy,JSON.stringify({...JSON.parse(actual),...delta}));
  const before=await f.records();assert.equal((await f.send(f.start)).written,false);
  assert.deepEqual(await f.records(),before);
 }
 await fs.writeFile(f.copy,actual);
 assert.equal((await f.send(f.start)).written,true);
 assert.deepEqual(await fs.readFile(f.copy),await fs.readFile(f.canonical));
 assert.deepEqual(JSON.parse(await fs.readFile(f.copy)).beforeStart.endReason,'clear');
});

test('missing End, foreign End, non-clear End, staged and wrong managed identities cannot mint a receipt',async t=>{
 const f=await fixture(t),before=await f.records();
 assert.equal((await f.send(f.start)).written,false);
 for(const delta of [{reason:'resume'},{session_id:randomUUID()},{transcript_path:f.start.transcript_path}])await f.busy({...f.end,...delta});
 for(const [key,value] of Object.entries({PASEO_TERMINAL_ID:randomUUID(),PASEO_WORKSPACE_ID:'other',TERMINAL_CHAT_MANAGED_RUN:randomUUID(),TERMINAL_CHAT_MANAGED_SESSION:'terminal-'+randomUUID(),TERMINAL_CHAT_MANAGED_AGENT:randomUUID()})){
  const env={...f.env,[key]:value};
  await withRegistrationLock(f.directory,env.PASEO_TERMINAL_ID,()=>f.send(f.end,env));
 }
 assert.deepEqual(await f.receipts(),[]);assert.deepEqual(await f.records(),before);
 const staged=await fixture(t,{starting:true});
 await staged.busy();assert.deepEqual(await staged.receipts(),[]);
});

test('expiry, epoch change and changed registration invalidate the receipt',async t=>{
 const f=await fixture(t);
 await f.busy();assert.equal((await f.receipts()).length,1);
 const before=await f.records();
 await fs.writeFile(f.file,JSON.stringify({...f.binding,epoch:f.binding.epoch+1}));
 assert.equal((await f.send(f.start)).written,false);
 await fs.writeFile(f.file,before[2]);
 await f.send({...f.event,hook_event_name:'UserPromptSubmit'});
 const changed=await f.records();assert.equal((await f.send(f.start)).written,false);assert.deepEqual(await f.records(),changed);
 const other=await fixture(t);await other.busy();const unchanged=await other.records();
 const now=Date.now()+5001;const clock=t.mock.method(Date,'now',()=>now);
 try{assert.equal((await other.send(other.start)).written,false);assert.deepEqual(await other.records(),unchanged);}finally{clock.mock.restore();}
});

test('unresolved native send blocks issue and consumption',async t=>{
 const f=await fixture(t),other=await fixture(t);
 await other.busy();assert.equal((await other.receipts()).length,1);
 for(const target of [f,other]){
  const identity={runId:target.binding.runId,agentId:target.binding.agentId,epoch:target.binding.epoch};
  await assert.rejects(withNativeAdmissionRecord({...target,identity,assertCurrent:()=>{}},()=>{throw Error('unknown');}),/unknown/);
  const before=await target.records();
  await target.busy();
  assert.equal((await target.send(target.start)).written,false);
  assert.deepEqual(await target.records(),before);assert.equal((await target.receipts()).length,target===f?0:1);
 }
});
