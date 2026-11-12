import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {recoveryLease} from '../../stage/terminal-chat/recovery-access.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
async function fixture(){
 const directory=path.resolve('artifacts/m6/writers-'+randomUUID()),sessionId='terminal-writers',attemptId=randomUUID();
 const receipts=path.join(directory,'native-send-receipts',sessionId);await fs.mkdir(receipts,{recursive:true});
 await fs.writeFile(path.join(receipts,attemptId+'.json'),JSON.stringify({version:1,attemptId,sessionId,agentId:'actor',runId:'old',epoch:1,ownerPid:process.pid,childPid:null,phase:'unknown'}));
 return {directory,sessionId};
}
test('managed recovery, start and stop refuse unresolved native sends before mutation',async()=>{
 const {directory,sessionId}=await fixture();let entered=false;
 await assert.rejects(recoveryLease(directory,sessionId,async()=>{entered=true;}),error=>error.code==='NATIVE_RUN_SEND_UNRESOLVED');assert.equal(entered,false);
 const owner=new ManagedOwner({directory,runtime:{},log(){}});
 const binding={acpSessionId:sessionId,agentId:'actor',runId:'old',epoch:1,recoveryStart:{pending:true}};
 const before=structuredClone(binding);
 await assert.rejects(owner.start({},binding,'unused'),error=>error.code==='NATIVE_RUN_SEND_UNRESOLVED');
 assert.throws(()=>owner.scheduleStop({},binding,[],{},async()=>{},{},'unused'),error=>error.code==='NATIVE_RUN_SEND_UNRESOLVED');
 assert.deepEqual(binding,before);assert.equal(owner.stops.size,0);
});
test('managed registration cannot rewrite identity while send outcome is unknown',async()=>{
 const {directory,sessionId}=await fixture();
 const result=await register(JSON.stringify({hook_event_name:'SessionStart',session_id:'claude',transcript_path:path.join(directory,'transcript.jsonl'),cwd:directory}),{TERMINAL_MIRROR_REGISTRY:directory,TERMINAL_CHAT_MANAGED_SESSION:sessionId,TERMINAL_CHAT_MANAGED_AGENT:'actor',TERMINAL_CHAT_MANAGED_RUN:'new',PASEO_TERMINAL_ID:'terminal-tui',PASEO_WORKSPACE_ID:'workspace'});
 assert.equal(result.written,false);await assert.rejects(fs.stat(path.join(directory,'terminal-tui.json')),error=>error.code==='ENOENT');
});
test('cleanup preserves managed and launch evidence behind unresolved sends',async()=>{
 const {directory,sessionId}=await fixture();const managed=path.join(directory,'managed',sessionId+'.json'),job=path.join(directory,'launch/old.json');
 await fs.mkdir(path.dirname(managed),{recursive:true});await fs.mkdir(path.dirname(job),{recursive:true});
 await fs.writeFile(managed,JSON.stringify({acpSessionId:sessionId,agentId:'actor',runId:'old',state:'archived',terminalAt:'2020-01-01T00:00:00Z'}));
 await fs.writeFile(job,JSON.stringify({acpSessionId:sessionId,agentId:'actor',runId:'old',startedAt:'2020-01-01T00:00:00Z'}));
 const owner=new ManagedOwner({directory,runtime:{},log(){}});await owner.cleanup({bindings:{}},async()=>{});
 await fs.stat(managed);await fs.stat(job);
});
