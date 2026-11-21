import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {recoveryLease,bookkeepingLease,runChangeLease} from '../../stage/terminal-chat/recovery-access.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
import {randomUUID} from 'node:crypto';
async function fixture(t){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'m6-inflight-')),sid='terminal-inflight';
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 await fs.mkdir(path.join(directory,'native-send-receipts',sid),{recursive:true});
 await fs.mkdir(path.join(directory,'intents'),{recursive:true});
 await fs.mkdir(path.join(directory,'managed'),{recursive:true});
 return {directory,sid,context:{directory,sessionId:sid}};
}
async function mcpReceipt(f,extra={}){
 const attemptId=randomUUID(),row={version:1,channel:'mcp',attemptId,sessionId:f.sid,agentId:'actor',runId:f.runId??'run-one',epoch:f.epoch??1,generation:'open:1',requestRef:'req-'+randomUUID(),httpMethod:'POST',rpcMethod:'initialize',ownerPid:process.pid,phase:'in-flight',startedAt:new Date().toISOString(),...extra};
 await fs.writeFile(path.join(f.directory,'native-send-receipts',f.sid,attemptId+'.json'),JSON.stringify(row));
 return row;
}
for(const phase of ['unknown','in-flight'])test('archived MCP '+phase+' keeps its bytes and fences a run change',async t=>{
 const f=await fixture(t),row=await mcpReceipt(f,{phase});
 const file=path.join(f.directory,'native-send-receipts',f.sid,row.attemptId+'.json'),before=await fs.readFile(file);
 await assert.rejects(recoveryLease(f.directory,f.sid,()=>assert.fail('unexpected writer'),{settleMs:0}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 assert.deepEqual(nativeRunStatus(f.context),[row]);
 assert.deepEqual(await fs.readFile(file),before);
});
test('a malformed archived receipt and an unknown CLI attempt fence bookkeeping',async t=>{
 for(const corrupt of [true,false]){
  const f=await fixture(t),row=await mcpReceipt(f,{channel:undefined,phase:'unknown'});
  if(corrupt)await fs.writeFile(path.join(f.directory,'native-send-receipts',f.sid,row.attemptId+'.json'),'{');
  await assert.rejects(bookkeepingLease(f.directory,f.sid,()=>assert.fail('unexpected writer')),{code:corrupt?'NATIVE_RUN_RECEIPT_CORRUPT':'NATIVE_RUN_SEND_UNRESOLVED'});
 }
});

test('dead-owner and non-MCP pending receipts still fence daily bookkeeping',async t=>{
 const child=spawnSync(process.execPath,['-e',''],{windowsHide:true});
 assert.equal(child.status,0);
 assert.throws(()=>process.kill(child.pid,0),{code:'ESRCH'});
 for(const extra of [{phase:'unknown',ownerPid:child.pid},{phase:'in-flight',ownerPid:child.pid},{channel:undefined}]){
  const f=await fixture(t);
  await mcpReceipt(f,extra);
  const unexpected=()=>assert.fail('entered fenced lease');
  await assert.rejects(bookkeepingLease(f.directory,f.sid,unexpected),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
  const began=performance.now();
  await assert.rejects(runChangeLease(f.directory,f.sid,unexpected,{settleMs:4000,onMcpWait:unexpected}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
  assert.ok(performance.now()-began<1000,'non-settleable receipts must reject immediately');
 }
});
