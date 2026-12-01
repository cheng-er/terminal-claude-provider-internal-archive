import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {noticeUpdate} from '../../stage/terminal-chat/server/notice-transformer.mjs';

const source=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n');
const functionSlice=(start,end)=>{
  const from=source.indexOf(start),to=source.indexOf(end,from);
  assert.ok(from>=0&&to>from);
  return source.slice(from,to);
};
const connect=functionSlice('async function connectRun(', 'const managedRuntime=');
const refresh=functionSlice('async function refresh(', 'function pollReader(');
const readers=functionSlice('function pollReader(', 'async function bind(');
const run=(code,c)=>vm.runInNewContext(code,{...c,ctx:c});
const gate=()=>Promise.withResolvers();
const base={v:1,terminalId:'terminal-a',runId:'run-a',managedAgentId:'agent',managedSessionId:'sid-a',sessionId:'claude-a',transcriptPath:'/synthetic-a',cwd:'fixture',sessions:[{sessionId:'claude-a',transcriptPath:'/synthetic-a'}]};
const quiet=Object.assign(()=>{},{count(){}});
function fixture(overrides={}){
  class Interactions {}
  class Barrier {
    async prepare(){this.observation={client:null};}
  }
  class Delivery { constructor(options){Object.assign(this,options);this.state={entries:[]};} }
  return {retired:false,transportClosed:false,update(){},readerTasks:new Map(),publishedPermissions:new Map(),sessionId:'sid-a',terminalId:'terminal-a',runId:'run-a',regFile:'A.run',directory:'fixture',
    managed:{sid:'sid-a',intent:{agentId:'agent'},runtime:{}},process:{env:{}},os:{homedir:()=> 'fixture'},
    fs:{promises:{readFile:async()=>JSON.stringify(base)},readFileSync:()=>JSON.stringify(base)},terminalClient:null,log:quiet,
    withRegistrationLock:async(_dir,_terminal,work)=>work(),writeRegistration:async()=>{},registrationPath:()=> 'A.terminal',
    permissionNotice(){},requestPermission(){},InteractionBridge:Interactions,discoverCommands:async()=>({}),nativeCommands:null,
    freshCommands:false,TitleSync:class{},ReadinessBarrier:Barrier,activeCallback:(_ctx,fn)=>fn,emitUpdate(){},
    DeliveryQueue:Delivery,deliveryUpdate(){},pendingInteraction:()=>false,localEndpoint:()=> 'synthetic',
    terminalState:()=>({ready:true}),...overrides};
}
function switchToB(ctx,terminalClient=null){
  ctx.retired=true;
  return {sessionId:'sid-b',terminalId:'terminal-b',runId:'run-b',regFile:'B.run',terminalClient};
}
test('late terminal client candidate is closed and cannot be promoted',async()=>{
  const entered=gate(),resume=gate();
  let closed=0,queried=0;
  class DaemonClient {
    async connect(){entered.resolve();await resume.promise;}
    async close(){closed++;}
    async listTerminals(){queried++;return {terminals:[]};}
  }
  const c=fixture({DaemonClient});
  await run(connect+'\nconnectRun(ctx,ctx.sessionId)',c);
  const inspected=c.delivery.inspect();
  await entered.promise;
  const b=switchToB(c);
  resume.resolve();
  await assert.rejects(inspected,/STALE_SESSION/);
  console.log(JSON.stringify({closed,queried,clientAfterSwitch:!!c.terminalClient}));
  assert.equal(closed,1);
  assert.equal(queried,0);
  assert.equal(b.terminalClient,null);
  assert.equal(c.terminalClient,null);
});
test('waiters for the shared reconnect cannot query the new session client',async()=>{
  const connectEntered=gate(),resume=gate();
  let next=0,queriesB=0,queriesA=0;
  class DaemonClient {
    constructor(){next++;}
    async connect(){connectEntered.resolve();await resume.promise;}
    async close(){}
    async listTerminals(){queriesA++;return {terminals:[]};}
  }
  const c=fixture({DaemonClient});
  await run(connect+'\nconnectRun(ctx,ctx.sessionId)',c);
  const first=c.delivery.inspect(),second=c.delivery.inspect();
  await connectEntered.promise;
  switchToB(c,{async listTerminals(){queriesB++;return {terminals:[]};}});
  resume.resolve();
  for(const inspection of [first,second])await assert.rejects(inspection,/STALE_SESSION/);
  console.log(JSON.stringify({queriesB}));
  assert.equal(queriesB,0,'the stale inspect must not call into the B client at all');
  assert.equal(queriesA,0,'no waiter may query the retired run');
  assert.equal(next,1,'both inspections must share the reconnect');
});
test('failed old registration read cannot null collaborators installed by B',async()=>{
  const entered=gate(),resume=gate();
  const c=fixture({fs:{promises:{async readFile(){entered.resolve();return resume.promise;}}}});
  const oldCollaborators={delivery:{},activity:{},streaming:{},registration:{},barrier:{}};
  Object.assign(c,oldCollaborators);
  const old=run(connect+'\nconnectRun(ctx,ctx.sessionId)',c);
  await entered.promise;
  const b=switchToB(c);
  const collaborators={delivery:{id:'delivery-b'},activity:{id:'activity-b'},streaming:{id:'streaming-b'},registration:{id:'registration-b'},barrier:{id:'barrier-b'}};
  Object.assign(b,collaborators);
  resume.reject(Object.assign(Error('synthetic old registration vanished'),{code:'ENOENT'}));
  assert.equal(await old,false);
  const retained=Object.keys(collaborators).filter(key=>b[key]===collaborators[key]);
  assert.deepEqual(Object.keys(collaborators).map(key=>c[key]),Object.values(oldCollaborators));
  console.log(JSON.stringify({retained,expected:Object.keys(collaborators)}));
  assert.deepEqual(retained,Object.keys(collaborators));
});
test('rejecting old subagent poll cannot emit old main records under B',async()=>{
  const entered=gate(),resume=gate(),events=[];
  const c=fixture({path:{isAbsolute:()=>true},reader:{current:null,async poll(){return {records:['A-OLD-MAIN'],warnings:[],rotated:false};}},
    childReader:{async poll(){entered.resolve();return resume.promise;},warn(){}},subagentDirectory:()=> 'synthetic',
    accept(ctx,record){events.push({sid:ctx.sessionId,record});},publish(){},flushLocalOutputs(){},delivery:null,replaying:false,warning:null,
    text(ctx,_id,message){events.push({sid:ctx.sessionId,message});},randomUUID:()=> 'fixture'});
  const old=run(refresh+readers+'\nrefresh(ctx,{readOnly:true})',c);
  await entered.promise;
  const b=switchToB(c);
  b.childReader={warn(){}};
  const registrationB={id:'B-registration'};
  b.registration=registrationB;
  resume.reject(Object.assign(Error('synthetic old subagent handle closed'),{code:'EBADF'}));
  const result=await old;
  console.log(JSON.stringify({result,events,registrationReplaced:b.registration!==registrationB}));
  assert.deepEqual(events,[]);
  assert.equal(b.registration,registrationB);
  assert.equal(c.registration,undefined);
});

test('old pending first-write stat cannot pass A registration to the new reader',async()=>{
  const entered=gate(),resume=gate(),calls=[];
  const c=fixture({
    path:{isAbsolute:()=>true},
    fs:{promises:{readFile:async()=>JSON.stringify(base),async stat(){entered.resolve();return resume.promise;}}},
    reader:{current:null,async poll(){calls.push('old');return {records:[],warnings:[]};}},
    delivery:{state:{entries:[{sessionId:base.sessionId,awaitingTranscript:true,state:'writing',verifyDeadline:Date.now()+10000}]}}
  });
  const old=run(refresh+readers+'\nrefresh(ctx,{readOnly:true})',c);
  await entered.promise;
  const b=switchToB(c);
  b.reader={current:null,async poll(reg){calls.push(reg.transcriptPath);return {records:[]};}};
  resume.resolve({});
  assert.equal(await old,false);
  console.log(JSON.stringify({newReaderCalledWith:calls}));
  assert.deepEqual(calls,[]);
});

test('old cursor recovery cannot install child reader into a new session',async()=>{
 const from=source.indexOf('function registrationSessions('),to=source.indexOf(' const formal=process.env.TERMINAL_CHAT_FORMAL_PROVIDER',from);
 assert.ok(from>=0&&to>from);
 const entered=gate(),resume=gate(),stat={dev:1,ino:2,birthtimeMs:3,size:10,isFile:()=>true};
 const cursor=(path,sessionId)=>({path,sessionId,identity:'1:2:3',offset:1,maxBytes:Infinity});
 const main=cursor('/main','claude-a'),child=cursor('/child','child-a');
 const nextReg={...base,runId:'run-b',sessions:[{sessionId:'claude-a',transcriptPath:'/main'}]};
 let opened=0;
 const readFs={promises:{readFile:async()=>JSON.stringify(nextReg),async open(){if(++opened===2){entered.resolve();await resume.promise;}return {stat:async()=>stat,close:async()=>{}};}}};
 const oldReader={current:{...main,handle:{close:async()=>{}}},close:async()=>{}};
 class Children{constructor(){this.readers=new Map();this.session=null;}async close(){}}
 const c=fixture({fs:readFs,sessionId:'sid-a',runId:'run-b',reader:oldReader,childReader:new Children(),projectedSid:'sid-a',projectedOwner:{sid:'sid-a',agentId:'agent',terminalId:'terminal-a',runId:'run-a'},
  cursorHandoff:null,SubagentReader:Children,transcriptReader:()=>({current:null,async close(){}}),Normalizer:class{},version:0,
  interactionCompletions:new Map(),interactions:null,closePermissionRun(){},deferredTools:new Map(),emitUpdate(){},streaming:null,replaying:false,replayingCards:false,replaySeen:new Set(),replayPending:[],replayInteractionUpdates:[],replayProjectedInteractions:new Set(),
  activity:null,delivery:null,terminalClient:null,hub:null,barrier:null,localOutputs:new Map(),localOutputSent:new Set(),sentTools:new Set(),outputs:new Map(),inputs:new Map(),messageIds:new Map(),exitPlans:new Map(),registration:null,warning:null,clearPending:false,pendingTitle:null,boundAgentId:null,titleSync:null,connectRun:async()=>false});
 c.childReader.session='claude-a';c.childReader.readers.set('child-a',{current:child});c.childReader.readers.set('child-next',{current:child});
 const binding=run(source.slice(from,to)+'\n}\nbind(ctx,ctx.sessionId)',c);
 await entered.promise;
 const b=switchToB(c);const newChildren=new Children();b.childReader=newChildren;
 resume.resolve();await binding;
 assert.equal(newChildren.readers.size,0,'old cursor recovery must not write into the new session');
 assert.equal(c.childReader.readers.size,0,'old cursor recovery must not install new handles');
 assert.equal(opened,2,'old cursor recovery must not open the next child');
});

test('refresh reads its captured reader without consulting the current session',async()=>{
 const calls=[];
 const c=fixture({path:{isAbsolute:()=>true},
  reader:{current:null,async poll(){calls.push('A');return {records:[],warnings:[]};}},
  childReader:{readers:new Map(),async poll(){return {agents:[],warnings:[]};}},
  publish(){},flushLocalOutputs(){},subagentDirectory:()=> 'fixture',text(){}});
 const sandbox={...c,ctx:c,currentSession:{reader:{async poll(){calls.push('global');return {records:[],warnings:[]};}}}};
 await vm.runInNewContext(refresh+readers+'\nrefresh(ctx,{readOnly:true})',sandbox);
 assert.deepEqual(calls,['A']);
 assert.equal(c.registration.runId,base.runId);
});

test('ACP writer drops stale output even when a caller reaches the transport',async()=>{
 const writer=functionSlice('const send=', "process.stdout.on('error'");
 const writes=[];
 const active={sessionId:'sid-b'},retired={sessionId:'sid-a',retired:true};
 const sandbox={currentSession:active,active,retired,noticeUpdate,acpFrame:JSON.stringify,log(){},acpSummary:value=>value,
  process:{stdout:{write(value,callback){writes.push(JSON.parse(value));callback?.();}}}};
 const late=vm.runInNewContext(writer+`
 send(active,{id:1,result:{}});
 send(retired,{id:2,result:{}});
 displayNotice(retired,'old','info','OLD');
 `,sandbox);
 await assert.rejects(late,/STALE_SESSION/);
 assert.deepEqual(writes,[{id:1,result:{}}]);
});
