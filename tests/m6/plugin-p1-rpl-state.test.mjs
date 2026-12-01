import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const start=source.indexOf('function cursorSnapshot('),end=source.indexOf(' const formal=process.env.TERMINAL_CHAT_FORMAL_PROVIDER',start);
assert.ok(start>=0&&end>start);
const code=source.slice(source.indexOf('function registrationSessions('),end)+'\n}\nbind(ctx,ctx.sessionId)';

test('RPL5 run identity clears all previous run state and flushes deferred tools first',async t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'rpl-state-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true,maxRetries:20,retryDelay:100}));
 const transcript=path.join(directory,'history.jsonl');fs.writeFileSync(transcript,'');
 const handle=await fs.promises.open(transcript,'r');
 const stat=await handle.stat(),identity=[stat.dev,String(stat.ino),stat.birthtimeMs].join(':');
 const regFile=path.join(directory,'reg.json');
 fs.writeFileSync(regFile,JSON.stringify({v:1,terminalId:'terminal-new',runId:'run-new',managedAgentId:'agent',managedSessionId:'sid',sessions:[{sessionId:'claude',transcriptPath:transcript}]}));
 const oldReader={current:{handle,path:transcript,sessionId:'claude',identity,offset:0,maxBytes:Infinity},async close(){await this.current.handle.close();this.current=null;}};
 const events=[];
 const makeReader=()=>({current:null,async close(){await this.current?.handle.close();this.current=null;}});
 class Children{constructor(){this.readers=new Map();this.session=null;}async close(){for(const reader of this.readers.values())await reader.close();this.readers.clear();}}
 const context={fs,Map,Set,Error,SyntaxError,clearTimeout,sessionGeneration:0,log(){},directory,regFile,sessionId:'sid',terminalId:'terminal-new',runId:'run-new',managed:{intent:{agentId:'agent'}},
  projectedSid:'sid',projectedOwner:{sid:'sid',agentId:'agent',terminalId:'terminal-new',runId:'run-old'},cursorHandoff:null,reader:oldReader,childReader:new Children(),SubagentReader:Children,transcriptReader:makeReader,Normalizer:class{},normalizer:{old:true},version:17,
  interactionCompletions:new Map([['old',{}]]),interactions:null,closePermissionRun(){},deferredTools:new Map([['old',{toolCallId:'old'}]]),emitUpdate(_ctx,value){events.push(value);},streaming:null,replaying:false,replayingCards:false,replaySeen:new Set(),replayPending:[],replayInteractionUpdates:[],replayProjectedInteractions:new Set(),
  activity:null,delivery:null,terminalClient:null,hub:null,barrier:null,localOutputs:new Map([['old',{timer:setTimeout(()=>{},10000)}]]),localOutputSent:new Set(['old']),sentTools:new Set(['old']),outputs:new Map([['old',1]]),inputs:new Map([['old',1]]),messageIds:new Map([['old',1]]),exitPlans:new Map([['old',1]]),registration:null,warning:null,clearPending:true,pendingTitle:null,boundAgentId:null,titleSync:null,connectRun:async()=>false};
 await vm.runInNewContext(code,{...context,ctx:context});
 assert.notEqual(context.reader,oldReader);
 assert.equal(context.version,0);
 for(const name of ['interactionCompletions','localOutputs','localOutputSent','sentTools','outputs','inputs','messageIds','exitPlans'])assert.equal(context[name].size,0,name);
 assert.deepEqual(events,[{toolCallId:'old'}]);
 await context.reader.close();
});
test('RPL2 repeated load preserves binding and does not touch live collaborators',async()=>{
 const from=source.indexOf('async function replayLoadHistory('),to=source.indexOf('async function pollManaged(',from);
 assert.ok(from>=0&&to>from);
 const liveDelivery={name:'delivery'},liveStreaming={name:'streaming'},liveInteractions={name:'interactions'},liveHub={name:'hub'};
 const options={model:'old'},previousFile='old-registration';let refreshes=0;
 const context={fs,path,Set,Error,Activity:class{},process:{env:{}},directory:os.tmpdir(),managed:{sid:'sid',intent:{agentId:'agent'}},projectedOwner:{sid:'sid',agentId:'agent'},reader:{current:null},cursorHandoff:null,sessionId:'sid',terminalId:'old-terminal',runId:'old-run',regFile:previousFile,boundOptions:options,delivery:liveDelivery,streaming:liveStreaming,interactions:liveInteractions,hub:liveHub,
  binding:{terminalId:'new-terminal',runId:'new-run',effectiveOptions:{model:'new'}},validRegistrationId:()=>true,registrationPath:()=>path.join(os.tmpdir(),'missing-rpl-registration'),refresh:async()=>{refreshes++;},text(){},update(){},recorded:()=>false,replaySeen:new Set(),loadSeen:new Set(),loadTextSeen:new Set(),replayPending:[],replaying:false,replayingCards:false,readOnlyProjection:false,replayActivity:null,registration:null};
 await vm.runInNewContext(source.slice(from,to)+'\nreplayLoadHistory(ctx,binding)',{...context,ctx:context});
 assert.equal(refreshes,0);
 assert.equal(context.terminalId,'old-terminal');assert.equal(context.runId,'old-run');assert.equal(context.regFile,previousFile);assert.equal(context.boundOptions,options);
 assert.equal(context.delivery,liveDelivery);assert.equal(context.streaming,liveStreaming);assert.equal(context.interactions,liveInteractions);assert.equal(context.hub,liveHub);
});
test('RPL8 read-only recovery uses Activity semantics only for formal sessions',async()=>{
 const {Activity}=await import('../../stage/terminal-chat/activity.mjs');
 const from=source.indexOf(' if(ctx.replaying&&(!ctx.activity||ctx.readOnlyProjection)&&ctx.replayActivity&&'),to=source.indexOf('\n if(!ctx.readOnlyProjection)ctx.streaming?.reconcileTranscript(record);',from);
 assert.ok(from>=0&&to>from);
 const collect=source.slice(from,to);
 for(const record of [
  {type:'user',uuid:'u',timestamp:'2026-11-25T08:00:00Z',message:{content:'hello'}},
  {type:'user',uuid:'i',timestamp:'2026-11-25T08:00:00Z',message:{content:'[Request interrupted by user]'}},
  {type:'assistant',timestamp:'2026-11-25T08:00:00Z',message:{stop_reason:'end_turn'}},
  {type:'system',timestamp:'2026-11-25T08:00:00Z',content:'<local-command-stdout>ok</local-command-stdout>'},
  {type:'user',isMeta:true,timestamp:'2026-11-25T08:00:00Z',message:{content:'metadata'}},
  {type:'queue-operation',timestamp:'2026-11-25T08:00:00Z'}
 ]){
  const expected=new Activity({formal:true});expected.record(record,{replay:true});
  const collector=new Activity({formal:true});
  vm.runInNewContext(collect,{ctx:{replaying:true,activity:null,readOnlyProjection:true,replayActivity:collector},record});
  assert.deepEqual(collector.recoveryRecord,expected.recoveryRecord);
  vm.runInNewContext(collect,{ctx:{replaying:true,activity:null,readOnlyProjection:true,replayActivity:null},record});
 }
});
test('RPL read-only session load emits directly without touching the previous run barrier or streaming',()=>{
 const from=source.indexOf('const forward=(ctx,u)=>'),to=source.indexOf('\nfunction flushTools(',from);
 assert.ok(from>=0&&to>from);
 const sent=[],buffered=[],deferredTools=new Map();
 const context={readOnlyProjection:true,barrier:{push:value=>buffered.push(value)},streaming:{hasPending:()=>true},emitUpdate:(_ctx,value)=>sent.push(value),deferredTools,Map};
 vm.runInNewContext(source.slice(from,to)+"\nupdate(ctx,{sessionUpdate:'tool_call',toolCallId:'new-tool'});update(ctx,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'SESSION-B'}});",{...context,ctx:context});
 assert.equal(sent.length,2);assert.equal(buffered.length,0);assert.equal(deferredTools.size,0);
});
test('RPL switching sessions retires the old context before closing and opening',async()=>{
 const marker="   else if(m.method==='session/load'){",from=source.indexOf(marker),to=source.indexOf("\n   else if(m.method==='session/close'",from);
 const factory=source.slice(source.indexOf('function makeSession('),source.indexOf('function selectRun('));
 const select=source.slice(source.indexOf('function openSessionContext('),source.indexOf('function dispatchSessionRequest('));
 assert.ok(from>=0&&to>from&&factory.includes('function switchSession')&&select.includes('function openSessionContext'));
 const body=source.slice(from+marker.length,to).replace(/\n\s*}\s*$/,'');
 const events=[];
 const context={p:{sessionId:'new-sid',cwd:'fixture',mcpServers:[]},m:{id:1},Map,Set,log(){},clearTimeout,closePermissionRun(){},emitUpdate(){},
  makeManaged(){return {historyBinding:null,loadedBinding:null,unbound:false};},
  transcriptReader(){return {async close(){}};},SubagentReader:class{},Normalizer:class{},
  enableProcessLog(){},result(){events.push('result');},watchManaged(){events.push('watch');},resumeGuard:{loaded(){events.push('loaded');}},text(){},promptRun:value=>value,allowHostWait(){},currentPrompt:null,transportClosed:false};
 await vm.runInNewContext(factory+select+`
 const old=currentSession;
 old.sessionId='old-sid';old.managedPolling=true;
 seedOld(old);
 makeManaged=()=>({async open(){verifyFresh(old,currentSession);return {};},unbound:false});
 old.hub={close(){verifyRetirement(old,currentSession);}};
 (async()=>{let ctx=openSessionContext(old,p.sessionId,false);
 `+body+`
 verifyNext(old,ctx);
 })()`,{...context,
  verifyRetirement(old,next){assert.equal(old.retired,true);assert.equal(next,old);events.push('close');},
  seedOld(old){old.projectedSid='old-sid';old.reader.current={path:'old'};old.sentTools.add('old-tool');old.delivery={old:true};old.registration={old:true};},
  verifyFresh(old,next){
   assert.notEqual(old,next);assert.equal(next.sessionId,'new-sid');assert.equal(next.managedPolling,false);
   assert.equal(next.projectedSid,null);assert.equal(next.reader.current,undefined);assert.notEqual(next.reader,old.reader);
   assert.equal(next.sentTools.size,0);assert.equal(next.delivery,undefined);assert.equal(next.registration,undefined);
   events.push('reset','open');
  },
  verifyNext(_old,next){assert.equal(next.managedOpening,false);}});
 assert.deepEqual(events,['close','reset','open','result','loaded','watch']);
});

test('RPL R1 generation discards callbacks from old sessions and runs',()=>{
 const from=source.indexOf('const activeCallback='),to=source.indexOf('\n',from);
 const factory=source.slice(source.indexOf('function makeSession('),source.indexOf('async function deliverManagedNotice('));
 assert.ok(from>=0&&to>from&&factory.includes('function selectRun'));
 const seen=[];
 const context={seen,log(){},clearTimeout,makeManaged:()=>({}),transcriptReader:()=>({close(){}}),SubagentReader:class{},Normalizer:class{},
  closePermissionRun(){},emitUpdate(){},registrationPath:()=> 'fixture',directory:'fixture'};
 vm.runInNewContext(source.slice(from,to)+'\n'+factory+`
 const oldSession=currentSession;
 oldSession.sessionId='sid-a';
 const staleSession=activeCallback(oldSession,value=>seen.push(value));
 staleSession('current');
 const oldRun=switchSession(oldSession,makeSession('sid-b'));
 staleSession('old-session');
 selectRun(oldRun,{terminalId:'terminal',runId:'run-a'});
 const staleRun=activeCallback(oldRun,value=>seen.push(value));
 selectRun(oldRun,{terminalId:'terminal',runId:'run-b'});
 staleRun('old-run');
 `,context);
 assert.deepEqual(seen,['current']);
});

test('RPL R3 protected history uses the same read-only projection without replacing a live binding',async()=>{
 const from=source.indexOf('async function replayManagedHistory('),to=source.indexOf('async function replayLoadHistory(',from);
 assert.ok(from>=0&&to>from);
 const live={terminalId:'old-terminal',runId:'old-run',regFile:'old-reg',boundOptions:{model:'old'}};
 const binding={terminalId:'new-terminal',runId:'new-run',effectiveOptions:{model:'new'}};
 const calls=[];
 const context={...live,binding,validRegistrationId:()=>true,directory:'fixture',registrationPath:()=> 'new-reg',
  async replayLoadHistory(_ctx,value){assert.equal(value,binding);calls.push('readonly-projection');},
  async showMcpTimeouts(){calls.push('timeouts');},async refresh(){calls.push('unprotected-refresh');},flushLocalOutputs(){}};
 await vm.runInNewContext(source.slice(from,to)+'\nreplayManagedHistory(ctx,binding)',{...context,ctx:context});
 assert.deepEqual(calls,['readonly-projection','timeouts']);
 for(const key of Object.keys(live))assert.equal(context[key],live[key],key);
});
