import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createMcpRefreshScheduler} from '../../stage/terminal-chat/native-mcp-refresh.mjs';
import {recoveryLease} from '../../stage/terminal-chat/recovery-access.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
const pause=()=>new Promise(resolve=>setTimeout(resolve,5));
async function until(read){for(let i=0;i<200;i++){if(read())return;await pause();}throw Error('Scheduler test deadline');}
async function fixture(options={}){
 const directory=path.resolve('artifacts/m6/refresh-control-'+randomUUID()),sid='terminal-refresh',agentId='actor';let challenge={ready:true,bootToken:'boot',connectionNonce:'connection'},refreshes=0,perform=async()=>{},fetch=async()=>({agent:{id:agentId,provider:'terminal-claude',persistence:{sessionId:sid}}});
 await atomicJson(path.join(directory,'intents',sid+'.json'),{agentId,acpSessionId:sid,nativeMcpOpen:{version:1,generation:'previous',ref:{}}});await atomicJson(path.join(directory,'managed',sid+'.json'),{agentId,acpSessionId:sid,runId:'physical',epoch:1,state:'running'});
 const mcp={context:{snapshot:()=>challenge}},queue=createMcpRefreshScheduler({directory,mcp,...options}),client={isConnected:true,fetchAgent:(...args)=>fetch(...args),refreshAgent:async id=>{assert.equal(id,agentId);refreshes++;return perform();}};
 return {directory,sid,agentId,queue,client,request:()=>queue.request({agentId,sessionId:sid}),proof:()=>({issued:{version:1,agentId,ordinal:1,generation:'verified-fresh'},bootToken:challenge.bootToken,connectionNonce:challenge.connectionNonce}),count:()=>refreshes,perform:value=>perform=value,fetch:value=>fetch=value,challenge:()=>challenge={...challenge,connectionNonce:randomUUID()}};
}
test('I-1 refresh is single flight and the public RPC runs outside the original recovery lease',async t=>{
 const f=await fixture();t.after(()=>f.queue.close());let release,unlocked=false;f.perform(async()=>{await recoveryLease(f.directory,f.sid,async()=>{unlocked=true;});await new Promise(resolve=>release=resolve);});
 await recoveryLease(f.directory,f.sid,async()=>{f.request();assert.equal(f.count(),0);});f.queue.flush(f.client);await until(()=>unlocked);
 for(let i=0;i<8;i++){f.request();f.queue.flush(f.client);}assert.equal(f.count(),1);release();await until(()=>f.queue.status(f.sid).state==='awaiting-open');
 for(let i=0;i<8;i++){f.request();f.queue.flush(f.client);}assert.equal(f.count(),1);assert.notEqual(f.queue.status(f.sid).state,'done');f.queue.recovered(f.sid,f.proof());assert.equal(f.queue.status(f.sid).state,'done');
});
test('I-1 unresolved native evidence prevents automatic refresh without changing original bytes',async t=>{
 const f=await fixture();t.after(()=>f.queue.close());const attemptId=randomUUID(),file=path.join(f.directory,'native-send-receipts',f.sid,attemptId+'.json');await atomicJson(file,{version:1,attemptId,agentId:f.agentId,sessionId:f.sid,runId:'physical',epoch:1,ownerPid:process.pid,childPid:null,phase:'unknown'});const before=await fs.readFile(file);
 f.request();f.queue.flush(f.client);await until(()=>f.queue.status(f.sid).state==='failed');assert.equal(f.count(),0);assert.equal(f.queue.status(f.sid).code,'NATIVE_RUN_SEND_UNRESOLVED');assert.deepEqual(await fs.readFile(file),before);
});
test('I-1 a failed refresh is not repeated every tick; a new verified challenge permits one new attempt',async t=>{
 const f=await fixture();t.after(()=>f.queue.close());f.perform(async()=>{throw Error('injected public RPC rejection');});f.request();f.queue.flush(f.client);await until(()=>f.queue.status(f.sid).state==='failed');
 for(let i=0;i<8;i++){f.request();f.queue.flush(f.client);}assert.equal(f.count(),1);f.challenge();f.request();f.queue.flush(f.client);await until(()=>f.count()===2);await until(()=>f.queue.status(f.sid).state==='failed');assert.equal(f.count(),2);
});
test('I-1 a public acknowledgement without a fresh open expires visibly and does not authorize or retry',async t=>{
 let now=1000;const f=await fixture({now:()=>now,openDeadlineMs:100});t.after(()=>f.queue.close());f.request();f.queue.flush(f.client);await until(()=>f.queue.status(f.sid).state==='awaiting-open');now=1101;
 assert.equal(f.queue.status(f.sid).code,'MCP_REFRESH_NO_FRESH_OPEN');for(let i=0;i<5;i++){f.request();f.queue.flush(f.client);}assert.equal(f.count(),1);
});
test('I-1 cancelling a queued stop/archive refresh never calls the public RPC',async t=>{
 const f=await fixture();t.after(()=>f.queue.close());f.request();f.queue.cancel(f.sid);f.queue.flush(f.client);await pause();assert.equal(f.count(),0);
});
test('I-1 a challenge change invalidates an old validation and starts only the newer control request',async t=>{
 const f=await fixture();t.after(()=>f.queue.close());let release;const blocked=new Promise(resolve=>release=resolve);f.fetch(async()=>{await blocked;return {agent:{id:f.agentId,provider:'terminal-claude',persistence:{sessionId:f.sid}}};});f.request();f.queue.flush(f.client);await pause();f.challenge();f.request();f.queue.flush(f.client);assert.equal(f.count(),0);release();
 await until(()=>f.queue.status(f.sid).state==='queued'&&!f.queue.status(f.sid).waitingForRpc);f.queue.flush(f.client);await until(()=>f.queue.status(f.sid).state==='awaiting-open');assert.equal(f.count(),1);
});
test('I-1 a timed out RPC remains single flight until it really settles',async t=>{
 const f=await fixture({rpcDeadlineMs:10});t.after(()=>f.queue.close());let release;f.perform(()=>new Promise(resolve=>release=resolve));f.request();f.queue.flush(f.client);await until(()=>f.queue.status(f.sid).code==='MCP_REFRESH_TIMEOUT');
 f.challenge();f.request();f.queue.flush(f.client);assert.equal(f.count(),1);release();await until(()=>f.queue.status(f.sid).state==='queued'&&!f.queue.status(f.sid).waitingForRpc);f.perform(async()=>{});f.queue.flush(f.client);await until(()=>f.queue.status(f.sid).state==='awaiting-open');assert.equal(f.count(),2);
});
