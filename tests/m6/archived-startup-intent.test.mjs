import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ManagedOwner,managedPath,readJson} from '../../stage/terminal-chat/managed-owner.mjs';

const sid='terminal-old-start',agentId='archived-agent',terminalId='live-terminal';

async function fixture(t,{mcp}={}){
 const parent=path.resolve('artifacts/m6');
 await fs.mkdir(parent,{recursive:true});
 const directory=await fs.mkdtemp(path.join(parent,'archived-intent-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const intent={agentId,acpSessionId:sid,activateRequest:'old-activation',recoveryRequired:false};
 const active=path.join(directory,'intents',sid+'.json'),done=path.join(directory,'intents-done',sid+'.json');
 await fs.mkdir(path.dirname(active));
 await fs.writeFile(active,JSON.stringify(intent));
 const events=[],owner=new ManagedOwner({directory,runtime:{},mcp,log:event=>events.push(event)}),state={bindings:{}};
 let now=1000;
 owner.now=()=>now;
 owner.nextCleanup=Infinity;
 const agent={id:agentId,provider:'terminal-claude',cwd:directory,workspaceId:'workspace',persistence:{sessionId:sid},archivedAt:'2026-11-17T11:20:39Z'};
 const client={isConnected:true,fetches:0,async fetchAgent(){this.fetches++;return {agent};}};
 async function tick(terminals=[]){
  await owner.tick(client,terminals,state,async()=>{});
  await owner.stops.get(sid);
 }
 async function advance(ms){now+=ms;await tick();}
 return {directory,intent,active,done,events,owner,state,client,tick,advance,file:managedPath(directory,sid)};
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

test('persistent destination errors back off, retain the intent, and recover after the obstruction clears',async t=>{
 const f=await fixture(t),obstruction=path.dirname(f.done);
 await fs.writeFile(obstruction,'not a directory');
 await f.tick();
 await f.advance(500);
 await f.advance(499);
 assert.equal(f.client.fetches,1);
 assert.deepEqual(await readJson(f.active),f.intent);
 assert.equal(await readJson(f.done).catch(error=>{if(error.code!=='ENOTDIR')throw error;return null;}),null);
 assert.equal(await readJson(f.file),null);

 await f.advance(1);
 assert.equal(f.client.fetches,2);
 assert.deepEqual(f.events,['managed-intent-archive-deferred']);
 for(const delay of [2000,4000,8000,16000,30000])await f.advance(delay);
 assert.equal(f.client.fetches,7);
 assert.deepEqual(f.events,['managed-intent-archive-deferred']);

 await fs.unlink(obstruction);
 await f.advance(29999);
 assert.equal(f.client.fetches,7);
 await f.advance(1);
 assert.equal(f.client.fetches,8);
 assert.deepEqual(await readJson(f.done),f.intent);
 assert.equal(await readJson(f.active),null);
 assert.deepEqual(f.events,['managed-intent-archive-deferred','managed-intent-archive-recovered']);
 await fs.writeFile(f.active,JSON.stringify(f.intent));
 await f.tick();
 assert.equal(f.client.fetches,9,'successful archive clears the retry state');
});

test('new activation and changed intent each bypass a pending archive retry',async t=>{
 const f=await fixture(t),obstruction=path.dirname(f.done);
 await fs.writeFile(obstruction,'not a directory');
 await f.tick();

 const newActivation={...f.intent,activateRequest:'new-activation'};
 await fs.writeFile(f.active,JSON.stringify(newActivation));
 await f.tick();
 assert.equal(f.client.fetches,2,'a new activation is processed before the previous deadline');
 assert.deepEqual(await readJson(f.active),newActivation);

 await fs.unlink(obstruction);
 const changed={...newActivation,optionsRevision:2};
 await fs.writeFile(f.active,JSON.stringify(changed));
 await f.tick();
 assert.equal(f.client.fetches,3,'an edit to the same activation is processed immediately');
 assert.deepEqual(await readJson(f.done),changed);
 assert.equal(await readJson(f.active),null);
});

test('pending MCP receipts defer archive without a managed record and settle under fresh validation',async t=>{
 const authority=[],f=await fixture(t,{mcp:{revokeAuthority:sid=>authority.push(sid)}});
 const receipts=path.join(f.directory,'native-send-receipts',sid);
 await fs.mkdir(receipts,{recursive:true});
 async function receipt(){
  const row={version:1,channel:'mcp',attemptId:randomUUID(),sessionId:sid,agentId,runId:'old-run',epoch:1,generation:'open:1',requestRef:'req-'+randomUUID(),httpMethod:'POST',rpcMethod:'tools/call',ownerPid:process.pid,phase:'in-flight'};
  const file=path.join(receipts,row.attemptId+'.json');
  await fs.writeFile(file,JSON.stringify(row));
  return {row,file};
 }
 async function complete({row,file}){
  await fs.writeFile(file,JSON.stringify({...row,phase:'complete',result:'mcp-complete',evidence:{kind:'rpc-result',httpStatus:200,rpcId:1,responseBytes:2},finishedAt:new Date().toISOString()}));
 }
 const first=await receipt(),stop=t.mock.method(f.owner,'stop');
 await f.tick();
 await f.advance(500);
 await f.advance(499);
 assert.equal(f.client.fetches,1);
 assert.deepEqual(f.events,['managed-intent-archive-deferred']);
 assert.deepEqual(await readJson(first.file),first.row);
 assert.deepEqual(await readJson(f.active),f.intent);
 assert.equal(await readJson(f.done),null);
 assert.equal(await readJson(f.file),null);
 assert.deepEqual(authority,[]);

 await f.advance(1);
 assert.equal(f.client.fetches,2);
 assert.deepEqual(f.events,['managed-intent-archive-deferred']);
 await complete(first);
 const second=await receipt();
 await f.advance(2000);
 assert.equal(f.client.fetches,3);
 assert.deepEqual(f.events,['managed-intent-archive-deferred','managed-intent-archive-deferred']);
 assert.deepEqual(await readJson(second.file),second.row);
 assert.equal(await readJson(f.file),null);
 assert.deepEqual(authority,[]);

 await complete(second);
 await f.advance(999);
 assert.equal(await readJson(f.done),null);
 await f.advance(1);
 assert.equal(f.client.fetches,4,'settlement rechecks the archived agent before the rename');
 assert.equal((await readJson(second.file)).phase,'complete');
 assert.deepEqual(await readJson(f.done),f.intent);
 assert.equal(await readJson(f.active),null);
 assert.equal(await readJson(f.file),null);
 assert.deepEqual(authority,[sid]);
 assert.equal(stop.mock.callCount(),0);
 assert.equal(f.events.at(-1),'managed-intent-archive-recovered');
});

test('a blocked intents-done directory at startup defers the intent while retention reports once',async t=>{
 const f=await fixture(t),obstruction=path.dirname(f.done);
 f.owner.nextCleanup=0;
 await fs.writeFile(obstruction,'not a directory');
 await f.tick();
 await f.advance(500);
 assert.equal(f.client.fetches,1);
 assert.deepEqual(f.events,['managed-cleanup-blocked','managed-intent-archive-deferred']);
 assert.deepEqual(await readJson(f.active),f.intent);

 await fs.unlink(obstruction);
 await f.advance(500);
 assert.deepEqual(await readJson(f.done),f.intent);
 assert.equal(await readJson(f.active),null);
});
