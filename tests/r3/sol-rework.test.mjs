import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {ManagedOwner,managedPath} from '../../stage/terminal-chat/managed-owner.mjs';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
const make=()=>{const directory=fs.mkdtempSync(path.join(import.meta.dirname,'tmp/sol-'));return {directory,runtime:{claudePath:process.execPath},log(){}};};
const put=(file,data)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(data));};
const old=days=>new Date(Date.now()-days*86400000).toISOString();
const state=()=>({bindings:{}});
test('unarchived stopped and failed records survive indefinitely; archived retention is 90 days',async()=>{
 const e=make(),o=new ManagedOwner(e);
 for(const [id,status,days]of [['stopped','stopped',200],['failed','start-failed',200],['recent','archived',8],['expired','archived',91]])put(managedPath(e.directory,'terminal-'+id),{state:status,terminalAt:old(days)});
 await o.cleanup(state(),async()=>{});
 for(const id of ['stopped','failed','recent'])assert(fs.existsSync(managedPath(e.directory,'terminal-'+id)),id);
 assert(!fs.existsSync(managedPath(e.directory,'terminal-expired')));
});
test('archive cap keeps newest 500 by archive time, regardless of filenames',async()=>{
 const e=make(),o=new ManagedOwner(e);
 for(let i=0;i<502;i++)put(managedPath(e.directory,'terminal-'+String(502-i).padStart(3,'0')),{state:'archived',terminalAt:new Date(Date.now()-i*1000).toISOString()});
 await o.cleanup(state(),async()=>{});assert.equal(fs.readdirSync(e.directory+'/managed').length,500);
 assert(!fs.existsSync(managedPath(e.directory,'terminal-001')));assert(!fs.existsSync(managedPath(e.directory,'terminal-002')));
});
test('open then cleanup then message resumes same Claude UUID even for expired archived record',async()=>{
 const e=make(),sid='terminal-'+randomUUID(),sessionId=randomUUID(),agentId='sol-agent';process.env.PASEO_AGENT_ID=agentId;
 put(e.directory+'/runtime.json',{managedEnabled:true});
 put(managedPath(e.directory,sid),{agentId,acpSessionId:sid,state:'archived',nativeArchived:true,terminalAt:old(100),claudeSessionId:sessionId,pendingOptions:defaults(),cwd:e.directory,workspaceId:'w',epoch:1});
 const bridge=new ManagedBridge({directory:e.directory,runtimeFile:e.directory+'/runtime.json',log(){}});await bridge.open(sid,e.directory,true);
 const o=new ManagedOwner(e);await o.cleanup(state(),async()=>{});assert(fs.existsSync(managedPath(e.directory,sid)));
 await bridge.requestResume();let job;
 const c={listTerminals:async()=>({terminals:[]}),fetchAgent:async()=>({agent:{id:agentId,provider:'terminal-claude',persistence:{sessionId:sid},cwd:e.directory,workspaceId:'w'}}),createTerminal:async()=>{job=JSON.parse(fs.readFileSync(e.directory+'/launch/'+JSON.parse(fs.readFileSync(managedPath(e.directory,sid))).runId+'.json'));return {terminal:{id:'t'}};},renameTerminal:async()=>({})};
 await o.tick(c,[],state(),async()=>{});assert.deepEqual(job.args.slice(-2),['--resume',sessionId]);
});
test('loaded intent with missing recovery record cannot silently start; explicit restart can',async()=>{
 const e=make(),sid='terminal-'+randomUUID(),agentId='sol-agent';process.env.PASEO_AGENT_ID=agentId;
 put(e.directory+'/runtime.json',{managedEnabled:true});put(e.directory+'/intents-done/'+sid+'.json',{agentId,acpSessionId:sid,pendingOptions:defaults()});
 const bridge=new ManagedBridge({directory:e.directory,runtimeFile:e.directory+'/runtime.json',log(){}});await bridge.open(sid,e.directory,true);await bridge.requestResume();
 const o=new ManagedOwner(e);let creates=0;
 const c={listTerminals:async()=>({terminals:[]}),fetchAgent:async()=>({agent:{id:agentId,provider:'terminal-claude',persistence:{sessionId:sid},cwd:e.directory,workspaceId:'w'}}),createTerminal:async()=>{creates++;return {terminal:{id:'t'}};},renameTerminal:async()=>({})};
 await o.tick(c,[],state(),async()=>{});assert.equal(creates,0);assert.equal(JSON.parse(fs.readFileSync(managedPath(e.directory,sid))).state,'recovery-missing');
 await bridge.requestResume({restart:true});await o.tick(c,[],state(),async()=>{});assert.equal(creates,1);
});
test('option notice is readable, no-op silent, reverting pending choice explained',async()=>{
 const e=make(),sid='terminal-'+randomUUID(),agentId='sol-agent';process.env.PASEO_AGENT_ID=agentId;const v={...defaults(),effort:'low'};
 put(e.directory+'/runtime.json',{managedEnabled:true});put(managedPath(e.directory,sid),{agentId,state:'running',effectiveOptions:v,pendingOptions:v});
 const bridge=new ManagedBridge({directory:e.directory,runtimeFile:e.directory+'/runtime.json',log(){}});await bridge.open(sid,e.directory,true);
 assert.equal((await bridge.set('effort','low')).notice,undefined);
 assert.equal((await bridge.set('effort','high')).notice,'思考强度：high（下一条消息生效，当前 low）');
 assert.equal((await bridge.set('effort','low')).notice,'思考强度：low（已取消待生效的改动，当前 low）');
 assert.equal((await bridge.set('effort','low')).notice,undefined);
});
test('deleted agent requires two misses >=10 seconds apart; errors reset misses; stop before intent removal',async()=>{
 const e=make(),sid='terminal-'+randomUUID();put(e.directory+'/intents/'+sid+'.json',{agentId:'a',acpSessionId:sid,pendingOptions:defaults()});put(managedPath(e.directory,sid),{agentId:'a',acpSessionId:sid,state:'running',terminalId:'t',runId:'r'});
 const o=new ManagedOwner(e);let now=100000,stops=0,release;const gate=new Promise(r=>release=r);o.now=()=>now;o.stop=async(_c,b)=>{stops++;assert(fs.existsSync(e.directory+'/intents/'+sid+'.json'));await gate;b.state='archived';};
 const c={listTerminals:async()=>({terminals:[]}),fetchAgent:async()=>({agent:null})};await o.tick(c,[],state(),async()=>{});assert(fs.existsSync(e.directory+'/intents/'+sid+'.json'));
 now+=9999;await o.tick(c,[],state(),async()=>{});assert.equal(stops,0);
 c.fetchAgent=async()=>{throw Error('daemon offline');};now+=1;await o.tick(c,[],state(),async()=>{});
 c.fetchAgent=async()=>({agent:null});await o.tick(c,[],state(),async()=>{});assert.equal(stops,0);
 now+=10000;await o.tick(c,[],state(),async()=>{});assert.equal(stops,1);assert(fs.existsSync(e.directory+'/intents/'+sid+'.json'));
 release();await o.drain();assert(!fs.existsSync(e.directory+'/intents/'+sid+'.json'));assert.equal(JSON.parse(fs.readFileSync(managedPath(e.directory,sid))).state,'archived');
});
