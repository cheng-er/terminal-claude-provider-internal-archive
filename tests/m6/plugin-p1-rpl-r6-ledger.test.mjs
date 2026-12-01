import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {PLUGIN_GRACE_MS} from '../../stage/terminal-chat/shared/close-budgets.mjs';
const root=path.resolve(import.meta.dirname,'../..');
const source=fs.readFileSync(path.join(root,'stage/terminal-chat/bridge.mjs'),'utf8').replaceAll('\r\n','\n');
function slice(text,from,to){
 const start=text.indexOf(from),end=text.indexOf(to,start);
 assert.ok(start>=0&&end>start,from);
 return text.slice(start,end);
}
const writer=slice(source,'const acpFrame=',"process.stdout.on('error'");
const selectRun=slice(source,'function selectRun(','async function deliverManagedNotice(');
const start=source.indexOf('let queue=Promise.resolve(),cancelEpoch=0,currentPrompt;');
const end=source.indexOf('\n});',source.indexOf('if(!fatalExit)process.exit(closeCode);',start));
assert.ok(start>=0&&end>start);
const scheduler=source.slice(start,end+4);
const flush=async()=>{for(let i=0;i<6;i++)await new Promise(setImmediate);};
const gate=()=>Promise.withResolvers();
const reply=(id,result)=>({jsonrpc:'2.0',id,result});
const stale=id=>({jsonrpc:'2.0',id,error:{code:-32603,message:'STALE_SESSION',data:{code:'STALE_SESSION'}}});
const textPrompt={prompt:[{type:'text',text:'synthetic'}]};
const line=(id,method,sessionId,rest={})=>JSON.stringify({jsonrpc:'2.0',id,method,params:{sessionId,...rest}});
function fixture({open,onHandoff,onCancel,activity}={}){
 const events=[],callbacks={};
 const makeSession=(id,managed)=>{
  const ctx={sessionId:id,retired:false,requests:{pending:null,unanswered:new Set()},localOutputs:new Map(),deferredTools:new Map(),
   reader:{async close(){}},childReader:{async close(){}},managed:managed??{directMcp:true,historyBinding:null,loadedBinding:null,runtime:{hiddenTerminal:true},options:{},
    async open(sid,cwd,load,opts){return open?open(ctx,sid,opts):{sid};},async closeDirect(){events.push('close');},
    async binding(){return {};},async hasPendingOptions(){return false;},async finishPrompt(){}}};
  ctx.delivery={enqueue(_p,requestId){return [{id:'entry-'+requestId}];},async close(){}};
  ctx.activity=activity?activity(ctx,box):{open(requestId){onHandoff?.(ctx,requestId);},async cancel(){await onCancel?.(ctx);},async close(){}};
  return ctx;
 };
 const box={
  performance,PLUGIN_GRACE_MS,detached:false,clearForeground(){},
  makeSession,currentSession:null,managedTimer:null,fatalExit:false,retiredMirror:false,nativeCommands:null,currentPrompt:undefined,
  switchSession(ctx,next){ctx.retired=true;box.currentSession=next;return next;},promptRun(ctx){while(ctx.successor)ctx=ctx.successor;return ctx;},
  registrationPath:(_directory,terminal,run)=>terminal+'/'+run,directory:'fixture',
  async rejectsOpen(){return false;},enableProcessLog(){},log(){},acpSummary:m=>({id:m.id}),closePermissionRun(){},
  answerPermission(){},announceMcpWait(){},watchManaged(){},async pollManaged(){},
  clearTimeout,clearInterval,setTimeout,AbortController,resumeGuard:{loaded(){},intercept:()=>false},
  parseMessage:body=>({body}),routeCommand:()=>null,forwardNotice:()=>null,
  async readyManaged(ctx){return {ctx};},throwIfCancelled(signal){if(signal?.aborted)throw Error('cancelled');},
  async runSessionWork(_ctx,work){return work();},directOpenError:err=>err.code??err.message,exitOnError(error){throw error;},
  async replayLoadHistory(){},async flushBeforeExit(){},sink:{},
  process:{argv:[],env:{},stdin:{},stdout:{write(frame,cb){events.push(JSON.parse(frame));cb?.();}},exit(code){events.push('exit:'+code);}},
  readline:{createInterface:()=>({on(name,fn){callbacks[name]=fn;return this;}})},
 };
 box.currentSession=makeSession('terminal-a');
 vm.runInNewContext(writer+'\nconst result=(ctx,id,value)=>send(ctx,{jsonrpc:"2.0",id,result:value});\n'+selectRun+scheduler+'\nthis.selectRun=selectRun;this.answer=(ctx,id,stopReason)=>{if(!ctx.retired)result(ctx,id,{stopReason});};',box);
 return {events,box,send(id,method,sid,params){callbacks.line(line(id,method,sid,params));},eof(){return callbacks.close();}};
}
function runSwitch(box,ctx){
 ctx.runId??='run-a';ctx.terminalId??='terminal';
 return box.selectRun(ctx,{terminalId:'terminal',runId:'run-b',effectiveOptions:{}});
}

test('R6-1 a run switch answers a prompt held by the old run Activity with one fixed stale reply',{timeout:5000},async()=>{
 let pending;
 const f=fixture({onHandoff(ctx,id){pending={ctx,id};}});
 f.send(1,'session/prompt','terminal-a',textPrompt);await flush();
 assert.equal(pending?.id,1);
 assert.deepEqual(f.events,[]);
 const next=runSwitch(f.box,pending.ctx);
 assert.notEqual(next,pending.ctx);
 assert.equal(f.box.currentSession,next);
 f.box.answer(pending.ctx,1,'end_turn');
 await flush();
 assert.deepEqual(f.events,[stale(1)]);
 f.send(2,'session/prompt','terminal-a',textPrompt);await flush();
 assert.equal(pending.id,2);
 f.box.answer(pending.ctx,2,'end_turn');await flush();
 assert.deepEqual(f.events,[stale(1),reply(2,{stopReason:'end_turn'})]);
});

test('R6-1 a prompt the Activity answers during handoff is not held, so EOF still closes at once',{timeout:5000},async()=>{
 const f=fixture({activity:(ctx,box)=>({open(requestId){box.answer(ctx,requestId,'end_turn');},async cancel(){},async close(){}})});
 f.send(1,'session/prompt','terminal-a',textPrompt);await flush();
 assert.deepEqual(f.events,[reply(1,{stopReason:'end_turn'})]);
 await f.eof();await flush();
 assert.deepEqual(f.events,[reply(1,{stopReason:'end_turn'}),'exit:0']);
});

test('R6-3 EOF releases the real Activity turn as cancelled without closing cards, resuming the queue or sending Escape',{timeout:5000},async t=>{
 const calls=[];
 let activity;
 t.after(()=>activity?.close());
 const f=fixture({activity(ctx,box){
  const queue={state:{entries:[]},card(){calls.push('card');},closeCards(){calls.push('closeCards');},resumeQueue(){calls.push('resume');},
   async pauseQueue(){calls.push('pause');},async inspect(){return {busy:true};},async escape(){calls.push('escape');return true;}};
  activity=new Activity({queue,pollMs:60000,result:(id,stopReason)=>box.answer(ctx,id,stopReason),fail(){calls.push('fail');},emit(){calls.push('emit');}});
  return activity;
 }});
 f.send(1,'session/prompt','terminal-a',textPrompt);await flush();
 assert.equal(activity.active?.id,1);
 const opened=calls.slice();
 assert.deepEqual(f.events,[]);
 await f.eof();await flush();
 assert.deepEqual(f.events,[reply(1,{stopReason:'cancelled'}),'exit:0']);
 assert.deepEqual(calls,opened);
 assert.equal(activity.active,null);
});

test('R6-ledger a lane request whose context was replaced by a run switch gets one fixed stale reply',{timeout:5000},async()=>{
 const f=fixture({async open(ctx){runSwitch(f.box,ctx);return {sid:ctx.sessionId};}});
 f.send(1,'session/load','terminal-a');await flush();
 assert.deepEqual(f.events,[stale(1)]);
});

test('R6-2 a numbered fast cancel whose run is switched during cancellation gets one fixed stale reply',{timeout:5000},async()=>{
 const entered=gate(),release=gate();
 const f=fixture({async onCancel(){entered.resolve();await release.promise;}});
 const first=f.box.currentSession;
 f.send(1,'session/cancel','terminal-a');await entered.promise;
 const next=runSwitch(f.box,first);
 release.resolve();await flush();
 assert.equal(f.box.currentSession,next);
 assert.deepEqual(f.events,[stale(1)]);
 f.send(2,'session/cancel','terminal-a');await flush();
 assert.deepEqual(f.events,[stale(1),reply(2,{})]);
});
