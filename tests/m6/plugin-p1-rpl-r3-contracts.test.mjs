import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {noticeUpdate} from '../../stage/terminal-chat/server/notice-transformer.mjs';
import path from 'node:path';
const source=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n');
function slice(start,end){
  const from=source.indexOf(start),to=source.indexOf(end,from);
  assert.ok(from>=0&&to>from,start);
  return source.slice(from,to);
}
const factory=slice('function makeSession(','async function deliverManagedNotice(');
const gate=()=>Promise.withResolvers();
test('cross-run selectRun retires the old context before callbacks can see the new run',()=>{
  const events=[];
  const sandbox={Map,Set,clearTimeout,log(){},makeManaged:()=>({sid:'sid',intent:{agentId:'agent'}}),
    transcriptReader:()=>({close(){}}),SubagentReader:class{},Normalizer:class{},
    closePermissionRun(){events.push('permission');},emitUpdate(ctx,update){events.push([ctx.runId,update.id]);},
    registrationPath:(_directory,terminal,run)=>terminal+'/'+run,directory:'fixture',
    inspect(old,next){
      assert.notEqual(next,old);
      assert.equal(old.retired,true);
      assert.equal(old.runId,'run-a');
      assert.equal(next.runId,'run-b');
      assert.equal(next.terminalId,'terminal');
      assert.equal(next.projectedOwner.runId,'run-a');
      assert.equal(next.cursorHandoff,old.publishedCursor);
      assert.notEqual(next.reader,old.reader);
      assert.equal(next.deferredTools.size,0);
    }};
  vm.runInNewContext(factory+`
    const old=currentSession;
    old.sessionId='sid';old.runId='run-a';old.terminalId='terminal';
    old.projectedOwner={runId:'run-a'};
    old.publishedCursor={main:{}};
    old.deferredTools.set('old',{id:'old'});
    const next=selectRun(old,{terminalId:'terminal',runId:'run-b'});
    inspect(old,next);
  `,sandbox);
  assert.deepEqual(events,[['run-a','old'],'permission']);
});
test('ACP writer rejects a noncurrent context even before its retired flag is set',async()=>{
  const writer=slice('const send=',"process.stdout.on('error'");
  const writes=[];
  const active={sessionId:'B',retired:false},foreign={sessionId:'A',retired:false};
  const sandbox={process:{stdout:{write(value,callback){writes.push(JSON.parse(value));callback?.();}}},acpFrame:JSON.stringify,
    currentSession:active,active,foreign,noticeUpdate,log(){},acpSummary:value=>value};
  const stale=vm.runInNewContext(writer+"\nsend(active,{id:1});displayNotice(foreign,'late','info','A');",sandbox);
  await assert.rejects(stale,/STALE_SESSION/);
  assert.deepEqual(writes,[{id:1}]);
});
test('same-sid read-only load must preserve delivery installed by a bind already in flight',async()=>{
  const bindEntered=gate(),releaseBind=gate(),refreshEntered=gate(),releaseRefresh=gate();
  const binding={state:'running',runId:'run-a',terminalId:'terminal-a',effectiveOptions:{model:'fixture'}};
  const liveDelivery={state:{entries:[]},id:'new-live-delivery'};
  let binds=0;
  const ctx={sessionId:'sid',terminalId:binding.terminalId,runId:binding.runId,regFile:'reg-a',
    reader:{current:null},delivery:null,managed:{sid:'sid',intent:{agentId:'agent'},binding:async()=>binding,
      async open(){this.loadedBinding=binding;return {}; }},
    retired:false,bound:false,managedOpening:false,managedPolling:false,sessionWork:Promise.resolve(),projectedOwner:null,loadTextSeen:new Set(),
    projectedCards:new Map(),publishedPermissions:new Map(),process:{env:{}}};
  const sandbox={ctx,process:{env:{}},Map,Set,path,directory:'fixture',
    fs:{promises:{async readFile(filename){if (filename.includes('delivery-replay')) throw Object.assign(Error('no archive'),{code:'ENOENT'});
      return JSON.stringify({v:1,terminalId:binding.terminalId,runId:binding.runId,entries:[],recordMap:{}});}}},
    log:{count(){}},transportClosed:false,showMcpTimeouts:async()=>{},managedNoticeEvent:()=>null,configOptions:()=>[],update(){},
    selectRun:c=>c,async bind(c){binds++;bindEntered.resolve();await releaseBind.promise;c.delivery=liveDelivery;return true;},
    validRegistrationId:()=>true,registrationPath:()=> 'reg-a',projectionKey:()=> 'fixture',flushLocalOutputs(){},recorded:()=>false,emitUpdate(){},allowHostWait(){},
    makeSession:()=>({reader:{async close(){}},childReader:{async close(){}},projectedCards:new Map(),localOutputs:new Map(),loadTextSeen:new Set()}),
    async refresh(c,{readOnly}){assert.equal(readOnly,true);refreshEntered.resolve();await releaseRefresh.promise;
      c.registration={terminalId:binding.terminalId,runId:binding.runId};}};
  const functions=slice('async function replayLoadHistory(','function watchManaged(');
  const loadMarker="   else if(m.method==='session/load'){";
  const loadBody=slice(loadMarker,"   else if(m.method==='session/close'").slice(loadMarker.length).replace(/\n\s*}\s*$/,'');
  Object.assign(sandbox,{p:{sessionId:ctx.sessionId,cwd:'fixture'},m:{id:1},enableProcessLog(){},promptRun:c=>c,
    result(_ctx,id){assert.equal(id,1);},watchManaged(){},resumeGuard:{loaded(){}}});
  vm.runInNewContext(functions+'\nthis.poll=pollManaged;this.load=async input=>{let ctx=input;'+loadBody+'};',sandbox);
  const poll=sandbox.poll(ctx);
  await bindEntered.promise;
  const loading=sandbox.load(ctx);
  await refreshEntered.promise;
  releaseBind.resolve();
  await poll;
  assert.equal(ctx.delivery,liveDelivery);
  assert.equal(ctx.bound,true);
  releaseRefresh.resolve();
  await loading;
  console.log(JSON.stringify({bound:ctx.bound,delivery:ctx.delivery?.id??null,terminalId:ctx.terminalId,runId:ctx.runId}));
  assert.equal(ctx.delivery,liveDelivery);
  assert.equal(ctx.terminalId,binding.terminalId);
  assert.equal(ctx.runId,binding.runId);
  await sandbox.poll(ctx);
  assert.equal(binds,1);
});

test('retiring context cannot close a reader while its second poll is still in flight',async()=>{
 const regions=slice('function pollReader(','function registrationSessions(');
 const first=gate(),second=gate(),closedReader=gate();
 let readCount=0,closed=0;
 const target={poll(){return ++readCount===1?first.promise:second.promise;},async close(){closed++;closedReader.resolve();}};
 const sandbox={Map,Set,clearTimeout,log(){},makeManaged:()=>({}),closePermissionRun(){},
  emitUpdate(){},transcriptReader:()=>readCount?{close(){}}:target,SubagentReader:class{},Normalizer:class{}};
 const calls=vm.runInNewContext(regions+factory+'\n({old:currentSession, pollReader, makeSession, switchSession})',sandbox);
 const a=calls.pollReader(calls.old,target,{}),b=calls.pollReader(calls.old,target,{});
 first.resolve({});await a;
 assert.equal(readCount,2);
 const beforeRetire=calls.old.readerTasks.has(target);
 const next=calls.switchSession(calls.old,calls.makeSession('B'));
 assert.equal(next.sessionId,'B');
 assert.notEqual(next.reader,target);
 const closedBeforeSecond=closed;
 second.resolve({});await b;
 await closedReader.promise;
 console.log(JSON.stringify({beforeRetire,closedBeforeSecond,readCount,closed}));
 assert.equal(closedBeforeSecond,0);
 assert.equal(closed,1);
});
