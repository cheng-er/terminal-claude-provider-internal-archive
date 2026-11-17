import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';

const MCP_STOP_WAIT_LIMIT_MS=10*60*1000;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture(){
 const directory=path.resolve('artifacts/m6/stop-wait-'+randomUUID()),sid='terminal-stopwait';
 for(const sub of ['native-send-receipts/'+sid,'intents','managed'])await fs.mkdir(path.join(directory,sub),{recursive:true});
 const file=path.join(directory,'managed',sid+'.json');
 await fs.writeFile(file,JSON.stringify({v:1,agentId:'actor',acpSessionId:sid,runId:'run-one',epoch:1,state:'running',terminalId:'term-1',workspaceId:'workspace',pendingOptions:{}}));
 await fs.writeFile(path.join(directory,'intents',sid+'.json'),JSON.stringify({agentId:'actor',acpSessionId:sid}));
 return {directory,sid,file};
}
async function mcpReceipt(f){
 const row={version:1,channel:'mcp',attemptId:randomUUID(),sessionId:f.sid,agentId:'actor',runId:'run-one',epoch:1,generation:'open:1',requestRef:'req-'+randomUUID(),httpMethod:'POST',rpcMethod:'tools/call',ownerPid:process.pid,phase:'in-flight',startedAt:new Date().toISOString()};
 await fs.writeFile(path.join(f.directory,'native-send-receipts',f.sid,row.attemptId+'.json'),JSON.stringify(row));
 return row;
}
const complete=async(f,row)=>fs.writeFile(path.join(f.directory,'native-send-receipts',f.sid,row.attemptId+'.json'),JSON.stringify({...row,phase:'complete',result:'mcp-complete',evidence:{kind:'rpc-result',httpStatus:200,rpcId:1,responseBytes:2},finishedAt:new Date().toISOString()}));
function client(){
 const calls={kills:0};
 return {calls,isConnected:true,
  fetchAgent:async()=>({agent:{id:'actor',provider:'terminal-claude',cwd:'C:/work',workspaceId:'workspace',persistence:{sessionId:'terminal-stopwait'},archivedAt:'2026-11-16T00:00:00.000Z'}}),
  listTerminals:async()=>({terminals:[{id:'term-1',workspaceId:'workspace'}]}),
  killTerminal:async()=>{calls.kills++;return {};}};
}
function owner(f,events,now=()=>Date.now()){
 const log=(event,details={})=>events.push({event,details});
 log.count=(event,key,details={})=>events.push({event,details,count:true,key});
 const o=new ManagedOwner({directory:f.directory,runtime:{},log});
 o.nextCleanup=Infinity;o.now=now;o.takeover.poll=async()=>false;
 return o;
}
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));

test('archive during a live MCP call shows one waiting notice and schedules no stop round',async()=>{
 const f=await fixture(),events=[],row=await mcpReceipt(f),o=owner(f,events),c=client(),state={bindings:{}},save=async()=>{};
 await o.tick(c,[{id:'term-1',workspaceId:'workspace'}],state,save);
 const b=await read(f.file);
 assert.equal(b.notice?.kind,'stop-waiting-mcp');
 assert.match(b.notice.text,/工具调用/);
 assert.match(b.notice.text,/归档/);
 assert.match(b.notice.text,/打开终端/);
 assert.equal(b.stopWait?.attemptId,row.attemptId);
 assert.equal(o.stops.size,0);
 assert.equal(o.pendingStops.size,0);
 assert.equal(o.mcpStopWaits.size,1);
 assert.equal(events.filter(e=>e.event==='managed-stop-mcp-wait').length,1);
 assert.equal(events.filter(e=>e.event==='managed-stop-blocked').length,0);
 assert.equal(events.filter(e=>e.event==='managed-stop-retry').length,0);
 const noticeId=b.notice.id;
 await o.tick(c,[{id:'term-1',workspaceId:'workspace'}],state,save);
 const again=await read(f.file);
 assert.equal(again.notice?.id,noticeId);
 assert.equal(events.filter(e=>e.event==='managed-stop-mcp-wait').length,1);
 assert.equal((await fs.stat(path.join(f.directory,'native-send-receipts',f.sid,row.attemptId+'.json')).then(()=>true)),true);
});

test('a settled MCP call lets the deferred archive finish and is logged',async()=>{
 const f=await fixture(),events=[],row=await mcpReceipt(f),o=owner(f,events),c=client(),state={bindings:{}},save=async()=>{};
 await o.tick(c,[{id:'term-1',workspaceId:'workspace'}],state,save);
 let stopped=0;o.stop=async(_client,b)=>{stopped++;b.state='archived';};
 await complete(f,row);
 await o.tick(c,[{id:'term-1',workspaceId:'workspace'}],state,save);
 for(let i=0;i<100&&o.stops.size;i++)await pause(20);
 const b=await read(f.file);
 assert.equal(stopped,1);
 assert.equal(b.state,'archived');
 assert.equal(b.notice,undefined);
 assert.equal(b.stopWait,undefined);
 assert.equal(events.filter(e=>e.event==='managed-stop-mcp-wait-settled').length,1);
 assert.equal(events.filter(e=>e.event==='managed-stop-mcp-wait-finished').length,1);
 assert.equal(c.calls.kills,0);
});

test('an MCP call over the ten minute limit persists a diagnostic and keeps waiting',async()=>{
 const f=await fixture(),events=[];let now=Date.parse('2026-11-16T00:00:00.000Z');
 const row=await mcpReceipt(f),o=owner(f,events,()=>now),c=client(),state={bindings:{}},save=async()=>{};
 await o.tick(c,[{id:'term-1',workspaceId:'workspace'}],state,save);
 now+=MCP_STOP_WAIT_LIMIT_MS+1;
 await o.tick(c,[{id:'term-1',workspaceId:'workspace'}],state,save);
 const b=await read(f.file),rowNow=await read(path.join(f.directory,'native-send-receipts',f.sid,row.attemptId+'.json'));
 assert.match(b.notice.text,/超过 10 分钟/);
 assert.match(b.notice.text,/running/);
 assert.equal(b.stopWait.overLimit,true);
 assert.equal(b.stopWait.state,'running');
 assert.equal(rowNow.phase,'in-flight');
 assert.equal(o.stops.size,0);
 assert.equal(c.calls.kills,0);
 assert.equal(events.filter(e=>e.event==='managed-stop-mcp-wait-over').length,1);
});

test('the ten minute fallback is an explicit exported constant',async()=>{
 const mod=await import('../../stage/terminal-chat/managed-owner.mjs');
 assert.equal(mod.MCP_STOP_WAIT_LIMIT_MS,10*60*1000);
});

test('the waiting notice reaches the bridge notification event',async()=>{
 const {managedNoticeEvent}=await import('../../stage/terminal-chat/managed-notice.mjs');
 const event=managedNoticeEvent({state:'running',notice:{id:'stop-waiting-mcp:test',kind:'stop-waiting-mcp',text:'Claude 正在等一个工具调用返回（tools/call），结束后会自动完成归档；如需立刻结束，可打开终端手动处理。'}});
 assert.equal(event?.id,'stop-waiting-mcp:test');
 assert.match(event.text,/工具调用/);
});

test('scheduleStop defers for takeover and agent-deleted callers too',async()=>{
 const f=await fixture(),events=[],row=await mcpReceipt(f),o=owner(f,events),c=client();
 const {bookkeepingLease}=await import('../../stage/terminal-chat/recovery-access.mjs');
 const b=await read(f.file);
 await bookkeepingLease(f.directory,f.sid,async lease=>{
  o.scheduleStop(c,b,[{id:'term-1',workspaceId:'workspace'}],{bindings:{}},async()=>{},{agentId:'actor',acpSessionId:f.sid},f.file,true,{lease});
 });
 let saved;
 for(let i=0;i<100;i++){saved=await read(f.file);if(saved.notice)break;await pause(10);}
 assert.equal(saved.notice?.kind,'stop-waiting-mcp');
 assert.equal(saved.stopWait?.attemptId,row.attemptId);
 assert.equal(o.pendingStops.size,0);
 assert.equal(o.stops.size,0);
});
