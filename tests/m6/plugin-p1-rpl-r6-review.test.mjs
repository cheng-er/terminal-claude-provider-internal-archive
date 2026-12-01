import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import vm from 'node:vm';
import {PLUGIN_GRACE_MS} from '../../stage/terminal-chat/shared/close-budgets.mjs';
const root=path.resolve(import.meta.dirname,'../..');
const bridge='stage/terminal-chat/bridge.mjs';
const norm=source=>source.replaceAll('\r\n','\n');
const read=file=>norm(fs.readFileSync(path.join(root,file),'utf8'));
const source=read(bridge);
function slice(text,from,to){
 const start=text.indexOf(from),end=text.indexOf(to,start);
 assert.ok(start>=0&&end>start,from);
 return text.slice(start,end);
}
const writer=slice(source,'const acpFrame=',"process.stdout.on('error'");
const start=source.indexOf('let queue=Promise.resolve(),cancelEpoch=0,currentPrompt;');
const end=source.indexOf('\n});',source.indexOf('if(!fatalExit)process.exit(closeCode);',start));
assert.ok(start>=0&&end>start);
const scheduler=source.slice(start,end+4);
const flush=async()=>{for(let i=0;i<5;i++)await new Promise(setImmediate);};
const gate=()=>Promise.withResolvers();
const reply=(id,result)=>({jsonrpc:'2.0',id,result});
const stale=id=>({jsonrpc:'2.0',id,error:{code:-32603,message:'STALE_SESSION',data:{code:'STALE_SESSION'}}});
const textPrompt={prompt:[{type:'text',text:'synthetic'}]};
const line=(id,method,sessionId,rest={})=>JSON.stringify({jsonrpc:'2.0',id,method,params:{sessionId,...rest}});
function fixture({open,close,set,onHandoff,onCancel,onPermission,project,realProcess=false}={}){
 const events=[], callbacks={};
 const makeSession=id=>{
  const ctx={sessionId:id,retired:false,requests:{pending:null,unanswered:new Set()},localOutputs:new Map(),deferredTools:new Map(),
   reader:{async close(){}},childReader:{async close(){}},managed:{directMcp:true,historyBinding:null,loadedBinding:null,runtime:{hiddenTerminal:true},options:{},
    async open(sid,cwd,load,opts){this.loadedBinding={sid};return open?open(sid,cwd,load,opts):{sid};},
    async closeDirect(){if(close)return close(id);events.push('close');},async set(key,value){return set?set(id,key,value):{key,value};},
    async binding(){return {};},async hasPendingOptions(){return false;},async finishPrompt(){}}};
  ctx.delivery={enqueue(_p,requestId){return [{id:requestId}];},async close(){}};
  ctx.activity={terminalEnded(){},open(requestId){onHandoff?.(ctx,requestId);},async cancel(){await onCancel?.(ctx);},async close(){}};
  return ctx;
 };
 const processMock=realProcess?process:{argv:[],env:{},stdin:{},stdout:{write(frame,cb){events.push(JSON.parse(frame));cb?.();}},exit(code){events.push('exit:'+code);}};
 const box={
  performance,PLUGIN_GRACE_MS,detached:false,directory:null,clearForeground(){},
  makeSession,currentSession:makeSession('terminal-a'),managedTimer:null,fatalExit:false,retiredMirror:false,nativeCommands:null,currentPrompt:undefined,
  switchSession(ctx,next){ctx.retired=true;box.currentSession=next;return next;},promptRun:c=>c,
  async rejectsOpen(){return false;},enableProcessLog(){},log(){},acpSummary:m=>({id:m.id}),closePermissionRun(){},
  answerPermission:(_ctx,params)=>onPermission?.(params),announceMcpWait(){},watchManaged(){},async pollManaged(){},
  clearTimeout,clearInterval,setTimeout,AbortController,resumeGuard:{loaded(){},intercept:()=>false},
  parseMessage:body=>({body}), routeCommand:()=>null, forwardNotice:()=>null,
  async readyManaged(ctx){return {ctx};},throwIfCancelled(signal){if(signal?.aborted)throw Error('cancelled');},
  async runSessionWork(_ctx,work){return work();},directOpenError:err=>err.code??err.message,exitOnError(error){throw error;},
  async replayLoadHistory(ctx,binding){await project?.(ctx,binding,box.sendValue);},
  sink:{flushCounts:async()=>{}},process:processMock,
  readline:realProcess?readline:{createInterface:()=>({on(name,fn){callbacks[name]=fn;return this;}})},
 };
 const flushExit=slice(source,'async function flushBeforeExit(','async function exitOnError(');
 vm.runInNewContext(writer+'\nconst result=(ctx,id,value)=>send(ctx,{jsonrpc:"2.0",id,result:value});\n'+flushExit+scheduler+'\nthis.sendValue=send;this.finishTurn=(ctx,id)=>{if(!ctx.retired)result(ctx,id,{stopReason:"end_turn"});};',box);
 return {events,box,send(id,method,sid,params){callbacks.line(line(id,method,sid,params));},eof(){return callbacks.close();}};
}
function history(ctx,_binding,send){if(ctx.sessionId==='terminal-b')send(ctx,{jsonrpc:'2.0',method:'session/update',params:{sessionId:'terminal-b',update:{content:{type:'text',text:'B-FIXTURE-HISTORY'}}}});}
if(process.argv.includes('--child-backpressure')){
 const bulk='x'.repeat(2*1024*1024);
 fixture({realProcess:true,async project(ctx,_binding,send){
  await new Promise((resolve,reject)=>process.send({phase:'beforeHistory'},err=>err?reject(err):resolve()));
  send(ctx,{jsonrpc:'2.0',method:'session/update',params:{sessionId:ctx.sessionId,update:{content:{type:'text',text:bulk}}}});
  await new Promise((resolve,reject)=>process.send({pending:process.stdout.writableLength},err=>err?reject(err):resolve()));
 }});
}else{
 for(const kind of ['direct-exit','recovery-lock','mcp-receipt','prepare-sdk','session/close']){
  test('B history and reply during held '+kind,{timeout:6500},async()=>{
   const enter=gate(),release=gate();
   const block=async()=>{enter.resolve();await release.promise;};
   const managed=read('stage/terminal-chat/managed-bridge.mjs');
   const recovery=read('stage/terminal-chat/recovery-access.mjs');
   const prepare=vm.runInNewContext(slice(managed,' async prepareDirectOpen(',' async closeDirect(').replace(' async prepareDirectOpen(','async function prepare(')+'\nprepare',{
    Date,setTimeout,readCoordinatorLease:async()=>({directMcpReady:kind==='direct-exit'}),directProcessAlive:()=>true,
    async checkStartupHost(){await block();}, requestDirectExit:block,
    fs:{existsSync:()=>false},sweepDirectKeys(){},prepareDirectOpen:()=>({path:'synthetic/next'}),removeDirectKey(){},
   });
   let attempts=0;
   const lease=vm.runInNewContext(slice(recovery,'export async function runChangeLease(','// Shared by open').replace('export ','')+'\nrunChangeLease',{
    Date,async withNativeRunLease(_ctx,callback){if(kind==='recovery-lock')await block();attempts++;return callback({});},
    pendingReceipts:()=>kind==='mcp-receipt'&&attempts===1?[{kind:'mcp'}]:[],inflightMcp:()=>true,
    abortablePause:block,
   });
   const method=slice(managed,' async closeDirect(',' async assertCurrentOpen(').replace(' async closeDirect(','async function closeDirectFixture(');
   const closeMethod=vm.runInNewContext(method+'\ncloseDirectFixture',{
    Date,AbortSignal,path,managedPath:()=> 'binding',recoveryLease:async(_dir,_sid,work)=>work(),
    readJson:async file=>file==='binding'?{runId:'run-a',directMcp:{path:'synthetic/old'}}:{activateRequest:'fixture'},
    requestDirectExit:block,removeDirectKey(){},
   });
   const owner={directMcp:true,sid:'terminal-a',directory:'synthetic',intent:{activateRequest:'fixture'},runtime:{nativeMcpPrivateRoot:'synthetic'},async writeIntent(){}};
   const f=fixture({project:history,async close(sid){if(sid==='terminal-a')await closeMethod.call(owner);},async open(sid,_cwd,_load,{allowHostWait,isCurrent}){
    if(sid==='terminal-a'){
     const assertCurrent=()=>{if(!isCurrent())throw Error('STALE_SESSION');};
     if(kind==='direct-exit'||kind==='prepare-sdk')await prepare.call(owner,{upstream:{}},{runId:'run-a',directMcp:{path:'synthetic/old'}},null,{allowHostWait,assertCurrent});
     else if(kind==='recovery-lock'||kind==='mcp-receipt'){await lease('scratch',sid,async()=>{}, {onWait:allowHostWait});assertCurrent();}
    }
    return {sid};
   }});
   f.send(1,kind==='session/close'?'session/close':'session/load','terminal-a');await enter.promise;
   const time=performance.now();
   try{
    f.send(2,'session/load','terminal-b');await flush();
    const held=f.events.slice();
    console.log(JSON.stringify({kind,held,ms:Math.round(performance.now()-time)}));
    assert.ok(performance.now()-time<3000);
    assert.equal(held.length,2);
    assert.equal(held[0].params?.sessionId,'terminal-b');
    assert.deepEqual(held[1],reply(2,{sid:'terminal-b'}));
   }finally{release.resolve();await flush();}
   assert.deepEqual(f.events.slice(2),[stale(1)]);
  });
 }
 test('close and config stay FIFO while permission bypasses the same-session lane',async()=>{
  const entered=gate(),close=gate(),set=gate(),ops=[];
  const f=fixture({async close(){ops.push('close');entered.resolve();await close.promise;},async set(){ops.push('set');await set.promise;return {mode:'fixture'};},onPermission(){ops.push('permission');}});
  f.send(1,'session/close','terminal-a');await entered.promise;
  f.send(2,'session/set_mode','terminal-a',{modeId:'fixture'});
  f.send(3,'session/load','terminal-a');
  f.send(undefined,'_terminal_chat/permission_reply','terminal-a');
  await flush();
  assert.deepEqual(ops,['close','permission']);
  assert.deepEqual(f.events,[]);
  close.resolve();await flush();
  assert.deepEqual(ops,['close','permission','set']);
  assert.deepEqual(f.events,[reply(1,{})]);
  set.resolve();await flush();
  assert.deepEqual(f.events,[reply(1,{}),reply(2,{mode:'fixture'}),reply(3,{sid:'terminal-a'})]);
 });
 test('cancel stays fast while a held same-session load keeps a subsequent prompt queued',async()=>{
  const entered=gate(),release=gate(),handled=[];
  const f=fixture({async open(sid,_cwd,_load,opts){opts.allowHostWait();entered.resolve();await release.promise;return {sid};},
   async onCancel(){handled.push('cancel');},onHandoff(){handled.push('prompt');}});
  f.send(1,'session/load','terminal-a');await entered.promise;
  f.send(2,'session/prompt','terminal-a',textPrompt);
  await flush();
  const beforeCancel=handled.slice();
  f.send(3,'session/cancel','terminal-a');await flush();
  const beforeRelease=f.events.slice();
  release.resolve();await flush();
  assert.deepEqual(beforeCancel,[],'a prompt must stay queued behind the held load');
  assert.deepEqual(handled,['cancel','prompt']);
  assert.deepEqual(beforeRelease,[reply(3,{})]);
  assert.deepEqual(f.events,[reply(3,{}),reply(1,{sid:'terminal-a'})]);
 });
 test('a live prompt after Activity handoff must not get STALE_SESSION',async()=>{
  let pending;
  const f=fixture({onHandoff(ctx,id){pending={ctx,id};}});
  f.send(1,'session/prompt','terminal-a',textPrompt);await flush();assert.equal(pending?.id,1);
  assert.deepEqual(f.events,[]);
  f.box.finishTurn(pending.ctx,pending.id);
  await flush();assert.deepEqual(f.events,[reply(1,{stopReason:'end_turn'})]);
 });
 test('a later same-session load may answer before a delegated prompt (I2 ruling)',async()=>{
  let pending;
  const f=fixture({onHandoff(ctx,id){pending={ctx,id};}});
  f.send(1,'session/prompt','terminal-a',textPrompt);await flush();assert.equal(pending?.id,1);
  f.send(2,'session/load','terminal-a');await flush();
  const before=f.events.map(row=>row.id);
  f.box.finishTurn(pending.ctx,pending.id);await flush();
  const ids=f.events.map(row=>row.id);
  console.log(JSON.stringify({case:'active prompt vs later load',before,ids}));
  assert.deepEqual(before,[2]);
  assert.deepEqual(ids,[2,1]);
 });
 test('a delegated prompt before switch gets exactly one fixed stale reply',async()=>{
  let pending;
  const f=fixture({onHandoff(ctx,id){pending={ctx,id};},project:history});
  f.send(1,'session/prompt','terminal-a',textPrompt);await flush();assert.equal(pending?.id,1);
  f.send(2,'session/load','terminal-b');await flush();
  f.box.finishTurn(pending.ctx,pending.id);
  await flush();
  const a=f.events.filter(row=>row.id===1);
  console.log(JSON.stringify({case:'delegated prompt after switch',ids:f.events.map(row=>row.id??row.method),a}));
  assert.deepEqual(a,[stale(1)]);
 });
 test('a delegated prompt is answered after EOF even without any session switch',async()=>{
  let pending;
  const f=fixture({onHandoff(ctx,id){pending={ctx,id};}});
  f.send(1,'session/prompt','terminal-a',textPrompt);await flush();assert.equal(pending?.id,1);
  const closing=f.eof();await flush();
  const before=f.events.slice();
  f.box.finishTurn(pending.ctx,pending.id);
  await closing;await flush();
  console.log(JSON.stringify({case:'delegated prompt before EOF',before,after:f.events}));
  assert.deepEqual(before,[]);
  assert.deepEqual(f.events,[reply(1,{stopReason:'end_turn'}),'exit:0']);
 });
 test('numbered fast cancel gets a fixed reply when its context switches during cancellation',async()=>{
  const entered=gate(),release=gate();
  const f=fixture({async onCancel(){entered.resolve();await release.promise;},project:history});
  f.send(1,'session/cancel','terminal-a');await entered.promise;
  f.send(2,'session/load','terminal-b');await flush();
  release.resolve();await flush();
  const a=f.events.filter(row=>row.id===1);
  console.log(JSON.stringify({case:'fast cancel after switch',ids:f.events.map(row=>row.id??row.method),a}));
  assert.deepEqual(a,[stale(1)]);
 });
 test('numbered fast cancel finishes before EOF closes an otherwise idle request lane',async()=>{
  const entered=gate(),release=gate();
  const f=fixture({async onCancel(){entered.resolve();await release.promise;}});
  f.send(1,'session/cancel','terminal-a');await entered.promise;
  const closing=f.eof();await flush();
  const before=f.events.slice();
  release.resolve();await closing;await flush();
  console.log(JSON.stringify({case:'fast cancel before EOF',before,after:f.events}));
  assert.deepEqual(before,[]);
  assert.deepEqual(f.events,[reply(1,{}),'exit:0']);
 });
 test('EOF flushes a queued ACP reply through a real child stdout pipe',{timeout:6000},async t=>{
  const child=spawn(process.execPath,[import.meta.filename,'--child-backpressure'],{
   stdio:['pipe','pipe','pipe','ipc'],windowsHide:true,env:{...process.env,NODE_OPTIONS:''},
  });
  const exited=once(child,'exit'),closed=once(child,'close');
  let unexpected='';
  child.stderr.on('data',data=>unexpected+=data.toString());
  t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();});
  const pending=gate();
  const started=gate();
  child.on('message',m=>m.phase==='beforeHistory'?started.resolve():pending.resolve(m));
  child.stdin.end(line(3,'session/load','terminal-a')+'\n');
  await started.promise;
  const won=await Promise.race([exited.then(()=>true),delay(350).then(()=>false)]);
  const chunks=[];
  child.stdout.on('data',data=>chunks.push(data));
  const [code]=await closed;
  const state=await pending.promise;
  const output=Buffer.concat(chunks).toString('utf8');
  const answer=output.split('\n').find(text=>text.startsWith('{"jsonrpc":"2.0","id":3,'));
  console.log(JSON.stringify({case:'real child EOF',ref:'HEAD',pending:state.pending,exitedBeforeReader:won,bytes:Buffer.byteLength(output),answer:!!answer,code}));
  assert.equal(code,0,unexpected);
  assert.ok(answer,'ACP reply must be delivered before process exit');
  assert.deepEqual(JSON.parse(answer),reply(3,{sid:'terminal-a'}));
 });
}
