import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {recoveryLease,bookkeepingLease} from '../../stage/terminal-chat/recovery-access.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
import {randomUUID} from 'node:crypto';
async function fixture(){
 const directory=path.resolve('artifacts/m6/inflight-'+randomUUID()),sid='terminal-inflight';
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
for(const phase of ['unknown','in-flight'])test('archived MCP '+phase+' keeps its bytes and fences a run change',async()=>{
 const f=await fixture(),row=await mcpReceipt(f,{phase});
 const file=path.join(f.directory,'native-send-receipts',f.sid,row.attemptId+'.json'),before=await fs.readFile(file);
 await assert.rejects(recoveryLease(f.directory,f.sid,()=>assert.fail('unexpected writer'),{settleMs:0}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 assert.deepEqual(nativeRunStatus(f.context),[row]);
 assert.deepEqual(await fs.readFile(file),before);
});
test('a malformed archived receipt and an unknown CLI attempt fence bookkeeping',async()=>{
 for(const corrupt of [true,false]){
  const f=await fixture(),row=await mcpReceipt(f,{channel:undefined,phase:'unknown'});
  if(corrupt)await fs.writeFile(path.join(f.directory,'native-send-receipts',f.sid,row.attemptId+'.json'),'{');
  await assert.rejects(bookkeepingLease(f.directory,f.sid,()=>assert.fail('unexpected writer')),{code:corrupt?'NATIVE_RUN_RECEIPT_CORRUPT':'NATIVE_RUN_SEND_UNRESOLVED'});
 }
});
