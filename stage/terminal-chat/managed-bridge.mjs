import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {randomUUID} from 'node:crypto';
import {atomicJson} from './registration.mjs';import {managedPath,readJson,readStopHandoff} from './managed-owner.mjs';import {defaults,select,configOptions,sessionModes,notice} from './managed-contract.mjs';
import {DaemonClient} from './sdk.mjs';
import {recoveryLease,bookkeepingLease,nativeRunChangeBlocked,touchRecovery,assertIssuedOpen,issueMcpOpen,readIssuedOpen} from './recovery-access.mjs';
import {setThinkingOption} from './vendor/claude-thinking-rules.mjs';
import {archived} from './terminal-lease.mjs';
import {readCoordinatorLease} from './coordinator-lease.mjs';
import {terminalSessionId} from './provider-persistence.mjs';
import {sessionIdentityEnvironment} from './agent-launch-runtime.mjs';
import {mcpOpenSnapshot} from './native-mcp-open.mjs';
import {readReadyMcpContext} from './native-mcp-context.mjs';
import {createNativeMcpPrivateStore} from './native-mcp-private-config.mjs';
import {MCP_STOP_WAIT_LIMIT_MS} from './native-mcp-observation.mjs';
import {nativeRunStatus} from './native-run-guard.mjs';
import {directFlag,directProcessAlive,prepareDirectOpen,removeDirectKey,requestDirectExit,sweepDirectKeys} from './direct-mcp.mjs';
function modeBlocked(effective,options){
 const {availableModes}=sessionModes(effective),name=availableModes.find(mode=>mode.id===effective.mode)?.name??effective.mode;
 return Object.assign(Error(`有一个工具调用结果未确认，暂时不能切换模式，当前仍是「${name}」模式。`),{code:'NATIVE_RUN_SEND_UNRESOLVED',modeConfig:{mode:effective.mode,configOptions:configOptions({...options,mode:effective.mode})}});
}
export class ManagedBridge{
 constructor({directory,runtimeFile,log,mcpStatusTimeoutMs=10000,mcpContextTimeoutMs=20000,directMcp=false}){Object.assign(this,{directory,runtimeFile,log,mcpStatusTimeoutMs,mcpContextTimeoutMs,directMcp});this.options=defaults();this.intent=null;}
 async open(sid,cwd,load,{mcpServers}={}){
  this.openFailed=true;this.historyBinding=null;this.historyGuard=null;
  try{return await recoveryLease(this.directory,sid,async lease=>{
  this.sid=sid;const old=await readJson(path.join(this.directory,'intents',sid+'.json'))??await readJson(path.join(this.directory,'intents-done',sid+'.json'));const b=await readJson(managedPath(this.directory,sid));
  if(old&&old.agentId!==process.env.PASEO_AGENT_ID)throw Object.assign(Error('MANAGED_IDENTITY_CONFLICT'),{code:'MANAGED_IDENTITY_CONFLICT'});
  if(b&&b.agentId!==process.env.PASEO_AGENT_ID)throw Error('此终端会话已属于另一个 agent；请恢复原对话，不要重复导入');
  this.options=old?.pendingOptions??b?.pendingOptions??old?.options??b?.options??defaults();
  const pendingRestart=old?.restartRequest&&(old.restartRequest!==b?.lastRestartRequest||b?.recoveryRestart?.status==='pending');
  this.intent={...old,acpSessionId:sid,agentId:process.env.PASEO_AGENT_ID,cwd,pendingOptions:this.options,activateRequest:randomUUID(),recoveryRequired:!!load||!!old?.recoveryRequired,restartRequest:pendingRestart?old.restartRequest:undefined,restartTarget:pendingRestart?old.restartTarget:undefined};
  if(process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1')this.intent.daemonEnv=sessionIdentityEnvironment(process.env);
  for(const k of ['recoveryPromptRunId','restartFromRunId','restartPromptId','awaitingPrompt'])delete this.intent[k];this.promptRestartRequest=undefined;
  this.unbound=!!load&&!old&&!b;this.committed=!!old||!!b;
  const runtime=JSON.parse(fs.readFileSync(this.runtimeFile,'utf8'));
  if(!runtime.managedEnabled)throw Error('对话优先未在 runtime 启用');
  this.runtime=runtime;
  if(this.directMcp){
   const snapshot=mcpOpenSnapshot({servers:mcpServers,agentId:this.intent.agentId,sessionId:sid,generation:this.intent.activateRequest,daemonUrl:runtime.url});
   if(!snapshot)throw Object.assign(Error('DIRECT_MCP_OPEN_REQUIRED'),{code:'DIRECT_MCP_OPEN_REQUIRED'});
   await this.prepareDirectOpen(snapshot,b,old);
   this.openFailed=false;
   return {modes:sessionModes(b?.effectiveOptions??this.options),configOptions:configOptions(this.options)};
  }
  this.mcpSnapshot=process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1'?mcpOpenSnapshot({servers:mcpServers,agentId:process.env.PASEO_AGENT_ID,sessionId:sid,generation:process.env.TERMINAL_CHAT_LIFECYCLE_GENERATION,daemonUrl:runtime.url}):null;
  if(runtime.nativeMcpPrivateRoot&&process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1'){
   // Boot publishes the public connection challenge before owner.tick needs
   // this session lease. It does not wait for SessionStart or mark us bound.
   await this.bootCoordinator();
   const context=await this.mcpBootContext(runtime);
   if(!context){this.issuedOpen=await readIssuedOpen(this.directory,sid).catch(()=>null);delete this.intent.nativeMcpOpen;if(this.committed||load)await atomicJson(path.join(this.directory,'intents',sid+'.json'),this.intent);}
   else{
    this.issuedOpen=await issueMcpOpen(this.directory,sid,{agentId:this.intent.agentId,lifecycleGeneration:process.env.TERMINAL_CHAT_LIFECYCLE_GENERATION,context,lease});
    const store=await this.privateStore();
    // Issuance is deliberately never rolled back after any later failure.
    const ref=this.mcpSnapshot?await store.locked.createUpstreamSnapshot({owner:{agentId:this.intent.agentId,sessionId:sid,generation:this.issuedOpen.generation},upstream:this.mcpSnapshot.upstream,lease}):null;
    this.intent.nativeMcpOpen={version:1,generation:this.issuedOpen.generation,ref};
    if(this.committed||load)await atomicJson(path.join(this.directory,'intents',sid+'.json'),this.intent);
   }
  }else{
   this.issuedOpen=null;delete this.intent.nativeMcpOpen;await assertIssuedOpen(this.directory,sid,null);
  }
  if(this.committed||load){await touchRecovery(this.directory,sid);this.lastTouch=Date.now();}
  this.openFailed=false;
  return {modes:sessionModes(b?.effectiveOptions??this.options),configOptions:configOptions(b?.effectiveOptions??this.options)};
  });}catch(error){
   if(!load||error.code!=='NATIVE_RUN_SEND_UNRESOLVED'||error.pending?.channel!=='mcp'||error.pending.phase!=='unknown')throw error;
   const agentId=process.env.PASEO_AGENT_ID,b=await readJson(managedPath(this.directory,sid));
   if(!agentId||b?.agentId!==agentId||b.acpSessionId!==sid)throw error;
   const old=await readJson(path.join(this.directory,'intents',sid+'.json'))??await readJson(path.join(this.directory,'intents-done',sid+'.json'));
   if(old&&old.agentId!==agentId)throw error;
   const pending=nativeRunStatus({directory:this.directory,sessionId:sid}).filter(row=>row.phase!=='complete');
   if(!pending.some(row=>row.attemptId===error.pending.attemptId&&row.phase==='unknown')||pending.some(row=>row.channel!=='mcp'||row.agentId!==agentId))throw error;
   // History may be projected from the old binding without opening MCP,
   // publishing an intent, booting an owner or acquiring a terminal writer.
   this.sid=sid;this.intent={agentId,acpSessionId:sid};this.committed=false;this.historyBinding=b;this.historyGuard=error;
   this.options=old?.pendingOptions??b.pendingOptions??old?.options??b.effectiveOptions??defaults();
   return {modes:sessionModes(this.options),configOptions:configOptions(this.options)};
  }
 }
 async mcpBootContext(runtime){
  const complete=runtime.nativeMcpHttpsPort!==undefined&&runtime.nativeMcpTlsRef!==undefined&&runtime.nativeMcpTlsVerification!==undefined;
  if(!complete){
   // A legacy/incomplete runtime never publishes a current MCP context. A short
   // probe preserves an already-ready local context without the old 20s wait.
   try{return await readReadyMcpContext(this.directory,runtime.url,{timeoutMs:1000,pollMs:50,log:this.log??(()=>{})});}catch{return null;}
  }
  const status=await this.readMcpStatus(this.mcpStatusTimeoutMs);
  if(!status||status.state!=='available')return null;
  try{return await readReadyMcpContext(this.directory,runtime.url,{timeoutMs:this.mcpContextTimeoutMs,log:this.log??(()=>{})});}
  catch(error){this.log?.('mcp-context-unavailable',{code:error.code??'MCP_UPSTREAM_UNAVAILABLE'});return null;}
 }
 async readMcpStatus(limitMs){
  const deadline=Date.now()+limitMs;let sawStarting=false;
  while(Date.now()<deadline){
   let lease;try{lease=await readCoordinatorLease(this.directory,{timeoutMs:250});}catch{lease=null;}
   if(lease){
    let row;
    try{row=JSON.parse(await fs.promises.readFile(path.join(this.directory,'native-mcp-status.json'),'utf8'));}
    catch(error){
     if(error.code==='ENOENT'){await new Promise(resolve=>setTimeout(resolve,100));continue;}
     this.log?.('mcp-status-unreadable',{code:error.code??'MCP_STATUS_READ_FAILED'});return null;
    }
    if(row?.version===1&&row.pid===lease.pid&&row.token===lease.token){
     if(row.state==='available'||row.state==='unavailable'||row.state==='disabled')return {state:row.state,code:typeof row.code==='string'?row.code:null};
     if(row.state==='starting')sawStarting=true;
     else{this.log?.('mcp-status-invalid',{code:'MCP_STATUS_INVALID'});return null;}
    }
   }
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  this.log?.('mcp-status-timeout',{code:sawStarting?'MCP_STATUS_STARTING_TIMEOUT':'MCP_STATUS_TIMEOUT'});return null;
 }
 async prepareDirectOpen(snapshot,binding,old){
  const root=this.runtime.nativeMcpPrivateRoot,sid=this.sid;
  const deadline=Date.now()+25000;
  let nextBoot=0;
  for(;;){
   const owner=await readCoordinatorLease(this.directory);
   if(owner?.directMcpReady){
    if(directProcessAlive(owner))break;
   }
   if(Date.now()>=deadline)throw Object.assign(Error('DIRECT_MCP_COORDINATOR_NOT_READY'),{code:'DIRECT_MCP_COORDINATOR_NOT_READY'});
   if(Date.now()>=nextBoot){await this.bootCoordinator();nextBoot=Date.now()+3000;}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  const active=old?.directMcp??binding?.directMcp;
  const previous=active&&fs.existsSync(active.path)?active:undefined;
  sweepDirectKeys(root,sid,[previous,binding?.directMcp]);
  const next=prepareDirectOpen(root,sid,snapshot.upstream,previous);
  try{
   if(binding?.runId&&binding.directMcp?.path!==next.path){
    if(!binding.directMcp&&!old?.directClosed)throw Object.assign(Error('DIRECT_MCP_PREVIOUS_RUN_UNVERIFIED'),{code:'DIRECT_MCP_PREVIOUS_RUN_UNVERIFIED'});
    if(binding.directMcp){
     await requestDirectExit(this.directory,binding);
     removeDirectKey(root,sid,binding.directMcp);
    }
    this.intent.directRestart=this.intent.activateRequest;
   }
   delete this.intent.nativeMcpOpen;
   delete this.intent.directClosed;
   await this.writeIntent({...this.intent,directMcp:next});
   this.committed=true;
   if(previous&&previous.path!==next.path&&previous.path!==binding?.directMcp?.path)removeDirectKey(root,sid,previous);
  }catch(error){if(next.path!==previous?.path&&this.intent.directMcp!==next)removeDirectKey(root,sid,next);throw error;}
 }
 async closeDirect(){
  if(!this.directMcp||this.openFailed||!this.sid)return;
  const deadline=Date.now()+2800;
  return recoveryLease(this.directory,this.sid,async()=>{
   const file=path.join(this.directory,'intents',this.sid+'.json');
   const current=await readJson(file)??await readJson(path.join(this.directory,'intents-done',this.sid+'.json'));
   if(current?.activateRequest!==this.intent.activateRequest||current.directClosed)return;
   const binding=await readJson(managedPath(this.directory,this.sid));
   const runKey=binding?.runId?binding.directMcp:null;
   if(runKey){
    await requestDirectExit(this.directory,binding,{deadline:deadline-1000,probeTimeoutMs:500});
    removeDirectKey(this.runtime.nativeMcpPrivateRoot,this.sid,runKey,{deadline});
   }
   if(current.directMcp&&current.directMcp.path!==runKey?.path)removeDirectKey(this.runtime.nativeMcpPrivateRoot,this.sid,current.directMcp,{deadline});
   delete current.directMcp;
   current.directClosed=true;
   await this.writeIntent(current);
  },{signal:AbortSignal.timeout(2800),settleMs:2800});
 }
 async assertCurrentOpen(){if(this.openFailed)throw Object.assign(Error('MCP_UPSTREAM_UNAVAILABLE'),{code:'MCP_UPSTREAM_UNAVAILABLE'});if(this.directMcp){const file=this.sid+'.json',current=await readJson(path.join(this.directory,'intents',file))??await readJson(path.join(this.directory,'intents-done',file));if(current?.activateRequest!==this.intent.activateRequest||current.directClosed)throw Object.assign(Error('DIRECT_MCP_OPEN_STALE'),{code:'DIRECT_MCP_OPEN_STALE'});return;}await assertIssuedOpen(this.directory,this.sid,this.issuedOpen);}
 async bootCoordinator(){
  const child=spawn(process.execPath,[path.join(import.meta.dirname,'managed-boot.mjs'),this.directory,this.runtime.url,this.runtimeFile,...(this.directMcp?[directFlag]:[])],{stdio:'ignore',windowsHide:true});
  await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('Coordinator boot failed')));});
 }
 async privateStore(){
  return this.mcpPrivateStore??=await createNativeMcpPrivateStore({directory:this.directory,privateRoot:this.runtime.nativeMcpPrivateRoot,tlsVerification:this.runtime.nativeMcpTlsVerification});
 }
 async bookkeeping(work){
  return bookkeepingLease(this.directory,this.sid,async()=>{
   await this.assertCurrentOpen();return work();
  },{verifyMcpRun:async(rows,lease)=>{
   const b=await readJson(managedPath(this.directory,this.sid)),launch=b?.nativeMcpLaunchContext,ref=launch?.runConfig;
   if(!b||!this.intent?.agentId||b.agentId!==this.intent.agentId||b.acpSessionId!==this.sid||!['running','starting'].includes(b.state)||launch?.version!==1||!ref||!this.runtime?.nativeMcpPrivateRoot)return false;
   if(rows.some(row=>row.agentId!==b.agentId||row.runId!==b.runId||row.epoch!==b.epoch||row.generation!==launch.openGeneration))return false;
   if(this.issuedOpen&&launch.openGeneration!==this.issuedOpen.generation)return false;
   const {nativeMcpHttpsPort:port,nativeMcpTlsRef:tlsRef}=this.runtime;
   // The protected run record remains verifiable after its coordinator dies.
   const store=await this.privateStore();
   await store.locked.verifyRunConfig(ref,{expectedOwner:{agentId:b.agentId,sessionId:this.sid,runId:b.runId,epoch:b.epoch,generation:ref.generation},...(port!==undefined?{https:{origin:'https://127.0.0.1:'+port,tlsRef}}:{}),lease});
   return true;
  }});
 }
 async writeIntent(intent){
  await touchRecovery(this.directory,this.sid);this.lastTouch=Date.now();
  await atomicJson(path.join(this.directory,'intents',this.sid+'.json'),intent);
  this.intent=intent;
 }
 async save(){
  if(!this.committed||this.unbound)return;
  await this.bookkeeping(()=>this.writeIntent(this.intent));
 }
 async set(id,value){
  await this.syncOptionsCancellation();
  const before=this.options,next=select(before,id,value);
  const stage=async()=>{
   const b=await readJson(managedPath(this.directory,this.sid));
   const effective=b?.effectiveOptions;
   if(id==='mode'&&effective&&next.mode!==effective.mode&&nativeRunChangeBlocked(this.directory,this.sid))throw modeBlocked(effective,before);
   const nativeNotice=id==='effort'?await setThinkingOption.call({config:{model:before.model},activeForegroundTurnId:b?.state==='running'?'pending-next-message':undefined},value):undefined;
   const intent={...this.intent,pendingOptions:next,optionsRevision:randomUUID()};
   if(this.committed&&!this.unbound)await this.writeIntent(intent);else this.intent=intent;
   this.options=next;return {b,nativeNotice};
  };
  const {b,nativeNotice}=this.committed&&!this.unbound?await this.bookkeeping(stage):await stage();
  // ACP applyConfiguredOverrides skips values already reported by load. Every
  // actual set must remain a user preference, including undoing a pending choice.
  const effective=b?.effectiveOptions??this.options,changed=Object.keys(this.options).filter(k=>this.options[k]!==before[k]);
  const labels={model:'模型',effort:'思考强度',mode:'权限模式'};
  const message=changed.map(k=>this.options[k]===effective[k]?`${labels[k]}：${this.options[k]}（已取消待生效的改动，当前 ${effective[k]}）`:`${labels[k]}：${this.options[k]}（下一条消息生效，当前 ${effective[k]}）`).join('；');
  return {configOptions:configOptions(this.options),...(b?.state==='running'&&message?{notice:message}:{}),...(nativeNotice?{_meta:{'terminal-chat/native-notice':nativeNotice}}:{})};
 }
 confirmHistoryOption(id,value){
  // Paseo reapplies the stored options while loading, including equal values.
  if(!Object.hasOwn(this.options,id)||this.options[id]!==value)throw this.historyGuard;
  return {configOptions:configOptions(this.options)};
 }
 async hasPendingOptions(){const b=await readJson(managedPath(this.directory,this.sid));return !!b?.effectiveOptions&&Object.keys(this.options).some(k=>this.options[k]!==b.effectiveOptions[k]);}
 async discardBlockedMode(){
  return this.bookkeeping(async()=>{
   const b=await readJson(managedPath(this.directory,this.sid)),effective=b?.effectiveOptions;
   if(!effective||this.options.mode===effective.mode||!nativeRunChangeBlocked(this.directory,this.sid))return null;
   const current=await readJson(path.join(this.directory,'intents',this.sid+'.json'));
   if(current?.agentId!==this.intent.agentId||current?.acpSessionId!==this.sid||current.optionsRevision!==this.intent.optionsRevision||current.pendingOptions?.mode!==this.options.mode)throw Error('Option rollback identity mismatch');
   const pendingOptions={...current.pendingOptions,mode:effective.mode};
   await this.writeIntent({...current,pendingOptions,optionsRevision:randomUUID()});
   this.options=pendingOptions;
   return modeBlocked(effective,pendingOptions);
  });
 }
 async syncOptionsCancellation(){
  const b=await readJson(managedPath(this.directory,this.sid)),cancelled=b?.optionsRestartCancelled;
  if(!cancelled||b.agentId!==this.intent?.agentId||cancelled.runId!==b.runId||cancelled.epoch!==b.epoch||cancelled.requestId===this.optionsCancellationSeen)return;
  await this.bookkeeping(async()=>{
   const current=await readJson(path.join(this.directory,'intents',this.sid+'.json'));
   if(current?.agentId!==this.intent.agentId||current?.acpSessionId!==this.sid)throw Error('Option rollback identity mismatch');
   if(this.intent.optionsRevision===cancelled.optionsRevision){this.options={...current.pendingOptions};this.intent={...this.intent,...current,pendingOptions:this.options};}
   this.optionsCancellationSeen=cancelled.requestId;
  });
 }
 async binding({forPrompt=false}={}){
  if(this.unbound||!this.intent?.agentId)return null;await this.syncOptionsCancellation();const handoff=await readStopHandoff(this.directory,this.sid);
  const renew=!handoff&&Date.now()-(this.lastTouch??0)>10000;
  if(renew||forPrompt)await this.bookkeeping(async()=>{if(renew){await touchRecovery(this.directory,this.sid);this.lastTouch=Date.now();}});
  if(this.booted){try{const lease=await readCoordinatorLease(this.directory);if(!lease)this.booted=false;else{process.kill(lease.pid,0);if(Date.now()-fs.statSync(path.join(this.directory,'coordinator.lock')).mtimeMs>15000)this.booted=false;}}catch{this.booted=false;}}
  if(!this.booted){
   const c=new DaemonClient({url:this.runtime.url,clientId:'managed-start-check',clientType:'cli',reconnect:{enabled:false}});
   try{await c.connect();const response=await c.fetchAgent({agentId:this.intent.agentId});
    if(terminalSessionId(response?.agent?.persistence)===this.sid){
     this.committed=true;if(!handoff)await this.save();
     await this.bootCoordinator();this.booted=true;
    }
   }finally{await c.close();}
  }
  const b=await readJson(managedPath(this.directory,this.sid));
  if(!handoff&&b&&b.state!=='recovery-missing'&&(!this.intent.recoveryRequired||this.intent.restartRequest)&&(!this.intent.restartRequest||b.lastRestartRequest===this.intent.restartRequest&&b.state==='running')){this.intent.recoveryRequired=true;delete this.intent.restartRequest;await this.save();}
  return readStopHandoff(this.directory,this.sid,b);
 }
 async requestResume({restart=false,explicit=false,requestId=randomUUID(),signal,onMcpWait}={}){
  await recoveryLease(this.directory,this.sid,async()=>{
   await this.assertCurrentOpen();
   const file=path.join(this.directory,'intents',this.sid+'.json'),current=await readJson(file),b=await readJson(managedPath(this.directory,this.sid));
   this.intent={...this.intent,...current,pendingOptions:this.options};for(const k of ['recoveryPromptRunId','restartFromRunId','restartPromptId','awaitingPrompt'])delete this.intent[k];
   this.intent.resumeRequest=requestId;
   if(restart){this.unbound=false;this.committed=true;this.promptRestartRequest=requestId;Object.assign(this.intent,{restartRequest:requestId,restartExplicit:explicit,restartReason:explicit?'explicit':'options',restartTarget:b?{agentId:b.agentId,acpSessionId:b.acpSessionId,runId:b.runId,epoch:b.epoch,terminalId:b.terminalId,provider:'terminal-claude',resumeSourceRunId:b.recoveryStart?.sourceRunId??b.runId,resumeSessionId:b.freshSession?null:b.claudeSessionId??null}:undefined});}
   await touchRecovery(this.directory,this.sid);this.lastTouch=Date.now();await atomicJson(file,this.intent);
  },{signal,...(restart?{settleMs:MCP_STOP_WAIT_LIMIT_MS,onMcpWait}:{})});return requestId;
 }
 restartReady(b,requestId,fromRunId){
  if(b?.state==='running'&&b.optionsRestartCancelled?.requestId===requestId&&b.optionsRestartCancelled.runId===b.runId)throw Object.assign(Error(b.notice?.text??'有后台任务，本次未切换选项'),{code:'OPTIONS_RESTART_CANCELLED'});
  const receipt=b?.recoveryRestart;
  if(b?.terminalId&&(receipt?.requestId===requestId||b.state==='running'&&b.lastRestartRequest===requestId)&&archived(this.directory,b.terminalId,b.runId))throw Error('Recovery startup interrupted by stop');
  if(receipt?.requestId===requestId&&receipt.status==='failed')throw Error(receipt.error??'Recovery startup failed');
  if([b?.lastRestartRequest,b?.lastVisibleRestartRequest].includes(requestId)&&['start-failed','start-uncertain','close-timeout'].includes(b?.state))throw Error(b.error??'Recovery startup is uncertain');
  return b?.state==='running'&&b.lastRestartRequest===requestId&&(b.runId!==fromRunId||receipt?.requestId===requestId&&receipt.status==='ready'&&receipt.runId===b.runId&&receipt.epoch===b.epoch);
 }
 async finishPrompt(){
  const requestId=this.promptRestartRequest;this.promptRestartRequest=undefined;delete this.intent.restartTarget;if(!requestId)return;
  await this.bookkeeping(async()=>{const file=path.join(this.directory,'intents',this.sid+'.json'),current=await readJson(file),binding=managedPath(this.directory,this.sid),b=await readJson(binding);if(current?.resumeRequest===requestId){delete current.restartTarget;await atomicJson(file,current);}if(b?.recoveryRestart?.requestId===requestId){delete b.recoveryRestart;await atomicJson(binding,b);}});
 }
 async acknowledgeTakeover(id){this.intent.takeoverNoticeAck=id;await this.save();}
 async acknowledgeSessionFallback(id){this.intent.sessionFallbackNoticeAck=id;await this.save();}
 async requestTakeover(){
  if(!this.committed||this.unbound)return;
  await recoveryLease(this.directory,this.sid,async()=>{
   await this.assertCurrentOpen();await this.writeIntent({...this.intent,takeoverRequest:randomUUID()});
  },{settleMs:0});
 }
 async acknowledgeNotice(id){this.intent.noticeAck=id;await this.save();}
 async showTerminal(){const b=await this.binding();if(!b?.terminalId)throw Error('终端尚未启动');const c=new DaemonClient({url:this.runtime.url,clientId:'terminal-claude-show',clientType:'cli',reconnect:{enabled:false}});try{await c.connect();
  if(b.terminalVisible)return '可操作终端位于工作区“'+b.workspaceName+'”，终端编号 '+b.terminalId+'。';
  const existing=(await c.listTerminals()).terminals.find(t=>t.id===this.intent.viewerId&&t.workspaceId===b.workspaceId);if(existing)return '只读查看终端已在工作区“'+b.workspaceName+'”打开。';
  const result=await c.createTerminal(b.cwd,'终端 Claude · '+Array.from(b.title).slice(0,20).join(''),undefined,{workspaceId:b.workspaceId,command:process.execPath,args:[path.join(import.meta.dirname,'managed-viewer.mjs'),this.directory,this.sid]});if(result.error)throw Error(result.error);this.intent.viewerId=result.terminal.id;await this.save();const title='终端 Claude · '+Array.from(b.title).slice(0,20).join('');const renamed=await c.renameTerminal({terminalId:result.terminal.id,title});if(renamed.error)throw Error(renamed.error);return '已在工作区“'+b.workspaceName+'”打开只读查看终端“'+title+'”。输入不会发送到 Claude，关闭查看标签不影响 Claude。';
 }finally{await c.close();}}
}
export {notice};
