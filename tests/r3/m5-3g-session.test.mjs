import {bridgeHarness,waitFor,pause} from './m5-3f-bridge-harness.mjs';
﻿import fs from 'node:fs';import path from 'node:path';import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {register} from '../../stage/terminal-chat/hook/register.mjs';import {TakeoverWorker} from '../../stage/terminal-chat/takeover-worker.mjs';import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));},read=f=>JSON.parse(fs.readFileSync(f));
async function fixture(t){
 const d=fs.mkdtempSync(path.join(import.meta.dirname,'.test-3g-session-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const sid='terminal-test',id=randomUUID(),run='visible-run',terminalId='visible',agentId='agent',cwd=d;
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
for(const reason of ['clear','resume'])test('switch boundary and missed SessionStart: '+reason,async t=>{
 const f=await fixture(t),next=randomUUID();await f.hook('SessionEnd',f.id,{reason});await f.poll();assert(!f.current().visibleExited);const frame=await f.worker.inspect(f.client,{...f.row.source,...f.row.target,terminalVisible:true});assert.equal(frame.ended,false);assert.equal(frame.processExited,false);
 await f.hook('SessionStart',next,{source:reason});await f.hook('UserPromptSubmit',next);await f.poll();assert.equal(f.current().currentVisible.sessionId,next);assert.equal(f.current().source.sessionId,f.id);assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,next);assert.equal(f.state.bindings.visible.claudeSessionId,next);
 for(const event of ['UserPromptSubmit','SessionEnd','SessionStart'])assert.equal((await f.hook(event,f.id)).written,false,event+' cannot select retired UUID');await f.poll();assert.equal(f.current().currentVisible.sessionId,next);
 await f.hook('SessionEnd',next,{reason:'prompt_input_exit'});await f.poll();assert(!f.current().visibleExited,'SessionEnd alone cannot prove process exit');put(f.d+'/launch/'+f.run+'.exit.json',{runId:f.run,agentId:'agent',code:0});await f.poll();await Promise.all(f.worker.tasks.values());assert.equal(f.current().visibleExited,true);
});
for(const field of ['terminalId','runId','managedAgentId','managedSessionId','workspaceId','cwd'])test('new UUID never relaxes '+field,async t=>{
 const f=await fixture(t),next=randomUUID();await f.hook('SessionStart',next);const reg=read(f.d+'/visible.json');reg[field]='foreign';put(f.d+'/visible.json',reg);put(f.d+'/runs/'+f.run+'.json',reg);await assert.rejects(f.poll(),/身份/);assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,f.id);assert(!f.current().visibleExited);
});
test('new UUID without SessionStart proof and replay of lower generation are rejected',async t=>{
 const f=await fixture(t),reg=read(f.d+'/visible.json'),next=randomUUID();for(const value of [{...reg,sessionId:next},{...reg,generation:-1}]){put(f.d+'/visible.json',value);put(f.d+'/runs/'+f.run+'.json',value);await assert.rejects(f.worker.followVisibleSession(f.current(),f.state,async()=>{}));}assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,f.id);
});
test('takeover query or identity failure only skips this ACP item; sibling still starts',async t=>{
 const f=await fixture(t);f.owner.nextCleanup=Infinity;put(f.d+'/intents/'+f.sid+'.json',{acpSessionId:f.sid,agentId:'agent',pendingOptions:defaults()});put(f.d+'/intents/terminal-z.json',{acpSessionId:'terminal-z',agentId:'z',pendingOptions:defaults()});let starts=0;
 const client={...f.client,fetchAgent:async({agentId})=>agentId==='agent'?{error:'offline'}:{agent:{id:'z',provider:'terminal-claude',cwd:f.d,workspaceId:'project',persistence:{sessionId:'terminal-z'}}},createTerminal:async()=>{starts++;return {terminal:{id:'z-terminal'}};},renameTerminal:async()=>({})};await f.owner.tick(client,[],f.state,async()=>{});assert.equal(starts,1);await f.owner.drain();
});
for(const scenario of ['resume with growth','resume without growth','clear with growth','missing source with growth','replaced transcript'])test('return to a previously used UUID: '+scenario,async t=>{
 const f=await fixture(t),next=randomUUID();await f.hook('SessionEnd',f.id,{reason:'clear'});await f.hook('SessionStart',next,{source:'clear'});await f.poll();await f.hook('SessionEnd',next,{reason:'resume'});
 const source=scenario.startsWith('resume')||scenario==='replaced transcript'?'resume':scenario.startsWith('clear')?'clear':undefined;
 await f.hook('SessionStart',f.id,{source});const pending=read(f.d+'/visible.json').pendingSessionStart;
 if(scenario==='resume with growth'||scenario==='resume without growth'||scenario==='replaced transcript'){assert(pending);await f.poll();assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,next);}
 if(scenario==='replaced transcript'){fs.renameSync(f.d+'/'+f.id+'.jsonl',f.d+'/old-file');fs.writeFileSync(f.d+'/'+f.id+'.jsonl','a different and larger transcript');}
 else if(scenario!=='resume without growth')fs.appendFileSync(f.d+'/'+f.id+'.jsonl',JSON.stringify({type:'user',uuid:randomUUID(),sessionId:f.id,message:{content:'after switch'}})+'\n');
 if(scenario==='resume with growth'){await f.poll();assert.equal(f.current().currentVisible.sessionId,f.id);assert.equal(f.current().source.sessionId,f.id);const proof=read(f.d+'/visible.json').sessionStart;assert.equal(proof.source,'resume');assert(proof.resumeEvidence.endOffset>proof.resumeEvidence.startOffset);}
 else{if(pending)await f.poll();else await f.poll();assert.equal(read(f.d+'/managed/'+f.sid+'.json').claudeSessionId,next);assert(!f.current().visibleExited);}
});

test('missing terminal without a process receipt stays unknown',async t=>{const f=await fixture(t);f.client.listTerminals=async()=>({terminals:[]});await f.poll();assert(!f.current().visibleExited);});

test('current UUID prompt must not revoke an older empty-session transcript allowance',async t=>{const h=await bridgeHarness(t),empty={sessionId:randomUUID(),transcriptPath:h.dir+'/never-created.jsonl',awaitingTranscript:true};const reg={...h.reg,userPromptSeen:true,sessions:[{sessionId:h.sessionId,transcriptPath:h.file,userPromptSeen:true},empty]};h.put(h.dir+'/hidden.json',reg);h.put(h.dir+'/runs/hidden-run.json',reg);await pause(1400);assert(!h.messages.some(m=>m.params?.update?.content?.text?.includes('????????')));fs.appendFileSync(h.file,JSON.stringify(h.record('AFTER empty skipped','after-empty'))+'\n');await waitFor(()=>h.messages.some(m=>m.params?.update?.content?.text==='AFTER empty skipped'));});
