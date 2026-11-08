import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {bridgeHarness,waitFor,pause} from './m5-3f-bridge-harness.mjs';
const temporary=t=>{const d=fs.mkdtempSync(path.join(import.meta.dirname,'.test-3f-r1-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));};
test('owner cleanup ignores an uncommitted empty launcher receipt temp left by terminal exit',async t=>{
 const d=temporary(t),file=d+'/launch/source.exit.json.tmp';fs.mkdirSync(path.dirname(file));fs.writeFileSync(file,'');
 const o=new ManagedOwner({directory:d,runtime:{},log(){}});await o.cleanup({bindings:{}},async()=>{});assert.equal(fs.readFileSync(file,'utf8'),'');await o.drain();
});
test('one explicit recovery request stops a living hidden source and starts its replacement with the same UUID',async t=>{
 const d=temporary(t),sid='terminal-recovery',uuid=randomUUID(),intent={acpSessionId:sid,agentId:'agent',restartRequest:'restart-once',resumeRequest:'resume-once',pendingOptions:defaults()},file=d+'/managed/'+sid+'.json';
 const b={acpSessionId:sid,agentId:'agent',workspaceId:'project',terminalWorkspaceId:'background',terminalId:'old',runId:'old-run',cwd:d,state:'running',claudeSessionId:uuid,epoch:1,effectiveOptions:defaults()};
 put(d+'/intents/'+sid+'.json',intent);put(file,b);put(d+'/old.json',{managedAgentId:'agent',managedSessionId:sid,terminalId:'old',runId:'old-run',sessionId:uuid});
 put(d+'/takeover/'+sid+'.json',{v:1,key:sid,state:'failed',epoch:2,revision:10,source:{...b,sessionId:uuid},recovery:{hiddenRestartReady:true,fromSource:{terminalId:'old',runId:'old-run'}}});
 const o=new ManagedOwner({directory:d,runtime:{claudePath:process.execPath,claudeArgs:['fake-only.mjs'],hiddenTerminal:true},log(){}});o.nextCleanup=Infinity;let stopped=0,created=0;
 o.stop=async(_c,current)=>{stopped++;current.state='archived';};let present=true;
 const c={fetchAgent:async()=>({agent:{id:'agent',provider:'terminal-claude',cwd:d,workspaceId:'project',persistence:{sessionId:sid}}}),listTerminals:async()=>({terminals:present?[{id:'old',workspaceId:'background'}]:[]}),createWorkspace:async()=>({workspace:{id:'background'}}),createTerminal:async()=>{created++;return {terminal:{id:'new'}};},renameTerminal:async()=>({})},state={bindings:{old:{agentId:'agent',runId:'old-run',managed:true}}};
 await o.tick(c,[{id:'old',workspaceId:'background'}],state,async()=>{});await Promise.all(o.stops.values());
 assert.equal(stopped,1);await o.tick(c,[{id:'old',workspaceId:'background'}],state,async()=>{});assert.equal(created,0);assert.equal(JSON.parse(fs.readFileSync(file)).state,'archived');assert(!JSON.parse(fs.readFileSync(file)).lastRestartRequest);
 present=false;await o.tick(c,[{id:'old',workspaceId:'background'}],state,async()=>{});await o.drain();assert.equal(created,1,'the SAME request must start after its stop, even with a stale tick snapshot');
 const current=JSON.parse(fs.readFileSync(file)),job=JSON.parse(fs.readFileSync(d+'/launch/'+current.runId+'.json'));assert.equal(current.state,'starting');assert.equal(current.lastRestartRequest,intent.restartRequest);assert.equal(job.args[job.args.indexOf('--resume')+1],uuid);assert.equal(job.args.filter(x=>x==='--add-dir').length,1);
});
test('a takeover gate arriving after durable writing rolls back memory AND disk before any paste',async t=>{
 const d=temporary(t),file=d+'/transcript.jsonl';fs.writeFileSync(file,'');put(d+'/terminal.json',{managedSessionId:'terminal-test'});let writes=0,armed=false;
 const q=new DeliveryQueue({directory:d,terminalId:'terminal',runId:'run',inspect:async()=>({ready:true,sessionId:'uuid',transcriptPath:file}),write:async()=>writes++,emit(){}});t.after(()=>q.close());
 q.kick=()=>{};const e=q.enqueue({messageId:'race',prompt:[{type:'text',text:'never pasted'}]})[0],save=q.save.bind(q);
 // Deterministically model a second process creating the gate immediately after save(writing).
 q.save=(...args)=>{const value=save(...args);if(e.state==='writing'&&!armed){armed=true;put(d+'/takeover/terminal-test.json',{v:1,key:'terminal-test',state:'requested',source:{runId:'run'},operation:'takeover'});}return value;};
 await q.step();assert(armed);assert.equal(writes,0);assert.equal(e.state,'queued');assert.equal(JSON.parse(fs.readFileSync(q.file)).entries[0].state,'queued');
});
test('bridge reports the same failure text again for a NEW takeover event, once per event',async t=>{
 const h=await bridgeHarness(t),notice='接管中断，无法确认终端状态。请输入 /restart-terminal 恢复对话（会保留上下文）。';
 const row={v:1,key:h.sid,state:'failed',operation:'operation',epoch:2,revision:1,source:{runId:'hidden-run'},failure:{notice}};
 h.put(h.dir+'/takeover/'+h.sid+'.json',row);const count=()=>h.messages.filter(m=>m.params?.update?.content?.text===notice).length;
 await waitFor(()=>count()===1);h.put(h.dir+'/takeover/'+h.sid+'.json',{...row,revision:2});await pause(600);assert.equal(count(),1);
 h.put(h.dir+'/takeover/'+h.sid+'.json',{...row,epoch:3,revision:3});await pause(600);assert.equal(count(),1);
 h.put(h.dir+'/takeover/'+h.sid+'.json',{...row,epoch:3,revision:4,failure:{id:'new-failure-event',notice}});await waitFor(()=>count()===2);await pause(600);assert.equal(count(),2);
});
