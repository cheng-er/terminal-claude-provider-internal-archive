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
function stuckActivity(stuck){
 stuck.queue.state.entries.push({id:'entry-active',state:'queued'});
 const activity=new Activity({queue:stuck.queue,formal:true,result(){},emit(){},log(){}});
 activity.open('turn-active',['entry-active']);
 return activity;
}
function runSwitch(box,ctx){
 ctx.runId??='run-a';ctx.terminalId??='terminal';
 return box.selectRun(ctx,{terminalId:'terminal',runId:'run-b',effectiveOptions:{}});
}
const settledWithin=(promise,ms)=>Promise.race([promise.then(()=>true),delay(ms).then(()=>false)]);


for(const method of ['session/cancel','session/set_mode']){
 for(const reuse of [true,false]){
  test('a late old-run cancel does not write into later '+method+' with '+(reuse?'reused':'distinct')+' id',{timeout:5000},async()=>{
   const f=fixture(),old=f.box.currentSession,previous=stuckWorker();
   old.activity=stuckActivity(previous);old.delivery=previous.queue;
   f.send(7,'session/cancel','terminal-a');await previous.entered;
   const next=runSwitch(f.box,old);await flush();
   assert.equal(f.box.currentSession,next);
   assert.deepEqual(f.events,[stale(7)]);
   const id=reuse?7:8;
   const current=gate(),entered=gate();
   const result=method==='session/cancel'?{}:{mode:'acceptEdits'};
   if(method==='session/cancel')next.activity={stopTimeoutMs:10000,async cancel(){entered.resolve();await current.promise;},async close(){}};
   else next.managed.set=async()=>{entered.resolve();await current.promise;return result;};
   f.send(id,method,'terminal-a',{modeId:'acceptEdits'});await entered.promise;
   await previous.release();
   const afterOld=f.events.slice();
   current.resolve();await flush();
   const afterNew=f.events.slice();
   console.log(JSON.stringify({method,reuse,id,afterOld,afterNew}));
   assert.deepEqual(afterOld,[stale(7)],'the prior completed request cannot produce a frame for a later request');
   assert.deepEqual(afterNew,[stale(7),reply(id,result)]);
  });
 }
}