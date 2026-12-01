import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import vm from 'node:vm';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {PLUGIN_GRACE_MS} from '../../stage/terminal-chat/shared/close-budgets.mjs';
const root=path.resolve(import.meta.dirname,'../..');
const source=fs.readFileSync(path.join(root,'stage/terminal-chat/bridge.mjs'),'utf8').replaceAll('\r\n','\n');
function slice(text,from,to){
 const start=text.indexOf(from),end=text.indexOf(to,start);
 assert.ok(start>=0&&end>start,from);
 return text.slice(start,end);
}
const writer=slice(source,'const acpFrame=',"process.stdout.on('error'");
const switchSession=slice(source,'function switchSession(','function selectRun(');
const selectRun=slice(source,'function selectRun(','async function deliverManagedNotice(');
const flushExit=slice(source,'async function flushBeforeExit(','async function exitOnError(');
const start=source.indexOf('let queue=Promise.resolve(),cancelEpoch=0,currentPrompt;');
const end=source.indexOf('\n});',source.indexOf('if(!fatalExit)process.exit(closeCode);',start));
assert.ok(start>=0&&end>start);
const scheduler=source.slice(start,end+4);
const flush=async()=>{for(let i=0;i<6;i++)await new Promise(setImmediate);};
const gate=()=>Promise.withResolvers();
const reply=(id,result)=>({jsonrpc:'2.0',id,result});
const stale=id=>({jsonrpc:'2.0',id,error:{code:-32603,message:'STALE_SESSION',data:{code:'STALE_SESSION'}}});
const historyFrame={jsonrpc:'2.0',method:'session/update',params:{sessionId:'terminal-b',update:{content:{type:'text',text:'B-FIXTURE-HISTORY'}}}};
const line=(id,method,sessionId,rest={})=>JSON.stringify({jsonrpc:'2.0',id,method,params:{sessionId,...rest}});
function fixture(){
 const events=[],callbacks={};
 const makeSession=(id,managed)=>{
  const ctx={sessionId:id,retired:false,requests:{pending:null,unanswered:new Set()},localOutputs:new Map(),deferredTools:new Map(),readerTasks:new Map(),
   reader:{async close(){}},childReader:{async close(){}},managed:managed??{directMcp:true,historyBinding:null,loadedBinding:null,runtime:{hiddenTerminal:true},options:{},
    async open(sid){this.loadedBinding={sid};return {sid};},async closeDirect(){events.push('close');},
    async binding(){return {};},async hasPendingOptions(){return false;},async finishPrompt(){}}};
  ctx.delivery={enqueue(_p,requestId){return [{id:'entry-'+requestId}];},async close(){}};
  ctx.activity={open(){},async cancel(){},async close(){}};
  return ctx;
 };
 const box={
  performance,PLUGIN_GRACE_MS,detached:false,clearForeground(){},
  makeSession,currentSession:null,managedTimer:null,fatalExit:false,retiredMirror:false,nativeCommands:null,currentPrompt:undefined,
  promptRun(ctx){while(ctx.successor)ctx=ctx.successor;return ctx;},
  registrationPath:(_directory,terminal,run)=>terminal+'/'+run,directory:'fixture',emitUpdate(){},
  async rejectsOpen(){return false;},enableProcessLog(){},log(){},acpSummary:m=>({id:m.id}),closePermissionRun(){},
  answerPermission(){},announceMcpWait(){},watchManaged(){},async pollManaged(){},
  clearTimeout,clearInterval,setTimeout,AbortController,resumeGuard:{loaded(){},intercept:()=>false},
  parseMessage:body=>({body}),routeCommand:()=>null,forwardNotice:()=>null,
  async readyManaged(ctx){return {ctx};},throwIfCancelled(signal){if(signal?.aborted)throw Error('cancelled');},
  async runSessionWork(_ctx,work){return work();},directOpenError:err=>err.code??err.message,exitOnError(error){throw error;},
  async replayLoadHistory(ctx){if(ctx.sessionId==='terminal-b')box.sendValue(ctx,historyFrame);},
  sink:{flushCounts:async()=>{}},
  process:{argv:[],env:{},stdin:{},stdout:{write(frame,cb){events.push(JSON.parse(frame));cb?.();}},exit(code){events.push('exit:'+code);}},
  readline:{createInterface:()=>({on(name,fn){callbacks[name]=fn;return this;}})},
 };
 box.currentSession=makeSession('terminal-a');
 vm.runInNewContext(writer+'\nconst result=(ctx,id,value)=>send(ctx,{jsonrpc:"2.0",id,result:value});\n'+flushExit+switchSession+selectRun+scheduler+'\nthis.sendValue=send;this.selectRun=selectRun;',box);
 return {events,box,send(id,method,sid,params){callbacks.line(line(id,method,sid,params));},eof(){return callbacks.close();}};
}
function stuckWorker(){
 const entered=gate(),release=gate(),pauses=[];
 const queue={running:false,timer:null,receiptTimers:new Map(),state:{entries:[]},resumeQueue(){},log(){},
  async step(){await release.promise;},
  pauseQueue(){entered.resolve();const paused=DeliveryQueue.prototype.pauseQueue.call(this);pauses.push(paused);return paused;},
  close(){return DeliveryQueue.prototype.close.call(this);}};
 const worker=DeliveryQueue.prototype.run.call(queue);
 return {queue,entered:entered.promise,worker,async release(){release.resolve();await worker;await Promise.all(pauses);await flush();}};
}
function stuckActivity(stuck,extra={}){
 stuck.queue.state.entries.push({id:'entry-active',state:'queued'});
 const activity=new Activity({queue:stuck.queue,formal:true,result(){},emit(){},log(){},...extra});
 activity.open('turn-active',['entry-active']);
 return activity;
}
function runSwitch(box,ctx){
 ctx.runId??='run-a';ctx.terminalId??='terminal';
 return box.selectRun(ctx,{terminalId:'terminal',runId:'run-b',effectiveOptions:{}});
}
const settledWithin=(promise,ms)=>Promise.race([promise.then(()=>true),delay(ms).then(()=>false)]);

for(const id of [1,undefined]){
 const kind=id===undefined?'an unnumbered':'a numbered';
 test('R7-1 '+kind+' cancel of a switched-away session is settled at the switch and never holds EOF on the old delivery worker',{timeout:6000},async()=>{
  const f=fixture(),old=f.box.currentSession,stuck=stuckWorker();
  old.activity=stuckActivity(stuck);old.delivery=stuck.queue;
  f.send(id,'session/cancel','terminal-a');await stuck.entered;
  f.send(2,'session/load','terminal-b');await flush();
  const atSwitch=f.events.slice();
  const closing=f.eof();
  const closed=await settledWithin(closing,1500);
  const beforeRelease=f.events.slice(),running=stuck.queue.running;
  await stuck.release();await closing;await flush();
  console.log(JSON.stringify({case:kind+' switched-away cancel',atSwitch,closed,running,beforeRelease,events:f.events}));
  const expected=[...(id===undefined?[]:[stale(1)]),historyFrame,reply(2,{sid:'terminal-b'})];
  assert.equal(running,true);
  assert.deepEqual(atSwitch,expected);
  assert.equal(closed,true,'EOF must not wait for the delivery worker of a retired context');
  assert.deepEqual(beforeRelease,[...expected,'exit:0']);
  assert.deepEqual(f.events,beforeRelease);
 });
}

test('R7-1 a numbered cancel of a replaced run gets one stale reply at the run switch and EOF does not wait for the old worker',{timeout:6000},async()=>{
 const f=fixture(),first=f.box.currentSession,stuck=stuckWorker();
 first.activity=stuckActivity(stuck);first.delivery=stuck.queue;
 f.send(1,'session/cancel','terminal-a');await stuck.entered;
 const next=runSwitch(f.box,first);await flush();
 const atSwitch=f.events.slice();
 const closing=f.eof();
 const closed=await settledWithin(closing,1500);
 const beforeRelease=f.events.slice();
 await stuck.release();await closing;await flush();
 console.log(JSON.stringify({case:'replaced run cancel',atSwitch,closed,beforeRelease,events:f.events}));
 assert.equal(f.box.currentSession,next);
 assert.notEqual(next,first);
 assert.deepEqual(atSwitch,[stale(1)]);
 assert.equal(closed,true);
 assert.deepEqual(beforeRelease,[stale(1),'exit:0']);
 assert.deepEqual(f.events,beforeRelease,'the old cancel must not be answered a second time after its worker ends');
});

test('R7-1 an unnumbered cancel of the current session is not part of the EOF wait',{timeout:6000},async()=>{
 const f=fixture(),ctx=f.box.currentSession,stuck=stuckWorker();
 ctx.activity=stuckActivity(stuck);
 f.send(undefined,'session/cancel','terminal-a');await stuck.entered;
 const closing=f.eof();
 const closed=await settledWithin(closing,1500);
 const beforeRelease=f.events.slice();
 await stuck.release();await closing;await flush();
 console.log(JSON.stringify({case:'current unnumbered cancel',closed,beforeRelease,events:f.events}));
 assert.equal(closed,true);
 assert.deepEqual(beforeRelease,['exit:0']);
 assert.deepEqual(f.events,beforeRelease);
});

test('R7-1 EOF waits for a stuck numbered cancel of the current session only up to the Activity stop timeout',{timeout:6000},async()=>{
 const f=fixture(),ctx=f.box.currentSession,stuck=stuckWorker();
 ctx.activity=stuckActivity(stuck,{stopTimeoutMs:400});
 f.send(1,'session/cancel','terminal-a');await stuck.entered;
 const began=Date.now();
 const closing=f.eof();
 await delay(100);
 const early=f.events.slice();
 const closed=await settledWithin(closing,2500);
 const elapsed=Date.now()-began;
 const beforeRelease=f.events.slice();
 await stuck.release();await closing;await flush();
 console.log(JSON.stringify({case:'current numbered cancel bound',early,closed,elapsed,beforeRelease,events:f.events}));
 assert.deepEqual(early,[]);
 assert.equal(closed,true);
 assert.ok(elapsed>=350,'EOF closed after '+elapsed+' ms, before the stop timeout');
 assert.deepEqual(beforeRelease,[{jsonrpc:'2.0',id:1,error:{code:-32603,message:'停止请求未完成，请先核对当前回复。'}},'exit:0']);
 assert.deepEqual(f.events,beforeRelease,'the late cancel completion must not answer again');
});

test('R7-1 a current-session numbered cancel that finishes within the stop timeout keeps its normal reply before close',{timeout:6000},async()=>{
 const f=fixture(),ctx=f.box.currentSession,stuck=stuckWorker();
 ctx.activity=stuckActivity(stuck,{stopTimeoutMs:2000});
 f.send(1,'session/cancel','terminal-a');await stuck.entered;
 const closing=f.eof();
 await delay(100);
 const early=f.events.slice();
 await stuck.release();
 const closed=await settledWithin(closing,1500);
 await flush();
 console.log(JSON.stringify({case:'current numbered cancel in time',early,closed,events:f.events}));
 assert.deepEqual(early,[]);
 assert.equal(closed,true);
 assert.deepEqual(f.events,[reply(1,{}),'exit:0']);
});

test('R7-1 production topology with shared stuck delivery worker bounds normal EOF, settles writing entry honestly and never answers twice',{timeout:6000},async()=>{
 const f=fixture(),ctx=f.box.currentSession,stuck=stuckWorker(),settled=[];
 stuck.queue.state.entries.push({id:'entry-writing',state:'writing'});
 stuck.queue.settle=(entry,state,reason)=>{entry.state=state;settled.push({id:entry.id,state,reason});};
 ctx.activity=stuckActivity(stuck,{stopTimeoutMs:400});
 ctx.delivery=stuck.queue;
 f.send(1,'session/cancel','terminal-a');await stuck.entered;
 const began=Date.now();
 const closing=f.eof();
 await delay(100);
 const early=f.events.slice();
 const closed=await settledWithin(closing,2500);
 const elapsed=Date.now()-began;
 const beforeRelease=f.events.slice();
 await stuck.release();await closing;await flush();
 assert.deepEqual(early,[]);
 assert.equal(closed,true,'normal EOF must settle within bounded close budget when shared delivery worker is stuck');
 assert.ok(elapsed>=350&&elapsed<2400,'EOF closed in '+elapsed+' ms');
 assert.deepEqual(beforeRelease,[{jsonrpc:'2.0',id:1,error:{code:-32603,message:'停止请求未完成，请先核对当前回复。'}},'exit:1']);
 assert.deepEqual(f.events,beforeRelease,'late worker release must not emit a duplicate answer');
 assert.equal(settled.length,1);
 assert.equal(settled[0].id,'entry-writing');
 assert.equal(settled[0].state,'unverified');
});

test('R7-1 normal EOF keeps terminalClient open until delivery drains within grace budget',{timeout:6000},async()=>{
 const f=fixture(),ctx=f.box.currentSession,order=[];
 ctx.delivery={
  state:{entries:[]},
  async close(){order.push('delivery-start');await delay(60);order.push('delivery-done');},
 };
 ctx.terminalClient={
  async close(){order.push('terminal-close');},
 };
 const closed=await settledWithin(f.eof(),1500);
 await flush();
 assert.equal(closed,true);
 assert.deepEqual(order,['delivery-start','delivery-done','terminal-close']);
 assert.deepEqual(f.events,['exit:0']);
});
