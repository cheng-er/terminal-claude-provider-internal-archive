import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {PLUGIN_GRACE_MS} from '../../stage/terminal-chat/shared/close-budgets.mjs';
import {noticeUpdate} from '../../stage/terminal-chat/server/notice-transformer.mjs';

const read=file=>fs.readFileSync(new URL('../../stage/terminal-chat/'+file,import.meta.url),'utf8').replaceAll('\r\n','\n');
const source=read('bridge.mjs'),managedSource=read('managed-bridge.mjs');
function slice(text,from,to){
 const start=text.indexOf(from),end=text.indexOf(to,start);
 assert.ok(start>=0&&end>start,from);
 return text.slice(start,end);
}
const writer=slice(source,'const send=',"process.stdout.on('error'");
const queueStart='let queue=Promise.resolve(),cancelEpoch=0,currentPrompt;';
const scheduler=(()=>{
 const start=source.indexOf(queueStart),end=source.indexOf('\n});',source.indexOf('if(!fatalExit)process.exit(closeCode);',start));
 assert.ok(start>=0&&end>start);
 return source.slice(start,end+4);
})();
const method=(name,next)=>slice(managedSource,' async '+name+'(',' async '+next+'(').replace(' async '+name+'(','async function '+name+'Method(');
const flush=async()=>{for(let i=0;i<6;i++)await new Promise(setImmediate);};
const gate=()=>Promise.withResolvers();
const stale=id=>({jsonrpc:'2.0',id,error:{code:-32603,message:'STALE_SESSION',data:{code:'STALE_SESSION'}}});
const reply=(id,value)=>({jsonrpc:'2.0',id,result:value});

function model({open=async()=>({accepted:true}),closeDirect,rejectsOpen=async()=>false,activity,onEnqueue}={}){
 const events=[],callbacks={};
 const makeSession=sessionId=>{
  const ctx={sessionId,retired:false,requests:{pending:null,unanswered:new Set()},localOutputs:new Map(),activity,delivery:{enqueue(){onEnqueue?.();return [];},async close(){}},reader:{async close(){}},childReader:{async close(){}}};
  ctx.managed={directMcp:true,runtime:{},historyBinding:null,loadedBinding:null,
   async binding(){return {};},async hasPendingOptions(){return false;},async finishPrompt(){},open,
   closeDirect:async()=>{if(closeDirect&&!ctx.retired&&sandbox.currentSession===ctx&&!sandbox.eof)return closeDirect(sessionId);events.push('close');}};
  return ctx;
 };
 const sandbox={
  performance,PLUGIN_GRACE_MS,detached:false,directory:null,clearForeground(){},
  makeSession,currentSession:makeSession('terminal-a'),retiredMirror:false,managedTimer:null,nativeCommands:null,fatalExit:false,eof:false,
  enableProcessLog(){},log(){},acpSummary:value=>value,acpFrame:value=>JSON.stringify(value),rejectsOpen,randomUUID:()=> 'fresh',
  watchManaged(){},async pollManaged(){},promptRun(ctx){while(ctx.successor)ctx=ctx.successor;return ctx;},
  switchSession(old,next){old.retired=true;sandbox.currentSession=next;return next;},
  closePermissionRun(){},clearInterval,clearTimeout,AbortController,parseMessage:body=>({body}),routeCommand:()=>null,forwardNotice:()=>null,
  async readyManaged(ctx){return {ctx};},throwIfCancelled:signal=>signal.throwIfAborted(),
  resumeGuard:{loaded(){},intercept:()=>false},announceMcpWait(){},replayLoadHistory:async()=>{},
  directOpenError:error=>error.code??error.message,async runSessionWork(_owner,work){return work();},async flushBeforeExit(){},sink:{},
  exitOnError(error){throw error;},
  process:{argv:[],env:{},stdin:{},stdout:{write(frame,callback){events.push(JSON.parse(frame));callback?.();}},exit(code){events.push('exit:'+code);}},
  readline:{createInterface(){return {on(name,fn){callbacks[name]=fn;return this;}};}},
 };
 vm.runInNewContext(writer+'\nconst result=(ctx,id,value)=>send(ctx,{jsonrpc:\'2.0\',id,result:value});\n'+scheduler,sandbox);
 return {
  events,sandbox,
  line(id,name,sessionId,rest={}){callbacks.line(JSON.stringify({jsonrpc:'2.0',id,method:name,params:{sessionId,...rest}}));},
  eof(){sandbox.eof=true;return callbacks.close();},
 };
}

function directExitPrepare(requestDirectExit){
 return vm.runInNewContext(method('prepareDirectOpen','closeDirect')+'\nprepareDirectOpenMethod',{
  readCoordinatorLease:async()=>({directMcpReady:true}),directProcessAlive:()=>true,fs:{existsSync:()=>false},Date,setTimeout,
  checkStartupHost:async()=>{throw Error('host check is not expected on a ready coordinator');},
  sweepDirectKeys(){},prepareDirectOpen:()=>({path:'fixture-next'}),removeDirectKey(){},requestDirectExit,
 });
}

test('R5 hold: a load that never waits outside the bridge still answers before a following switch',async()=>{
 const local=gate();
 const m=model({async open(sid){if(sid==='terminal-a')await local.promise;return {sid};}});
 m.line(1,'session/load','terminal-a');
 m.line(2,'session/load','terminal-b');
 await flush();
 assert.deepEqual(m.events,[]);
 local.resolve();
 await flush();
 assert.deepEqual(m.events,[reply(1,{sid:'terminal-a'}),reply(2,{sid:'terminal-b'})]);
});

test('R5-3a B load is answered while A waits inside prepareDirectOpen for the previous run to exit',async()=>{
 const entered=gate(),release=gate();
 const prepare=directExitPrepare(async()=>{entered.resolve();await release.promise;});
 const m=model({async open(sid,_cwd,_load,{allowHostWait,isCurrent}){
  if(sid==='terminal-a'){
   const owner={sid,intent:{activateRequest:'fixture'},runtime:{nativeMcpPrivateRoot:'scratch'},async writeIntent(){}};
   await prepare.call(owner,{upstream:{}},{runId:'run-a',directMcp:{path:'fixture-previous'}},null,{allowHostWait,assertCurrent(){if(!isCurrent())throw Error('STALE_SESSION');}});
  }
  return {sid};
 }});
 m.line(1,'session/load','terminal-a');
 await entered.promise;
 m.line(2,'session/load','terminal-b');
 await flush();
 const beforeRelease=m.events.slice();
 release.resolve();
 await flush();
 console.log(JSON.stringify({beforeRelease,afterRelease:m.events}));
 assert.deepEqual(beforeRelease,[reply(2,{sid:'terminal-b'})]);
 assert.deepEqual(m.events,[reply(2,{sid:'terminal-b'}),stale(1)]);
});

test('R5-3b B load is answered while A session/close waits for the previous run to exit',async()=>{
 const entered=gate(),release=gate(),steps=[];
 const close=vm.runInNewContext(method('closeDirect','assertCurrentOpen')+'\ncloseDirectMethod',{
  path:{join:(...parts)=>parts.join('/')},AbortSignal,managedPath:(_dir,sid)=>'managed/'+sid,
  recoveryLease:async(_dir,_sid,work)=>work(),
  async readJson(file){return file.startsWith('managed/')?{runId:'run-a',directMcp:{path:'fixture-run-key'}}:{activateRequest:'fixture'};},
  async requestDirectExit(){entered.resolve();await release.promise;steps.push('exited');},
  removeDirectKey(){steps.push('removed');},
 });
 const owner={directMcp:true,openFailed:false,sid:'terminal-a',directory:'fixture',intent:{activateRequest:'fixture'},runtime:{nativeMcpPrivateRoot:'scratch'},async writeIntent(){steps.push('closed');}};
 const m=model({closeDirect:()=>close.call(owner)});
 m.line(1,'session/close','terminal-a');
 await entered.promise;
 m.line(2,'session/load','terminal-b');
 await flush();
 const beforeRelease=m.events.slice();
 release.resolve();
 await flush();
 console.log(JSON.stringify({beforeRelease,afterRelease:m.events,steps}));
 assert.deepEqual(beforeRelease,[reply(2,{accepted:true})]);
 assert.deepEqual(m.events,[reply(2,{accepted:true}),stale(1)]);
 assert.deepEqual(steps,['exited','removed','closed']);
});

test('R5-4 stdin EOF waits for a load that released the queue before closing and exiting',async()=>{
 const entered=gate(),release=gate();
 const m=model({async open(_sid,_cwd,_load,{allowHostWait}){allowHostWait();entered.resolve();await release.promise;return {accepted:true};}});
 m.line(1,'session/load','terminal-a');
 await entered.promise;
 const closing=m.eof();
 await flush();
 const beforeRelease=m.events.slice();
 release.resolve();
 await closing;
 console.log(JSON.stringify({beforeRelease,events:m.events}));
 assert.equal(beforeRelease.filter(event=>event==='close').length,0);
 assert.equal(beforeRelease.filter(event=>String(event).startsWith('exit:')).length,0);
 assert.deepEqual(beforeRelease,[]);
 assert.deepEqual(m.events,[reply(1,{accepted:true}),'exit:0']);
});

test('R5-5 stdin EOF answers queued and per-session requests, including stale ones, before closing',async()=>{
 const enteredA=gate(),releaseA=gate(),routeB=gate();
 const m=model({
  async rejectsOpen(sid){if(sid==='terminal-b')await routeB.promise;return false;},
  async open(sid,_cwd,_load,{allowHostWait}){if(sid==='terminal-a'){allowHostWait();enteredA.resolve();await releaseA.promise;}return {sid};},
 });
 m.line(1,'session/load','terminal-a');
 await enteredA.promise;
 m.line(2,'session/prompt','terminal-a',{prompt:[{type:'text',text:'fixture'}]});
 m.line(3,'session/load','terminal-b');
 await flush();
 const closing=m.eof();
 await flush();
 const atEof=m.events.slice();
 routeB.resolve();
 await flush();
 const afterRoute=m.events.slice();
 releaseA.resolve();
 await closing;
 console.log(JSON.stringify({atEof,afterRoute,events:m.events}));
 assert.deepEqual(atEof,[]);
 assert.deepEqual(afterRoute,[reply(3,{sid:'terminal-b'})]);
 assert.deepEqual(m.events,[reply(3,{sid:'terminal-b'}),stale(1),stale(2),'exit:0']);
});

test('R5-6 same-session cancel is acknowledged first, then the held load, then the queued prompt reaches Activity',async()=>{
 const entered=gate(),release=gate(),calls=[];
 const m=model({onEnqueue(){calls.push('queued');},activity:{open(){calls.push('prompt');},async cancel(){calls.push('cancel');}},async open(_sid,_cwd,_load,{allowHostWait}){allowHostWait();entered.resolve();await release.promise;return {accepted:true};}});
 m.line(1,'session/load','terminal-a');
 await entered.promise;
 m.line(2,'session/prompt','terminal-a',{prompt:[{type:'text',text:'fixture'}]});
 m.line(3,'session/cancel','terminal-a');
 await flush();
 const beforeRelease=m.events.slice();
 release.resolve();
 await flush();
 console.log(JSON.stringify({beforeRelease,events:m.events,calls}));
 assert.deepEqual(beforeRelease,[reply(3,{})]);
 assert.deepEqual(calls,['cancel','queued','prompt']);
 assert.deepEqual(m.events,[reply(3,{}),reply(1,{accepted:true})]);
});

test('R5 writer admits only one fixed stale reply for an unanswered request of a retired context',async()=>{
 const writes=[];
 const request={id:7};
 const lane={pending:null,byId:new Map([[7,request],[8,{id:8}]])};
 const active={sessionId:'B',retired:false,requests:{pending:null,byId:new Map([[9,{id:9}]])}};
 const retired={sessionId:'A',retired:true,requests:lane};
 const sandbox={currentSession:active,active,retired,request,stale,assert,writes,noticeUpdate,acpFrame:JSON.stringify,log(){},acpSummary:value=>value,
  process:{stdout:{write(value,callback){writes.push(JSON.parse(value));callback?.();}}}};
 const late=vm.runInNewContext(writer+`
  send(retired,{jsonrpc:'2.0',id:7,result:{}});
  send(retired,{jsonrpc:'2.0',method:'session/update',params:{sessionId:'A'}});
  send(retired,{...stale(7),params:{sessionId:'A'}},undefined,request);
  send(retired,stale(7),undefined,{id:7});
  assert.equal(writes.length,0);
  send(retired,stale(7),undefined,request);
  send(retired,stale(7),undefined,request);
  send(retired,stale(9));
  send(active,{jsonrpc:'2.0',id:9,result:{}});
  displayNotice(retired,'old','info','OLD');
 `,sandbox);
 await assert.rejects(late,/STALE_SESSION/);
 assert.deepEqual(writes,[stale(7),{jsonrpc:'2.0',id:9,result:{}}]);
 assert.deepEqual([...lane.byId.keys()],[8]);
 assert.deepEqual([...active.requests.byId.keys()],[]);
});

test('R5 adopting load projection extras reads the model from the live context, not the local view',async()=>{
 const {TranscriptReader}=await import('../../stage/terminal-chat/plugin/server/reader.mjs');
 const factory=slice(source,'const transcriptReader=','\n');
 const adopt=slice(source,'async function adoptLoadProjection(','async function bind(');
 const run=vm.runInNewContext(factory+'\n'+adopt+`
  async function resetProjection(ctx){ctx.reader=transcriptReader(ctx);}
  async function restoreProjectionCursor(ctx){ctx.reader.current={path:'fixture'};return !ctx.retired;}
  ({transcriptReader,adoptLoadProjection})`,{TranscriptReader,projectionKey:()=> 'same'});
 const view={boundOptions:{model:'fixture-view-model'},publishedCursor:{main:{sessionId:'claude',path:'fixture'}},normalizer:{},version:1,
  outputs:new Map(),inputs:new Map(),sentTools:new Set(),messageIds:new Map(),localOutputSent:new Set(),exitPlans:new Map(),clearPending:false};
 view.reader=run.transcriptReader(view);
 const live={loadProjection:view,boundOptions:{model:'fixture-live[1m]'},retired:false};
 assert.equal(await run.adoptLoadProjection(live,[{sessionId:'claude',transcriptPath:'fixture'}]),true);
 assert.equal(live.reader.extras,view.reader.extras);
 const updates=live.reader.extras.observe({type:'assistant',uuid:'u1',message:{id:'m1',model:'fixture-record',usage:{input_tokens:10,output_tokens:2}}});
 const usage=updates.find(update=>update.sessionUpdate==='usage_update');
 console.log(JSON.stringify({usage}));
 assert.equal(usage?.size,1000000);
 assert.equal(view.reader.modelOwner.ctx,live);
});
