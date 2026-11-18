import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {ManagedOwner,managedPath,readJson} from '../../stage/terminal-chat/managed-owner.mjs';

const sid='terminal-old-start',agentId='archived-agent',terminalId='live-terminal';

async function fixture(t){
 const parent=path.resolve('artifacts/m6');
 await fs.mkdir(parent,{recursive:true});
 const directory=await fs.mkdtemp(path.join(parent,'archived-intent-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const intent={agentId,acpSessionId:sid,activateRequest:'old-activation',recoveryRequired:false};
 const active=path.join(directory,'intents',sid+'.json'),done=path.join(directory,'intents-done',sid+'.json');
 await fs.mkdir(path.dirname(active));
 await fs.writeFile(active,JSON.stringify(intent));
 const events=[],owner=new ManagedOwner({directory,runtime:{},log:event=>events.push(event)}),state={bindings:{}};
 const agent={id:agentId,provider:'terminal-claude',cwd:directory,workspaceId:'workspace',persistence:{sessionId:sid},archivedAt:'2026-11-17T11:20:39Z'};
 const client={isConnected:true,fetches:0,async fetchAgent(){this.fetches++;return {agent};}};
 async function tick(terminals=[]){
  await owner.tick(client,terminals,state,async()=>{});
  await owner.stops.get(sid);
 }
 return {intent,active,done,events,owner,state,client,tick,file:managedPath(directory,sid)};
}

test('an archived agent with only an old startup intent converges on the first tick',async t=>{
 const f=await fixture(t);
 const stop=t.mock.method(f.owner,'stop');
 await f.tick();
 await f.tick();
 await f.tick();

 assert.deepEqual(f.events.filter(event=>event==='managed-stop-superseded'),[]);
 assert.equal(f.client.fetches,1);
 assert.equal(stop.mock.callCount(),0);
 assert.equal(await readJson(f.file),null);
 assert.equal(await readJson(f.active),null);
 assert.deepEqual(await readJson(f.done),f.intent);
});

test('an archived agent with a managed run still goes through the verified stop',async t=>{
 const f=await fixture(t);
 const binding={v:1,agentId,acpSessionId:sid,terminalId,workspaceId:'workspace',runId:'run-live',epoch:1,state:'running'};
 await fs.mkdir(path.dirname(f.file));
 await fs.writeFile(f.file,JSON.stringify(binding));
 f.state.bindings[terminalId]={agentId,runId:binding.runId,managed:true,archived:false};
 const stop=t.mock.method(f.owner,'stop',async (_client,b,terminals)=>{
  assert.equal(b.runId,binding.runId);
  assert.equal(b.terminalId,terminalId);
  assert.equal(terminals[0]?.id,terminalId);
  b.state='archived';
 });
 await f.tick([{id:terminalId,workspaceId:'workspace'}]);

 assert.equal(stop.mock.callCount(),1);
 assert.equal((await readJson(f.file)).state,'archived');
 assert.equal(f.state.bindings[terminalId].archived,true);
 assert.equal(await readJson(f.active),null);
 assert.deepEqual(await readJson(f.done),f.intent);
});
