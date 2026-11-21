import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {nativeRunStatus,withNativeRunChange,withNativeRunLease,assertNativeRunLease,withNativeAdmissionRecord} from '../stage/terminal-chat/native-run-guard.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b-mcp-guard-'));test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
function fixture(){
 const directory=path.join(root,randomUUID()),identity={agentId:'agent-one',sessionId:'terminal-mcp-test',runId:'run-one',epoch:1};
 return {directory,identity,context:{directory,sessionId:identity.sessionId}};
}
function archivedAttempt(f){
 const row={version:1,channel:'mcp',attemptId:randomUUID(),...f.identity,generation:'open:1',requestRef:randomUUID(),httpMethod:'POST',rpcMethod:'tools/call',ownerPid:process.pid,phase:'unknown',startedAt:new Date().toISOString()};
 const file=path.join(f.directory,'native-send-receipts',f.identity.sessionId,row.attemptId+'.json');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify(row));
 return {file,row};
}
test('malformed persisted MCP completion cannot impersonate a settled CLI or erase the run-change fence',async()=>{
 const f=fixture(),{file,row}=archivedAttempt(f);
 for(const corrupt of [{...row,phase:'complete',result:'mcp-complete'},{...row,channel:undefined,phase:'complete',result:'mcp-complete'},{...row,generation:'invalid space'}]){fs.writeFileSync(file,JSON.stringify(corrupt));assert.throws(()=>nativeRunStatus(f.context),{code:'NATIVE_RUN_RECEIPT_CORRUPT'});}
});
test('locked operations require this async call context, not another task in the same live process',async()=>{
 const f=fixture();let lease,release,entered;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 const held=withNativeRunLease(f.context,async current=>{lease=current;assert.doesNotThrow(()=>assertNativeRunLease(f.context,current));entered();await gate;assert.doesNotThrow(()=>assertNativeRunLease(f.context,current));});
 await ready;assert.throws(()=>assertNativeRunLease(f.context,lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});release();await held;
 assert.throws(()=>assertNativeRunLease(f.context,lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});
 await withNativeRunChange(f.context,current=>assert.doesNotThrow(()=>assertNativeRunLease(f.context,current)));
});
test('opaque lease cannot be reactivated by escaped async descendants or used for another session or changed token',async()=>{
 const f=fixture();let escaped,release;const after=new Promise(r=>release=r);
 await withNativeRunLease(f.context,async lease=>{
  assert.ok(Object.isFrozen(lease));assert.deepEqual(Object.keys(lease),[]);
  assert.throws(()=>{lease.active=true;},TypeError);
  assert.throws(()=>assertNativeRunLease({...f.context,sessionId:'terminal-other'},lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});
  const file=path.join(f.directory,'terminal-writes','recovery-'+f.identity.sessionId+'.lock'),before=fs.readFileSync(file,'utf8');
  fs.writeFileSync(file,JSON.stringify({pid:process.pid,token:'forged'}));
  try{assert.throws(()=>assertNativeRunLease(f.context,lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});}finally{fs.writeFileSync(file,before);}
  escaped=new Promise((resolve,reject)=>setImmediate(async()=>{try{await after;assert.throws(()=>{lease.active=true;},TypeError);assert.throws(()=>assertNativeRunLease(f.context,lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});resolve();}catch(e){reject(e);}}));
 });release();await escaped;
});
test('CLI overlap fails immediately with explicit unresolved code and never starts another official writer',async()=>{
 const f=fixture();archivedAttempt(f);let started=false;const before=Date.now();
 await assert.rejects(()=>withNativeAdmissionRecord({...f.context,identity:f.identity,assertCurrent:()=>{}},()=>{started=true;return {kind:'admitted'};}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 assert.equal(started,false);assert.ok(Date.now()-before<1000);assert.equal(nativeRunStatus(f.context).length,1);
});
