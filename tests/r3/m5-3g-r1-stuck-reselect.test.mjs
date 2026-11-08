// Read-only import of stage modules; all state lives in a temp dir under this folder.
import fs from 'node:fs';import path from 'node:path';import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {register} from 'file:///D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m5/stage/terminal-chat/hook/register.mjs';import {ManagedOwner} from 'file:///D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m5/stage/terminal-chat/managed-owner.mjs';import {defaults} from 'file:///D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m5/stage/terminal-chat/managed-contract.mjs';
const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));},read=f=>JSON.parse(fs.readFileSync(f));
async function fixture(t){
 const d=fs.mkdtempSync(path.join(import.meta.dirname,'tmp-stuck-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const sid='terminal-test',id=randomUUID(),run='visible-run',terminalId='visible',agentId='agent',cwd=d;
 const env={PASEO_TERMINAL_ID:terminalId,PASEO_WORKSPACE_ID:'project',TERMINAL_CHAT_MANAGED_SESSION:sid,TERMINAL_CHAT_MANAGED_AGENT:agentId,TERMINAL_CHAT_MANAGED_RUN:run,TERMINAL_CHAT_TERMINAL_VISIBLE:'1',TERMINAL_MIRROR_REGISTRY:d};
 const hook=(event,session=id,extra={},e=env)=>register(JSON.stringify({hook_event_name:event,session_id:session,transcript_path:d+'/'+session+'.jsonl',cwd,source:'resume',...extra}),e);
 fs.writeFileSync(d+'/'+id+'.jsonl','');await hook('SessionStart');const reg=read(d+'/visible.json');
 const source={acpSessionId:sid,agentId,sessionId:id,terminalId:'hidden',runId:'hidden-run',workspaceId:'project',terminalWorkspaceId:'background',cwd,program:process.execPath,effectiveOptions:defaults(),effectiveArgs:[]};
 const row={v:1,key:sid,operation:'op',state:'done',epoch:1,revision:1,source,target:{terminalId,runId:run,workspaceId:'project',cwd,visible:true},registration:reg,launch:{runId:run},effects:{}};
 const b={...source,terminalId,runId:run,claudeSessionId:id,state:'running',terminalWorkspaceId:'project',terminalVisible:true,ownerSuppressed:true};delete b.sessionId;
 put(d+'/takeover/'+sid+'.json',row);put(d+'/managed/'+sid+'.json',b);const state={bindings:{visible:{agentId,acpSessionId:sid,runId:run,workspaceId:'project',claudeSessionId:id,managed:true}}};
 const owner=new ManagedOwner({directory:d,runtime:{claudePath:process.execPath},log(){}}),worker=owner.takeover;
 const client={fetchAgent:async()=>({agent:{id:agentId,provider:'terminal-claude',cwd,workspaceId:'project',persistence:{sessionId:sid}}}),listTerminals:async()=>({terminals:[{id:terminalId,workspaceId:'project'}]}),captureTerminal:async()=>({lines:['─'.repeat(60),'❯ ','─'.repeat(60),'']})};
 return {d,sid,id,run,env,hook,row,state,worker,owner,client,poll:()=>worker.poll(client,state,async()=>{}, {acpSessionId:sid,agentId},read(d+'/managed/'+sid+'.json')),current:()=>read(d+'/takeover/'+sid+'.json')};
}
const toB=async f=>{const B=randomUUID();await f.hook('SessionEnd',f.id,{reason:'clear'});await f.hook('SessionStart',B,{source:'clear'});await f.hook('UserPromptSubmit',B);await f.poll();assert.equal(f.current().currentVisible.sessionId,B);await f.hook('SessionEnd',B,{reason:'resume'});await f.hook('SessionStart',f.id,{source:'resume'});assert(read(f.d+'/visible.json').pendingSessionStart);return B;};
test('reselect A without growth, then Claude exits with launcher receipt',async t=>{
 const f=await fixture(t);await toB(f);await f.hook('SessionEnd',f.id,{reason:'prompt_input_exit'});put(f.d+'/launch/'+f.run+'.exit.json',{runId:f.run,agentId:'agent',code:0});
 let err=null;for(let i=0;i<3;i++){try{await f.poll();}catch(e){err=e;}}await Promise.all(f.worker.tasks.values());
 console.log('RESULT exit-case visibleExited='+f.current().visibleExited+' lastError='+(err&&err.message));
});
test('reselect A without growth, then explicit /restart-terminal intent',async t=>{
 const f=await fixture(t);await toB(f);let stops=0;f.worker.o.scheduleStop=()=>{stops++;};
 let err=null;try{await f.worker.poll(f.client,f.state,async()=>{},{acpSessionId:f.sid,agentId:'agent',restartRequest:'r1',restartExplicit:true},read(f.d+'/managed/'+f.sid+'.json'));}catch(e){err=e;}
 console.log('RESULT restart-case scheduleStop calls='+stops+' error='+(err&&err.message));
});
