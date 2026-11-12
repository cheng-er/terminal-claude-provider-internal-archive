import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {makeStore,makeCa,makeLeaf,makeMaterials,tlsVerification} from './m6-mcp-registry-tls-fixtures.mjs';
import {ManagedBridge} from '../stage/terminal-chat/managed-bridge.mjs';
import {ManagedOwner} from '../stage/terminal-chat/managed-owner.mjs';
import {createNativeMcpCoordinator} from '../stage/terminal-chat/native-mcp-coordinator.mjs';
import {recoveryLease,issueMcpOpen} from '../stage/terminal-chat/recovery-access.mjs';
import {defaults} from '../stage/terminal-chat/managed-contract.mjs';
import {atomicJson} from '../stage/terminal-chat/registration.mjs';
import {managedNoticeEvent} from '../stage/terminal-chat/managed-notice.mjs';
import {nativeRunStatus} from '../stage/terminal-chat/native-run-guard.mjs';
import {createMcpContext} from '../stage/terminal-chat/native-mcp-context.mjs';
import {processCreated} from '../stage/terminal-chat/process-created.mjs';

const work=path.resolve(import.meta.dirname,'..');
const root=path.join(work,'artifacts','m6-ds3a-coordinator-tls');
const coordinator=path.join(work,'stage','terminal-chat','coordinator.mjs');
const preload=pathToFileURL(path.join(import.meta.dirname,'m6-mcp-coordinator-tls-preload.mjs')).href;
const slowStatus=pathToFileURL(path.join(import.meta.dirname,'m6-mcp-coordinator-tls-slow-status.mjs')).href;
const earlyListener=pathToFileURL(path.join(import.meta.dirname,'m6-mcp-coordinator-tls-early-listener.mjs')).href;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const freePort=()=>new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port));});});
async function makeCase(t,name,{cleanup=true}={}){const dir=path.join(root,name+'-'+randomUUID());await fs.mkdir(dir,{recursive:true});if(cleanup)t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
async function readCalls(h){try{return (await fs.readFile(h.calls,'utf8')).split('\n').filter(Boolean).map(JSON.parse);}catch(e){if(e.code==='ENOENT')return [];throw e;}}
async function readCoordinatorLog(h){try{const text=await fs.readFile(path.join(h.dir,'terminal-chat-coordinator-'+h.child.pid+'.ndjson'),'utf8');return text.split('\n').filter(Boolean).map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(Boolean);}catch(e){if(e.code==='ENOENT')return [];throw e;}}
async function waitForEvent(h,event,{timeout=20000,predicate=()=>true}={}){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
  const row=(await readCoordinatorLog(h)).find(row=>row.event===event&&predicate(row));
  if(row)return row;
  if(h.exited)throw Error('coordinator exited before '+event+'; stderr='+h.stderr());
  await delay(100);
 }
 throw Error('timed out waiting for '+event+'; rows='+JSON.stringify(await readCoordinatorLog(h)));
}
async function waitForCall(h,event,{timeout=15000,predicate=()=>true}={}){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
  const row=(await readCalls(h)).find(row=>row.event===event&&predicate(row));
  if(row)return row;
  if(h.exited)throw Error('coordinator exited before call '+event+'; stderr='+h.stderr());
  await delay(50);
 }
 throw Error('timed out waiting for call '+event+'; calls='+JSON.stringify(await readCalls(h)));
}
async function startCoordinator(t,{name,dir,runtime,inject={},extraPreloads=[]}){
 const directory=dir??await makeCase(t,name,{cleanup:false});
 const calls=path.join(directory,'calls.ndjson');
 const value=typeof runtime==='function'?runtime(directory):runtime;
 await fs.writeFile(path.join(directory,'terminal-chat-runtime.json'),JSON.stringify(value));
 const fixture=path.join(directory,'fixture.json');
 await fs.writeFile(fixture,JSON.stringify({calls,version:'0.16.0-beta.2',terminals:[],agents:{},...inject}));
 const env={...process.env,NODE_OPTIONS:'',M6_COORDINATOR_TLS_FIXTURE:fixture};delete env.TERMINAL_CHAT_RUNTIME;
 const imports=[];for(const item of extraPreloads)imports.push('--import',item);imports.push('--import',preload,coordinator,'--registry',directory,'--url','ws://127.0.0.1:1/ws');
 const child=spawn(process.execPath,imports,{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let stderr='',stdout='';child.stderr.on('data',chunk=>stderr+=chunk);child.stdout.on('data',chunk=>stdout+=chunk);
 const exit=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
 const handle={dir:directory,calls,child,exit,stderr:()=>stderr,stdout:()=>stdout,exited:false};exit.then(()=>{handle.exited=true;});
 t.after(async()=>{if(!handle.exited){child.kill();await exit;}if(!dir)await fs.rm(directory,{recursive:true,force:true});});
 return handle;
}
async function stopCoordinator(h,{timeout=15000}={}){
 if(h.exited)return h.exit;
 let lock;try{lock=JSON.parse(await fs.readFile(path.join(h.dir,'coordinator.lock'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 if(lock)await fs.writeFile(path.join(h.dir,'stop-request.json'),JSON.stringify({token:lock.token}));
 return Promise.race([h.exit,delay(timeout).then(()=>{throw Error('coordinator stop timed out; stderr='+h.stderr());})]);
}
function httpsRequest({port,path:pathname,ca}){
 return new Promise((resolve,reject)=>{const request=https.request({host:'127.0.0.1',port,path:pathname,method:'GET',ca,rejectUnauthorized:true,agent:false},response=>{const chunks=[];response.on('data',chunk=>chunks.push(chunk));response.on('end',()=>resolve({status:response.statusCode,body:Buffer.concat(chunks).toString()}));});request.on('error',reject);request.end();});
}
function httpRequest({port,path:pathname,method='GET',headers={},body=''}){
 return new Promise((resolve,reject)=>{const request=http.request({host:'127.0.0.1',port,path:pathname,method,agent:false,headers:{...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{}),...headers}},response=>{const chunks=[];response.on('data',chunk=>chunks.push(chunk));response.on('end',()=>resolve({status:response.statusCode,body:Buffer.concat(chunks).toString()}));});request.on('error',reject);request.end(body);});
}
async function writeHookRegistration(directory){await fs.writeFile(path.join(directory,'terminal-hook.json'),JSON.stringify({v:1,terminalId:'terminal-hook',runId:'run-hook',sessionId:'session-hook',ended:false,cwd:directory,workspaceId:'workspace'}));}
async function assertPortClosed(port){await assert.rejects(new Promise((resolve,reject)=>{const socket=net.connect(port,'127.0.0.1',()=>{socket.destroy();resolve();});socket.once('error',reject);}),/ECONNREFUSED/);}
async function tlsFixture(){const f=await makeStore();const ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),tlsRef=await f.store.registryTls.provision({materials:makeMaterials(ca,leaf),assertRegistryOwner:()=>true});return {f,ca,leaf,tlsRef};}
const cleanupTls=(t,f)=>t.after(()=>fs.rm(f.base,{recursive:true,force:true}));
function fullRuntime({dir,privateRoot,port,tlsRef,hookPort,managedEnabled=false,verification=tlsVerification}){return {managedEnabled,hookPort,nativeMcpPrivateRoot:privateRoot,nativeMcpHttpsPort:port,nativeMcpTlsRef:tlsRef,nativeMcpTlsVerification:verification};}
const statusPath=directory=>path.join(directory,'native-mcp-status.json');
async function readStatusFile(directory){try{return JSON.parse(await fs.readFile(statusPath(directory),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function waitStatusFile(directory,predicate,{timeout=15000}={}){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){const row=await readStatusFile(directory);if(row&&predicate(row))return row;await delay(100);}
 throw Error('status file did not match; last='+JSON.stringify(await readStatusFile(directory)));
}
async function prepareManagedSession(directory,sid,agentId,terminalId,workspaceId,runId,sessionId){
 const options=defaults();
 await atomicJson(path.join(directory,'managed',sid+'.json'),{v:1,agentId,acpSessionId:sid,cwd:directory,workspaceId,terminalWorkspaceId:workspaceId,runId,epoch:1,terminalId,claudeSessionId:sessionId,state:'running',pendingOptions:options,effectiveOptions:options});
 await atomicJson(path.join(directory,terminalId+'.json'),{v:1,terminalId,runId,sessionId,managedAgentId:agentId,managedSessionId:sid,workspaceId,cwd:directory,startId:'start',generation:0,transcriptPath:path.join(directory,'transcript.jsonl'),ended:false});
}
async function waitBinding(directory,sid,predicate,{timeout=15000}={}){
 const file=path.join(directory,'managed',sid+'.json'),deadline=Date.now()+timeout;
 while(Date.now()<deadline){try{const row=JSON.parse(await fs.readFile(file,'utf8'));if(predicate(row))return row;}catch{}await delay(100);}
 throw Error('binding did not match; last='+await fs.readFile(file,'utf8').catch(()=>'<missing>'));
}

test('F1 coordinator binds the provisioned HTTPS listener and HTTP hooks stay MCP-free',async t=>{
 const {f,ca,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort();
 const h=await startCoordinator(t,{name:'f1',dir:f.registry,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort})});
 cleanupTls(t,f);
 const listening=await waitForEvent(h,'mcp-listening');
 assert.equal(listening.origin,'https://127.0.0.1:'+httpsPort);
 assert.equal(listening.tlsRef,tlsRef.id);
 const status=await readStatusFile(h.dir),lease=JSON.parse(await fs.readFile(path.join(h.dir,'coordinator.lock'),'utf8'));
 assert.equal(status.state,'available');assert.equal(status.pid,h.child.pid);assert.equal(status.token,lease.token);assert.equal(status.code,null);
 const page=await httpsRequest({port:httpsPort,path:'/',ca:ca.certPem});
 assert.equal(page.status,404);
 await writeHookRegistration(h.dir);
 const hook=await httpRequest({port:hookPort,path:'/terminal-chat/Stop',method:'POST',headers:{'x-paseo-terminal-id':'terminal-hook'},body:JSON.stringify({hook_event_name:'Stop',session_id:'session-hook'})});
 assert.equal(hook.status,200);
 const native=await httpRequest({port:hookPort,path:'/native-mcp/abcdefgh',method:'POST',body:'{}'});
 assert.equal(native.status,404);
 assert.equal((await readCalls(h)).filter(row=>row.event==='mcp-handle').length,0);
 const result=await stopCoordinator(h);
 assert.equal(result.code,0,h.stderr());
 assert(!(await readCoordinatorLog(h)).some(row=>row.code==='MCP_TLS_LISTENER_UNAVAILABLE_CYCLE'));
});

test('F2 an incomplete runtime disables MCP and hooks keep working',async t=>{
 const hookPort=await freePort();
 const h=await startCoordinator(t,{name:'f2-disabled',runtime:dir=>({managedEnabled:false,hookPort,nativeMcpPrivateRoot:path.join(dir,'private')})});
 const disabled=await waitForEvent(h,'mcp-disabled');
 assert.equal(disabled.reason,'legacy-runtime');
 assert.equal((await readCoordinatorLog(h)).some(row=>row.event==='mcp-listening'),false);
 await writeHookRegistration(h.dir);
 assert.equal((await httpRequest({port:hookPort,path:'/terminal-chat/Stop',method:'POST',headers:{'x-paseo-terminal-id':'terminal-hook'},body:JSON.stringify({hook_event_name:'Stop',session_id:'session-hook'})})).status,200);
 assert.equal((await stopCoordinator(h)).code,0);
});

for(const missing of ['port','tlsRef','verification']){
 test('F2 a complete runtime missing '+missing+' disables MCP',async t=>{
  const hookPort=await freePort(),httpsPort=await freePort(),ref={version:1,kind:'registry-tls',id:randomUUID(),sha256:'a'.repeat(64)};
  const h=await startCoordinator(t,{name:'f2-missing-'+missing,runtime:dir=>{const value={managedEnabled:false,hookPort,nativeMcpPrivateRoot:path.join(dir,'private'),nativeMcpHttpsPort:httpsPort,nativeMcpTlsRef:ref,nativeMcpTlsVerification:tlsVerification};if(missing==='port')delete value.nativeMcpHttpsPort;if(missing==='tlsRef')delete value.nativeMcpTlsRef;if(missing==='verification')delete value.nativeMcpTlsVerification;return value;}});
  const disabled=await waitForEvent(h,'mcp-disabled');assert.equal(disabled.reason,'incomplete-runtime');
  const lock=JSON.parse(await fs.readFile(path.join(h.dir,'coordinator.lock'),'utf8')),status=await readStatusFile(h.dir);
  assert.equal(status.state,'disabled');assert.equal(status.code,'MCP_DISABLED');assert.equal(status.pid,h.child.pid);assert.equal(status.token,lock.token);
  assert.equal((await readCoordinatorLog(h)).some(row=>row.event==='mcp-listening'),false);
  await writeHookRegistration(h.dir);
  assert.equal((await httpRequest({port:hookPort,path:'/terminal-chat/Stop',method:'POST',headers:{'x-paseo-terminal-id':'terminal-hook'},body:JSON.stringify({hook_event_name:'Stop',session_id:'session-hook'})})).status,200);
  assert.equal((await stopCoordinator(h)).code,0);
 });
}

test('F2 formal open does not wait for a legacy MCP context',async t=>{
 const directory=await makeCase(t,'f2-open'),sid='terminal-f2b',runtimeFile=path.join(directory,'runtime.json');
 await fs.mkdir(path.join(directory,'intents'),{recursive:true});
 await fs.writeFile(runtimeFile,JSON.stringify({managedEnabled:true,url:'ws://127.0.0.1:19660/ws',nativeMcpPrivateRoot:path.join(directory,'private')}));
 const keys=['PASEO_AGENT_ID','TERMINAL_CHAT_FORMAL_PROVIDER','TERMINAL_CHAT_LIFECYCLE_GENERATION'],before=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
 Object.assign(process.env,{PASEO_AGENT_ID:'actor',TERMINAL_CHAT_FORMAL_PROVIDER:'1',TERMINAL_CHAT_LIFECYCLE_GENERATION:randomUUID()});
 t.after(()=>{for(const key of keys)if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];});
 const bridge=new ManagedBridge({directory,runtimeFile,log(){}});let booted=0;bridge.bootCoordinator=async()=>{booted++;};
 const started=Date.now();await bridge.open(sid,directory,true,{mcpServers:[]});const elapsed=Date.now()-started;
 assert.equal(booted,1);assert(elapsed<5000,'open waited '+(elapsed)+'ms');assert.equal(bridge.intent.nativeMcpOpen,undefined);assert.equal(bridge.issuedOpen,null);
});

test('F2 the owner exposes MCP unavailable without stopping or archiving the binding',async t=>{
 const directory=await makeCase(t,'f2-notice'),sid='terminal-f2notice',agentId='owned',runId='run-f2',terminalId='owned-terminal',workspaceId='workspace',sessionId=randomUUID(),options=defaults();
 const binding={v:1,agentId,acpSessionId:sid,cwd:directory,workspaceId,terminalWorkspaceId:workspaceId,runId,epoch:1,terminalId,claudeSessionId:sessionId,state:'running',pendingOptions:options,effectiveOptions:options};
 await atomicJson(path.join(directory,'managed',sid+'.json'),binding);
 await atomicJson(path.join(directory,'intents',sid+'.json'),{agentId,acpSessionId:sid,pendingOptions:options});
 await atomicJson(path.join(directory,terminalId+'.json'),{v:1,terminalId,runId,sessionId,managedAgentId:agentId,managedSessionId:sid,workspaceId,cwd:directory,startId:'start',generation:0,transcriptPath:path.join(directory,'transcript.jsonl'),ended:false});
 const agent={id:agentId,provider:'terminal-claude',persistence:{sessionId:sid},cwd:directory,workspaceId,title:'owned'};
 const client={isConnected:true,fetchAgent:async()=>({agent,project:{workspaceName:workspaceId}}),listTerminals:async()=>({terminals:[{id:terminalId,workspaceId}]})};
 const owner=new ManagedOwner({directory,runtime:{},log(){},mcp:null,mcpStatus:()=>({code:'MCP_DISABLED'})});owner.nextCleanup=Infinity;
 const state={bindings:{[terminalId]:{agentId,runId,workspaceId,managed:true}}};
 await owner.tick(client,[{id:terminalId,workspaceId}],state,async()=>{});
 const next=JSON.parse(await fs.readFile(path.join(directory,'managed',sid+'.json'),'utf8'));
 assert.equal(next.state,'running');assert.equal(next.archived,undefined);assert.equal(next.mcpAvailability?.code,'MCP_DISABLED');
 assert.equal(next.notice?.kind,'mcp-control-unavailable');assert(managedNoticeEvent(next).text.includes(next.mcpAvailability.message));
});

test('F2 managed start proceeds without MCP and creates the terminal',async t=>{
 const directory=await makeCase(t,'f2-start'),sid='terminal-f2start',agentId='owned',workspaceId='workspace',options=defaults();
 const intent={agentId,acpSessionId:sid,pendingOptions:options,daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:workspaceId,PASEO_AGENT_CWD:directory}};
 await atomicJson(path.join(directory,'intents',sid+'.json'),intent);
 const runtime={hiddenTerminal:false,claudePath:process.execPath,claudeArgs:[],url:'ws://127.0.0.1:1/ws',paseoCli:{program:process.execPath,args:[]}};
 const binding={v:1,agentId,acpSessionId:sid,cwd:directory,workspaceId,state:'new',epoch:0,pendingOptions:options,effectiveOptions:options,title:'owned'};
 const owner=new ManagedOwner({directory,runtime,log(){},mcp:null,mcpStatus:()=>({code:'MCP_DISABLED'})});
 let created=null;
 const client={createTerminal:async(...args)=>{created=args;return {terminal:{id:'term-f2'}};},renameTerminal:async()=>({})};
 await owner.start(client,binding,path.join(directory,'managed',sid+'.json'),{});
 assert(created,'createTerminal was not called');assert.equal(binding.terminalId,'term-f2');assert.equal(binding.state,'starting');assert.equal(binding.nativeMcpLaunchContext,undefined);
});

test('F3 invalid TLS policy enters mcp-unavailable and keeps hooks alive',async t=>{
 const hookPort=await freePort(),httpsPort=await freePort();
 const h=await startCoordinator(t,{name:'f3-policy',runtime:dir=>({managedEnabled:false,hookPort,nativeMcpPrivateRoot:path.join(dir,'private'),nativeMcpHttpsPort:httpsPort,nativeMcpTlsRef:{version:1,kind:'registry-tls',id:randomUUID(),sha256:'a'.repeat(64)},nativeMcpTlsVerification:{...tlsVerification,maxValidityMs:-1}})});
 const unavailable=await waitForEvent(h,'mcp-unavailable');
 assert.equal(unavailable.code,'MCP_TLS_POLICY_INVALID');
 const status=await readStatusFile(h.dir);assert.equal(status.state,'unavailable');assert.equal(status.code,'MCP_TLS_POLICY_INVALID');
 assert.equal((await readCoordinatorLog(h)).some(row=>row.event==='mcp-listening'),false);
 await writeHookRegistration(h.dir);
 assert.equal((await httpRequest({port:hookPort,path:'/terminal-chat/Stop',method:'POST',headers:{'x-paseo-terminal-id':'terminal-hook'},body:JSON.stringify({hook_event_name:'Stop',session_id:'session-hook'})})).status,200);
 assert.equal((await stopCoordinator(h)).code,0);
 await assertPortClosed(httpsPort);
});

test('F3 a malformed TLS ref enters mcp-unavailable with the module code',async t=>{
 const httpsPort=await freePort(),hookPort=await freePort();
 const h=await startCoordinator(t,{name:'f3-ref',runtime:dir=>({managedEnabled:false,hookPort,nativeMcpPrivateRoot:path.join(dir,'private'),nativeMcpHttpsPort:httpsPort,nativeMcpTlsRef:{version:1,kind:'registry-tls',id:'not-a-uuid',sha256:'x'},nativeMcpTlsVerification:tlsVerification})});
 assert.equal((await waitForEvent(h,'mcp-unavailable')).code,'MCP_TLS_REF_INVALID');
 assert.equal((await stopCoordinator(h)).code,0);
 await assertPortClosed(httpsPort);
});

test('F3 a corrupt TLS record enters mcp-unavailable and leaves no listener',async t=>{
 const {f,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort();
 await fs.writeFile(path.join(f.privateRoot,tlsRef.id,'record.json'),'tampered','utf8');
 const h=await startCoordinator(t,{name:'f3-corrupt',dir:f.registry,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort})});
 cleanupTls(t,f);
 assert.equal((await waitForEvent(h,'mcp-unavailable')).code,'MCP_TLS_CORRUPT');
 assert.equal((await stopCoordinator(h)).code,0);
 await assertPortClosed(httpsPort);
});

test('F3 an owner rejection entered by the real bootstrap enters mcp-unavailable',async t=>{
 const {f,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort();
 const h=await startCoordinator(t,{name:'f3-owner',dir:f.registry,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort}),inject:{injectOwnerMismatch:true}});
 cleanupTls(t,f);
 assert.equal((await waitForEvent(h,'mcp-unavailable')).code,'MCP_TLS_OWNER_REJECTED');
 assert.equal((await stopCoordinator(h)).code,0);
 await assertPortClosed(httpsPort);
});

test('F3 an occupied port enters mcp-unavailable without stealing the port',async t=>{
 const {f,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort();
 const blocker=net.createServer();await new Promise((resolve,reject)=>{blocker.once('error',reject);blocker.listen(httpsPort,'127.0.0.1',resolve);});
 t.after(()=>new Promise(resolve=>blocker.close(resolve)));
 const h=await startCoordinator(t,{name:'f3-port',dir:f.registry,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort})});
 cleanupTls(t,f);
 assert.equal((await waitForEvent(h,'mcp-unavailable')).code,'EADDRINUSE');
 await writeHookRegistration(h.dir);
 assert.equal((await httpRequest({port:hookPort,path:'/terminal-chat/Stop',method:'POST',headers:{'x-paseo-terminal-id':'terminal-hook'},body:JSON.stringify({hook_event_name:'Stop',session_id:'session-hook'})})).status,200);
 assert.equal((await stopCoordinator(h)).code,0);
 await new Promise(resolve=>blocker.close(resolve));
 await assertPortClosed(httpsPort);
});

test('F4 replacing the coordinator lock stops accepting and revokes MCP before the next heartbeat',async t=>{
 const {f,ca,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort();
 const h=await startCoordinator(t,{name:'f4',dir:f.registry,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort})});
 cleanupTls(t,f);
 await waitForEvent(h,'mcp-listening');
 const lockFile=path.join(h.dir,'coordinator.lock'),lease=JSON.parse(await fs.readFile(lockFile,'utf8'));
 await fs.writeFile(lockFile,JSON.stringify({...lease,token:randomUUID()}));
 await waitForCall(h,'listener-stop-accepting',{timeout:5000});
 await waitStatusFile(h.dir,row=>row.state==='unavailable'&&(row.code==='MCP_COORDINATOR_LEASE_LOST'||row.code==='MCP_COORDINATOR_STOPPED'),{timeout:5000});
 await delay(500);assert.notEqual((await readStatusFile(h.dir)).state,'available');
 const request=await httpsRequest({port:httpsPort,path:'/',ca:ca.certPem}).then(value=>({status:value.status}),error=>({error}));
 assert(request.status===503||request.error,'new HTTPS request succeeded after lock loss');
 const result=await stopCoordinator(h);
 assert.equal(result.code,0,h.stderr());
});

test('F4 prepareRun rejects immediately when the lock predicate is false',async t=>{
 const directory=await makeCase(t,'f4-gate'),privateRoot=path.join(directory,'private'),lock=path.join(directory,'coordinator.lock'),bootToken=randomUUID();
 await fs.writeFile(lock,JSON.stringify({pid:process.pid,token:bootToken,startedAt:new Date().toISOString()}));
 const mcp=await createNativeMcpCoordinator({directory,runtime:{nativeMcpPrivateRoot:privateRoot,hookPort:1},url:'ws://127.0.0.1:1/ws',bootToken,connectionAlive:()=>true,ownerAlive:async()=>{const value=JSON.parse(await fs.readFile(lock,'utf8'));return value.pid===process.pid&&value.token===bootToken;}});
 t.after(async()=>{try{await mcp.close();}catch{}try{await fs.rm(privateRoot,{recursive:true,force:true});}catch{}});
 await mcp.connected(await mcp.connecting());
 const sid='terminal-f4gate';
 const intent=await recoveryLease(directory,sid,async lease=>{const issued=await issueMcpOpen(directory,sid,{agentId:'actor',lifecycleGeneration:randomUUID(),context:mcp.context.snapshot(),lease});return {agentId:'actor',acpSessionId:sid,nativeMcpOpen:{version:1,generation:issued.generation,ref:null}};});
 const binding=await recoveryLease(directory,sid,lease=>mcp.acceptOpen({agentId:'actor',acpSessionId:sid,state:'new',epoch:0},intent,{lease,file:path.join(directory,'managed',sid+'.json')}));
 await fs.writeFile(lock,JSON.stringify({pid:process.pid,token:randomUUID(),startedAt:new Date().toISOString()}));
 await assert.rejects(recoveryLease(directory,sid,lease=>mcp.prepareRun({...binding,runId:'run-f4',epoch:1,state:'starting'},{lease})),{code:'MCP_UPSTREAM_UNAVAILABLE'});
});

test('R2 listenerAlive gate rejects prepareRun, acceptOpen and verifiedOpen without invalidating the connection',async t=>{
 const directory=await makeCase(t,'r2-listener-gate',{cleanup:false}),privateRoot=path.join(directory,'private'),lock=path.join(directory,'coordinator.lock'),bootToken=randomUUID();
 await fs.writeFile(lock,JSON.stringify({pid:process.pid,token:bootToken,startedAt:new Date().toISOString()}));
 let alive=true;
 const mcp=await createNativeMcpCoordinator({directory,runtime:{nativeMcpPrivateRoot:privateRoot,hookPort:1},url:'ws://127.0.0.1:1/ws',bootToken,connectionAlive:()=>true,listenerAlive:()=>alive});
 t.after(async()=>{try{await mcp.close();}catch{}try{await fs.rm(privateRoot,{recursive:true,force:true});}catch{}await fs.rm(directory,{recursive:true,force:true});});
 await mcp.connected(await mcp.connecting());
 const sid='terminal-r2gate';
 const issue=async()=>recoveryLease(directory,sid,async lease=>{const issued=await issueMcpOpen(directory,sid,{agentId:'actor',lifecycleGeneration:randomUUID(),context:mcp.context.snapshot(),lease});return {agentId:'actor',acpSessionId:sid,nativeMcpOpen:{version:1,generation:issued.generation,ref:null}};});
 const accept=proposal=>recoveryLease(directory,sid,lease=>mcp.acceptOpen({agentId:'actor',acpSessionId:sid,state:'new',epoch:0},proposal,{lease,file:path.join(directory,'managed',sid+'.json')}));
 const binding=await accept(await issue());
 assert(mcp.verifiedOpen(sid),'verifiedOpen should be present while listenerAlive');
 await recoveryLease(directory,sid,lease=>mcp.prepareRun({...binding,runId:'run-r2',epoch:1,state:'starting'},{lease}));
 alive=false;
 await assert.rejects(recoveryLease(directory,sid,lease=>mcp.prepareRun({...binding,runId:'run-r2b',epoch:2,state:'starting'},{lease})),{code:'MCP_UPSTREAM_UNAVAILABLE'});
 assert.equal(mcp.verifiedOpen(sid),null);
 await assert.rejects(accept(await issue()),{code:'MCP_UPSTREAM_UNAVAILABLE'});
});

test('R2 status file missing, mismatch, corrupt, starting timeout, EISDIR and context failure all degrade',async t=>{
 const directory=await makeCase(t,'r2-status'),runtime={managedEnabled:true,url:'ws://127.0.0.1:1/ws',nativeMcpPrivateRoot:path.join(directory,'private'),nativeMcpHttpsPort:1,nativeMcpTlsRef:{version:1,kind:'registry-tls',id:randomUUID(),sha256:'a'.repeat(64)},nativeMcpTlsVerification:tlsVerification};
 const bridge=new ManagedBridge({directory,runtimeFile:path.join(directory,'runtime.json'),log(){},mcpStatusTimeoutMs:300,mcpContextTimeoutMs:300});
 await fs.writeFile(path.join(directory,'coordinator.lock'),JSON.stringify({pid:process.pid,token:'current',startedAt:new Date().toISOString()}));
 const file=statusPath(directory),write=row=>fs.writeFile(file,JSON.stringify({version:1,pid:process.pid,token:'current',state:'unavailable',code:'R2_TEST',at:new Date().toISOString(),...row}));
 const measure=async()=>{const started=Date.now();const value=await bridge.mcpBootContext(runtime);return {value,elapsed:Date.now()-started};};
 let result=await measure();assert.equal(result.value,null);assert(result.elapsed>=200&&result.elapsed<2000,'missing '+result.elapsed);
 await write({pid:process.pid+1});result=await measure();assert.equal(result.value,null);assert(result.elapsed>=200&&result.elapsed<2000,'pid mismatch '+result.elapsed);
 await write({token:'old-token'});result=await measure();assert.equal(result.value,null);assert(result.elapsed>=200&&result.elapsed<2000,'token mismatch '+result.elapsed);
 await fs.writeFile(file,'{bad');result=await measure();assert.equal(result.value,null);assert(result.elapsed<1000,'corrupt '+result.elapsed);
 await write({state:'starting',code:null});result=await measure();assert.equal(result.value,null);assert(result.elapsed>=200&&result.elapsed<2000,'starting '+result.elapsed);
 await write({state:'available',code:null});result=await measure();assert.equal(result.value,null);assert(result.elapsed>=200&&result.elapsed<2000,'context failure '+result.elapsed);
 await fs.rm(file);await fs.mkdir(file);result=await measure();assert.equal(result.value,null);assert(result.elapsed<1500,'eisdir '+result.elapsed);
 await fs.rm(file,{recursive:true,force:true});
 const context=createMcpContext({directory,url:runtime.url,bootToken:'current',processCreated:await processCreated(process.pid,()=>{})});await context.connected(await context.connecting());
 await write({state:'available',code:null});result=await measure();assert.equal(result.value?.ready,true);assert(result.elapsed<2000,'ready context '+result.elapsed);
});

test('F5 graceful close follows invalidate, stop accepting, mcp close, listener close',async t=>{
 const {f,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort();
 const h=await startCoordinator(t,{name:'f5-order',dir:f.registry,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort})});
 cleanupTls(t,f);
 await waitForEvent(h,'mcp-listening');
 assert.equal((await stopCoordinator(h)).code,0);
 assert.equal((await readStatusFile(h.dir)).state,'unavailable');
 const calls=await readCalls(h),at=event=>calls.findIndex(row=>row.event===event);
 for(const event of ['mcp-invalidate','listener-stop-accepting','mcp-close-start','mcp-close-end','listener-close-start','listener-close-end'])assert(at(event)>=0,event+' was not recorded');
 assert(at('mcp-invalidate')<at('listener-stop-accepting'));
 assert(at('listener-stop-accepting')<at('mcp-close-start'));
 assert(at('mcp-close-start')<at('mcp-close-end'));
 assert(at('mcp-close-end')<at('listener-close-start'));
 assert(at('listener-close-start')<at('listener-close-end'));
});

test('F5 an in-flight MCP flow settles before close resolves',async t=>{
 const directory=await makeCase(t,'f5-inflight',{cleanup:false}),privateRoot=path.join(directory,'private'),sid='terminal-f5flow';
 let reached;const received=new Promise(resolve=>{reached=resolve;});
 const upstream=http.createServer((req,res)=>{req.resume();reached();setTimeout(()=>{res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:1,result:{ok:true}}));},400);});
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 let mcp,server;
 t.after(async()=>{try{await mcp?.close();}catch{}server?.closeAllConnections?.();if(server)await new Promise(resolve=>server.close(resolve));await new Promise(resolve=>upstream.close(resolve));try{await fs.rm(privateRoot,{recursive:true,force:true});}catch{}await fs.rm(directory,{recursive:true,force:true});});
 const bootToken=randomUUID();await fs.writeFile(path.join(directory,'coordinator.lock'),JSON.stringify({pid:process.pid,token:bootToken,startedAt:new Date().toISOString()}));
 mcp=await createNativeMcpCoordinator({directory,runtime:{nativeMcpPrivateRoot:privateRoot,hookPort:1},url:'ws://127.0.0.1:1/ws',bootToken,connectionAlive:()=>true});
 await mcp.connected(await mcp.connecting());
 const intent=await recoveryLease(directory,sid,async lease=>{
  const issued=await issueMcpOpen(directory,sid,{agentId:'actor',lifecycleGeneration:randomUUID(),context:mcp.context.snapshot(),lease});
  const ref=await mcp.store.locked.createUpstreamSnapshot({owner:{agentId:'actor',sessionId:sid,generation:issued.generation},upstream:{url:'http://127.0.0.1:'+upstream.address().port+'/mcp/agents?callerAgentId=actor',headers:{}},lease});
  return {agentId:'actor',acpSessionId:sid,nativeMcpOpen:{version:1,generation:issued.generation,ref}};
 });
 const binding=await recoveryLease(directory,sid,lease=>mcp.acceptOpen({agentId:'actor',acpSessionId:sid,state:'new',epoch:0},intent,{lease,file:path.join(directory,'managed',sid+'.json')}));
 const runBinding={...binding,runId:'run-f5flow',epoch:1,state:'starting'};
 const launch=await recoveryLease(directory,sid,lease=>mcp.prepareRun(runBinding,{lease}));
 runBinding.nativeMcpLaunchContext=launch;await atomicJson(path.join(directory,'managed',sid+'.json'),runBinding);mcp.observeBinding(runBinding);
 const ref=launch.runConfig,owner={agentId:'actor',sessionId:sid,runId:runBinding.runId,epoch:runBinding.epoch,generation:ref.generation};
 const auth=await mcp.store.readRunAuth(ref,{expectedOwner:owner});
 server=http.createServer((req,res)=>mcp.handle(req,res));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const request=http.request({host:'127.0.0.1',port:server.address().port,path:auth.routePath,method:'POST',agent:false,headers:{authorization:'Bearer '+auth.secret,'content-type':'application/json'}},response=>{response.resume();});
 request.on('error',()=>{});request.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'}));
 await received;
 await mcp.close();
 const rows=nativeRunStatus({directory,sessionId:sid});
 assert.equal(rows.length>=1,true);
 assert(rows.some(row=>row.phase==='complete'||row.phase==='unknown'),JSON.stringify(rows));
});

test('F5 a settlement failure is aggregated and the listener still closes',async t=>{
 const {f,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort();
 const h=await startCoordinator(t,{name:'f5-error',dir:f.registry,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort}),inject:{injectCloseFailure:true}});
 cleanupTls(t,f);
 await waitForEvent(h,'mcp-listening');
 const result=await stopCoordinator(h);
 assert.equal(result.code,1);assert(h.stderr().includes('MCP_SETTLEMENT_FAILED'),h.stderr());
 const calls=await readCalls(h),at=event=>calls.findIndex(row=>row.event===event);
 assert(at('mcp-close-error')>=0);assert(at('listener-close-start')>=0);assert(at('listener-close-end')>=0);
 assert(!(await readCoordinatorLog(h)).some(row=>row.code==='MCP_TLS_LISTENER_UNAVAILABLE_CYCLE'));
});

test('F6 a running listener server error turns MCP unavailable while hooks continue',async t=>{
 const {f,ca,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort();
 const h=await startCoordinator(t,{name:'f6',dir:f.registry,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort}),inject:{injectServerErrorMs:1200}});
 cleanupTls(t,f);
 await waitForEvent(h,'mcp-listening');
 const unavailable=await waitForEvent(h,'mcp-unavailable',{predicate:row=>row.code==='MCP_TLS_LISTENER_SERVER_ERROR'});
 assert.equal(unavailable.reason,'server-error');
 const status=await readStatusFile(h.dir);assert.equal(status.state,'unavailable');assert.equal(status.code,'MCP_TLS_LISTENER_SERVER_ERROR');
 await waitForCall(h,'mcp-close-end',{timeout:10000});
 await writeHookRegistration(h.dir);
 assert.equal((await httpRequest({port:hookPort,path:'/terminal-chat/Stop',method:'POST',headers:{'x-paseo-terminal-id':'terminal-hook'},body:JSON.stringify({hook_event_name:'Stop',session_id:'session-hook'})})).status,200);
 const request=await httpsRequest({port:httpsPort,path:'/',ca:ca.certPem}).then(value=>({status:value.status}),error=>({error}));
 assert(request.error||request.status===503);
 const result=await stopCoordinator(h);
 assert.equal(result.code,1);assert(h.stderr().includes('injected server error'),h.stderr());
});

function formalEnv(t,agentId){const keys=['PASEO_AGENT_ID','TERMINAL_CHAT_FORMAL_PROVIDER','TERMINAL_CHAT_LIFECYCLE_GENERATION'],before=Object.fromEntries(keys.map(key=>[key,process.env[key]]));Object.assign(process.env,{PASEO_AGENT_ID:agentId,TERMINAL_CHAT_FORMAL_PROVIDER:'1',TERMINAL_CHAT_LIFECYCLE_GENERATION:randomUUID()});t.after(()=>{for(const key of keys)if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];});}

test('R1 a full-runtime bootstrap failure lets the real bridge open continue with an unavailable notice',async t=>{
 const hookPort=await freePort(),httpsPort=await freePort(),sid='terminal-r1f3',agentId='actor',terminalId='term-r1f3',workspaceId='ws',runId='run-r1f3',sessionId=randomUUID();
 const h=await startCoordinator(t,{name:'r1-f3-open',runtime:dir=>({managedEnabled:true,hookPort,nativeMcpPrivateRoot:path.join(dir,'private'),nativeMcpHttpsPort:httpsPort,nativeMcpTlsRef:{version:1,kind:'registry-tls',id:randomUUID(),sha256:'a'.repeat(64)},nativeMcpTlsVerification:{...tlsVerification,maxValidityMs:-1}}),inject:{terminals:[{id:terminalId,workspaceId,name:'owned'}],agents:{[agentId]:{id:agentId,provider:'terminal-claude',persistence:{sessionId:sid},cwd:process.cwd(),workspaceId,title:'owned'}}}});
 await prepareManagedSession(h.dir,sid,agentId,terminalId,workspaceId,runId,sessionId);
 await waitForEvent(h,'mcp-unavailable');
 formalEnv(t,agentId);
 const bridge=new ManagedBridge({directory:h.dir,runtimeFile:path.join(h.dir,'terminal-chat-runtime.json'),log(){},mcpStatusTimeoutMs:2000,mcpContextTimeoutMs:500});bridge.bootCoordinator=async()=>{};
 const started=Date.now();await bridge.open(sid,h.dir,true,{mcpServers:[]});const elapsed=Date.now()-started;
 assert.equal(bridge.openFailed,false);assert(elapsed<5000,'open waited '+elapsed+'ms');assert.equal(bridge.intent.nativeMcpOpen,undefined);
 const binding=await waitBinding(h.dir,sid,row=>row.mcpAvailability?.code);assert.equal(binding.state,'running');assert.equal(binding.archived,undefined);assert.equal(binding.notice?.kind,'mcp-control-unavailable');assert.equal(binding.mcpAvailability.code,'MCP_TLS_POLICY_INVALID');
 assert.equal((await stopCoordinator(h)).code,0);
});

test('R1 a running server error lets the real bridge open continue with an unavailable notice',async t=>{
 const {f,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort(),directory=f.registry,sid='terminal-r1f6',agentId='actor',terminalId='term-r1f6',workspaceId='ws',runId='run-r1f6',sessionId=randomUUID();
 const h=await startCoordinator(t,{name:'r1-f6-open',dir:directory,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort,managedEnabled:true}),inject:{terminals:[{id:terminalId,workspaceId,name:'owned'}],agents:{[agentId]:{id:agentId,provider:'terminal-claude',persistence:{sessionId:sid},cwd:directory,workspaceId,title:'owned'}},injectServerErrorMs:1200}});
 cleanupTls(t,f);
 await prepareManagedSession(directory,sid,agentId,terminalId,workspaceId,runId,sessionId);
 await waitForEvent(h,'mcp-listening');await waitForEvent(h,'mcp-unavailable',{predicate:row=>row.code==='MCP_TLS_LISTENER_SERVER_ERROR'});await waitForCall(h,'mcp-close-end',{timeout:10000});
 formalEnv(t,agentId);
 const bridge=new ManagedBridge({directory,runtimeFile:path.join(directory,'terminal-chat-runtime.json'),log(){},mcpStatusTimeoutMs:2000,mcpContextTimeoutMs:500});bridge.bootCoordinator=async()=>{};
 const started=Date.now();await bridge.open(sid,directory,true,{mcpServers:[]});const elapsed=Date.now()-started;
 assert.equal(bridge.openFailed,false);assert(elapsed<5000,'open waited '+elapsed+'ms');assert.equal(bridge.intent.nativeMcpOpen,undefined);
 const binding=await waitBinding(directory,sid,row=>row.mcpAvailability?.code);assert.equal(binding.state,'running');assert.equal(binding.archived,undefined);assert.equal(binding.notice?.kind,'mcp-control-unavailable');
 const result=await stopCoordinator(h);assert.equal(result.code,1);
});

test('R4 a delayed available publication cannot overwrite server-error unavailable or revive context and issue an open',async t=>{
 const {f,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort(),directory=f.registry,sid='terminal-r4race';
 const h=await startCoordinator(t,{name:'r4-race',dir:directory,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort}),inject:{injectServerErrorMs:100},extraPreloads:[slowStatus]});
 cleanupTls(t,f);
 await waitForEvent(h,'mcp-unavailable',{predicate:row=>row.code==='MCP_TLS_LISTENER_SERVER_ERROR'});
 await waitForEvent(h,'mcp-listening');
 await waitForCall(h,'mcp-close-end',{timeout:10000});
 const status=await waitStatusFile(directory,row=>row.state==='unavailable',{timeout:8000});assert.equal(status.state,'unavailable');
 await delay(300);let context={ready:false};try{context=JSON.parse(await fs.readFile(path.join(directory,'native-mcp-context.json'),'utf8'));}catch{}
 assert.equal(context.ready,false);
 const runtime={...JSON.parse(await fs.readFile(path.join(directory,'terminal-chat-runtime.json'),'utf8')),managedEnabled:true,url:'ws://127.0.0.1:1/ws'};
 const runtimeFile=path.join(directory,'bridge-runtime.json');await fs.writeFile(runtimeFile,JSON.stringify(runtime));await fs.mkdir(path.join(directory,'intents'),{recursive:true});
 formalEnv(t,'actor');const bridge=new ManagedBridge({directory,runtimeFile,log(){},mcpStatusTimeoutMs:500,mcpContextTimeoutMs:500});bridge.bootCoordinator=async()=>{};
 const started=Date.now();await bridge.open(sid,directory,true,{mcpServers:[]});const elapsed=Date.now()-started;
 assert.equal(bridge.openFailed,false);assert(elapsed<5000,'open waited '+elapsed+'ms');assert.equal(bridge.intent.nativeMcpOpen,undefined);
 assert.equal((await stopCoordinator(h)).code,1);
});

test('R5 a listener server error before the listener returns locks MCP unavailable and prevents open issuance',async t=>{
 const {f,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort(),directory=f.registry,sid='terminal-r5early';
 const h=await startCoordinator(t,{name:'r5-early',dir:directory,runtime:fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort}),extraPreloads:[earlyListener]});
 cleanupTls(t,f);
 await waitForEvent(h,'mcp-unavailable',{predicate:row=>row.code==='MCP_TLS_LISTENER_SERVER_ERROR'});
 await waitForCall(h,'mcp-close-end',{timeout:10000});
 const status=await waitStatusFile(directory,row=>row.state==='unavailable',{timeout:8000});assert.equal(status.state,'unavailable');
 await delay(300);let context={ready:false};try{context=JSON.parse(await fs.readFile(path.join(directory,'native-mcp-context.json'),'utf8'));}catch{}
 assert.equal(context.ready,false);
 const runtime={...JSON.parse(await fs.readFile(path.join(directory,'terminal-chat-runtime.json'),'utf8')),managedEnabled:true,url:'ws://127.0.0.1:1/ws'};
 const runtimeFile=path.join(directory,'bridge-runtime.json');await fs.writeFile(runtimeFile,JSON.stringify(runtime));await fs.mkdir(path.join(directory,'intents'),{recursive:true});
 formalEnv(t,'actor');const bridge=new ManagedBridge({directory,runtimeFile,log(){},mcpStatusTimeoutMs:500,mcpContextTimeoutMs:500});bridge.bootCoordinator=async()=>{};
 const started=Date.now();await bridge.open(sid,directory,true,{mcpServers:[]});const elapsed=Date.now()-started;
 assert.equal(bridge.openFailed,false);assert(elapsed<5000,'open waited '+elapsed+'ms');assert.equal(bridge.intent.nativeMcpOpen,undefined);
 assert.equal((await stopCoordinator(h)).code,1);
});

async function waitReadyContext(directory,{timeout=10000}={}){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){try{const context=JSON.parse(await fs.readFile(path.join(directory,'native-mcp-context.json'),'utf8'));if(context.ready===true)return context;}catch{}await delay(100);}
 throw Error('MCP context did not become ready');
}
test('F7 the same TLS ref and port rebind after a clean restart and old authority is not reused',async t=>{
 const {f,ca,tlsRef}=await tlsFixture(),httpsPort=await freePort(),hookPort=await freePort(),directory=f.registry;
 const runtime=fullRuntime({privateRoot:f.privateRoot,port:httpsPort,tlsRef,hookPort});
 const first=await startCoordinator(t,{name:'f7-first',dir:directory,runtime});
 cleanupTls(t,f);
 const firstListening=await waitForEvent(first,'mcp-listening');
 const lock1=JSON.parse(await fs.readFile(path.join(directory,'coordinator.lock'),'utf8'));
 const context1=await waitReadyContext(directory);
 assert.equal((await stopCoordinator(first)).code,0);
 const second=await startCoordinator(t,{name:'f7-second',dir:directory,runtime});
 const listening=await waitForEvent(second,'mcp-listening');
 const lock2=JSON.parse(await fs.readFile(path.join(directory,'coordinator.lock'),'utf8'));
 const context2=await waitReadyContext(directory);
 assert.equal(firstListening.origin,listening.origin);
 assert.equal(listening.origin,'https://127.0.0.1:'+httpsPort);
 assert.notEqual(lock2.token,lock1.token);
 assert.equal(context2.bootToken,lock2.token);
 assert.notEqual(context2.bootToken,context1.bootToken);
 assert.notEqual(context2.connectionNonce,context1.connectionNonce);
 assert.equal((await httpsRequest({port:httpsPort,path:'/',ca:ca.certPem})).status,404);
 assert.equal((await stopCoordinator(second)).code,0);
});
