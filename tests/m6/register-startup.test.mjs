import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {atomicJson,registrationPath} from '../../stage/terminal-chat/registration.mjs';
import {withNativeRunLease} from '../../stage/terminal-chat/native-run-guard.mjs';
import {streamFile} from '../../stage/terminal-chat/streaming.mjs';

const script = path.resolve(import.meta.dirname,'../../stage/terminal-chat/hook/register.mjs');
const read = async file=>JSON.parse(await fs.readFile(file,'utf8'));

async function setup(t,{early=false}={}){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'terminal-register-test-'));
 t.after(()=>fs.rm(directory,{recursive:true}));
 const identity={agentId:'actor',sessionId:'terminal-'+randomUUID(),runId:randomUUID(),epoch:1};
 const terminalId=randomUUID(),workspaceId='isolated-workspace',sessionId=randomUUID(),generation='isolated:1';
 const context={directory,sessionId:identity.sessionId};
 const b={v:1,acpSessionId:identity.sessionId,agentId:identity.agentId,runId:identity.runId,epoch:identity.epoch,
  terminalId:early?null:terminalId,launchName:'owned-terminal',workspaceId,terminalWorkspaceId:workspaceId,
  cwd:directory,state:'starting',startedAt:new Date().toISOString(),freshSession:true};
 const bindingPath=path.join(directory,'managed',identity.sessionId+'.json');
 await atomicJson(bindingPath,b);
 await atomicJson(path.join(directory,'intents',identity.sessionId+'.json'),{agentId:b.agentId,acpSessionId:b.acpSessionId});
 const env={PASEO_TERMINAL_ID:terminalId,PASEO_WORKSPACE_ID:workspaceId,TERMINAL_MIRROR_REGISTRY:directory,
  TERMINAL_CHAT_MANAGED_SESSION:b.acpSessionId,TERMINAL_CHAT_MANAGED_AGENT:b.agentId,TERMINAL_CHAT_MANAGED_RUN:b.runId,
  TERMINAL_CHAT_MANAGED_FRESH:'1',TERMINAL_CHAT_LAUNCH_CWD:directory};
 const hook={hook_event_name:'SessionStart',source:'startup',session_id:sessionId,
  transcript_path:path.join(directory,'transcript.jsonl'),cwd:directory};
 const owner=new ManagedOwner({directory,runtime:{},log(){}});
 owner.nextCleanup=Infinity;
 const agent={id:b.agentId,provider:'terminal-claude',cwd:directory,workspaceId,persistence:{sessionId:b.acpSessionId}};
 const tick=(id=terminalId)=>owner.tick({fetchAgent:async()=>({agent})},[{id,workspaceId,name:b.launchName}],{bindings:{}},async()=>{});
 return {directory,identity,terminalId,context,b,bindingPath,env,hook,generation,tick,
  canonical:registrationPath(directory,terminalId),byRun:registrationPath(directory,terminalId,b.runId)};
}

async function historicalDiscover(f){
 const attemptId=randomUUID(),file=path.join(f.directory,'native-send-receipts',f.identity.sessionId,attemptId+'.json');
 const row={version:1,channel:'mcp',...f.identity,attemptId,requestRef:randomUUID(),generation:f.generation,httpMethod:'POST',rpcMethod:'server/discover',phase:'in-flight',ownerPid:process.pid,startedAt:new Date().toISOString()};
 await atomicJson(file,row);
 return ()=>atomicJson(file,{...row,phase:'complete',result:'mcp-complete',evidence:{kind:'rpc-result',httpStatus:200,responseBytes:2},finishedAt:new Date().toISOString()});
}

async function hookProcess(f,runtime,input=f.hook){
 const child=spawn(process.execPath,[script,'--runtime',runtime,'--terminal-chat-owned-v1'],{
  env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,NODE_OPTIONS:'',...f.env},windowsHide:true,stdio:['pipe','ignore','pipe'],
 });
 const stderr=[];
 child.stderr.on('data',chunk=>stderr.push(chunk));
 child.stdin.end(JSON.stringify(input));
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
 return {code,stderr:Buffer.concat(stderr).toString('utf8')};
}

for(const collision of ['MCP discover in-flight','recovery lease held']){
 test('hidden SessionStart is retained during '+collision+' and published only after release',async t=>{
  const f=await setup(t,{early:true});
  let release,holding;
  if(collision==='MCP discover in-flight'){
   release=await historicalDiscover(f);
  }else{
   let ready;
   const entered=new Promise(resolve=>{ready=resolve;});
   const hold=new Promise(resolve=>{release=resolve;});
   holding=withNativeRunLease(f.context,async()=>{ready();await hold;});
   await entered;
  }
  try{
   if(holding){
    const runtime=path.join(f.directory,'runtime.json');
    await atomicJson(runtime,{registry:f.directory});
    // The owned command must finish while the unrelated lease remains held.
    const result=await hookProcess(f,runtime);
    assert.equal(result.code,0);
    assert.equal(result.stderr,'');
   }else{
    const result=await register(JSON.stringify(f.hook),f.env);
    assert.equal(result.staged,true);
    await f.tick();
    assert.equal((await read(f.bindingPath)).state,'starting');
   }
   await assert.rejects(fs.access(f.canonical),{code:'ENOENT'});
   await assert.rejects(fs.access(f.byRun),{code:'ENOENT'});
  }finally{await release();await holding;}
  await f.tick();
  assert.equal((await read(f.bindingPath)).state,'running');
  assert.equal((await read(f.canonical)).sessionId,f.hook.session_id);
  assert.deepEqual(await read(f.byRun),await read(f.canonical));
 });
}

test('unknown CLI receipt still fences publication, even with a captured SessionStart',async t=>{
 const f=await setup(t);
 const attemptId=randomUUID(),file=path.join(f.directory,'native-send-receipts',f.b.acpSessionId,attemptId+'.json');
 await atomicJson(file,{...f.identity,attemptId,version:1,ownerPid:process.pid,phase:'unknown'});
 assert.equal((await register(JSON.stringify(f.hook),f.env)).staged,true);
 await f.tick();
 assert.equal((await read(f.bindingPath)).state,'starting');
 await assert.rejects(fs.access(f.canonical),{code:'ENOENT'});
 assert.equal((await read(file)).phase,'unknown');
});

test('staged observations cannot be promoted to a different PTY or same run at a different epoch',async t=>{
 const f=await setup(t,{early:true});
 await register(JSON.stringify(f.hook),f.env);
 await f.tick('wrong-terminal');
 await assert.rejects(fs.access(f.canonical),{code:'ENOENT'});
 await assert.rejects(fs.access(registrationPath(f.directory,'wrong-terminal')),{code:'ENOENT'});
 await atomicJson(f.bindingPath,{...f.b,terminalId:f.terminalId,epoch:2});
 await f.tick();
 assert.equal((await read(f.bindingPath)).state,'starting');
 await assert.rejects(fs.access(f.canonical),{code:'ENOENT'});
});

test('invalid runtime and invalid hook input report fixed codes without payload or path',async t=>{
 const f=await setup(t),runtime=path.join(f.directory,'invalid-runtime.json');
 const privateValue='synthetic-private-marker';
 await fs.writeFile(runtime,'{"marker":"'+privateValue+'"');
 const badRuntime=await hookProcess(f,runtime);
 assert.equal(badRuntime.code,0);
 const validRuntime=path.join(f.directory,'runtime.json');
 await atomicJson(validRuntime,{registry:f.directory});
 const badInput=await hookProcess(f,validRuntime,{...f.hook,session_id:null,marker:privateValue});
 assert.equal(badInput.code,0);
 const names=(await fs.readdir(f.directory)).filter(name=>/^terminal-chat-register-.*[.]ndjson$/.test(name));
 const logs=(await Promise.all(names.map(name=>fs.readFile(path.join(f.directory,name),'utf8')))).join('\n');
 assert.match(logs,/REGISTER_RUNTIME_INVALID/);
 assert.match(logs,/REGISTER_INPUT_INVALID/);
 assert(![logs,badRuntime.stderr,badInput.stderr].join('').includes(privateValue));
 assert(![logs,badRuntime.stderr,badInput.stderr].join('').includes(runtime));
});

test('an observed SessionEnd before promotion cannot cause a binding to become running',async t=>{
 const f=await setup(t);
 const complete=await historicalDiscover(f);
 try{
  assert.equal((await register(JSON.stringify(f.hook),f.env)).staged,true);
  const end={...f.hook,hook_event_name:'SessionEnd',reason:'prompt_input_exit'};
  assert.equal((await register(JSON.stringify(end),f.env)).staged,true);
  await f.tick();
  await assert.rejects(fs.access(f.canonical),{code:'ENOENT'});
 }finally{await complete();}
 await f.tick();
 assert.equal((await read(f.canonical)).ended,true);
 assert.equal((await read(f.bindingPath)).state,'starting');
});

test('a hook that must take the recovery lease emits its busy code while the lease is held',async t=>{
 const f=await setup(t);
 await atomicJson(f.bindingPath,{...f.b,state:'running'});
 const runtime=path.join(f.directory,'runtime.json');
 await atomicJson(runtime,{registry:f.directory});
 let ready,release;
 const entered=new Promise(resolve=>{ready=resolve;});
 const hold=new Promise(resolve=>{release=resolve;});
 const holding=withNativeRunLease(f.context,async()=>{ready();await hold;});
 await entered;
 try{
  const result=await hookProcess(f,runtime,{...f.hook,hook_event_name:'UserPromptSubmit'});
  assert.equal(result.code,0);
  assert.match(result.stderr,/REGISTER_RECOVERY_LOCK_BUSY/);
  const names=(await fs.readdir(f.directory)).filter(name=>name.startsWith('terminal-chat-register-'));
  assert.equal(names.length,1);
  assert.equal(JSON.parse((await fs.readFile(path.join(f.directory,names[0]),'utf8')).trim()).code,'REGISTER_RECOVERY_LOCK_BUSY');
 }finally{release();await holding;}
});

test('archive after staged startup publishes identity before stopping the hidden terminal',async t=>{
 const f=await setup(t);
 await register(JSON.stringify(f.hook),f.env);
 const owner=new ManagedOwner({directory:f.directory,runtime:{},log(){}});owner.nextCleanup=Infinity;
 let live=true,input='';
 const terminal={id:f.terminalId,workspaceId:f.b.workspaceId,name:f.b.launchName};
 const agent={id:f.b.agentId,provider:'terminal-claude',cwd:f.directory,workspaceId:f.b.workspaceId,
  persistence:{sessionId:f.b.acpSessionId},archivedAt:new Date().toISOString()};
 const client={isConnected:true,fetchAgent:async()=>({agent}),listTerminals:async()=>({terminals:live?[terminal]:[]}),
  captureTerminal:async()=>({lines:['────────────','❯ ','────────────']}),
  sendTerminalInput:async(id,{data})=>{input+=data;if(input.includes('/exit')&&data.includes('\r'))live=false;return {};},
  killTerminal:async()=>{throw Error('Must exit normally');}};
 const complete=await historicalDiscover(f),logs=[];owner.log=(event,details)=>logs.push({event,...details});
 await owner.tick(client,[terminal],{bindings:{}},async()=>{});
 assert.equal(live,true);assert.equal((await read(f.bindingPath)).state,'starting');
 assert(logs.some(row=>row.event==='managed-stop-mcp-wait'&&row.sessionId===f.b.acpSessionId));
 assert.equal((await read(f.bindingPath)).notice?.kind,'stop-waiting-mcp');
 await assert.rejects(fs.access(f.canonical),{code:'ENOENT'});
 await complete();
 await owner.tick(client,[terminal],{bindings:{}},async()=>{});
 await Promise.all([...owner.stops.values()]);
 await owner.drain();
 assert.equal((await read(f.bindingPath)).state,'archived');
 assert.equal(live,false);assert.match(input,/\/exit/);
 assert.equal((await read(f.canonical)).sessionId,f.hook.session_id);
});

test('UserPromptSubmit survives a 500 ms recovery lock and persists activity',async t=>{
 const f=await setup(t);await register(JSON.stringify(f.hook),f.env);await f.tick();
 let entered;const ready=new Promise(resolve=>entered=resolve);
 const holding=withNativeRunLease(f.context,async()=>{entered();await new Promise(resolve=>setTimeout(resolve,500));});
 await ready;
 try{await register(JSON.stringify({...f.hook,hook_event_name:'UserPromptSubmit',turn_id:'cli-turn'}),f.env);
 assert.equal((await read(f.canonical)).userPromptSeen,true);}finally{await holding;}
 for(const value of [undefined,'',42]){
  await register(JSON.stringify({...f.hook,hook_event_name:'UserPromptSubmit',turn_id:value}),f.env);
 }
 const lines=(await fs.readFile(streamFile(f.directory,f.terminalId,f.b.runId),'utf8')).trimEnd().split('\n');
 const rows=lines.map(line=>JSON.parse(line));
 assert.deepEqual(rows.map(row=>row.hook_event_name),Array(4).fill('UserPromptSubmit'));
 assert.equal(rows[0].turn_id,'cli-turn');
 for(const row of rows.slice(1))assert.equal(Object.hasOwn(row,'turn_id'),false);
});
