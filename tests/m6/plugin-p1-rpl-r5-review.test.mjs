import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import path from 'node:path';
import {PLUGIN_GRACE_MS} from '../../stage/terminal-chat/shared/close-budgets.mjs';
const root=path.resolve(import.meta.dirname,'../..');
const file='stage/terminal-chat/bridge.mjs';
const normalize=value=>String(value).replaceAll('\r\n','\n');
const source=normalize(fs.readFileSync(path.join(root,file)));
const base=normalize(execFileSync('git',['--no-optional-locks','show','e964c84:'+file],{cwd:root}));
const managed=normalize(fs.readFileSync(path.join(root,'stage/terminal-chat/managed-bridge.mjs')));
function slice(text,from,to){
 const start=text.indexOf(from),end=text.indexOf(to,start);
 assert.ok(start>=0&&end>start,from);
 return text.slice(start,end);
}
const flush=async()=>{for(let i=0;i<3;i++)await new Promise(setImmediate);};
const ready=()=>Promise.withResolvers();
function model(code,{open=async()=>({}),activity,onEnqueue}={}){
 const events=[],callbacks={};
 const makeSession=(sessionId)=>({sessionId,retired:false,requests:{pending:null,unanswered:new Set()},localOutputs:new Map(),activity,delivery:{enqueue(){onEnqueue?.();return [];},async close(){}},
  managed:{directMcp:true,runtime:{},historyBinding:null,loadedBinding:null,async binding(){return {};},async hasPendingOptions(){return false;},async finishPrompt(){},async open(...args){return open(...args);},async closeDirect(){events.push('close');}},
  reader:{async close(){}},childReader:{async close(){}}});
 const sandbox={
  performance,PLUGIN_GRACE_MS,detached:false,directory:null,clearForeground(){},
  currentSession:makeSession('terminal-a'),makeSession,transportClosed:false,retiredMirror:false,managedTimer:null,nativeCommands:null,fatalExit:false,
  enableProcessLog(){},log(){},acpSummary:x=>x,async rejectsOpen(){return false;},promptRun:c=>c,randomUUID:()=> 'fresh',watchManaged(){},async pollManaged(){},
  switchSession(old,next){old.retired=true;sandbox.currentSession=next;return next;},
  closePermissionRun(){},clearInterval,clearTimeout,
  result(ctx,id,value){if(!ctx.retired)events.push({id,value,sessionId:ctx.sessionId});},send(ctx,value){if(!ctx.retired)events.push(value);},
  AbortController,parseMessage:body=>({body}),routeCommand:()=>null,forwardNotice:()=>null,
  async readyManaged(ctx){return {ctx};},throwIfCancelled:signal=>signal.throwIfAborted(),
  resumeGuard:{loaded(){},intercept:()=>false},process:{argv:[],env:{},stdin:{},exit(code){events.push('exit:'+code);}},
  readline:{createInterface(){return {on(name,fn){callbacks[name]=fn;return this;}};}},
  async runSessionWork(owner,work){return work();},
  async flushBeforeExit(){},sink:{},exitOnError(error){throw error;},
  announceMcpWait(){},replayLoadHistory:async()=>{},
  directOpenError:error=>error.message,
  staleAnswer:id=>({jsonrpc:'2.0',id,error:{code:-32603,message:'STALE_SESSION',data:{code:'STALE_SESSION'}}}),
 };
 const start=code.indexOf('let queue=Promise.resolve(),cancelEpoch=0,currentPrompt;');
 const end=code.indexOf('\n});',code.indexOf('if(!fatalExit)process.exit(closeCode);',start));
 assert.ok(start>=0&&end>start);
 vm.runInNewContext(code.slice(start,end+4),sandbox);
 return {events,line(id,method,sessionId,rest={}){callbacks.line(JSON.stringify({id,method,params:{sessionId,...rest}}));},eof:callbacks.close,sandbox};
}
for(const [label,code] of [['R3',base],['R4',source]]){
 test('EOF drains an accepted load after a host wait '+label,async()=>{
  const entered=ready(),release=ready();
  const m=model(code,{async open(_sid,_cwd,_load,opts){opts.allowHostWait?.();entered.resolve();await release.promise;return {accepted:true};}});
  m.line(1,'session/load','terminal-a');
  await entered.promise;
  const closing=m.eof();
  await flush();
  const early=m.events.slice();
  release.resolve();
  await closing;
  await flush();
  console.log(JSON.stringify({label,case:'load EOF',beforeRelease:early,events:m.events}));
  assert.deepEqual(early,[]);
  assert.deepEqual(m.events,[{id:1,value:{accepted:true},sessionId:'terminal-a'},...(label==='R4'?[]:['close']),'exit:0']);
 });
}
test('B is routed while A waits for the previous direct terminal to exit',async()=>{
 const entered=ready(),release=ready();
 const body=slice(managed,' async prepareDirectOpen(',' async closeDirect(').replace(' async prepareDirectOpen(','async function prepareOpenMethod(');
 const prepare=vm.runInNewContext(body+'\nprepareOpenMethod',{
  readCoordinatorLease:async()=>({directMcpReady:true}),directProcessAlive:()=>true,fs:{existsSync:()=>false},
  sweepDirectKeys(){},prepareDirectOpen:()=>({path:'fixture-next'}),removeDirectKey(){},
  requestDirectExit:async()=>{entered.resolve();await release.promise;},
 });
 const m=model(source,{async open(sid,_cwd,_load,{allowHostWait,isCurrent}){
  if(sid==='terminal-a'){
   const a={sid,intent:{activateRequest:'fixture'},runtime:{nativeMcpPrivateRoot:'scratch'},async writeIntent(){}};
   await prepare.call(a,{upstream:{}},{runId:'run-a',directMcp:{path:'fixture-previous'}},null,{allowHostWait,assertCurrent(){if(!isCurrent())throw Error('STALE_SESSION');}});
  }
  return {accepted:true};
 }});
 m.line(1,'session/load','terminal-a');await entered.promise;
 m.line(2,'session/load','terminal-b');
 await flush();
 const before=m.events.slice();
 release.resolve();
 await flush();
 console.log(JSON.stringify({case:'direct exit',beforeRelease:before,afterRelease:m.events}));
 assert.ok(before.some(event=>event.id===2&&event.value?.accepted),'B load is held by A direct exit wait');
});
test('an earlier cancel acknowledges without discarding the prompt queued behind load',async()=>{
 const entered=ready(),release=ready(),calls=[];
 const m=model(source,{onEnqueue(){calls.push('queued');},activity:{open(){calls.push('prompt');},async cancel(){calls.push('cancel');}},async open(_sid,_cwd,_load,opts){opts.allowHostWait();entered.resolve();await release.promise;return {accepted:true};}});
 m.line(1,'session/load','terminal-a');await entered.promise;
 m.line(2,'session/prompt','terminal-a',{prompt:[{type:'text',text:'fixture'}]});
 m.line(3,'session/cancel','terminal-a');await flush();
 release.resolve();
 await flush();
 console.log(JSON.stringify({case:'prompt cancel',calls,events:m.events}));
 assert.deepEqual(calls,['cancel','queued','prompt']);
 assert.deepEqual(m.events.map(({id})=>id),[3,1]);
});


const beforeEOFGuard=normalize(execFileSync('git',['--no-optional-locks','show','f90fda6^:'+file],{cwd:root}));
for(const [label,code,wantsReply] of [['R3',base,true],['before f90fda6',beforeEOFGuard,false],['R4',source,true]]){
 test('EOF does not invalidate a load still in its local opening phase '+label,async()=>{
  const entered=ready(),release=ready();
  const m=model(code,{async open(_sid,_cwd,_load,opts){
   entered.resolve();await release.promise;
   if(opts.isCurrent&&!opts.isCurrent())throw Error('STALE_SESSION');
   return {accepted:true};
  }});
  m.line(1,'session/load','terminal-a');await entered.promise;
  const close=m.eof();await flush();const early=m.events.slice();
  release.resolve();await close;
  console.log(JSON.stringify({label,case:'local opening EOF',early,events:m.events}));
  assert.deepEqual(early,[]);
  assert.equal(m.events[0]?.value?.accepted??false,wantsReply);
  if(!wantsReply)assert.equal(m.events[0]?.error?.data?.code,'STALE_SESSION');
  assert.deepEqual(m.events.slice(1),label==='R4'?['exit:0']:['close','exit:0']);
 });
}