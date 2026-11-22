import {projectRun,recordExitedDirectChild} from './project-run-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {recoveryLease} from '../../stage/terminal-chat/recovery-access.mjs';
async function fixture(t,{archived=false,visible=false,terminal=true}={}){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'m6-rework1-')),sid='terminal-rework',agentId='owned',logs=[];
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const f=await projectRun(directory,{hiddenTerminal:!visible,sid,agentId});await f.owner.drain();
 const file=f.file,binding=JSON.parse(await fs.readFile(file)),intent=f.intent;
 const agent={...(await f.client.fetchAgent()).agent,title:'owned',...(archived?{archivedAt:new Date().toISOString()}:{})};
 const terminalRow=f.terminals[0];
 const owner=new ManagedOwner({directory,runtime:f.runtime,log:(event,details)=>logs.push({event,details})});owner.nextCleanup=Infinity;let stops=0,refreshes=0;owner.scheduleStop=()=>{stops++;};
 const client={isConnected:true,fetchAgent:async()=>({agent}),listTerminals:async()=>({terminals:terminal?[terminalRow]:[]}),refreshAgent:async()=>{refreshes++;}};
 const state=f.state;return {directory,sid,file,owner,client,state,binding,intent,logs,stops:()=>stops,refreshes:()=>refreshes};
}
for(const visible of [false,true])test('I-1 owner closes the archived '+(visible?'visible':'hidden')+' direct terminal after its child exits',async t=>{
 const f=await fixture(t,{archived:true,visible});await recordExitedDirectChild(f.directory,f.binding);
 let closed=0;f.client.killTerminal=async id=>{assert.equal(id,f.binding.terminalId);closed++;return {};};await f.owner.tick(f.client,[{id:f.binding.terminalId,workspaceId:f.binding.terminalWorkspaceId}],f.state,async()=>{});
 assert.equal(closed,1);assert.equal(f.refreshes(),0);assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).state,'archived');
});
test('I-1 owner records observed terminal exit',async t=>{
 const f=await fixture(t,{terminal:false});await f.owner.tick(f.client,[],f.state,async()=>{});const b=JSON.parse(await fs.readFile(f.file,'utf8'));assert.equal(b.state,'stopped');assert.equal(f.refreshes(),0);assert.equal(b.nativeMcpLaunchContext,undefined);
});
test('I-1 unknown native receipt still blocks stop and automatic provider refresh',async t=>{
 const f=await fixture(t,{archived:true}),attemptId=randomUUID();await atomicJson(path.join(f.directory,'native-send-receipts',f.sid,attemptId+'.json'),{version:1,attemptId,agentId:'owned',sessionId:f.sid,runId:f.binding.runId,epoch:1,ownerPid:process.pid,childPid:null,phase:'unknown'});const before=await fs.readFile(f.file);
 await f.owner.tick(f.client,[],f.state,async()=>{});assert.equal(f.stops(),0);assert.equal(f.refreshes(),0);assert.deepEqual(await fs.readFile(f.file),before);
});
test('I-1 stop scheduled under the real recovery lease reaches physical stop after lease release',async t=>{
 const f=await fixture(t,{archived:true});let physicalStops=0;f.owner.scheduleStop=ManagedOwner.prototype.scheduleStop;f.client.fetchAgent=async()=>null;f.owner.missingAgents.set(f.sid,Date.now()-11000);f.owner.stop=async(_client,b)=>{physicalStops++;b.state='archived';};
 await f.owner.tick(f.client,[{id:f.binding.terminalId,workspaceId:f.binding.terminalWorkspaceId}],f.state,async()=>{});
 const deadline=Date.now()+5000;while(f.owner.stops.size&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(physicalStops,1);assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).state,'archived');
});
test('I-1 ordinary single sid failure remains observable while healthy sid advances',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'m6-rework-local-error-')),original=Object.assign(Error('ordinary local failure'),{code:'ORDINARY_FAILURE'}),seen=[];
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 for(const [name,sid] of [['a','terminal-failed'],['b','terminal-healthy']])await atomicJson(path.join(directory,'intents',sid+'.json'),{agentId:name,acpSessionId:sid});
 const owner=new ManagedOwner({directory,runtime:{},log(){}});owner.nextCleanup=Infinity;owner.tickBinding=async(_c,_t,_s,_save,intent)=>{if(intent.agentId==='a')throw original;seen.push(intent.agentId);};
 await assert.rejects(owner.tick({isConnected:true},[],{},async()=>{}),error=>error.errors?.[0]===original);assert.deepEqual(seen,['b']);
});
const finishStops=async owner=>{const end=Date.now()+5000;while(owner.stops.size&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(owner.stops.size,0);};
async function pendingStop(f){f.owner.scheduleStop=ManagedOwner.prototype.scheduleStop;await recoveryLease(f.directory,f.sid,async lease=>{f.owner.scheduleStop(f.client,f.binding,[],f.state,async()=>{},f.intent,f.file,true,{lease});});}
test('I-1 held-lease stop queue deduplicates and acquires a new lease exactly once',async t=>{
 const f=await fixture(t,{archived:true});let count=0;f.owner.stop=async(_c,b)=>{count++;b.state='archived';};await pendingStop(f);
 await recoveryLease(f.directory,f.sid,async lease=>{f.owner.scheduleStop(f.client,f.binding,[],f.state,async()=>{},f.intent,f.file,true,{lease});});assert.equal(count,0);assert.equal(f.owner.pendingStops.size,1);f.owner.flushPendingStops();await finishStops(f.owner);assert.equal(count,1);
});
test('I-1 another sid error cannot strand a queued physical stop',async t=>{
 const f=await fixture(t,{archived:true});let count=0;f.owner.scheduleStop=ManagedOwner.prototype.scheduleStop;f.client.fetchAgent=async()=>null;f.owner.missingAgents.set(f.sid,Date.now()-11000);f.owner.stop=async(_c,b)=>{count++;b.state='archived';};await fs.writeFile(path.join(f.directory,'intents/zzz-bad.json'),'{broken');
 await assert.rejects(f.owner.tick(f.client,[],f.state,async()=>{}),error=>error.errors?.[0] instanceof SyntaxError);await finishStops(f.owner);assert.equal(count,1);
});
test('I-1 drain before dispatch explicitly hands off instead of claiming a physical stop',async t=>{
 const f=await fixture(t,{archived:true});let count=0;f.owner.stop=async()=>count++;await pendingStop(f);await f.owner.drain();assert.equal(count,0);assert.equal(f.owner.stops.size,0);assert.equal(f.owner.pendingStops.size,0);
 const journal=JSON.parse(await fs.readFile(path.join(f.directory,'terminal-writes','stop-'+f.sid+'.json'),'utf8'));assert.equal(journal.stopped,false);assert.equal(journal.binding.state,'close-timeout');assert.equal(journal.binding.runId,f.binding.runId);
});
test('I-1 changing the run during the queue gap rejects the old stop without touching the new binding',async t=>{
 const f=await fixture(t,{archived:true});let count=0;f.owner.stop=async()=>count++;await pendingStop(f);const next={...f.binding,runId:randomUUID(),epoch:2,terminalId:'new-terminal'};await atomicJson(f.file,next);const before=await fs.readFile(f.file);f.owner.flushPendingStops();await finishStops(f.owner);assert.equal(count,0);assert.deepEqual(await fs.readFile(f.file),before);await assert.rejects(fs.stat(path.join(f.directory,'terminal-writes','stop-'+f.sid+'.json')),{code:'ENOENT'});
});
test('I-1 a new unknown in the queue gap blocks physical stop and retains its exact bytes',async t=>{
 const f=await fixture(t,{archived:true});let count=0;f.owner.stop=async()=>count++;await pendingStop(f);const attemptId=randomUUID(),file=path.join(f.directory,'native-send-receipts',f.sid,attemptId+'.json');await atomicJson(file,{version:1,attemptId,agentId:'owned',sessionId:f.sid,runId:f.binding.runId,epoch:1,ownerPid:process.pid,childPid:null,phase:'unknown'});const before=await fs.readFile(file);f.owner.flushPendingStops();await finishStops(f.owner);assert.equal(count,0);assert.deepEqual(await fs.readFile(file),before);assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).state,'running');
});
