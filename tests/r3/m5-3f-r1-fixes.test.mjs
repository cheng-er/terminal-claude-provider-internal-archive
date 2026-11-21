import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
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
