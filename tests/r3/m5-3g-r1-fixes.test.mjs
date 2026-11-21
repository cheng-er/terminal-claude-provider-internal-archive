import fs from 'node:fs';import fsp from 'node:fs/promises';import path from 'node:path';import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {reload} from './m5-3g-r1-reload.mjs';
import {fixture} from './m5-3g-r1-fixture.mjs';
const read=f=>JSON.parse(fs.readFileSync(f)),put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));};
const pending=async(f,source='resume')=>{const B=randomUUID();await f.hook('SessionEnd',f.id,{reason:'clear'});await f.hook('SessionStart',B,{source:'clear'});await f.poll();await f.hook('SessionEnd',B,{reason:'resume'});await f.hook('SessionStart',f.id,{source});return B;};
test('legacy reselect lifecycle and next process match online, including prompt and run changes',()=>{
 const script=path.join(import.meta.dirname,'m5-3g-r1-legacy-reselect.mjs'),roots=[path.resolve(import.meta.dirname,'../../../../../terminal-chat'),path.resolve(import.meta.dirname,'../../stage/terminal-chat')];
 const results=roots.map((root,i)=>{const label='r1-'+i,r=spawnSync(process.execPath,[script,root,label],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);const out=r.stdout.replaceAll('['+label+']','[code]');const runs=new Map();return out.replace(/run=([a-f0-9]{8})/g,(_,id)=>{if(!runs.has(id))runs.set(id,'run-'+runs.size);return 'run='+runs.get(id);});});
 assert.equal(results[1],results[0]);assert(!results[1].includes('pending=aaaaaaaa'));assert.equal((results[1].match(/reg.sessionId=aaaaaaaa[^\n]*ended=false/g)??[]).length,8);
});
test('reselected SessionEnd after SessionStart proves resume without transcript growth and observes exit',async t=>{
 const f=await fixture(t);await pending(f);await f.hook('SessionEnd',f.id,{reason:'prompt_input_exit'});put(f.d+'/launch/'+f.run+'.exit.json',{runId:f.run,agentId:'agent',code:0});await f.poll();await Promise.all(f.worker.tasks.values());assert.equal(f.current().visibleExited,true);assert.equal(f.current().currentVisible.sessionId,f.id);assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,f.id);assert.equal(read(f.d+'/visible.json').sessionStart.resumeEvidence.kind,'session-end');
});
test('SessionEnd proof does not depend on transcript stat succeeding',async t=>{
 const f=await fixture(t);await pending(f);await f.hook('SessionEnd',f.id,{reason:'prompt_input_exit'});const stat=fsp.stat;fsp.stat=async(file,...args)=>{if(file===f.d+'/'+f.id+'.jsonl')throw Object.assign(Error('unreadable transcript'),{code:'EACCES'});return stat(file,...args);};try{await f.poll();assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,f.id);}finally{fsp.stat=stat;}
});
test('two switches between polls follow the confirmed intermediate UUID before resolving the candidate',async t=>{
 for(const proof of ['pending','growth','end']){
  const f=await fixture(t),B=randomUUID();await f.hook('SessionEnd',f.id,{reason:'clear'});await f.hook('SessionStart',B,{source:'clear'});await f.hook('SessionEnd',B,{reason:'resume'});await f.hook('SessionStart',f.id,{source:'resume'});
  if(proof==='growth')fs.appendFileSync(f.d+'/'+f.id+'.jsonl','new transcript write\n');if(proof==='end')await f.hook('SessionEnd',f.id,{reason:'prompt_input_exit'});
  await f.poll();const expected=proof==='pending'?B:f.id;assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,expected);assert.equal(f.current().currentVisible.sessionId,expected);assert.equal(f.state.bindings.visible.claudeSessionId,expected);assert.equal(f.current().currentVisible.generation,proof==='pending'?2:3);
 }
});
test('unconfirmed candidate cannot block explicit restart or exit and fallback is durable once',async t=>{
 const f=await fixture(t),B=await pending(f,'clear');let stops=0;f.owner.scheduleStop=()=>stops++;
 await f.worker.poll(f.client,f.state,async()=>{},{acpSessionId:f.sid,agentId:'agent',restartRequest:'retry'},read(f.d+'/managed/'+f.sid+'.json'));assert.equal(stops,1);assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,B);
 put(f.d+'/launch/'+f.run+'.exit.json',{runId:f.run,agentId:'agent',code:0});await f.poll();await Promise.all(f.worker.tasks.values());assert.equal(f.current().visibleExited,true);assert(f.current().sessionFallbackNotice?.id);assert(!read(f.d+'/visible.json').pendingSessionStart);const notice=f.current().sessionFallbackNotice;await f.poll();assert.deepEqual(f.current().sessionFallbackNotice,notice);assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,B);
});
test('candidate error logs once per state, not once per poll, including a new worker',async t=>{
 const f=await fixture(t);await pending(f);for(let i=0;i<5;i++)await f.poll();assert.equal(f.logs.filter(x=>x.event==='takeover-session-follow-pending').length,1);f.worker=new f.worker.constructor(f.owner);await f.worker.poll(f.client,f.state,async()=>{},{acpSessionId:f.sid,agentId:'agent'},read(f.d+'/managed/'+f.sid+'.json'));assert.equal(f.logs.filter(x=>x.event==='takeover-session-follow-pending').length,1);await f.hook('UserPromptSubmit',f.id);await f.poll();assert.equal(f.logs.filter(x=>x.event==='takeover-session-follow-pending').length,1);
});
test('SessionEnd alone cannot compensate for missing resume source',async t=>{const f=await fixture(t),B=await pending(f,null);await f.hook('SessionEnd',f.id,{reason:'prompt_input_exit'});await f.poll();assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,B);});
test('actual visible stop may send exit across an unconfirmed switch, without force close',async t=>{
 const f=await fixture(t);await pending(f,null);const b=read(f.d+'/managed/'+f.sid+'.json'),writes=[];let killed=0;
 f.client.sendTerminalInput=async(id,{data})=>{writes.push(data);if(data==='\r'){await f.hook('SessionEnd',f.id,{reason:'prompt_input_exit'});put(f.d+'/launch/'+f.run+'.exit.json',{runId:f.run,agentId:'agent',code:0});}return {};};f.client.killTerminal=async()=>{assert(fs.existsSync(f.d+'/launch/'+f.run+'.exit.json'));killed++;return {};};
 await f.owner.stop(f.client,b,(await f.client.listTerminals()).terminals,{explicitRestart:true,operationId:'restart'});assert.equal(b.state,'archived');assert.equal(killed,1);assert.deepEqual(writes,['\x1b[200~/exit\x1b[201~','\r']);
});
for(const bad of [false,true])test('rollback new fields read-only fixture '+(bad?'blocked':'safe'),t=>{
 const d=fs.mkdtempSync(path.join(import.meta.dirname,'.test-3g-r1-preflight-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));put(d+'/takeover/done.json',{state:'done',source:{sessionId:'A'},currentVisible:{sessionId:bad?'B':'A'},recovery:{hiddenRestartCompleted:true,restoredSource:{sessionId:bad?'B':'A'}}});put(d+'/runs/r.json',{v:1,sessionId:'B',...(bad?{pendingSessionStart:{sessionId:'A'}}:{})});put(d+'/terminal.json',{v:1,sessionId:'B',...(bad?{pendingSessionStart:{sessionId:'A'}}:{})});if(bad){put(d+'/takeover/current-only.json',{state:'done',source:{sessionId:'A'},currentVisible:{sessionId:'B'},recovery:{hiddenRestartCompleted:true,restoredSource:{sessionId:'A'}}});put(d+'/takeover/restored-only.json',{state:'done',source:{sessionId:'A'},currentVisible:{sessionId:'A'},recovery:{hiddenRestartCompleted:true,restoredSource:{sessionId:'B'}}});}const snapshot=()=>fs.readdirSync(d,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>{const f=path.join(e.parentPath,e.name);return [f,fs.readFileSync(f,'utf8'),fs.statSync(f).mtimeMs];}),before=snapshot();const r=spawnSync(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/tools/rollback-preflight.mjs'),d],{encoding:'utf8',windowsHide:true});assert.equal(r.status,bad?1:0,r.stderr);const result=JSON.parse(r.stdout);assert.equal(result.safe,!bad);if(bad){assert.equal(result.unfinishedTakeover.length,5);assert(result.unfinishedTakeover.some(x=>x.reasons.includes('restored-session-differs-from-source')));}assert.deepEqual(snapshot(),before);
});
