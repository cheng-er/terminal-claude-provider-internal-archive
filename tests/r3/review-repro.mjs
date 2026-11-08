// Reviewer repro harness: fake daemon client only, no Paseo, no claude.
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';
const stage=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const imp=f=>import(pathToFileURL(path.join(stage,f)).href);
const {ManagedOwner,managedPath}=await imp('managed-owner.mjs');
const {ManagedBridge}=await imp('managed-bridge.mjs');
const {defaults,catalog}=await imp('managed-contract.mjs');
const out={};
const tmp=p=>fs.mkdtempSync(path.join(import.meta.dirname,p));
const rd=f=>JSON.parse(fs.readFileSync(f,'utf8'));

// R1: reverting an option to the current effective value is silently dropped from pendingOptions.
{
 const dir=tmp('r1-');fs.mkdirSync(dir+'/intents');const rt=dir+'/rt.json';fs.writeFileSync(rt,JSON.stringify({managedEnabled:true,url:'ws://127.0.0.1:1/ws'}));
 process.env.PASEO_AGENT_ID='agent-1';const sid='terminal-11111111-1111-1111-1111-111111111111';
 const d=defaults();const m=catalog.find(x=>x.id===d.model);const efforts=m.thinkingOptions.map(o=>o.id).filter(i=>!['default','off','ultracode'].includes(i));
 const A=efforts.find(e=>e!==d.effort),B=d.effort;
 const eff={...d,effort:B};
 fs.mkdirSync(dir+'/managed');fs.writeFileSync(managedPath(dir,sid),JSON.stringify({agentId:'agent-1',acpSessionId:sid,state:'running',effectiveOptions:eff,pendingOptions:eff}));
 const br=new ManagedBridge({directory:dir,runtimeFile:rt,log(){}});await br.open(sid,dir,true);
 await br.set('effort',A);const afterA=rd(dir+'/intents/'+sid+'.json').pendingOptions.effort;
 const r=await br.set('effort',B);const afterB=rd(dir+'/intents/'+sid+'.json').pendingOptions.effort;
 out.R1={effective:B,userPickedInOrder:[A,B],shownToPaseo:r.configOptions.find(o=>o.id==='effort').currentValue,pendingAfterFirst:afterA,pendingAfterRevert:afterB,nextLaunchUsesStaleValue:afterB!==B};
}

// R2: definite createTerminal error on first start -> conversation can never start again.
{
 const dir=tmp('r2-');fs.mkdirSync(dir+'/intents',{recursive:true});const sid='terminal-22222222-2222-2222-2222-222222222222';
 const intent={acpSessionId:sid,agentId:'agent-2',cwd:dir,pendingOptions:defaults()};const writeIntent=()=>fs.writeFileSync(dir+'/intents/'+sid+'.json',JSON.stringify(intent));writeIntent();
 let creates=0;const client={fetchAgent:async()=>({agent:{id:'agent-2',provider:'terminal-claude',persistence:{sessionId:sid},cwd:dir,workspaceId:'w1',title:'t'},project:null}),
  createTerminal:async()=>{creates++;return creates===1?{error:'transient daemon error'}:{terminal:{id:'term-'+creates}};},renameTerminal:async()=>({}),listTerminals:async()=>({terminals:[]})};
 const mk=()=>new ManagedOwner({directory:dir,runtime:{claudePath:process.execPath,url:'ws://x'},log(){}});
 const states=[];let owner=mk();const snap=()=>{const b=rd(managedPath(dir,sid));states.push(b.state+' | '+b.error);};
 await owner.tick(client,[],{bindings:{}},async()=>{});snap();
 await owner.tick(client,[],{bindings:{}},async()=>{});snap();
 intent.resumeRequest='req-1';writeIntent(); // what bridge.readyManaged does on the next human message
 await owner.tick(client,[],{bindings:{}},async()=>{});snap();
 intent.resumeRequest='req-2';writeIntent();owner=mk(); // even after a coordinator restart
 await owner.tick(client,[],{bindings:{}},async()=>{});snap();
 out.R2={states,createTerminalCalls:creates,permanentlyStuck:creates===1};
}

// R3: coordinator dies after persisting state=starting, before any terminal exists -> same dead end.
{
 const dir=tmp('r3-');fs.mkdirSync(dir+'/intents',{recursive:true});fs.mkdirSync(dir+'/managed');const sid='terminal-33333333-3333-3333-3333-333333333333';
 const intent={acpSessionId:sid,agentId:'agent-3',cwd:dir,pendingOptions:defaults()};fs.writeFileSync(dir+'/intents/'+sid+'.json',JSON.stringify(intent));
 fs.writeFileSync(managedPath(dir,sid),JSON.stringify({v:1,agentId:'agent-3',acpSessionId:sid,cwd:dir,workspaceId:'w1',state:'starting',epoch:1,runId:'run-x',startedAt:new Date().toISOString(),terminalName:'终端 Claude · t'}));
 let creates=0;const client={fetchAgent:async()=>({agent:{id:'agent-3',provider:'terminal-claude',persistence:{sessionId:sid},cwd:dir,workspaceId:'w1',title:'t'}}),createTerminal:async()=>{creates++;return {terminal:{id:'t'}};},renameTerminal:async()=>({}),listTerminals:async()=>({terminals:[]})};
 const owner=new ManagedOwner({directory:dir,runtime:{claudePath:process.execPath,url:'ws://x'},log(){}});const states=[];
 await owner.tick(client,[],{bindings:{}},async()=>{});states.push(rd(managedPath(dir,sid)).state);
 intent.resumeRequest='req-1';fs.writeFileSync(dir+'/intents/'+sid+'.json',JSON.stringify(intent));
 await owner.tick(client,[],{bindings:{}},async()=>{});const b=rd(managedPath(dir,sid));states.push(b.state+' | '+b.error);
 out.R3={states,createTerminalCalls:creates,permanentlyStuck:creates===0};
}

// R4: per-tick cost grows with every intent ever written (archived conversations, probe intents); files never pruned.
{
 const dir=tmp('r4-');fs.mkdirSync(dir+'/intents',{recursive:true});fs.mkdirSync(dir+'/managed');const N=200;const sidOf=i=>'terminal-'+String(i).padStart(8,'0')+'-0000-0000-0000-000000000000';
 for(let i=0;i<N;i++){fs.writeFileSync(dir+'/intents/'+sidOf(i)+'.json',JSON.stringify({acpSessionId:sidOf(i),agentId:'agent-'+i,pendingOptions:defaults()}));
  if(i%2===0)fs.writeFileSync(managedPath(dir,sidOf(i)),JSON.stringify({agentId:'agent-'+i,acpSessionId:sidOf(i),state:'archived',terminalId:'gone-'+i}));}
 let fetches=0;const client={fetchAgent:async({agentId})=>{fetches++;const i=+agentId.split('-')[1];return i%2===0?{agent:{id:agentId,provider:'terminal-claude',archivedAt:'2026-01-01',persistence:{sessionId:sidOf(i)},cwd:dir,workspaceId:'w'}}:{agent:{id:agentId,provider:'terminal-claude',persistence:{sessionId:'probe-mismatch'}}};}};
 const owner=new ManagedOwner({directory:dir,runtime:{claudePath:process.execPath,url:'ws://x'},log(){}});
 for(let k=0;k<3;k++)await owner.tick(client,[],{bindings:{}},async()=>{});
 out.R4={intents:N,ticks:3,fetchAgentCalls:fetches,perTick:fetches/3,intentsLeft:fs.readdirSync(dir+'/intents').length,managedLeft:fs.readdirSync(dir+'/managed').length};
}

// R5: running conversation rewrites managed file and bindings on every tick even when nothing changed.
{
 const dir=tmp('r5-');fs.mkdirSync(dir+'/intents',{recursive:true});fs.mkdirSync(dir+'/managed');const sid='terminal-55555555-5555-5555-5555-555555555555';
 fs.writeFileSync(dir+'/intents/'+sid+'.json',JSON.stringify({acpSessionId:sid,agentId:'agent-5',pendingOptions:defaults()}));
 fs.writeFileSync(managedPath(dir,sid),JSON.stringify({agentId:'agent-5',acpSessionId:sid,state:'running',terminalId:'T5',runId:'R5',workspaceId:'w',terminalWorkspaceId:'w'}));
 fs.writeFileSync(dir+'/T5.json',JSON.stringify({managedAgentId:'agent-5',managedSessionId:sid,runId:'R5',sessionId:'s',transcriptPath:'/x'}));
 const client={fetchAgent:async()=>({agent:{id:'agent-5',provider:'terminal-claude',persistence:{sessionId:sid},cwd:dir,workspaceId:'w'}})};
 const owner=new ManagedOwner({directory:dir,runtime:{claudePath:process.execPath,url:'ws://x'},log(){}});let saves=0;
 let writes=0;const orig=fs.promises.rename;fs.promises.rename=async(...a)=>{if(String(a[1]).includes('managed'))writes++;return orig(...a);};
 for(let k=0;k<10;k++){await owner.tick(client,[{id:'T5',workspaceId:'w'}],{bindings:{}},async()=>{saves++;});}
 fs.promises.rename=orig;
 out.R5={ticks:10,bindingsSaves:saves,managedFileAtomicWrites:writes};
}
console.log(JSON.stringify(out,null,1));
