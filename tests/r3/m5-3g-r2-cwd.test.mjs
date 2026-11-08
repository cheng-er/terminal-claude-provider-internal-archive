import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {register} from '../../stage/terminal-chat/hook/register.mjs';import {fixture} from './m5-3g-r1-fixture.mjs';
const read=f=>JSON.parse(fs.readFileSync(f)),put=(f,x)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(x));};
test('managed hooks retain launch cwd and record cd for prompt and exit',async t=>{
 const f=await fixture(t),child=f.d+'/child';await f.hook('UserPromptSubmit',f.id,{cwd:child});let r=read(f.d+'/visible.json');assert.equal(r.userPromptSeen,true);assert.equal(r.cwd,f.d);assert.equal(r.hookCwd,child);await f.hook('SessionEnd',f.id,{cwd:child,reason:'prompt_input_exit'});r=read(f.d+'/visible.json');assert.equal(r.ended,true);assert.equal(r.cwd,f.d);assert.equal(r.hookCwd,child);await f.poll();assert(!f.current().visibleExited);put(f.d+'/launch/'+f.run+'.exit.json',{runId:f.run,agentId:'agent',code:0});await f.poll();await Promise.all(f.worker.tasks.values());assert.equal(f.current().visibleExited,true);
});
test('visible clear and resume selection keep launch cwd after cd',async t=>{
 const f=await fixture(t),B=randomUUID(),child=f.d+'/child';await f.hook('SessionEnd',f.id,{cwd:child,reason:'clear'});await f.hook('SessionStart',B,{cwd:child,source:'clear'});await f.poll();assert.equal(f.current().currentVisible.sessionId,B);assert.equal(read(f.d+'/visible.json').cwd,f.d);await f.hook('SessionEnd',B,{cwd:child,reason:'resume'});await f.hook('SessionStart',f.id,{cwd:child,source:'resume'});await f.hook('SessionEnd',f.id,{cwd:child,reason:'prompt_input_exit'});await f.poll();assert.equal(f.current().currentVisible.sessionId,f.id);assert.equal(read(f.d+'/visible.json').hookCwd,child);
});
for(const kind of ['env','spec','first-start'])test('managed launch cwd source: '+kind,async t=>{
 const f=await fixture(t),regdir=f.d+'/new-registry',env={...f.env,TERMINAL_MIRROR_REGISTRY:regdir,TERMINAL_CHAT_MANAGED_RUN:'new-run'};fs.mkdirSync(regdir);if(kind==='env')env.TERMINAL_CHAT_LAUNCH_CWD=f.d;
 if(kind==='spec')put(regdir+'/launch/new-run.json',{runId:'new-run',agentId:'agent',acpSessionId:f.sid,workspaceId:'project',terminalWorkspaceId:'project',cwd:f.d});
 await f.hook('SessionStart',f.id,{cwd:f.d+'/child'},env);await f.hook('UserPromptSubmit',f.id,{cwd:f.d+'/other'},env);const r=read(regdir+'/visible.json');assert.equal(r.cwd,kind==='first-start'?f.d+'/child':f.d);assert.equal(r.hookCwd,f.d+'/other');
});
test('traditional cd preserves viewer launch title and next run uses its first directory',async t=>{
 const f=await fixture(t),dir=f.d+'/legacy',env={PASEO_TERMINAL_ID:'legacy',PASEO_WORKSPACE_ID:'project',TERMINAL_MIRROR_REGISTRY:dir},hook=(event,cwd,extra={})=>register(JSON.stringify({hook_event_name:event,session_id:f.id,transcript_path:f.d+'/'+f.id+'.jsonl',cwd,...extra}),env);
 await hook('SessionStart',f.d,{source:'startup'});await hook('UserPromptSubmit',f.d+'/child');let r=read(dir+'/legacy.json');assert.equal(r.cwd,f.d);assert.equal(path.basename(r.cwd),path.basename(f.d));assert.equal(r.hookCwd,f.d+'/child');await hook('SessionEnd',f.d+'/child',{reason:'prompt_input_exit'});const oldRun=r.runId;await hook('SessionStart',f.d+'/child',{source:'resume'});r=read(dir+'/legacy.json');assert.notEqual(r.runId,oldRun);assert.equal(r.cwd,f.d+'/child');
});
test('legacy managed registration overwritten by cd remains valid before any new hook',async t=>{
 const f=await fixture(t),r=read(f.d+'/visible.json');delete r.hookCwd;r.cwd=f.d+'/child';for(const file of [f.d+'/visible.json',f.d+'/runs/'+f.run+'.json'])put(file,r);await f.poll();assert.equal(f.current().currentVisible.sessionId,f.id);const frame=await f.worker.inspect(f.client,{...f.row.source,...f.row.target,terminalVisible:true});assert.equal(frame.processExited,false);assert.equal(read(f.d+'/managed/'+f.sid+'.json').cwd,f.d);
});
for(const field of ['runId','managedAgentId','managedSessionId','workspaceId','sessionId'])test('old cwd compatibility never relaxes '+field,async t=>{
 const f=await fixture(t),r=read(f.d+'/visible.json');delete r.hookCwd;r.cwd=f.d+'/child';r[field]='foreign';put(f.d+'/runs/'+f.run+'.json',r);await assert.rejects(f.worker.inspect(f.client,{...f.row.source,...f.row.target,terminalVisible:true}),/身份/);
});
