import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n');
function slice(start,end){
 const from=source.indexOf(start),to=source.indexOf(end,from);
 assert.ok(from>=0&&to>from,start);
 return source.slice(from,to);
}
const connect=slice('async function connectRun(', 'const managedRuntime=');
const refresh=slice('async function refresh(', 'async function bind(');
const bindingCode=slice('function registrationSessions(', ' const formal=process.env.TERMINAL_CHAT_FORMAL_PROVIDER');
const gate=()=>Promise.withResolvers();
const base={v:1,terminalId:'terminal-a',runId:'run-a',managedAgentId:'agent',managedSessionId:'sid-a',sessionId:'claude-a',transcriptPath:'/synthetic-a',cwd:'fixture',sessions:[{sessionId:'claude-a',transcriptPath:'/synthetic-a'}]};
const log=Object.assign(()=>{},{count(){}});
function fixture(overrides={}){
 class Barrier{async prepare(){this.observation={client:null};}}
 class Delivery{constructor(options){Object.assign(this,options);this.state={entries:[]};}}
 return {
  retired:false,sessionId:'sid-a',terminalId:base.terminalId,runId:base.runId,regFile:'A.run',readerTasks:new Map(),
  managed:{sid:'sid-a',intent:{agentId:'agent'},runtime:{}},process:{env:{}},os:{homedir:()=> 'fixture'},directory:'fixture',
  fs:{promises:{readFile:async()=>JSON.stringify(base)}},path:{isAbsolute:()=>true},terminalClient:null,log,
  withRegistrationLock:async(_dir,_terminal,work)=>work(),writeRegistration:async()=>{},registrationPath:()=> 'A.terminal',
  permissionNotice(){},InteractionBridge:class{},discoverCommands:async()=>({}),nativeCommands:null,
  TitleSync:class{},ReadinessBarrier:Barrier,activeCallback:(_ctx,fn)=>fn,emitUpdate(){},
  DeliveryQueue:Delivery,deliveryUpdate(){},pendingInteraction:()=>false,localEndpoint:()=> 'fixture',
  terminalState:()=>({ready:true}),delivery:null,subagentDirectory:()=> 'synthetic',publish(){},flushLocalOutputs(){},...overrides,
 };
}
function vmFixture(c,newSession={}){
 const v={...c,ctx:c,currentSession:c};
 return {run(code){return vm.runInNewContext(code,v);},switch(){c.retired=true;v.currentSession=newSession;return newSession;}};
}
test('ported old candidate closes without promotion after switch',async()=>{
 const started=gate(),release=gate();let closed=0,queries=0;
 class DaemonClient{async connect(){started.resolve();await release.promise;}async close(){closed++;}async listTerminals(){queries++;return {terminals:[]};}}
 const c=fixture({DaemonClient}),h=vmFixture(c,{terminalClient:null});
 await h.run(connect+'\nconnectRun(ctx,ctx.sessionId)');
 const inspect=c.delivery.inspect();await started.promise;const b=h.switch();release.resolve();
 await assert.rejects(inspect,/STALE_SESSION/);
 assert.deepEqual({closed,queries,a:c.terminalClient,b:b.terminalClient},{closed:1,queries:0,a:null,b:null});
});
test('ported discarded second client never queries A or B after close',async()=>{
 const entered=[gate(),gate()],release=[gate(),gate()],closing=gate(),closed=gate();
 let candidate=0,queriesA=0,queriesB=0;
 class DaemonClient{
  constructor(){this.index=candidate++;}
  async connect(){entered[this.index].resolve();await release[this.index].promise;}
  async close(){if(this.index===1){closing.resolve();await closed.promise;}}
  async listTerminals(){queriesA++;return {terminals:[]};}
 }
 const c=fixture({DaemonClient}),h=vmFixture(c,{terminalClient:{async listTerminals(){queriesB++;return {terminals:[]};}}});
 await h.run(connect+'\nconnectRun(ctx,ctx.sessionId)');
 const first=c.delivery.inspect(),second=c.delivery.inspect();await Promise.all(entered.map(item=>item.promise));
 release[0].resolve();await first;release[1].resolve();await closing.promise;
 h.switch();closed.resolve();await assert.rejects(second,/STALE_SESSION/);
 console.log(JSON.stringify({queriesA,queriesB}));
 assert.deepEqual({queriesA,queriesB},{queriesA:1,queriesB:0});
});
test('ported ENOENT in old connect preserves all five B collaborators',async()=>{
 const entered=gate(),release=gate();
 const five=()=>Object.fromEntries(['delivery','activity','streaming','registration','barrier'].map(k=>[k,{id:k}]));
 const old=five(),b=five(),c=fixture({...old,fs:{promises:{async readFile(){entered.resolve();return release.promise;}}}}),h=vmFixture(c,{...b});
 const pending=h.run(connect+'\nconnectRun(ctx,ctx.sessionId)');await entered.promise;
 const active=h.switch();release.reject(Object.assign(Error('A missing'),{code:'ENOENT'}));assert.equal(await pending,false);
 for(const k of Object.keys(b)){assert.equal(active[k],b[k],k);assert.equal(c[k],old[k],k);}
});
test('ported child reader rejection discards A main records and retains B registration',async()=>{
 const entered=gate(),release=gate(),events=[],live={id:'B'};
 const c=fixture({reader:{current:null,async poll(){return {records:['A-OLD-MAIN'],warnings:[],rotated:false};}},
  childReader:{async poll(){entered.resolve();return release.promise;},warn(){}},accept(ctx,record){events.push({sid:ctx.sessionId,record});},
  text(ctx,_id,message){events.push({sid:ctx.sessionId,message});},randomUUID:()=> 'fixture'});
 const h=vmFixture(c,{sessionId:'sid-b',registration:live});
 const pending=h.run(refresh+'\nrefresh(ctx,{readOnly:true})');await entered.promise;
 const b=h.switch();release.reject(Object.assign(Error('A handle closed'),{code:'EBADF'}));assert.equal(await pending,false);
 console.log(JSON.stringify({events,registrationReplaced:b.registration!==live}));
 assert.deepEqual(events,[]);assert.equal(b.registration,live);
});
test('ported pending stat does not call either reader after switch',async()=>{
 const entered=gate(),release=gate(),calls=[];
 const c=fixture({reader:{current:null,async poll(){calls.push('A');return {records:[]};}},
  delivery:{state:{entries:[{sessionId:'claude-a',awaitingTranscript:true,state:'writing',verifyDeadline:Date.now()+10000}]}},
  fs:{promises:{readFile:async()=>JSON.stringify(base),async stat(){entered.resolve();return release.promise;}}}});
 const h=vmFixture(c,{reader:{current:null,async poll(reg){calls.push(reg.transcriptPath);return {records:[]};}}});
 const pending=h.run(refresh+'\nrefresh(ctx,{readOnly:true})');await entered.promise;
 h.switch();release.resolve({});assert.equal(await pending,false);assert.deepEqual(calls,[]);
});
test('ported draft cursor loop closes late handle, does not open next child or attach it',async()=>{
 const entered=gate(),release=gate(),opened=[],closed=[];
 const snap=(p,sessionId)=>({path:p,sessionId,identity:'1:2:3',offset:1,maxBytes:Infinity});
 const main=snap('/main','claude-a'),child=snap('/child','child-a');
 const newReg={...base,runId:'run-b',sessions:[{sessionId:'claude-a',transcriptPath:'/main'}]};
 class Children{constructor(){this.readers=new Map();this.session=null;}async close(){}}
 const oldChildren=new Children();oldChildren.session='A';
 oldChildren.readers.set('first',{current:child});oldChildren.readers.set('next',{current:snap('/never','child-next')});
 const c=fixture({fs:{promises:{readFile:async()=>JSON.stringify(newReg),async open(p){
   opened.push(p);if(p==='/child'){entered.resolve();await release.promise;}
   return {stat:async()=>({dev:1,ino:2,birthtimeMs:3,size:10,isFile:()=>true}),async close(){closed.push(p);}};
  }}},runId:'run-b',reader:{current:main,async close(){}},childReader:oldChildren,
  projectedSid:'sid-a',projectedOwner:{sid:'sid-a',agentId:'agent',terminalId:'terminal-a',runId:'run-a'},SubagentReader:Children,
  transcriptReader:()=>({current:null,async close(){}}),Normalizer:class{},clearTimeout,closePermissionRun(){},
  interactionCompletions:new Map(),deferredTools:new Map(),replayProjectedInteractions:new Set(),localOutputs:new Map(),localOutputSent:new Set(),
  sentTools:new Set(),outputs:new Map(),inputs:new Map(),messageIds:new Map(),exitPlans:new Map(),connectRun(){assert.fail('must not connect');}});
 const h=vmFixture(c,{childReader:new Children()});
 const old=h.run(bindingCode+'\n}\nbind(ctx,ctx.sessionId)');
 await entered.promise;const b=h.switch();release.resolve();assert.equal(await old,false);
 assert.deepEqual(opened,['/main','/child']);assert.deepEqual(closed,['/child']);
 assert.equal(b.childReader.readers.size,0);assert.equal(c.childReader.readers.size,0);
});
