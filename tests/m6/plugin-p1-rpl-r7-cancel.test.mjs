import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import vm from 'node:vm';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {ChangeHub,TranscriptReader} from '../../stage/terminal-chat/plugin/server/reader.mjs';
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

test('R7-1 normal EOF waits for in-flight ChangeHub refresh before closing TranscriptReader',{timeout:6000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-eof-live-read-'));
 try{
  const reg={transcriptPath:path.join(dir,'s.jsonl'),sessionId:'S'};
  fs.writeFileSync(reg.transcriptPath,'');
  const f=fixture(),ctx=f.box.currentSession,reader=new TranscriptReader(),logs=[];
  f.box.log=(event,payload)=>logs.push([event,{...payload}]);
  await reader.poll(reg);
  const expected=4096;
  fs.appendFileSync(reg.transcriptPath,(JSON.stringify({type:'user',sessionId:'S',message:{role:'user',content:'a'.repeat(1024)}})+'\n').repeat(expected));
  const reading=gate(),origRange=reader.range.bind(reader);
  reader.range=(...args)=>{reading.resolve();return origRange(...args);};
  let count=0,failure=null;
  ctx.reader=reader;
  ctx.hub=new ChangeHub(async()=>{
   try{count=(await reader.poll(reg)).records.length;}catch(err){failure=err.code??err.message;}
  },{watch:false});
  const refreshing=ctx.hub.flush();
  await reading.promise;
  await f.eof();
  await refreshing;
  await flush();
  assert.equal(failure,null);
  assert.equal(count,expected);
  assert.equal(reader.current,null);
  assert.deepEqual(f.events,['exit:0']);
  assert.deepEqual(logs.filter(([e])=>e==='bridge-exit'),[['bridge-exit',{code:0,reason:'transport-closed'}]]);
 }finally{
  fs.rmSync(dir,{recursive:true,force:true});
 }
});

test('R7-1 normal EOF logs close errors, exits non-zero, performs best-effort cleanup and preserves exit code 73',{timeout:6000},async()=>{
 {
  const f=fixture(),ctx=f.box.currentSession,logs=[],cleaned=[];
  f.box.log=(event,payload)=>logs.push([event,{...payload}]);
  ctx.delivery.close=()=>{throw Error('injected delivery close failure');};
  ctx.terminalClient={async close(){cleaned.push('terminalClient');}};
  ctx.reader={async close(){cleaned.push('reader');}};
  await f.eof();await flush();
  assert.deepEqual(cleaned,['terminalClient','reader']);
  assert.deepEqual(f.events,['exit:1']);
  assert.equal(logs.filter(([e])=>e==='bridge-close-error').length,1);
  assert.deepEqual(logs.filter(([e])=>e==='bridge-exit'),[['bridge-exit',{code:1,reason:'transport-close-error'}]]);
 }
 {
  const f=fixture(),ctx=f.box.currentSession,logs=[],cleaned=[];
  f.box.log=(event,payload)=>logs.push([event,{...payload}]);
  ctx.reader=new TranscriptReader();
  ctx.reader.current={handle:{async close(){throw Object.assign(Error('injected reader close failure'),{code:'EIO'});}}};
  ctx.childReader={async close(){cleaned.push('childReader');}};
  await f.eof();await flush();
  assert.deepEqual(cleaned,['childReader']);
  assert.deepEqual(f.events,['exit:1']);
  const errs=logs.filter(([e])=>e==='bridge-close-error');
  assert.equal(errs.length,1);
  assert.equal(errs[0][1].code,'EIO');
  assert.deepEqual(logs.filter(([e])=>e==='bridge-exit'),[['bridge-exit',{code:1,reason:'transport-close-error'}]]);
 }
 {
  const f=fixture(),ctx=f.box.currentSession,logs=[];
  f.box.log=(event,payload)=>logs.push([event,{...payload}]);
  ctx.managed.closeDirect=async()=>{throw Object.assign(Error('unconfirmed'),{code:'DIRECT_MCP_EXIT_UNCONFIRMED'});};
  ctx.delivery.close=()=>{throw Error('close boom after 73');};
  f.send(9,'_terminal_chat/close','terminal-a');
  await f.eof();await flush();
  assert.equal(f.events.at(-1),'exit:73');
  assert.equal(logs.filter(([e])=>e==='bridge-close-error').length,1);
  assert.deepEqual(logs.filter(([e])=>e==='bridge-exit'),[['bridge-exit',{code:73,reason:'transport-close-error'}]]);
 }
});

test('R7-1 timeout settle persistence failure rolls back memory state, logs error and preserves exit code 73 with unlocked control',{timeout:10000},async()=>{
 const runCase=async(failSave)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-settle-73-'));
  try{
   const tr=path.join(dir,'transcript.jsonl');fs.writeFileSync(tr,'');
   const pasted=gate(),resume=gate(),f=fixture(),ctx=f.box.currentSession,logs=[];
   const q=new DeliveryQueue({directory:dir,runId:'test',terminalId:'terminal',emit(){},inspect:async()=>({ready:true,sessionId:'S',transcriptPath:tr}),pause:async()=>{},write:async(_,s)=>{if(s!=='\r'){pasted.resolve();await resume.promise;}}});
   q.kick=()=>{};
   const [entry]=q.enqueue({messageId:'msg',prompt:[{type:'text',text:'test'}]});
   const running=q.run();await pasted.promise;
   if(failSave)q.save=()=>{throw Object.assign(Error('simulated ledger lock'),{code:'EPERM'});};
   ctx.delivery=q;
   f.box.log=(event,payload)=>logs.push([event,{...payload}]);
   ctx.managed.closeDirect=async()=>{throw Object.assign(Error('close not confirmed'),{code:'DIRECT_MCP_EXIT_UNCONFIRMED'});};
   f.send(9,'_terminal_chat/close','terminal-a');
   let disk,mem;
   try{
    await f.eof();await flush();
    disk=JSON.parse(fs.readFileSync(q.file,'utf8')).entries[0].state;
    mem=entry.state;
   }finally{resume.resolve();await running;}
   return {events:f.events,logs,disk,mem};
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 };
 const locked=await runCase(true);
 assert.equal(locked.events.at(-1),'exit:73');
 assert.equal(locked.disk,'writing');
 assert.equal(locked.mem,'writing');
 assert.equal(locked.logs.filter(([e,p])=>e==='bridge-close-error'&&p.code==='EPERM').length,1);
 assert.deepEqual(locked.logs.filter(([e])=>e==='bridge-exit'),[['bridge-exit',{code:73,reason:'transport-close-timeout'}]]);
 const unlocked=await runCase(false);
 assert.equal(unlocked.events.at(-1),'exit:73');
 assert.equal(unlocked.disk,'unverified');
 assert.equal(unlocked.mem,'unverified');
 assert.equal(unlocked.logs.filter(([e])=>e==='bridge-close-error').length,0);
 assert.deepEqual(unlocked.logs.filter(([e])=>e==='bridge-exit'),[['bridge-exit',{code:73,reason:'transport-close-timeout'}]]);
});

test('R7-1 hub close error skips reader and childReader so in-flight refresh finishes cleanly while still exiting non-zero',{timeout:6000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-hub-watcher-err-'));
 try{
  const reg={transcriptPath:path.join(dir,'s.jsonl'),sessionId:'S'};
  fs.writeFileSync(reg.transcriptPath,'');
  const f=fixture(),ctx=f.box.currentSession,reader=new TranscriptReader(),logs=[],closed=[];
  f.box.log=(event,payload)=>logs.push([event,{...payload}]);
  await reader.poll(reg);
  const expected=4096;
  fs.appendFileSync(reg.transcriptPath,(JSON.stringify({type:'user',sessionId:'S',message:{role:'user',content:'a'.repeat(1024)}})+'\n').repeat(expected));
  const reading=gate(),origRange=reader.range.bind(reader);
  reader.range=(...args)=>{reading.resolve();return origRange(...args);};
  let count=0,failure=null;
  ctx.reader=reader;
  ctx.childReader={async close(){closed.push('childReader');}};
  f.box.nativeCommands={async close(){closed.push('nativeCommands');}};
  ctx.hub=new ChangeHub(async()=>{
   try{count=(await reader.poll(reg)).records.length;}catch(err){failure=err.code??err.message;}
  },{watch:false});
  ctx.hub.watchers.set('broken',{close(){throw Object.assign(Error('injected watcher close error'),{code:'EIO'});}});
  const refreshing=ctx.hub.flush();
  await reading.promise;
  await f.eof();
  await refreshing;
  await flush();
  await reader.close();
  assert.equal(failure,null);
  assert.equal(count,expected);
  assert.deepEqual(closed,['nativeCommands']);
  assert.deepEqual(f.events,['exit:1']);
  assert.equal(logs.filter(([e,p])=>e==='bridge-close-error'&&p.code==='EIO').length,1);
  assert.deepEqual(logs.filter(([e])=>e==='bridge-exit'),[['bridge-exit',{code:1,reason:'transport-close-error'}]]);
 }finally{
  fs.rmSync(dir,{recursive:true,force:true});
 }
});

test('R7-1 retention boundary preserves exactly one copy per ID across unlocked, main-lock, archive-lock and prune-compaction failures',{timeout:15000},async()=>{
 const runRetention=async(mode)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-retention-'+mode+'-'));
  try{
   const tr=path.join(dir,'transcript.jsonl');fs.writeFileSync(tr,'');
   const now=Date.now(),qLogs=[];
   const opts={directory:dir,runId:'test',terminalId:'terminal',emit(){},log:(ev,data)=>qLogs.push([ev,data]),inspect:async()=>({ready:true,sessionId:'S',transcriptPath:tr}),pause:async()=>{},write:async()=>{}};
   const seed=new DeliveryQueue(opts);seed.kick=()=>{};
   for(let i=0;i<500;i++)seed.state.entries.push({id:'history-'+i,display:'h'+i,body:'h'+i,source:'user',human:true,createdAt:now-10000+i,finishedAt:now-5000+i,state:'delivered'});
   seed.save();await seed.close();
   const pasted=gate(),resume=gate(),f=fixture(),ctx=f.box.currentSession,bLogs=[];
   const q=new DeliveryQueue({...opts,write:async(_,s)=>{if(s!=='\r'){pasted.resolve();await resume.promise;}}});
   q.kick=()=>{};
   const [entry]=q.enqueue({messageId:'inflight',prompt:[{type:'text',text:'inflight'}]});
   const running=q.run();await pasted.promise;
   const origSave=q.save.bind(q),origSaveArchive=q.saveArchive.bind(q);
   let saveCalls=0;
   if(mode==='main-lock')q.save=()=>{throw Object.assign(Error('locked main'),{code:'EPERM'});};
   else if(mode==='archive-lock')q.saveArchive=()=>{q.log('delivery-archive-error',{error:'Error: EPERM',code:'EPERM'});return false;};
   else if(mode==='prune-save-lock')q.save=()=>{saveCalls++;if(saveCalls===2)throw Object.assign(Error('locked compaction'),{code:'EPERM'});return origSave();};
   ctx.delivery=q;
   f.box.log=(event,payload)=>bLogs.push([event,{...payload}]);
   ctx.managed.closeDirect=async()=>{throw Object.assign(Error('close not confirmed'),{code:'DIRECT_MCP_EXIT_UNCONFIRMED'});};
   f.send(9,'_terminal_chat/close','terminal-a');
   let memState,mainDisk,archDisk,copies,uniqueIds,totalReopened;
   try{
    await f.eof();await flush();
    memState=entry.state;
    mainDisk=JSON.parse(fs.readFileSync(q.file,'utf8')).entries;
    archDisk=fs.existsSync(q.archiveFile)?JSON.parse(fs.readFileSync(q.archiveFile,'utf8')).entries:[];
    const reopened=new DeliveryQueue(opts);
    copies=reopened.allEntries().filter(x=>x.id==='history-0').length;
    uniqueIds=new Set(reopened.allEntries().map(x=>x.id)).size;
    totalReopened=reopened.allEntries().length;
    await reopened.close();
   }finally{q.save=origSave;q.saveArchive=origSaveArchive;resume.resolve();await running;}
   return {events:f.events,bLogs,qLogs,memState,mainRows:mainDisk.length,archiveRows:archDisk.length,oldestInMain:mainDisk.filter(x=>x.id==='history-0').length,oldestInArchive:archDisk.filter(x=>x.id==='history-0').length,currentDisk:mainDisk.find(x=>x.id==='inflight')?.state,copies,uniqueIds,totalReopened};
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 };
 const unlocked=await runRetention('unlocked');
 assert.equal(unlocked.events.at(-1),'exit:73');
 assert.equal(unlocked.mainRows,500);assert.equal(unlocked.archiveRows,1);
 assert.equal(unlocked.oldestInMain,0);assert.equal(unlocked.oldestInArchive,1);
 assert.equal(unlocked.copies,1);assert.equal(unlocked.totalReopened,501);assert.equal(unlocked.uniqueIds,501);
 assert.equal(unlocked.currentDisk,'unverified');assert.equal(unlocked.memState,'unverified');

 const mainLock=await runRetention('main-lock');
 assert.equal(mainLock.events.at(-1),'exit:73');
 assert.equal(mainLock.mainRows,501);assert.equal(mainLock.archiveRows,0);
 assert.equal(mainLock.oldestInMain,1);assert.equal(mainLock.oldestInArchive,0);
 assert.equal(mainLock.copies,1);assert.equal(mainLock.totalReopened,501);assert.equal(mainLock.uniqueIds,501);
 assert.equal(mainLock.currentDisk,'writing');assert.equal(mainLock.memState,'writing');
 assert.equal(mainLock.bLogs.filter(([e,p])=>e==='bridge-close-error'&&p.code==='EPERM').length,1);

 const archLock=await runRetention('archive-lock');
 assert.equal(archLock.events.at(-1),'exit:73');
 assert.equal(archLock.mainRows,501);assert.equal(archLock.archiveRows,0);
 assert.equal(archLock.oldestInMain,1);assert.equal(archLock.oldestInArchive,0);
 assert.equal(archLock.copies,1);assert.equal(archLock.totalReopened,501);assert.equal(archLock.uniqueIds,501);
 assert.equal(archLock.currentDisk,'unverified');assert.equal(archLock.memState,'unverified');
 assert.equal(archLock.qLogs.filter(([e])=>e==='delivery-archive-error').length,1);

 const pruneLock=await runRetention('prune-save-lock');
 assert.equal(pruneLock.events.at(-1),'exit:73');
 assert.equal(pruneLock.copies,1);assert.equal(pruneLock.totalReopened,501);assert.equal(pruneLock.uniqueIds,501);
 assert.equal(pruneLock.currentDisk,'unverified');assert.equal(pruneLock.memState,'unverified');
 assert.equal(pruneLock.qLogs.filter(([e])=>e==='delivery-prune-save-error').length,1);
 assert.equal(pruneLock.bLogs.filter(([e,p])=>e==='bridge-close-error'&&p.code==='EPERM').length,1);
});

test('R7-1 settle updates entry and linked progress card atomically and rolls back both card snapshots on save failure',{timeout:10000},async()=>{
 const runLinked=async(failPrimary)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-linked-progress-'));
  try{
   const tr=path.join(dir,'transcript.jsonl');fs.writeFileSync(tr,'');
   const pasted=gate(),resume=gate(),f=fixture(),ctx=f.box.currentSession,logs=[],emitted=[];
   const opts={directory:dir,runId:'test',terminalId:'terminal',emit:u=>emitted.push(u),inspect:async()=>({ready:true,sessionId:'S',transcriptPath:tr}),pause:async()=>{},write:async(_,s)=>{if(s!=='\r'){pasted.resolve();await resume.promise;}}};
   const q=new DeliveryQueue(opts);q.kick=()=>{};
   const [e]=q.enqueue({messageId:'one',prompt:[{type:'text',text:'one'}]}),[owner]=q.enqueue({messageId:'two',prompt:[{type:'text',text:'two'}]});
   q.transfer([e.id],owner.id);
   const running=q.run();await pasted.promise;
   const origSave=q.save.bind(q);let saveCount=0;
   q.save=()=>{saveCount++;if(failPrimary)throw Object.assign(Error('locked primary'),{code:'EPERM'});return origSave();};
   ctx.delivery=q;
   f.box.log=(event,payload)=>logs.push([event,{...payload}]);
   ctx.managed.closeDirect=async()=>{throw Object.assign(Error('close not confirmed'),{code:'DIRECT_MCP_EXIT_UNCONFIRMED'});};
   f.send(9,'_terminal_chat/close','terminal-a');
   let memEntry,memCard,ownerMem,diskEntry,ownerReplayed;
   try{
    await f.eof();await flush();
    memEntry=e.state;memCard=e.cardSnapshot?.status;ownerMem=owner.cardSnapshot?.content?.[0]?.content?.text;
    diskEntry=JSON.parse(fs.readFileSync(q.file,'utf8')).entries.find(r=>r.id===e.id);
    const reopened=new DeliveryQueue(opts);emitted.length=0;
    reopened.replayEntry(reopened.findEntry(owner.id));
    ownerReplayed=emitted.at(-1)?.content?.[0]?.content?.text;
    await reopened.close();
   }finally{q.save=origSave;resume.resolve();await running;}
   return {events:f.events,logs,saveCount,disk:[diskEntry.state,diskEntry.cardSnapshot?.status],mem:[memEntry,memCard],ownerMem,ownerReplayed};
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 };
 const failed=await runLinked(true);
 assert.equal(failed.events.at(-1),'exit:73');
 assert.deepEqual(failed.disk,['writing','completed']);
 assert.deepEqual(failed.mem,['writing','completed']);
 assert.equal(failed.ownerMem,failed.ownerReplayed);
 assert.match(failed.ownerMem,/排队/);
 assert.equal(failed.logs.filter(([e,p])=>e==='bridge-close-error'&&p.code==='EPERM').length,1);

 const ok=await runLinked(false);
 assert.equal(ok.events.at(-1),'exit:73');
 assert.equal(ok.saveCount,1);
 assert.deepEqual(ok.disk,['unverified','failed']);
 assert.deepEqual(ok.mem,['unverified','failed']);
 assert.equal(ok.ownerMem,ok.ownerReplayed);
 assert.match(ok.ownerMem,/未核实/);
});

test('R7-1 exact receipt primary save failure rolls back recordId and recordMap so unlock converges to delivered',{timeout:10000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-receipt-rollback-'));
 try{
  const tr=path.join(dir,'transcript.jsonl');fs.writeFileSync(tr,'');
  let now=10000;const logs=[];
  const opts={directory:dir,runId:'test',terminalId:'terminal',emit(){},log:(e,d)=>logs.push([e,d]),now:()=>now,verifyMs:5000,inspect:async()=>({ready:true,sessionId:'S',transcriptPath:tr}),pause:async()=>{},write:async()=>{}};
  const q=new DeliveryQueue(opts);q.kick=()=>{};
  const [e]=q.enqueue({messageId:'m',prompt:[{type:'text',text:'hello exact'}]});
  await q.step();
  assert.equal(e.state,'verifying');
  fs.appendFileSync(tr,JSON.stringify({type:'user',uuid:'receipt-1',sessionId:'S',timestamp:new Date(now+100).toISOString(),message:{role:'user',content:'hello exact'}})+'\n');
  const origSave=q.save.bind(q);
  let hitClaimSave=false;
  q.save=()=>{
   if(!hitClaimSave&&e.state==='delivered'&&e.recordId==='receipt-1'){hitClaimSave=true;throw Object.assign(Error('locked primary'),{code:'EPERM'});}
   return origSave();
  };
  now+=500;await q.step();
  assert.equal(hitClaimSave,true,'fault must hit settle primary save after receipt UUID claim');
  assert.equal(e.state,'verifying');
  assert.equal(e.recordId,undefined);
  assert.equal(Object.hasOwn(q.state.recordMap,'receipt-1'),false);
  q.save=origSave;
  now+=10000;await q.step();
  assert.equal(e.state,'delivered');
  assert.equal(e.recordId,'receipt-1');
  assert.equal(q.state.recordMap['receipt-1'],'m');
  const reopened=new DeliveryQueue(opts);
  const loaded=reopened.findEntry('m');
  assert.equal(loaded.state,'delivered');
  assert.equal(loaded.recordId,'receipt-1');
  await q.close();await reopened.close();
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('R7-1 prune compaction save failure after delivered commit never overwrites delivered with unverified past deadline',{timeout:10000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-prune-delivered-'));
 try{
  const tr=path.join(dir,'transcript.jsonl');fs.writeFileSync(tr,'');
  let now=10000;const logs=[];
  const opts={directory:dir,runId:'test',terminalId:'terminal',emit(){},log:(e,d)=>logs.push([e,d]),now:()=>now,verifyMs:5000,inspect:async()=>({ready:true,sessionId:'S',transcriptPath:tr}),pause:async()=>{},write:async()=>{}};
  const seed=new DeliveryQueue(opts);seed.kick=()=>{};
  for(let i=0;i<500;i++)seed.state.entries.push({id:'history-'+i,display:'h'+i,body:'h'+i,source:'user',human:true,createdAt:now-10000+i,finishedAt:now-5000+i,state:'delivered'});
  seed.save();await seed.close();
  const q=new DeliveryQueue(opts);q.kick=()=>{};
  const [e]=q.enqueue({messageId:'m501',prompt:[{type:'text',text:'hello 501'}]});
  await q.step();
  fs.appendFileSync(tr,JSON.stringify({type:'user',uuid:'actual-receipt',sessionId:'S',timestamp:new Date(now+100).toISOString(),message:{role:'user',content:'hello 501'}})+'\n');
  const origSave=q.save.bind(q);let tripped=false;
  q.save=()=>{if(!tripped&&e.state==='delivered'&&q.state.entries.length===500){tripped=true;throw Object.assign(Error('locked compaction'),{code:'EPERM'});}return origSave();};
  now=e.verifyDeadline+10;
  await q.step();
  q.save=origSave;
  assert.equal(tripped,true);
  assert.equal(e.state,'delivered');
  assert.equal(e.recordId,'actual-receipt');
  assert.equal(logs.filter(([ev,d])=>ev==='delivery-prune-save-error'&&d.code==='EPERM').length,1);
  const reopened=new DeliveryQueue(opts);
  assert.equal(reopened.findEntry('m501').state,'delivered');
  assert.equal(reopened.findEntry('m501').recordId,'actual-receipt');
  assert.equal(reopened.allEntries().filter(x=>x.id==='history-0').length,1);
  assert.equal(reopened.allEntries().length,501);
  await q.close();await reopened.close();
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('R7-1 read-only history merge deduplicates stale archived card in favor of live ledger entry',{timeout:6000},async()=>{
 const mergeLine=source.split('\n').find(l=>l.includes('archived.filter')&&l.includes('ledger.entries'));
 assert.ok(mergeLine,'read-only bridge load must deduplicate archived against live ledger entries');
 const fn=new Function('archived','ledger',mergeLine+'\nreturn {entries,byId};');
 const stale={id:'m1',state:'unverified',cardSnapshot:{status:'failed',title:'送入终端 · 未核实'}};
 const live={id:'m1',state:'delivered',cardSnapshot:{status:'completed',title:'送入终端 · 已送达'}};
 const older={id:'h0',state:'delivered',cardSnapshot:{status:'completed',title:'送入终端 · 已送达'}};
 const {entries,byId}=fn([older,stale],{entries:[live]});
 assert.deepEqual(entries.map(x=>[x.id,x.state]),[['h0','delivered'],['m1','delivered']]);
 assert.equal(byId('m1').cardSnapshot.title,'送入终端 · 已送达');
});

test('R7-1 self-referencing owner rollback restores in_progress card before subsequent enqueue saves',{timeout:10000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-self-owner-'));
 try{
  const tr=path.join(dir,'transcript.jsonl');fs.writeFileSync(tr,'');
  const emitted=[];
  const opts={directory:dir,runId:'test',terminalId:'terminal',emit:u=>emitted.push(u),inspect:async()=>({ready:false,reason:'ended'}),pause:async()=>{},write:async()=>{}};
  const q=new DeliveryQueue(opts);q.kick=()=>{};
  const [first]=q.enqueue({messageId:'first',prompt:[{type:'text',text:'first'}]}),[owner]=q.enqueue({messageId:'owner',prompt:[{type:'text',text:'owner'}]});
  q.transfer([first.id],owner.id);
  first.state='delivered';q.save();
  assert.equal(owner.cardSnapshot.status,'in_progress');
  const origSave=q.save.bind(q);
  q.save=()=>{throw Object.assign(Error('locked primary'),{code:'EPERM'});};
  await assert.rejects(()=>q.step(),{code:'EPERM'});
  assert.equal(owner.state,'queued');
  assert.equal(owner.cardSnapshot.status,'in_progress');
  q.save=origSave;
  q.enqueue({messageId:'third',prompt:[{type:'text',text:'third'}]});
  const reopened=new DeliveryQueue(opts);emitted.length=0;
  const loadedOwner=reopened.findEntry('owner');
  assert.equal(loadedOwner.state,'queued');
  assert.equal(loadedOwner.cardSnapshot.status,'in_progress');
  reopened.replayEntry(loadedOwner);
  assert.match(emitted.at(-1).title,/排队中/);
  await q.close();await reopened.close();
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('R7-1 exact receipt primary save failure followed by terminal end or deadline converges to delivered without cancelling',{timeout:10000},async()=>{
 for(const mode of ['ended','deadline','still-locked']){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-exact-end-'+mode+'-'));
  try{
   const tr=path.join(dir,'t.jsonl');fs.writeFileSync(tr,'');
   let now=10000,locked=false,hitClaim=false,started=false;
   const opts={directory:dir,runId:'r',terminalId:'t',now:()=>now,pause:async()=>{},emit(){},write:async()=>{},inspect:async()=>{
    if(started){
     if(mode!=='still-locked')locked=false;
     return mode==='ended'?{ready:false,reason:'ended'}:{ready:true,sessionId:'s',transcriptPath:tr};
    }
    return {ready:true,sessionId:'s',transcriptPath:tr};
   }};
   const q=new DeliveryQueue(opts);q.kick=()=>{};
   const [e]=q.enqueue({messageId:'m',prompt:[{type:'text',text:'hello'}]});
   await q.step();now=14000;await q.step();
   const row={type:'user',uuid:'receipt-one',sessionId:'s',timestamp:new Date(now+50).toISOString(),message:{content:e.body}};
   fs.appendFileSync(tr,JSON.stringify(row)+'\n');
   const origSave=q.save.bind(q);
   q.save=()=>{if(locked&&(hitClaim||e.state==='delivered'&&e.recordId==='receipt-one')){hitClaim=true;throw Object.assign(Error('locked'),{code:'EPERM'});}return origSave();};
   locked=true;now+=100;await q.step();
   now=mode==='ended'?18000:e.verifyDeadline+1;started=true;
   await q.run();
   assert.equal(hitClaim,true,'must hit claim save EPERM for '+mode);
   if(mode==='still-locked'){
    assert.equal(e.state,'verifying');
    assert.equal(!!q.timer,true,'queue must keep polling while lock persists');
    locked=false;await q.step();
   }
   assert.equal(e.state,'delivered');
   assert.equal(e.recordId,'receipt-one');
   const reopened=new DeliveryQueue(opts);
   assert.equal(reopened.findEntry('m').state,'delivered');
   assert.equal(reopened.findEntry('m').recordId,'receipt-one');
   await q.close();await reopened.close();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
});

test('R7-1 synchronous nested settle failure during emit never rolls back outer committed receipt claim',{timeout:10000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-nested-settle-'));
 try{
  const tr=path.join(dir,'t.jsonl');fs.writeFileSync(tr,'');
  let now=10000,locked=false;const out=[],logs=[];
  const opts={directory:dir,runId:'r',terminalId:'t',now:()=>now,verifyMs:1000,pause:async()=>{},write:async()=>{},emit:u=>out.push(u),log:ev=>logs.push(ev),inspect:async()=>({ready:true,sessionId:'s',transcriptPath:tr})};
  const q=new DeliveryQueue(opts);q.kick=()=>{};
  for(let i=0;i<500;i++)q.state.entries.push({id:'history-'+i,body:'history',display:'history',state:'delivered',finishedAt:9999,createdAt:5000});
  q.save();
  const [one]=q.enqueue({messageId:'one',prompt:[{type:'text',text:'one'}]}),[two]=q.enqueue({messageId:'two',prompt:[{type:'text',text:'two'}]});
  const act=new Activity({queue:q,formal:true,pollMs:60000,result(){},emit(){},log:ev=>logs.push(ev)});act.kick=()=>{};
  const i=source.indexOf('const deliveryUpdate='),j=source.indexOf('const text=',i);
  const update=vm.runInNewContext(source.slice(i,j)+'\ndeliveryUpdate',{forward:(_ctx,u)=>out.push(u)});
  q.emit=u=>update({activity:act},u);
  act.open('rpc',[one,two]);await q.step();
  const row={type:'user',uuid:'receipt-one',sessionId:'s',message:{role:'user',content:'one'},timestamp:new Date(10500).toISOString()};
  fs.appendFileSync(tr,JSON.stringify(row)+'\n');
  act.release('rpc');act.hook({hook_event_name:'Stop'});
  assert.ok(act.released.pendingTerminalHook);
  now=15000;
  const origSave=q.save.bind(q);
  q.save=()=>{
   if(locked)throw Object.assign(Error('locked after outer commit'),{code:'EPERM'});
   const res=origSave();
   if(one.state==='delivered'&&one.recordId==='receipt-one')locked=true;
   return res;
  };
  await q.step();
  locked=false;q.save=origSave;
  assert.equal(one.state,'delivered');
  assert.equal(one.recordId,'receipt-one');
  assert.equal(q.state.recordMap['receipt-one'],'one');
  assert.ok(logs.includes('delivery-prune-save-error'));
  await q.step();
  const disk=JSON.parse(fs.readFileSync(q.file,'utf8'));
  assert.equal(disk.entries.find(x=>x.id==='one')?.recordId,'receipt-one');
  assert.equal(disk.recordMap['receipt-one'],'one');
  const reopened=new DeliveryQueue(opts);
  assert.equal(reopened.displayRecord(row)?.id,'one');
  await act.close();await q.close();await reopened.close();
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('R7-1 incomplete receipt scan on terminal end or disconnect preserves verifying for retry while empty end cancels',{timeout:10000},async()=>{
 for(const mode of ['observed-ended','observed-disconnect','claim-then-grow-ended','empty-ended']){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-scan-err-'+mode+'-'));
  try{
   const tr=path.join(dir,'s.jsonl');fs.writeFileSync(tr,'');
   let now=10000,phase='ready',locked=false,grown=false,hitFault=false,kicked=0;
   const opts={directory:dir,runId:'r',terminalId:'t',now:()=>now,verifyMs:5000,pause:async()=>{},emit(){},write:async()=>{},
    watchWriteConnection:()=>()=>phase!=='ready'&&mode==='observed-disconnect',
    inspect:async()=>{
     if(phase==='ended'){
      if(mode==='claim-then-grow-ended'&&!grown){fs.appendFileSync(tr,JSON.stringify({type:'system',sessionId:'S',subtype:'turn_duration',uuid:'sys-row'})+'\n');grown=true;}
      return {ready:false,reason:'ended'};
     }
     return {ready:true,sessionId:'S',transcriptPath:tr};
    }};
   const q=new DeliveryQueue(opts);q.kick=()=>{kicked++;};
   const act=new Activity({queue:q,formal:true,now:()=>now,result(){},fail(){},emit(){},log(){}});act.kick=()=>{};
   const [e]=q.enqueue({messageId:'one',prompt:[{type:'text',text:'one'}]});
   act.open('rpc',[e]);await q.step();assert.equal(e.state,'verifying');
   now+=650;
   const row={sessionId:'S',uuid:'ack-one',type:'user',timestamp:new Date(now).toISOString(),message:{role:'user',content:'one'}};
   if(mode!=='empty-ended')fs.appendFileSync(tr,JSON.stringify(row)+'\n');
   const size=fs.statSync(tr).size,origSave=q.save.bind(q);
   q.save=()=>{
    if(locked){
     if(mode==='claim-then-grow-ended'&&(e.state==='delivered'&&e.recordId==='ack-one'||grown&&e.transcriptObservedSize>size)){hitFault=true;throw Object.assign(Error('locked'),{code:'EPERM'});}
     if((mode==='observed-ended'||mode==='observed-disconnect')&&e.state==='verifying'&&e.transcriptObservedSize===size){hitFault=true;throw Object.assign(Error('locked'),{code:'EPERM'});}
    }
    return origSave();
   };
   locked=mode!=='empty-ended';phase='ended';kicked=0;
   if(mode==='observed-ended'||mode==='empty-ended')await act.poll();
   else{now=e.verifyDeadline+1;await q.run();}
   if(mode==='empty-ended'){
    assert.equal(e.state,'cancelled');
   }else{
    assert.equal(hitFault,true,'fault must trigger for '+mode);
    assert.equal(e.state,'verifying');
    if(mode==='observed-ended')assert.equal(kicked,1,'terminalEnded must schedule retry after scan error');
    else assert.equal(!!q.timer,true,'worker must schedule retry timer after scan error');
    locked=false;q.save=origSave;
    await q.step();
    assert.equal(e.state,'delivered');
    assert.equal(e.recordId,'ack-one');
    const reopened=new DeliveryQueue(opts);
    assert.equal(reopened.displayRecord(row)?.id,'one');
    await reopened.close();
   }
   await act.close();await q.close();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
});

test('R7-1 monotonic transcript watermarks survive save EPERM to reject replaced receipts while intact history still delivers',{timeout:10000},async()=>{
 for(const mode of ['shrink-invalidated','bind-replaced','highwater-shrink','intact-control']){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-watermark-'+mode+'-'));
  try{
   const tr=path.join(dir,'s.jsonl');
   let now=10000,locked=false,hit=false;
   const opts={directory:dir,runId:'r',terminalId:'t',now:()=>now,verifyMs:5000,pause:async()=>{},emit(){},write:async()=>{},
    inspect:async()=>({ready:true,sessionId:'S',transcriptPath:tr,awaitingTranscript:mode==='bind-replaced'})};
   if(mode!=='bind-replaced')fs.writeFileSync(tr,JSON.stringify({type:'system',sessionId:'S',uuid:'meta'})+'\n');
   const q=new DeliveryQueue(opts);q.kick=()=>{};
   const [e]=q.enqueue({messageId:'old',prompt:[{type:'text',text:'same body'}]});
   await q.step();
   const origSave=q.save.bind(q);
   q.save=()=>{if(locked){hit=true;throw Object.assign(Error('locked'),{code:'EPERM'});}return origSave();};
   const repl={type:'user',uuid:'replacement-only',sessionId:'S',timestamp:new Date(now+200).toISOString(),message:{role:'user',content:'same body'}};
   if(mode==='shrink-invalidated'){
    fs.appendFileSync(tr,JSON.stringify({type:'system',sessionId:'S',uuid:'pad'})+'\n');
    now+=100;await q.step();
    fs.truncateSync(tr,e.startOffset+1);
    locked=true;now+=100;await q.step();
    assert.equal(hit,true);assert.equal(e.transcriptInvalidated,true);
    fs.truncateSync(tr,e.startOffset);fs.appendFileSync(tr,JSON.stringify(repl)+'\n');
   }else if(mode==='bind-replaced'){
    fs.writeFileSync(tr,JSON.stringify({type:'system',sessionId:'S',uuid:'first-file'})+'\n');
    locked=true;now+=100;await q.step();
    assert.equal(hit,true);assert.equal(e.awaitingTranscript,false);assert.ok(e.transcriptIdentity);
    fs.renameSync(tr,tr+'.old');fs.writeFileSync(tr,JSON.stringify(repl)+'\n');
   }else if(mode==='highwater-shrink'){
    fs.appendFileSync(tr,JSON.stringify({type:'system',sessionId:'S',uuid:'big',pad:'x'.repeat(1024)})+'\n');
    locked=true;now+=100;await q.step();
    assert.equal(hit,true);assert.ok(e.transcriptObservedSize>1000);
    fs.truncateSync(tr,e.startOffset);fs.appendFileSync(tr,JSON.stringify(repl)+'\n');
   }else{
    fs.appendFileSync(tr,JSON.stringify({type:'system',sessionId:'S',uuid:'pad'})+'\n');
    locked=true;now+=100;await q.step();
    assert.equal(hit,true);
    fs.appendFileSync(tr,JSON.stringify(repl)+'\n');
   }
   locked=false;q.save=origSave;
   now=e.verifyDeadline+1;await q.step();
   const reopened=new DeliveryQueue(opts);
   if(mode==='intact-control'){
    assert.equal(e.state,'delivered');
    assert.equal(reopened.findEntry('old').state,'delivered');
    assert.equal(reopened.displayRecord(repl)?.id,'old');
   }else{
    assert.equal(e.state,'unverified');
    assert.equal(e.recordId,undefined);
    assert.equal(reopened.findEntry('old').state,'unverified');
    assert.equal(reopened.displayRecord(repl),undefined);
   }
   await q.close();await reopened.close();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
});

test('R7-1 nextPollDelay uses pollMs past verifyDeadline instead of 1ms busy spin while still converging on unlock',{timeout:6000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-poll-delay-'));
 try{
  const tr=path.join(dir,'s.jsonl');fs.writeFileSync(tr,'');
  let now=10000;
  const opts={directory:dir,runId:'r',terminalId:'t',now:()=>now,pollMs:1000,verifyMs:5000,pause:async()=>{},emit(){},write:async()=>{},inspect:async()=>({ready:true,sessionId:'S',transcriptPath:tr})};
  const q=new DeliveryQueue(opts);q.kick=()=>{};
  const [e]=q.enqueue({messageId:'m',prompt:[{type:'text',text:'hello'}]});
  await q.step();
  now=e.verifyDeadline-40;
  assert.equal(q.nextPollDelay(),41);
  now=e.verifyDeadline+500;
  assert.equal(q.nextPollDelay(),1000);
  await q.close();
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('R7-1 dirty transcript watermarks flush on next unlocked poll and on close so clean reopen rejects replaced receipts',{timeout:10000},async()=>{
 for(const mode of ['shrink-reload','bind-reload','highwater-reload','close-flush-only']){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r7-dirty-flush-'+mode+'-'));
  try{
   const tr=path.join(dir,'s.jsonl');
   let now=10000,locked=false,hit=false;
   const opts={directory:dir,runId:'r',terminalId:'t',now:()=>now,verifyMs:20000,pause:async()=>{},emit(){},write:async()=>{},
    inspect:async()=>({ready:true,sessionId:'S',transcriptPath:tr,awaitingTranscript:mode==='bind-reload'||mode==='close-flush-only'})};
   if(mode!=='bind-reload'&&mode!=='close-flush-only')fs.writeFileSync(tr,JSON.stringify({type:'system',sessionId:'S',uuid:'meta'})+'\n');
   let q=new DeliveryQueue(opts);q.kick=()=>{};
   let [e]=q.enqueue({messageId:'old',prompt:[{type:'text',text:'same body'}]});
   await q.step();
   const origSave=q.save.bind(q);
   q.save=()=>{if(locked){hit=true;throw Object.assign(Error('locked'),{code:'EPERM'});}return origSave();};
   if(mode==='shrink-reload'){
    fs.appendFileSync(tr,JSON.stringify({type:'system',sessionId:'S',uuid:'pad'})+'\n');
    now+=100;await q.step();
    fs.truncateSync(tr,e.startOffset+1);
    locked=true;now+=100;await q.step();
   }else if(mode==='bind-reload'||mode==='close-flush-only'){
    fs.writeFileSync(tr,JSON.stringify({type:'system',sessionId:'S',uuid:'first-file'})+'\n');
    locked=true;now+=100;await q.step();
   }else{
    fs.appendFileSync(tr,JSON.stringify({type:'system',sessionId:'S',uuid:'big',pad:'x'.repeat(1024)})+'\n');
    locked=true;now+=100;await q.step();
   }
   assert.equal(hit,true,'fault must trigger for '+mode);
   locked=false;q.save=origSave;
   if(mode!=='close-flush-only'){
    now+=100;await q.step();
    const diskBeforeClose=JSON.parse(fs.readFileSync(q.file,'utf8')).entries[0];
    if(mode==='shrink-reload')assert.equal(diskBeforeClose.transcriptInvalidated,true);
    else if(mode==='bind-reload'){assert.equal(diskBeforeClose.awaitingTranscript,false);assert.ok(diskBeforeClose.transcriptIdentity);}
    else assert.ok(diskBeforeClose.transcriptObservedSize>1000);
   }
   await q.close();
   const diskClosed=JSON.parse(fs.readFileSync(q.file,'utf8')).entries[0];
   if(mode==='shrink-reload')assert.equal(diskClosed.transcriptInvalidated,true);
   else if(mode==='bind-reload'||mode==='close-flush-only'){assert.equal(diskClosed.awaitingTranscript,false);assert.ok(diskClosed.transcriptIdentity);}
   else assert.ok(diskClosed.transcriptObservedSize>1000);
   const repl={type:'user',uuid:'replacement-only',sessionId:'S',timestamp:new Date(now+200).toISOString(),message:{role:'user',content:'same body'}};
   if(mode==='bind-reload'||mode==='close-flush-only'){fs.renameSync(tr,tr+'.old');fs.writeFileSync(tr,JSON.stringify(repl)+'\n');}
   else{fs.truncateSync(tr,e.startOffset);fs.appendFileSync(tr,JSON.stringify(repl)+'\n');}
   q=new DeliveryQueue(opts);q.kick=()=>{};e=q.findEntry('old');
   now+=100;await q.step();now=e.verifyDeadline+1;await q.step();
   assert.equal(e.state,'unverified');
   assert.equal(e.recordId,undefined);
   const reopened=new DeliveryQueue(opts);
   assert.equal(reopened.findEntry('old').state,'unverified');
   assert.equal(reopened.displayRecord(repl),undefined);
   await q.close();await reopened.close();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
});
