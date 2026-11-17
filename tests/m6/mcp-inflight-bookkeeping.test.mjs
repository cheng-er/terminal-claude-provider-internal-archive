import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {recoveryLease,accessPath} from '../../stage/terminal-chat/recovery-access.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const bookkeepingLease=async(...args)=>(await import('../../stage/terminal-chat/recovery-access.mjs')).bookkeepingLease(...args);
const runChangeLease=async(...args)=>(await import('../../stage/terminal-chat/recovery-access.mjs')).runChangeLease(...args);
const nativeRunChangeBlocked=async(directory,sid)=>(await import('../../stage/terminal-chat/recovery-access.mjs')).nativeRunChangeBlocked(directory,sid);
async function fixture(){
 const directory=path.resolve('artifacts/m6/inflight-'+randomUUID()),sid='terminal-inflight';
 await fs.mkdir(path.join(directory,'native-send-receipts',sid),{recursive:true});
 await fs.mkdir(path.join(directory,'intents'),{recursive:true});
 await fs.mkdir(path.join(directory,'managed'),{recursive:true});
 return {directory,sid,context:{directory,sessionId:sid}};
}
async function mcpReceipt(f,extra={}){
 const attemptId=randomUUID(),row={version:1,channel:'mcp',attemptId,sessionId:f.sid,agentId:'actor',runId:'run-one',epoch:1,generation:'open:1',requestRef:'req-'+randomUUID(),httpMethod:'POST',rpcMethod:'initialize',ownerPid:process.pid,phase:'in-flight',startedAt:new Date().toISOString(),...extra};
 await fs.writeFile(path.join(f.directory,'native-send-receipts',f.sid,attemptId+'.json'),JSON.stringify(row));
 return row;
}
const complete=async(f,row)=>fs.writeFile(path.join(f.directory,'native-send-receipts',f.sid,row.attemptId+'.json'),JSON.stringify({...row,phase:'complete',result:'mcp-complete',evidence:{kind:'rpc-result',httpStatus:200,rpcId:1,responseBytes:2},finishedAt:new Date().toISOString()}));
const deadPid=()=>spawnSync(process.execPath,['-e',''],{windowsHide:true}).pid;

test('a live in-flight MCP call does not block intent save, access touch or binding polling',async()=>{
 const f=await fixture(),runtimeFile=path.join(f.directory,'runtime.json');
 await fs.writeFile(runtimeFile,JSON.stringify({managedEnabled:true,hiddenTerminal:false,url:'ws://127.0.0.1:9/ws'}));
 const bridge=new ManagedBridge({directory:f.directory,runtimeFile,log(){}});
 Object.assign(bridge,{sid:f.sid,committed:true,unbound:false,issuedOpen:null,options:{},lastTouch:0,booted:true,intent:{agentId:'actor',acpSessionId:f.sid,resumeRequest:'inflight-resume'}});
 await fs.mkdir(path.join(f.directory,'managed'),{recursive:true});
 await fs.writeFile(path.join(f.directory,'managed',f.sid+'.json'),JSON.stringify({v:1,agentId:'actor',acpSessionId:f.sid,runId:'run-one',epoch:1,state:'running'}));
 await fs.writeFile(path.join(f.directory,'intents',f.sid+'.json'),JSON.stringify(bridge.intent));
 await fs.writeFile(path.join(f.directory,'coordinator.lock'),JSON.stringify({pid:process.pid,token:'inflight-bookkeeping'}));
 const row=await mcpReceipt(f);
 await bridge.save();
 const access=JSON.parse(await fs.readFile(accessPath(f.directory,f.sid),'utf8'));
 assert.ok(access.accessedAt>0);
 bridge.lastTouch=0;
 const binding=await bridge.binding();
 assert.equal(binding.runId,'run-one');
 bridge.promptRestartRequest='inflight-resume';
 await bridge.finishPrompt();
 assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');
 assert.equal(nativeRunStatus(f.context)[0].attemptId,row.attemptId);
});

test('run changes wait a bounded time for a live MCP call, then still reject without mutating',async()=>{
 const f=await fixture();await mcpReceipt(f);let ran=false;
 const started=Date.now();
 await assert.rejects(()=>runChangeLease(f.directory,f.sid,()=>{ran=true;},{settleMs:150}),error=>error.code==='NATIVE_RUN_SEND_UNRESOLVED'&&error.pending?.inflightMcp===true&&/工具调用/.test(error.message));
 assert.equal(ran,false);
 assert.ok(Date.now()-started>=120,'must wait for the bounded settle window');
 const f2=await fixture();await mcpReceipt(f2);
 const gate=await nativeRunChangeBlocked(f2.directory,f2.sid);
 assert.equal(gate.inflightMcp,true);
 await assert.rejects(()=>runChangeLease(f2.directory,f2.sid,()=>{},{settleMs:0}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
});

test('a run change proceeds as soon as the live MCP call settles inside the wait window',async()=>{
 const f=await fixture(),row=await mcpReceipt(f);
 setTimeout(()=>{void complete(f,row);},80);
 let ran=false;
 await runChangeLease(f.directory,f.sid,()=>{ran=true;},{settleMs:2000});
 assert.equal(ran,true);
});

test('dead-owner and non-MCP pending receipts still fence daily bookkeeping',async()=>{
 for(const extra of [{phase:'unknown',ownerPid:deadPid()},{ownerPid:deadPid()},{channel:undefined}]){
  const f=await fixture();await mcpReceipt(f,extra);
  let entered=false;
  await assert.rejects(()=>bookkeepingLease(f.directory,f.sid,async()=>{entered=true;}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
  assert.equal(entered,false);
  const started=Date.now();
  await assert.rejects(()=>runChangeLease(f.directory,f.sid,()=>{},{settleMs:4000}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
  assert.ok(Date.now()-started<1000,'non-settleable receipts must reject immediately');
 }
});

test('unknown receipts remain blocking for the run-change lease and the full recovery lease',async()=>{
 const f=await fixture(),row=await mcpReceipt(f,{phase:'unknown'});
 await assert.rejects(()=>recoveryLease(f.directory,f.sid,async()=>{}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 assert.equal(await bookkeepingLease(f.directory,f.sid,async()=>42),42);
 const owner=new ManagedOwner({directory:f.directory,runtime:{},log(){}});
 const binding={acpSessionId:f.sid,agentId:'actor',runId:'run-one',epoch:1};
 assert.throws(()=>owner.scheduleStop({},binding,[],{bindings:{}},async()=>{},binding,'unused'),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 await assert.rejects(()=>owner.start({},binding,'unused'),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 const bridge=new ManagedBridge({directory:f.directory,log(){}});
 Object.assign(bridge,{sid:f.sid,committed:true,issuedOpen:null,intent:{agentId:'actor',acpSessionId:f.sid}});
 await assert.rejects(()=>bridge.requestTakeover(),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 await bridge.save();
 const saved=JSON.parse(await fs.readFile(path.join(f.directory,'intents',f.sid+'.json'),'utf8'));
 assert.equal(saved.takeoverRequest,undefined,'the next ordinary intent save must not publish a refused takeover');
 assert.deepEqual(nativeRunStatus(f.context),[row]);
});
test('owner start keeps the run-change fence for in-flight MCP calls',async()=>{
 const f=await fixture();await mcpReceipt(f);
 const owner=new ManagedOwner({directory:f.directory,runtime:{},log(){}});
 const binding={acpSessionId:f.sid,agentId:'actor',runId:'run-one',epoch:1};
 await assert.rejects(()=>owner.start({},binding,'unused'),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
});

test('a coordinator tick defers a pending start instead of marking it start-failed',async()=>{
 const f=await fixture();await mcpReceipt(f);
 const agentId='actor',events=[];await fs.writeFile(path.join(f.directory,'intents',f.sid+'.json'),JSON.stringify({agentId,acpSessionId:f.sid}));
 const owner=new ManagedOwner({directory:f.directory,runtime:{},log:(event,details)=>events.push({event,details})});
 owner.nextCleanup=Infinity;owner.takeover.poll=async()=>false;
 let started=false;owner.start=async()=>{started=true;};
 const agent={id:agentId,provider:'terminal-claude',cwd:f.directory,workspaceId:'workspace',persistence:{sessionId:f.sid}};
 await owner.tick({isConnected:true,fetchAgent:async()=>({agent}),listTerminals:async()=>({terminals:[]})},[],{bindings:{}},async()=>{});
 assert.equal(started,false);
 assert(events.some(row=>row.event==='managed-run-deferred'&&row.details.sessionId===f.sid));
 await assert.rejects(fs.stat(path.join(f.directory,'managed',f.sid+'.json')),{code:'ENOENT'});
});

test('a live in-flight MCP call defers the physical stop and leaves the receipt in place',async()=>{
 const f=await fixture();await mcpReceipt(f);
 const owner=new ManagedOwner({directory:f.directory,runtime:{},log(){}}),binding={acpSessionId:f.sid,agentId:'actor',runId:'run-one',epoch:1},file=path.join(f.directory,'managed',f.sid+'.json');
 await fs.writeFile(file,JSON.stringify({v:1,...binding,state:'running',terminalId:'term-1'}));
 await bookkeepingLease(f.directory,f.sid,async lease=>{
  owner.scheduleStop({},binding,[],{bindings:{}},async()=>{},{agentId:'actor',acpSessionId:f.sid},file,true,{lease});
 });
 assert.equal(owner.pendingStops.size,0);
 assert.equal(owner.stops.size,0);
 assert.equal(owner.mcpStopWaits.size,1);
 let saved;
 for(let i=0;i<100;i++){saved=JSON.parse(await fs.readFile(file,'utf8'));if(saved.notice)break;await pause(10);}
 assert.equal(saved.notice?.kind,'stop-waiting-mcp');
 assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');
 await pause(10);
});
