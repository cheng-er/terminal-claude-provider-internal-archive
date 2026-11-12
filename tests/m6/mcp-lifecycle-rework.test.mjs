import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {recoveryLease} from '../../stage/terminal-chat/recovery-access.mjs';
import {managedNoticeEvent} from '../../stage/terminal-chat/managed-notice.mjs';
async function fixture({archived=false,visible=false,proposal=true,terminal=true}={}){
 const directory=path.resolve('artifacts/m6/rework1-'+randomUUID()),sid='terminal-rework',agentId='owned',runId=randomUUID(),terminalId='owned-terminal',workspaceId='workspace',sessionId=randomUUID(),options=defaults(),logs=[];
 const binding={v:1,agentId,acpSessionId:sid,cwd:directory,workspaceId,terminalWorkspaceId:workspaceId,runId,epoch:1,terminalId,claudeSessionId:sessionId,state:'running',pendingOptions:options,effectiveOptions:options,terminalVisible:visible,ownerSuppressed:visible,lastTakeoverRequest:'request'};
 const intent={agentId,acpSessionId:sid,pendingOptions:options,...(proposal?{nativeMcpOpen:{version:1,generation:'old:boot:nonce',ref:{}}}:{}),...(visible?{takeoverRequest:'request'}:{})};
 const agent={id:agentId,provider:'terminal-claude',persistence:{sessionId:sid},cwd:directory,workspaceId,title:'owned',...(archived?{archivedAt:new Date().toISOString()}:{})};
 const terminalRow={id:terminalId,workspaceId},reg={v:1,terminalId,runId,sessionId,managedAgentId:agentId,managedSessionId:sid,workspaceId,cwd:directory,terminalVisible:visible,startId:'start',generation:0,transcriptPath:path.join(directory,'transcript.jsonl'),ended:false};
 const file=path.join(directory,'managed',sid+'.json');await atomicJson(file,binding);await atomicJson(path.join(directory,'intents',sid+'.json'),intent);
 if(terminal){await atomicJson(path.join(directory,terminalId+'.json'),reg);await atomicJson(path.join(directory,'runs',runId+'.json'),reg);}
 if(visible)await atomicJson(path.join(directory,'takeover',sid+'.json'),{v:1,key:sid,operation:'operation',epoch:1,revision:1,state:'done',source:{...binding,sessionId,terminalId:'source-terminal',runId:'source-run'},target:{terminalId,runId,workspaceId,cwd:directory,visible:true},currentVisible:{...binding,sessionId,startId:'start',generation:0},effects:{},registration:reg});
 const challenge={ready:true,bootToken:'new-boot',connectionNonce:'new-connection'},mcp={context:{snapshot:()=>challenge},acceptOpen:async()=>{throw Object.assign(Error('MCP_UPSTREAM_UNAVAILABLE'),{code:'MCP_UPSTREAM_UNAVAILABLE'});},observeBinding(){},revokeAuthority(){}};
 const owner=new ManagedOwner({directory,runtime:{},mcp,log:(event,details)=>logs.push({event,details})});owner.nextCleanup=Infinity;let stops=0,refreshes=0;owner.scheduleStop=()=>{stops++;};
 const client={isConnected:true,fetchAgent:async()=>({agent}),listTerminals:async()=>({terminals:terminal?[terminalRow]:[]}),refreshAgent:async()=>{refreshes++;}};
 const state={bindings:{[terminalId]:{agentId,runId,workspaceId,managed:true}}};return {directory,sid,file,owner,client,state,binding,intent,logs,stops:()=>stops,refreshes:()=>refreshes};
}
for(const visible of [false,true])test('I-1 stale MCP cannot suppress archived '+(visible?'visible':'hidden')+' stop',async()=>{
 const f=await fixture({archived:true,visible});await f.owner.tick(f.client,[{id:f.binding.terminalId,workspaceId:f.binding.workspaceId}],f.state,async()=>{});
 assert.equal(f.stops(),1);assert.equal(f.refreshes(),0);assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).state,'running');
});
test('I-1 absent traditional proposal cannot freeze observed terminal exit or grant MCP',async()=>{
 const f=await fixture({terminal:false,proposal:false});await f.owner.tick(f.client,[],f.state,async()=>{});const b=JSON.parse(await fs.readFile(f.file,'utf8'));assert.equal(b.state,'stopped');assert.equal(f.refreshes(),0);assert.equal(b.nativeMcpLaunchContext,undefined);
});
test('I-1 a live terminal keeps running and exposes MCP unavailability without losing unrelated notice',async()=>{
 const f=await fixture({proposal:false}),b={...f.binding,error:'existing unrelated error',notice:{id:'other',kind:'other',text:'existing unrelated notice'}};await atomicJson(f.file,b);await f.owner.tick(f.client,[{id:b.terminalId,workspaceId:b.workspaceId}],f.state,async()=>{});
 const next=JSON.parse(await fs.readFile(f.file,'utf8'));assert.equal(next.state,'running');assert.deepEqual(next.notice,b.notice);assert.equal(next.error,b.error);assert.equal(next.mcpAvailability?.code,'MCP_UPSTREAM_UNAVAILABLE');assert.equal(f.refreshes(),0);assert(managedNoticeEvent(next).text.includes(next.mcpAvailability.message));
});
test('I-1 unknown native receipt still blocks stop and automatic provider refresh',async()=>{
 const f=await fixture({archived:true}),attemptId=randomUUID();await atomicJson(path.join(f.directory,'native-send-receipts',f.sid,attemptId+'.json'),{version:1,attemptId,agentId:'owned',sessionId:f.sid,runId:f.binding.runId,epoch:1,ownerPid:process.pid,childPid:null,phase:'unknown'});const before=await fs.readFile(f.file);
 await f.owner.tick(f.client,[],f.state,async()=>{});assert.equal(f.stops(),0);assert.equal(f.refreshes(),0);assert.deepEqual(await fs.readFile(f.file),before);
});
test('I-1 stop scheduled under the real recovery lease reaches physical stop after lease release',async()=>{
 const f=await fixture({archived:true});let physicalStops=0;f.owner.scheduleStop=ManagedOwner.prototype.scheduleStop;f.owner.stop=async(_client,b)=>{physicalStops++;b.state='archived';};
 await f.owner.tick(f.client,[{id:f.binding.terminalId,workspaceId:f.binding.workspaceId}],f.state,async()=>{});
 const deadline=Date.now()+500;while(f.owner.stops.size&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(physicalStops,1);assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).state,'archived');
});
test('I-1 ordinary single sid failure remains observable while healthy sid advances',async()=>{
 const directory=path.resolve('artifacts/m6/rework-local-error-'+randomUUID()),original=Object.assign(Error('ordinary local failure'),{code:'ORDINARY_FAILURE'}),seen=[];
 for(const [name,sid] of [['a','terminal-failed'],['b','terminal-healthy']])await atomicJson(path.join(directory,'intents',name+'.json'),{agentId:name,acpSessionId:sid});
 const owner=new ManagedOwner({directory,runtime:{},log(){}});owner.nextCleanup=Infinity;owner.takeover.poll=async()=>false;owner.tickBinding=async(_c,_t,_s,_save,intent)=>{if(intent.agentId==='a')throw original;seen.push(intent.agentId);};
 await assert.rejects(owner.tick({isConnected:true},[],{},async()=>{}),error=>error.errors?.[0]===original);assert.deepEqual(seen,['b']);
});
const finishStops=async owner=>{const end=Date.now()+1000;while(owner.stops.size&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(owner.stops.size,0);};
async function pendingStop(f){f.owner.scheduleStop=ManagedOwner.prototype.scheduleStop;await recoveryLease(f.directory,f.sid,async lease=>{f.owner.scheduleStop(f.client,f.binding,[],f.state,async()=>{},f.intent,f.file,true,{lease});});}
test('I-1 held-lease stop queue deduplicates and acquires a new lease exactly once',async()=>{
 const f=await fixture({archived:true});let count=0;f.owner.stop=async(_c,b)=>{count++;b.state='archived';};await pendingStop(f);
 await recoveryLease(f.directory,f.sid,async lease=>{f.owner.scheduleStop(f.client,f.binding,[],f.state,async()=>{},f.intent,f.file,true,{lease});});assert.equal(count,0);assert.equal(f.owner.pendingStops.size,1);f.owner.flushPendingStops();await finishStops(f.owner);assert.equal(count,1);
});
test('I-1 another sid error cannot strand a queued physical stop',async()=>{
 const f=await fixture({archived:true});let count=0;f.owner.scheduleStop=ManagedOwner.prototype.scheduleStop;f.owner.stop=async(_c,b)=>{count++;b.state='archived';};await fs.writeFile(path.join(f.directory,'intents/zzz-bad.json'),'{broken');
 await assert.rejects(f.owner.tick(f.client,[],f.state,async()=>{}),error=>error.errors?.[0] instanceof SyntaxError);await finishStops(f.owner);assert.equal(count,1);
});
test('I-1 drain before dispatch explicitly hands off instead of claiming a physical stop',async()=>{
 const f=await fixture({archived:true});let count=0;f.owner.stop=async()=>count++;await pendingStop(f);await f.owner.drain();assert.equal(count,0);assert.equal(f.owner.stops.size,0);assert.equal(f.owner.pendingStops.size,0);
 const journal=JSON.parse(await fs.readFile(path.join(f.directory,'terminal-writes','stop-'+f.sid+'.json'),'utf8'));assert.equal(journal.stopped,false);assert.equal(journal.binding.state,'close-timeout');assert.equal(journal.binding.runId,f.binding.runId);
});
test('I-1 changing the run during the queue gap rejects the old stop without touching the new binding',async()=>{
 const f=await fixture({archived:true});let count=0;f.owner.stop=async()=>count++;await pendingStop(f);const next={...f.binding,runId:randomUUID(),epoch:2,terminalId:'new-terminal'};await atomicJson(f.file,next);const before=await fs.readFile(f.file);f.owner.flushPendingStops();await finishStops(f.owner);assert.equal(count,0);assert.deepEqual(await fs.readFile(f.file),before);await assert.rejects(fs.stat(path.join(f.directory,'terminal-writes','stop-'+f.sid+'.json')),{code:'ENOENT'});
});
test('I-1 a new unknown in the queue gap blocks physical stop and retains its exact bytes',async()=>{
 const f=await fixture({archived:true});let count=0;f.owner.stop=async()=>count++;await pendingStop(f);const attemptId=randomUUID(),file=path.join(f.directory,'native-send-receipts',f.sid,attemptId+'.json');await atomicJson(file,{version:1,attemptId,agentId:'owned',sessionId:f.sid,runId:f.binding.runId,epoch:1,ownerPid:process.pid,childPid:null,phase:'unknown'});const before=await fs.readFile(file);f.owner.flushPendingStops();await finishStops(f.owner);assert.equal(count,0);assert.deepEqual(await fs.readFile(file),before);assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).state,'running');
});
