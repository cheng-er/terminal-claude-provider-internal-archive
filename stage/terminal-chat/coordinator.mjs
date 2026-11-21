// Owns native chat lifecycles; never sends terminal input.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DaemonClient} from './sdk.mjs';
import {compareVersions} from './vendor-version.mjs';
import {createLogger,processLogFile} from './logging.mjs';
import {atomicJson,validRegistrationId,isRegistryDirectory,bindingsEvidence,captureRebuildFiles} from './registration.mjs';
import {startHookServer} from './hook-server.mjs';
import {cleanupDeliveryFiles} from './delivery.mjs';
import {ManagedOwner,ManagedSessionErrors} from './managed-owner.mjs';
import {recoverInteractions} from './interactions.mjs';
import {createNativeMcpCoordinator} from './native-mcp-coordinator.mjs';
import {startNativeMcpTlsListener} from './native-mcp-tls-listener.mjs';import {directFlag,directProcessIdentity,sweepDirectKeysOnStartup} from './direct-mcp.mjs';
export function resolveCoordinatorRuntimeFile(explicit,directory){
 return explicit??path.join(directory,'terminal-chat-runtime.json');
}

if(import.meta.main??(process.argv[1]!==undefined&&path.resolve(process.argv[1])===import.meta.filename)){
const arg=name=>{const index=process.argv.indexOf('--'+name);return index<0?undefined:process.argv[index+1];};
const rawDirectory=arg('registry');
if(!isRegistryDirectory(rawDirectory))throw Error('registry must be a non-empty absolute path');
const directory=path.resolve(rawDirectory),url=arg('url'),endpoint=new URL(url);
if(endpoint.protocol!=='ws:'||!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname))throw Error('Only local websocket endpoints are supported');
await fs.mkdir(directory,{recursive:true});
const lock=path.join(directory,'coordinator.lock'),token=randomUUID(),log=createLogger(processLogFile(directory,'coordinator'));
const mcpStatusFile=path.join(directory,'native-mcp-status.json');
let lease,client,clientVerified=false,hookServer,mcp,unsubscribeConnection,stopped=false,heartbeat,state,offlineSince=null,retryMs=500,idleSince=null,managed,mcpListener,mcpListenerReady=false,tlsState=null,mcpUnavailable=null,mcpStatusEnabled=false;
for(let attempt=0;!lease;attempt++)try{lease=await fs.open(lock,'wx');}catch(e){
 if(e.code!=='EEXIST')throw e;
 let stat;try{stat=await fs.stat(lock);}catch(err){if(err.code==='ENOENT')continue;throw err;}
 if(Date.now()-stat.mtimeMs<15000){
  if(attempt>=20)process.exit(0);
  await new Promise(r=>setTimeout(r,100));continue;
 }
 try{await fs.rename(lock,lock+'.stale-'+token);}catch(err){if(err.code!=='ENOENT')throw err;}
}
await lease.writeFile(JSON.stringify({pid:process.pid,token,startedAt:new Date().toISOString()}));await lease.close();
const assertRegistryOwner=async()=>{try{const value=JSON.parse(await fs.readFile(lock,'utf8'));return value?.pid===process.pid&&value?.token===token;}catch{return false;}};
let mcpStatusDesired=null,mcpStatusPublishing=null,mcpStatusTerminal=null;
async function publishMcpStatus(){
 try{
  while(mcpStatusDesired){
   const current=mcpStatusDesired;
   try{await atomicJson(mcpStatusFile,{version:1,pid:process.pid,token,state:current.state,code:current.code,at:new Date().toISOString()});}
   catch(error){log('mcp-status-write-error',{code:error.code??'MCP_STATUS_WRITE_FAILED'});}
   if(mcpStatusDesired===current)mcpStatusDesired=null;
  }
 }finally{
  mcpStatusPublishing=null;
  if(mcpStatusDesired)mcpStatusPublishing=publishMcpStatus();
 }
}
const queueMcpStatus=(state,code=null)=>{
 if(mcpStatusTerminal&&(state==='available'||state==='starting'))return mcpStatusPublishing??Promise.resolve();
 if(state==='unavailable'||state==='disabled')mcpStatusTerminal={state,code};
 mcpStatusDesired={state,code};
 if(!mcpStatusPublishing)mcpStatusPublishing=publishMcpStatus();
 return mcpStatusPublishing;
};
const mcpCurrent=()=>!!mcp&&!mcpStatusTerminal&&mcpListenerReady&&!stopped;
const stateFile=path.join(directory,'bindings.json'),save=()=>atomicJson(stateFile,state);
process.on('SIGTERM',()=>stopped=true);process.on('SIGINT',()=>stopped=true);
const pause=async ms=>{const until=Date.now()+ms;while(!stopped&&Date.now()<until)await new Promise(r=>setTimeout(r,Math.min(250,until-Date.now())));};
async function hasLiveRegistration(){
 const dir=path.join(directory,'managed');
 let names;
 try{names=await fs.readdir(dir);}catch(e){if(e.code==='ENOENT')return false;throw e;}
 for(const name of names){
  if(!/^terminal-[a-zA-Z0-9-]+\.json$/.test(name))continue;
  try{
   const b=JSON.parse(await fs.readFile(path.join(dir,name),'utf8'));
   if(name!==b.acpSessionId+'.json'||!['starting','running'].includes(b.state)||!validRegistrationId(b.agentId)||!validRegistrationId(b.runId)||!validRegistrationId(b.terminalId))continue;
   const projection=state.bindings[b.terminalId];
   if(projection&&(projection.managed!==true||projection.archived))continue;
   const r=JSON.parse(await fs.readFile(path.join(directory,b.terminalId+'.json'),'utf8'));
   if(r.v===1&&r.ended===false&&r.terminalId===b.terminalId&&r.runId===b.runId&&r.managedAgentId===b.agentId&&r.managedSessionId===b.acpSessionId&&r.workspaceId===(b.terminalWorkspaceId??b.workspaceId))return true;
  }catch(e){if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e;}
 }
 return false;
}
const idleExitMs=Math.max(1000,Number(process.env.TERMINAL_CHAT_IDLE_EXIT_MS??1800000));
try{
 heartbeat=setInterval(async()=>{try{if(JSON.parse(await fs.readFile(lock,'utf8')).token!==token)throw Error('Coordinator lease replaced');const at=new Date();await fs.utimes(lock,at,at);}catch{stopped=true;mcpListenerReady=false;if(mcpStatusEnabled)void queueMcpStatus('unavailable','MCP_COORDINATOR_LEASE_LOST');try{mcpListener?.stopAccepting();}catch{}if(mcp)void mcp.invalidate().catch(error=>log('managed-mcp-invalidate-error',{code:error.code??'MCP_CONTEXT_WRITE_FAILED'}));}},2000);
 let quarantined;
 let scanError;
 let publishRebuild=false;
 try{
  state=JSON.parse(await fs.readFile(stateFile,'utf8'));
  if(state?.v!==1||!state.bindings||typeof state.bindings!=='object'||Array.isArray(state.bindings))throw new SyntaxError('Invalid bindings shape');
 }catch(error){
  state={v:1,bindings:{}};
  if(error instanceof SyntaxError){
   quarantined=stateFile+'.corrupt-'+randomUUID();
   await fs.rename(stateFile,quarantined);
   log('bindings-corrupt',{evidence:quarantined});
   state.unprovenBindings=true;
  }else if(error.code==='ENOENT'){
   try{if((await bindingsEvidence(directory)).length)state.unprovenBindings=true;}
   catch(error){state.unprovenBindings=true;scanError=error;}
  }else throw error;
  publishRebuild=state.unprovenBindings===true;
 }
 if(state.unprovenBindings){
  if(!scanError&&!Object.hasOwn(state,'preRebuildFiles')){
   try{
    state.preRebuildFiles=await captureRebuildFiles(directory);
    publishRebuild=true;
   }catch(error){scanError=error;}
  }
  if(publishRebuild){
   if(stopped||!await assertRegistryOwner())throw Error('Coordinator lease lost during bindings reconstruction');
   await save();
  }
  let evidence=quarantined?[quarantined]:[];
  try{evidence=(await bindingsEvidence(directory)).map(name=>path.join(directory,name));}catch(error){scanError??=error;}
  log('bindings-rebuilt',{evidence});
  if(scanError)log('bindings-rebuild-scan-error',{code:scanError.code??'INVALID_EVIDENCE'});
 }
 const runtimeFile=resolveCoordinatorRuntimeFile(process.env.TERMINAL_CHAT_RUNTIME,directory);
 let runtime={};try{runtime=JSON.parse(await fs.readFile(runtimeFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 const direct=process.argv.includes(directFlag);
 const hasNativeMcp=!direct&&!!runtime.nativeMcpPrivateRoot,completeNativeMcp=hasNativeMcp&&runtime.nativeMcpHttpsPort!==undefined&&runtime.nativeMcpTlsRef!==undefined&&runtime.nativeMcpTlsVerification!==undefined;
 if(hasNativeMcp&&!completeNativeMcp){
  mcpStatusEnabled=true;mcpUnavailable={code:'MCP_DISABLED'};await queueMcpStatus('disabled','MCP_DISABLED');
  log('mcp-disabled',{reason:runtime.nativeMcpHttpsPort===undefined&&runtime.nativeMcpTlsRef===undefined&&runtime.nativeMcpTlsVerification===undefined?'legacy-runtime':'incomplete-runtime'});
 }
 if(completeNativeMcp){
  mcpStatusEnabled=true;
  const onMcpUnavailable=async reason=>{
   mcpListenerReady=false;
   if(reason==='close')return;
   const code='MCP_TLS_LISTENER_SERVER_ERROR';mcpUnavailable={code};await queueMcpStatus('unavailable',code);log('mcp-unavailable',{code,reason});
   if(mcp)void mcp.invalidate().catch(error=>log('managed-mcp-invalidate-error',{code:error.code??'MCP_CONTEXT_WRITE_FAILED'}));
   return mcp?.close().catch(error=>{log('mcp-close-error',{code:error.code??'MCP_SETTLEMENT_FAILED'});throw error;});
  };
  try{
   await queueMcpStatus('starting',null);
   mcp=await createNativeMcpCoordinator({directory,runtime,url,bootToken:token,log,connectionAlive:()=>!stopped&&client?.isConnected===true,tlsVerification:runtime.nativeMcpTlsVerification,https:()=>tlsState,listenerAlive:()=>mcpListenerReady,ownerAlive:assertRegistryOwner});
   const material=await mcp.store.registryTls.readServer(runtime.nativeMcpTlsRef,{assertRegistryOwner});
   mcpListener=await startNativeMcpTlsListener({port:runtime.nativeMcpHttpsPort,tls:{keyPem:material.keyPem,certPem:material.certPem},handleRequest:(req,res)=>mcp.handle(req,res),onUnavailable:onMcpUnavailable});
   tlsState=Object.freeze({origin:mcpListener.origin,tlsRef:Object.freeze({...runtime.nativeMcpTlsRef}),assertRegistryOwner});if(!mcpStatusTerminal){mcpListenerReady=true;await queueMcpStatus('available',null);}
   log('mcp-listening',{origin:mcpListener.origin,tlsRef:tlsState.tlsRef.id});
  }catch(error){
   const code=error?.code??'MCP_BOOTSTRAP_FAILED';mcpListenerReady=false;mcpUnavailable={code};await queueMcpStatus('unavailable',code);log('mcp-unavailable',{code});
   try{mcpListener?.stopAccepting();}catch{}
   try{await mcpListener?.close();}catch(closeError){log('mcp-listener-close-error',{code:closeError?.code??'MCP_TLS_LISTENER_CLOSE_FAILED'});}
   mcpListener=null;tlsState=null;
   try{await mcp?.close();}catch(closeError){log('mcp-close-error',{code:closeError?.code??'MCP_SETTLEMENT_FAILED'});}
   mcp=null;
  }
 }
 async function startSessionServices(){
  if(direct){
   if(stopped||!await assertRegistryOwner())throw Error('Coordinator lease lost before MCP startup');
   await sweepDirectKeysOnStartup(runtime.nativeMcpPrivateRoot,directory,code=>log('direct-mcp-sweep',{code}));
   if(!await assertRegistryOwner())throw Error('Coordinator lease lost during MCP startup');
   const identity=directProcessIdentity(process.pid);
   if(!identity)throw Error('DIRECT_MCP_PROCESS_IDENTITY_INVALID');
   await atomicJson(lock,{...identity,token,startedAt:new Date().toISOString(),directMcpReady:true});
  }
  managed=runtime.managedEnabled?new ManagedOwner({directory,runtime:{...runtime,url},log,mcp,mcpStatus:()=>mcpUnavailable}):null;
  if(runtime.hookPort)hookServer=await startHookServer({directory,port:runtime.hookPort,log});
  recoverInteractions(directory);
 }
 let directStartupPending=direct;
 if(!direct)await startSessionServices();
 for(const [key,row] of Object.entries(state.bindings)){
  if(row?.managed!==true)Object.defineProperty(state.bindings,key,{value:Object.freeze(row),enumerable:true,writable:false,configurable:false});
 }
 const retentionIntervalMs=Math.max(100,Number(process.env.TERMINAL_CHAT_RETENTION_INTERVAL_MS??6*3600*1000));let nextRetentionAt=0;
 async function runRetention(){
  if(Date.now()<nextRetentionAt)return;
  try{cleanupDeliveryFiles(directory,{olderThanMs:7*24*3600*1000});}catch(e){log.count('delivery-retention-error',String(e.code??e.message));}
  nextRetentionAt=Date.now()+retentionIntervalMs;
 }
 log('start',{url,directory});
 while(!stopped){
  if(!direct)await runRetention();
  // The coordinator and receiver outlive daemon outages. They exit only on an
  // explicit stop, a replaced lease, or 30 minutes with no valid registration
  // and no unarchived binding.
  if(JSON.parse(await fs.readFile(lock,'utf8')).token!==token)break;
  try{if(JSON.parse(await fs.readFile(path.join(directory,'stop-request.json'),'utf8')).token===token)break;}catch(e){if(e.code!=='ENOENT')throw e;}
  const activeBindings=Object.values(state.bindings??{}).filter(b=>b?.managed===true&&!b.archived).length;
  if(!activeBindings&&!managed?.stops.size&&!await hasLiveRegistration()){idleSince??=Date.now();if(Date.now()-idleSince>=idleExitMs){log('idle-exit',{idleMs:Date.now()-idleSince});break;}}else idleSince=null;
  let delay=500;
  try{
   if(!client){
    clientVerified=false;client=new DaemonClient({url,clientId:'terminal-chat-coordinator',clientType:'cli',reconnect:{enabled:false}});const candidate=client;let wasConnected=false;
    unsubscribeConnection=client.subscribeConnectionStatus(status=>{if(client!==candidate)return;if(status.status==='connected')wasConnected=true;else if(wasConnected){wasConnected=false;if(mcp)void mcp.invalidate().catch(error=>log('managed-mcp-invalidate-error',{code:error.code??'MCP_CONTEXT_WRITE_FAILED'}));}});
    const nonce=mcpCurrent()?await mcp.connecting():undefined;await client.connect();clientVerified=await compareVersions(client,log);if(!clientVerified)throw Object.assign(Error('Daemon version unavailable or mismatched'),{code:'DAEMON_VERSION_UNVERIFIED'});if(nonce!==undefined&&mcpCurrent()){await mcp.connected(nonce);if(!mcpCurrent())await mcp.invalidate().catch(error=>log('managed-mcp-invalidate-error',{code:error.code??'MCP_CONTEXT_WRITE_FAILED'}));}
   }
   if(directStartupPending){
    await startSessionServices();
    directStartupPending=false;
   }
   const {terminals}=await client.listTerminals();
   if(direct)await runRetention();
   if(offlineSince!==null){log('daemon-recovered',{offlineMs:Date.now()-offlineSince});log.flushCounts();offlineSince=null;retryMs=500;}
   if(managed)try{await managed.tick(client,terminals,state,save);}catch(error){
    if(!(error instanceof ManagedSessionErrors)||!clientVerified||client.isConnected!==true)throw error;
    // Keep original errors in the typed aggregate; log only safe attribution.
    log('coordinator-managed-session-errors',{failures:error.failures.map(({sessionId,file,error:cause})=>({sessionId,file,name:cause.name,code:cause.code??'MANAGED_SESSION_ERROR'}))});
   }
   if(client.isConnected!==true)throw Object.assign(Error('Daemon connection unavailable'),{code:'DAEMON_CONNECTION_UNAVAILABLE'});

  }catch(e){
   if(directStartupPending&&clientVerified)throw e;
   if(clientVerified&&client?.isConnected===true){
    // A local session/storage failure is observable and retried next tick; it
    // does not prove daemon connection loss or revoke healthy session maps.
    log.count('coordinator-tick-error',e.code??e.message,{error:String(e)});delay=500;
   }else{
   offlineSince??=Date.now();log.count('error',e.code??e.message,{error:String(e)});
  if(mcp)try{await mcp.invalidate();}catch(error){log('managed-mcp-invalidate-error',{code:error.code??'MCP_CONTEXT_WRITE_FAILED'});}unsubscribeConnection?.();unsubscribeConnection=undefined;
  try{await client?.close();}catch{}client=null;
  delay=retryMs;retryMs=Math.min(30000,retryMs*2);
   }
  }
  if(process.argv.includes('--once'))break;
  await pause(delay);
 }
}finally{
 const failures=[];
 if(mcpStatusEnabled)await queueMcpStatus('unavailable','MCP_COORDINATOR_STOPPED');
 if(mcp)try{await mcp.invalidate();}catch(error){failures.push(error);}
 try{mcpListener?.stopAccepting();}catch(error){failures.push(error);}
 mcpListenerReady=false;
 try{await mcp?.close();}catch(error){failures.push(error);}
 try{await mcpListener?.close();}catch(error){failures.push(error);}
 try{await managed?.drain();}catch(error){failures.push(error);}
 try{await hookServer?.close();}catch(error){failures.push(error);}
 unsubscribeConnection?.();
 clearInterval(heartbeat);try{await client?.close();}catch{}
 try{if(JSON.parse(await fs.readFile(lock,'utf8')).token===token)await fs.unlink(lock);}catch{}
 log('stop',{offlineMs:offlineSince===null?0:Date.now()-offlineSince});await log.flushCounts();
 if(failures.length)throw new AggregateError(failures,'Coordinator shutdown has unresolved resources');
}
}
