import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ManagedOwner,managedPath} from '../../stage/terminal-chat/managed-owner.mjs';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {registrationPath} from '../../stage/terminal-chat/registration.mjs';
import {ownedDirectory} from '../support/owned.mjs';

const write=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));};
async function fixture(t,label){
 const owned=ownedDirectory(process.env.M5_RUN_ROOT,'restart-'+label+'-'),directory=owned.directory,sid='terminal-'+label,agentId='agent-'+label,events=[];
 const file=managedPath(directory,sid),intentFile=path.join(directory,'intents',sid+'.json'),runtimeFile=path.join(directory,'runtime.json');
 const runtime={managedEnabled:true,hiddenTerminal:false,claudePath:process.execPath,url:'ws://127.0.0.1:6960/ws'};
 write(runtimeFile,runtime);const transcriptPath=path.join(directory,'transcript.jsonl');fs.writeFileSync(transcriptPath,'');
 const initial={v:1,agentId,acpSessionId:sid,cwd:directory,workspaceId:'w',state:'archived',nativeArchived:true,epoch:1,runId:'old-run',terminalId:'old-terminal',claudeSessionId:'11111111-1111-1111-1111-111111111111',transcriptPath,lastActivation:'old-activation',lastResumeRequest:'old-resume',pendingOptions:defaults()};
 write(file,initial);write(path.join(directory,'intents-done',sid+'.json'),{agentId,acpSessionId:sid,activateRequest:'old-activation',resumeRequest:'old-resume',pendingOptions:defaults()});
 let live=[],creates=0,stops=0;
 const snapshot=event=>events.push({event,intent:fs.existsSync(intentFile)?JSON.parse(fs.readFileSync(intentFile)):null,binding:JSON.parse(fs.readFileSync(file)),lease:fs.existsSync(path.join(directory,'terminal-writes','recovery-'+sid+'.lock'))?JSON.parse(fs.readFileSync(path.join(directory,'terminal-writes','recovery-'+sid+'.lock'))):null,source:new Error().stack});
 const client={fetchAgent:async()=>({agent:{id:agentId,cwd:directory,workspaceId:'w',provider:'terminal-claude',persistence:{sessionId:sid}}}),listTerminals:async()=>({terminals:[...live]}),createTerminal:async(_cwd,name)=>{const b=fs.readdirSync(path.dirname(file)).map(n=>JSON.parse(fs.readFileSync(path.join(path.dirname(file),n)))).find(b=>b.launchName===name),terminal={id:'new-'+(++creates),workspaceId:'w',name:b.launchName};live.push(terminal);write(registrationPath(directory,terminal.id),{managedAgentId:b.agentId,managedSessionId:b.acpSessionId,runId:b.runId,transcriptPath,sessionId:'11111111-1111-1111-1111-111111111111',ended:false});snapshot('createTerminal');return {terminal};},renameTerminal:async()=>({}),killTerminal:async id=>{snapshot('killTerminal');live=live.filter(t=>t.id!==id);return {};},captureTerminal:async()=>({lines:['──────────','❯ ','──────────','? for shortcuts']}),sendTerminalInput:async(id,input)=>{snapshot('sendTerminalInput '+JSON.stringify(input.data));if(input.data==='\r'){live=live.filter(t=>t.id!==id);}return {};}};
 const owner=new ManagedOwner({directory,runtime,log:(event,data)=>events.push({event,data})});owner.nextCleanup=Infinity;
 const stop=owner.stop.bind(owner);owner.stop=async(...args)=>{stops++;snapshot('stop');return stop(...args);};
 const tick=async()=>{snapshot('before-tick');await owner.tick(client,[...live],{bindings:{}},async()=>{});snapshot('after-tick');};
 const old=process.env.PASEO_AGENT_ID;process.env.PASEO_AGENT_ID=agentId;
 const bridge=new ManagedBridge({directory,runtimeFile,log(){}});await bridge.open(sid,directory,true);bridge.booted=true;
 // binding() is deliberately avoided: the fake boundary never boots a daemon.
 t.after(async()=>{await owner.drain();write(path.join(process.env.M5_RUN_ROOT,'m5-3h-'+label+'-sequence.json'),{events,creates,stops});if(old===undefined)delete process.env.PASEO_AGENT_ID;else process.env.PASEO_AGENT_ID=old;assert.equal(owned.cleanup().ok,true);});
 return {bridge,owner,client,tick,snapshot,file,intentFile,initial,directory,runtimeFile,events,get live(){return live;},set live(v){live=v;},get creates(){return creates;},get stops(){return stops;}};
}

test('restored ready terminal later separate restart really stops and starts',async t=>{
 const f=await fixture(t,'archived');await f.bridge.save();f.snapshot('activation-save-v1');
 // Opus sequence: an already restored R2, without any ordinary prompt.
 // Persist a legacy activation fixture; the later command is a separate operation.
 await f.tick();await f.tick();f.snapshot('restoration-complete');await new Promise(r=>setTimeout(r,80));
 await f.bridge.preparePrompt?.('/restart-terminal','operation-one');await f.bridge.requestResume({restart:true,explicit:true,requestId:'operation-one'});f.snapshot('restart-save-v2');
 await f.tick();await f.owner.drain();await f.tick();await f.tick();
 assert.equal(f.creates,2,'a separate restart must create another terminal');assert.equal(f.stops,1,'a separate restart must stop the restored terminal');
 assert.equal(JSON.parse(fs.readFileSync(f.file)).lastRestartRequest,'operation-one');
});

test('ordinary archived restore and later ordinary restart retain behavior',async t=>{
 const f=await fixture(t,'ordinary');await f.bridge.save();await f.bridge.preparePrompt?.('ordinary restore');await f.tick();await f.tick();assert.equal(f.creates,1);
 await f.bridge.preparePrompt?.('normal first message');await f.bridge.preparePrompt?.('/restart-terminal','later-operation');await f.bridge.requestResume({restart:true,explicit:true,requestId:'later-operation'});
 // Use an exit receipt, so the real stop path closes the fake terminal deterministically.
 const b=JSON.parse(fs.readFileSync(f.file));write(path.join(path.dirname(path.dirname(f.file)),'launch',b.runId+'.exit.json'),{runId:b.runId,code:0});
 await f.tick();await f.owner.drain();await f.tick();await f.tick();assert.equal(f.stops,1);assert.equal(f.creates,2);
});

test('restart refresh failure is session local and retries without consuming intent',async t=>{
 const f=await fixture(t,'refresh');const b={...f.initial,nativeArchived:false};write(f.file,b);await f.bridge.save();await f.bridge.requestResume({restart:true,explicit:true,requestId:'retry-operation'});
 let fail=true;const list=f.client.listTerminals;f.client.listTerminals=async()=>{if(fail)throw Error('query unavailable');return list();};
 // A second session still starts while the first one cannot refresh.
 const other='terminal-zz-other';write(path.join(path.dirname(f.intentFile),other+'.json'),{agentId:'other',acpSessionId:other,pendingOptions:defaults()});
 const fetch=f.client.fetchAgent;f.client.fetchAgent=async({agentId})=>agentId==='other'?{agent:{id:'other',cwd:path.dirname(f.file),workspaceId:'w',provider:'terminal-claude',persistence:{sessionId:other}}}:fetch();
 await f.tick();const after=JSON.parse(fs.readFileSync(f.file));assert.equal(after.state,'archived');assert.equal(after.lastResumeRequest,'old-resume');assert.equal(f.creates,1);
 fail=false;await f.tick();assert.equal(JSON.parse(fs.readFileSync(f.file)).state,'starting');assert.equal(f.creates,2);
});

test('fresh live terminal still prevents duplicate launch',async t=>{
 const f=await fixture(t,'live');write(f.file,{...f.initial,nativeArchived:false});await f.bridge.save();await f.bridge.requestResume({restart:true,explicit:true,requestId:'live-operation'});f.live=[{id:'old-terminal',workspaceId:'w'}];
 await f.tick();assert.equal(f.creates,0);assert.equal(JSON.parse(fs.readFileSync(f.file)).state,'start-failed');
});

test('first explicit restart before restoration uses exactly one launch',async t=>{
 const f=await fixture(t,'before');await f.bridge.save();await f.bridge.preparePrompt?.('/restart-terminal','before-operation');await f.bridge.requestResume({restart:true,explicit:true,requestId:'before-operation'});
 await f.tick();const starting=JSON.parse(fs.readFileSync(f.file));
 assert.equal(starting.state,'starting');assert.notEqual(starting.runId,f.initial.runId);
 assert.equal(starting.recoveryRestart,undefined,'a first explicit restart is not an absorbed recovery restart');
 assert.equal(starting.runId!==f.initial.runId&&starting.state==='starting'&&starting.recoveryRestart?.status==='pending',false,'the old UI pending predicate is invalid for this legal order');
 await f.tick();assert.equal(f.creates,1);assert.equal(f.stops,0);const ready=JSON.parse(fs.readFileSync(f.file));assert.equal(ready.state,'running');assert.equal(ready.lastRestartRequest,'before-operation');
});

test('restart processed before recovery readiness is absorbed once',async t=>{
 const f=await fixture(t,'starting');await f.bridge.save();await f.tick();await f.bridge.preparePrompt?.('/restart-terminal','starting-operation');await f.bridge.requestResume({restart:true,explicit:true,requestId:'starting-operation'});
 await f.tick();const confirmed=JSON.parse(fs.readFileSync(f.file));await f.owner.drain();await f.tick();assert.equal(f.creates,1);assert.equal(f.stops,0);assert.equal(JSON.parse(fs.readFileSync(f.file)).lastRestartRequest,'starting-operation');assert.equal(confirmed.state,'running','existing registration must confirm readiness in the original tick');assert.equal(confirmed.recoveryRestart.status,'ready');assert.equal(confirmed.recoveryStart,undefined);
});

test('restart response errors leave the request pending for next tick',async t=>{
 for(const response of [{error:'query failed'},{terminals:null}]){
  const f=await fixture(t,'response-'+(response.error?'error':'shape'));await f.bridge.save();await f.bridge.requestResume({restart:true,explicit:true,requestId:'response-operation'});
  const list=f.client.listTerminals;f.client.listTerminals=async()=>response;await f.tick();assert.equal(f.creates,0);assert.equal(JSON.parse(fs.readFileSync(f.file)).state,'archived');
  f.client.listTerminals=list;await f.tick();assert.equal(f.creates,1);
 }
});

test('provider reload preserves an unfinished recovery marker',async t=>{
 const f=await fixture(t,'reload');await f.bridge.save();await f.bridge.preparePrompt?.('/restart-terminal','reload-operation');await f.tick();
 const replacement=new ManagedBridge({directory:f.directory,runtimeFile:f.runtimeFile,log(){}});await replacement.open(f.initial.acpSessionId,f.directory,true);replacement.booted=true;await replacement.save();
 await replacement.preparePrompt?.('/restart-terminal','reload-operation');await replacement.requestResume({restart:true,explicit:true,requestId:'reload-operation'});
 await f.tick();await f.owner.drain();await f.tick();assert.equal(f.creates,1);assert.equal(f.stops,0);assert.equal(JSON.parse(fs.readFileSync(f.file)).lastRestartRequest,'reload-operation');
});

test('provider reload after a normal first prompt keeps later restart distinct',async t=>{
 const f=await fixture(t,'claimed');await f.bridge.save();await f.bridge.preparePrompt?.('normal user message');await f.tick();await f.tick();
 const replacement=new ManagedBridge({directory:f.directory,runtimeFile:f.runtimeFile,log(){}});await replacement.open(f.initial.acpSessionId,f.directory,true);replacement.booted=true;await replacement.save();await replacement.preparePrompt?.('/restart-terminal','claimed-operation');await replacement.requestResume({restart:true,explicit:true,requestId:'claimed-operation'});
 const b=JSON.parse(fs.readFileSync(f.file));write(path.join(f.directory,'launch',b.runId+'.exit.json'),{runId:b.runId,code:0});await f.tick();await f.owner.drain();await f.tick();assert.equal(f.creates,2);assert.equal(f.stops,1);
});

test('owner rereads intent after a first prompt wins the recovery lease',async t=>{
 const f=await fixture(t,'lease');await f.bridge.save();let entered,release;
 const reached=new Promise(r=>entered=r),gate=new Promise(r=>release=r),poll=f.owner.takeover.poll;
 f.owner.takeover.poll=async()=>{entered();await gate;return false;};
 const running=f.tick();await reached;await f.bridge.preparePrompt?.('/restart-terminal','lease-operation');await f.bridge.requestResume({restart:true,explicit:true,requestId:'lease-operation'});release();await running;f.owner.takeover.poll=poll;
 await f.tick();await f.owner.drain();await f.tick();assert.equal(f.creates,1);assert.equal(f.stops,0);assert.equal(JSON.parse(fs.readFileSync(f.file)).lastRestartRequest,'lease-operation');
});

test('a later archive cycle resets the previous recovery prompt claim',async t=>{
 const f=await fixture(t,'cycle');await f.bridge.save();await f.bridge.preparePrompt?.('first cycle normal message');await f.tick();await f.tick();
 const old=JSON.parse(fs.readFileSync(f.file));write(f.file,{...old,state:'archived',nativeArchived:true,lastActivation:f.bridge.intent.activateRequest,lastResumeRequest:f.bridge.intent.resumeRequest});f.live=[];
 await f.bridge.open(f.initial.acpSessionId,f.directory,true);await f.bridge.save();await f.bridge.preparePrompt?.('/restart-terminal','second-cycle-operation');await f.tick();await f.bridge.requestResume({restart:true,explicit:true,requestId:'second-cycle-operation'});
 await f.tick();await f.owner.drain();await f.tick();assert.equal(f.creates,2);assert.equal(f.stops,0);assert.equal(JSON.parse(fs.readFileSync(f.file)).lastRestartRequest,'second-cycle-operation');
});

test('restart processed after recovery readiness really stops and starts',async t=>{
 const f=await fixture(t,'publish');await f.bridge.save();await f.bridge.preparePrompt?.('/restart-terminal','publish-operation');
 // binding() may save activation while readyManaged waits for the current run.
 await f.bridge.save();await f.tick();await f.tick();await f.bridge.requestResume({restart:true,explicit:true,requestId:'publish-operation'});
 await f.tick();await f.owner.drain();await f.tick();await f.tick();assert.equal(f.creates,2);assert.equal(f.stops,1);assert.equal(JSON.parse(fs.readFileSync(f.file)).lastRestartRequest,'publish-operation');
});

test('a second explicit restart without a message remains a separate operation',async t=>{
 const f=await fixture(t,'twice');await f.bridge.save();await f.bridge.preparePrompt?.('/restart-terminal','first-command');await f.bridge.save();await f.tick();await f.bridge.requestResume({restart:true,explicit:true,requestId:'first-command'});await f.tick();await f.tick();
 await f.bridge.preparePrompt?.('/restart-terminal','second-command');await f.bridge.requestResume({restart:true,explicit:true,requestId:'second-command'});
 const b=JSON.parse(fs.readFileSync(f.file));write(path.join(f.directory,'launch',b.runId+'.exit.json'),{runId:b.runId,code:0});await f.tick();await f.owner.drain();await f.tick();assert.equal(f.creates,2);assert.equal(f.stops,1);
});


test('absorbed starting restart either becomes ready or reports later failure and uncertainty',async t=>{
 for(const state of ['start-failed','start-uncertain']){
  const f=await fixture(t,'pending-'+state);await f.bridge.save();await f.tick();const first=JSON.parse(fs.readFileSync(f.file)),regFile=registrationPath(f.directory,first.terminalId),registration=JSON.parse(fs.readFileSync(regFile));fs.unlinkSync(regFile);
  await f.bridge.requestResume({restart:true,explicit:true,requestId:'pending-'+state});await f.tick();let b=JSON.parse(fs.readFileSync(f.file));
  assert(b.recoveryRestart,'B3g expected red: pending restart must be absorbed');
  assert(f.events.some(e=>e.event==='managed-recovery-restart-pending'));
  {
   assert.equal(b.recoveryRestart.status,'pending');assert.equal(b.state,'starting');assert.equal(b.recoveryStart,undefined);assert.equal(f.creates,1);assert.equal(f.stops,0);
   assert.equal(f.bridge.restartReady(b,'pending-'+state,first.runId),false);
   if(state==='start-failed'){write(path.join(f.directory,'launch',b.runId+'.exit.json'),{runId:b.runId,code:23});f.live=[];}else write(f.file,{...b,state,error:'injected uncertain'});
   await f.tick();b=JSON.parse(fs.readFileSync(f.file));assert.equal(b.recoveryRestart.status,'failed');assert.equal(b.recoveryStart,undefined);assert.throws(()=>f.bridge.restartReady(b,'pending-'+state,first.runId),/failed|uncertain/i);assert.equal(f.creates,1);
  }
 }
});

test('separate restart after restored terminal exited starts a new run',async t=>{
 for(const phase of ['ready','starting']){
  const f=await fixture(t,'exited-'+phase);await f.bridge.save();await f.tick();if(phase==='ready')await f.tick();const previous=JSON.parse(fs.readFileSync(f.file)).runId;
  if(phase==='ready')f.live=[];else write(path.join(f.directory,'launch',previous+'.exit.json'),{runId:previous,code:1,error:'injected exit before owner readiness'});
  await f.bridge.requestResume({restart:true,explicit:true,requestId:'after-exit'});await f.tick();await f.owner.drain();await f.tick();await f.tick();
  const b=JSON.parse(fs.readFileSync(f.file));assert.equal(f.creates,2);assert.notEqual(b.runId,previous);assert.equal(b.lastRestartRequest,'after-exit');assert.equal(b.recoveryStart,undefined);
 }
});

test('ordinary load restores immediately and ready confirmation clears recovery marker',async t=>{
 const f=await fixture(t,'ready-end');await f.bridge.save();await f.tick();assert.equal(f.creates,1);let b=JSON.parse(fs.readFileSync(f.file));assert.equal(b.state,'starting');await f.tick();b=JSON.parse(fs.readFileSync(f.file));assert.equal(b.state,'running');assert.equal(b.recoveryStart,undefined);assert.equal(f.stops,0);
});

test('failed recovery finalization cannot republish ended operation metadata',async t=>{
 const f=await fixture(t,'failed-end');await f.bridge.save();await f.bridge.requestResume({restart:true,explicit:true,requestId:'failed-operation'});f.client.createTerminal=async()=>{throw Error('injected create failure');};await f.tick();
 assert.equal(JSON.parse(fs.readFileSync(f.file)).state,'start-failed');await f.bridge.finishPrompt?.();await f.bridge.save();const intent=JSON.parse(fs.readFileSync(f.intentFile));assert.equal(intent.restartTarget,undefined);assert.equal(JSON.parse(fs.readFileSync(f.file)).recoveryStart,undefined);assert.equal(f.creates,0);
});


test('recovery parameter changes prevent absorption',async t=>{
 for(const parameter of ['mode','runtime-args']){
  const f=await fixture(t,'parameters-'+parameter);await f.bridge.save();await f.tick();if(parameter==='mode')await f.bridge.set('mode','plan');else f.owner.runtime.claudeArgs=['--changed-runtime-fixture'];
  await f.bridge.requestResume({restart:true,explicit:true,requestId:'parameters'});await f.tick();await f.owner.drain();await f.tick();await f.tick();assert.equal(f.creates,2);assert.equal(f.stops,1);const b=JSON.parse(fs.readFileSync(f.file));if(parameter==='mode')assert.equal(b.effectiveOptions.mode,'plan');else assert(JSON.parse(fs.readFileSync(path.join(f.directory,'launch',b.runId+'.json'))).args.includes('--changed-runtime-fixture'));
 }
});

test('wrong target epoch provider or resume UUID prevents absorption',async t=>{
 for(const field of ['epoch','provider','resumeSessionId']){
  const f=await fixture(t,'target-'+field);await f.bridge.save();await f.tick();await f.bridge.requestResume({restart:true,explicit:true,requestId:'target-'+field});const intent=JSON.parse(fs.readFileSync(f.intentFile));if(intent.restartTarget){intent.restartTarget[field]=field==='epoch'?999:'wrong';write(f.intentFile,intent);}
  await f.tick();await f.owner.drain();await f.tick();await f.tick();assert.equal(f.creates,2);assert.equal(f.stops,1);
 }
});

test('a processed user turn prevents recovery absorption',async t=>{
 const f=await fixture(t,'turn');await f.bridge.save();await f.tick();const b=JSON.parse(fs.readFileSync(f.file)),file=registrationPath(f.directory,b.terminalId),reg=JSON.parse(fs.readFileSync(file));write(file,{...reg,userPromptSeen:true});await f.bridge.requestResume({restart:true,explicit:true,requestId:'after-turn'});await f.tick();await f.owner.drain();await f.tick();await f.tick();assert.equal(f.creates,2);assert.equal(f.stops,1);
});
