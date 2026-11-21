import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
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

test('command entry publishes the recovery-lock receipt within the one-second deadline',async t=>{
 const f=await fixture(t),runtime=path.join(f.directory,'runtime.json');
 await fs.writeFile(runtime,JSON.stringify(f.runtime));
 await withNativeRunLease(f,async()=>{
  const began=performance.now();
  const child=spawn(registrationCommand(runtime),{shell:true,env:{...process.env,...f.env},windowsHide:true});
  const closed=once(child,'close');
  let stderr='',diagnosticMs;
  child.stderr.on('data',chunk=>{stderr+=chunk;if(diagnosticMs===undefined)diagnosticMs=performance.now()-began;});
  child.stdin.end(JSON.stringify(f.end));
  let visibleMs;
  while(child.exitCode===null&&child.signalCode===null&&performance.now()-began<3000){
   const [file]=await f.receipts();
   if(file){JSON.parse(await fs.readFile(file));visibleMs=performance.now()-began;break;}
   await delay(2);
  }
  const [status]=await closed;
  if(visibleMs===undefined&&(await f.receipts()).length){JSON.parse(await fs.readFile((await f.receipts())[0]));visibleMs=performance.now()-began;}
  t.diagnostic(JSON.stringify({diagnosticMs,visibleMs:visibleMs??null,remainingMs:visibleMs===undefined?null:1000-visibleMs,exitMs:performance.now()-began}));
  assert.equal(stderr,'terminal-chat: REGISTER_RECOVERY_LOCK_BUSY\n');assert.equal(status,0);
  assert.ok(visibleMs!==undefined&&visibleMs<1000,'complete receipt readable before deadline');
 });
 assert.equal((await f.send(f.start)).written,true);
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
  inspect:async()=>({ready:true,sessionId:row.sessionId,transcriptPath:row.transcriptPath}),
  write:async(pty,data)=>{assert.equal(pty,f.binding.terminalId);writes.push(data);},pause:async()=>{},emit(){}});
 queue.kick=()=>{};t.after(()=>queue.close());
 const [entry]=queue.enqueue({messageId:randomUUID(),prompt:[{type:'text',text:'after clear'}]});
 await queue.step();assert.equal(entry.sessionId,row.sessionId);assert.deepEqual(writes,['\x1b[200~after clear\x1b[201~','\r']);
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
