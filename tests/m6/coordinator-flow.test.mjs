import os from 'node:os';import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {randomUUID} from 'node:crypto';import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {pathToFileURL} from 'node:url';
import {projectRun} from './project-run-fixture.mjs';
import {atomicJson,registrationPath,writeRegistration} from '../../stage/terminal-chat/registration.mjs';
const run=promisify(execFile),work=path.resolve(import.meta.dirname,'../..'),coordinator=path.join(work,'stage/terminal-chat/coordinator.mjs');
async function scenario(t,disconnect=false,version='0.16.2',wrongIdentity=false){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'coordinator-flow-')),calls=path.join(directory,'calls.ndjson');
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const terminals=[{id:'new-terminal',workspaceId:'workspace',name:'new'}],agents={};
 let runtime;
 for(const name of ['bad','healthy']){
  const f=await projectRun(directory,{hiddenTerminal:true,starting:name==='healthy',sid:'terminal-'+name,agentId:name});
  await f.owner.drain();
  agents[name]=(await f.client.fetchAgent()).agent;
  terminals.push(...f.terminals);
  runtime=f.runtime;
  if(name==='bad')await fs.writeFile(registrationPath(directory,f.env.PASEO_TERMINAL_ID),'{');
 }
 await writeRegistration(directory,{v:1,terminalId:'new-terminal',runId:'new-run',sessionId:randomUUID(),workspaceId:'workspace',cwd:directory,ended:false,generation:1,startId:'new-start',event:'SessionStart',updatedAt:new Date().toISOString(),transcriptPath:path.join(directory,'new.jsonl')});
 await writeRegistration(directory,{v:1,terminalId:'ended-terminal',runId:'ended-run',sessionId:randomUUID(),workspaceId:'workspace',cwd:directory,ended:true,generation:1,startId:'end-start',event:'SessionEnd',updatedAt:new Date().toISOString(),transcriptPath:path.join(directory,'ended.jsonl')});
 const bindingsFile=path.join(directory,'bindings.json'),state=JSON.parse(await fs.readFile(bindingsFile,'utf8'));
 state.bindings['ended-terminal']={agentId:'legacy-ended',runId:'ended-run',workspaceId:'workspace',endObservedAt:Date.now()-4000};
 await atomicJson(bindingsFile,state);
 await atomicJson(path.join(directory,'terminal-chat-runtime.json'),{...runtime,claudeArgs:[]});const fixture=path.join(directory,'fixture.json');await atomicJson(fixture,{calls,terminals,agents,disconnect,version,wrongIdentity});
 const child=await run(process.execPath,['--import',pathToFileURL(path.join(import.meta.dirname,'coordinator-flow-preload.mjs')).href,coordinator,'--terminal-chat-direct-mcp','--registry',directory,'--url','ws://127.0.0.1:1/ws','--once'],{env:{...process.env,NODE_OPTIONS:'',M6_COORDINATOR_FLOW_FIXTURE:fixture},windowsHide:true,timeout:15000});assert.equal(child.stderr,'');
 const events=(await fs.readFile(calls,'utf8')).split('\n').filter(Boolean).map(JSON.parse),logs=[];for(const name of await fs.readdir(directory))if(/^terminal-chat-coordinator-\d+\.ndjson$/.test(name))logs.push(...(await fs.readFile(path.join(directory,name),'utf8')).split('\n').filter(Boolean).map(JSON.parse));return {directory,events,logs,read:name=>fs.readFile(path.join(directory,name),'utf8').then(JSON.parse)};
}
test('N1 actual coordinator isolates managed poll failure without activating ordinary terminals',async t=>{const f=await scenario(t);assert.deepEqual(f.events.filter(row=>['create','archive','refresh'].includes(row.event)),[]);assert.equal((await f.read('managed/terminal-healthy.json')).state,'running');assert(f.logs.some(row=>row.event==='managed-session-error'));assert(f.logs.some(row=>row.event==='coordinator-managed-session-errors'));assert.equal(f.events.filter(row=>row.event==='connect').length,1);assert.equal(f.events.filter(row=>row.event==='close').length,1);});
test('N1 actual coordinator never enters unmanaged create/end on a genuinely lost connection',async t=>{const f=await scenario(t,true);assert(!f.events.some(row=>['create','archive'].includes(row.event)));assert(f.logs.some(row=>row.event==='error'));});
test('N1 a daemon with a mismatched identity cannot proceed into traditional create/end',async t=>{const f=await scenario(t,false,'0.15.2',true);assert(!f.events.some(row=>['create','archive'].includes(row.event)));assert(f.logs.some(row=>row.event==='vendor-version-mismatch'&&row.decision==='WRONG_IDENTITY'));assert(f.logs.some(row=>row.event==='error'));});
test('F4 daemon versions do not block managed sessions when capabilities match',async t=>{for(const version of ['0.16.1','9.9.9']){const f=await scenario(t,false,version);assert(!f.events.some(row=>['create','archive'].includes(row.event)));assert(!f.logs.some(row=>row.event==='vendor-version-mismatch'));assert(f.logs.some(row=>row.event==='managed-session-error'));}});

test('retired bridge, boot and coordinator refuse before touching the registry',async t=>{
 const parent=await fs.mkdtemp(path.join(os.tmpdir(),'retired-mcp-'));
 t.after(()=>fs.rm(parent,{recursive:true,force:true}));
 const directory=path.join(parent,'registry'),url='ws://127.0.0.1:1/ws',runtime=path.join(parent,'runtime.json');
 for(const [name,args] of [['bridge',[]],['managed-boot',[directory,url,runtime]],['coordinator',['--registry',directory,'--url',url,'--once']]]){
  const env={...process.env,TERMINAL_CHAT_REGISTRY:directory,TERMINAL_CHAT_RUNTIME:runtime,TERMINAL_CHAT_LOG_DIR:directory,NODE_OPTIONS:''};
  await assert.rejects(run(process.execPath,[path.join(work,'stage/terminal-chat',name+'.mjs'),...args],{cwd:parent,env,timeout:6000,windowsHide:true}),e=>e.code===1&&e.stderr.includes('DIRECT_MCP_REQUIRED'));
  assert.deepEqual(await fs.readdir(parent),[]);
 }
});
