import fs from 'node:fs/promises';import path from 'node:path';import {randomUUID,createHash} from 'node:crypto';
import {Takeover,allowsHiddenStart,StaleEpochError,visibleSource,sameRegistrationCwd} from './takeover.mjs';
import {JsonTakeoverStore} from './takeover-json-store.mjs';
import {readTakeover,runGatePath} from './takeover-state.mjs';
import {recoveryLease} from './recovery-access.mjs';
import {atomicJson,registrationPath,withRegistrationLock,writeRegistration,transcriptSnapshot} from './registration.mjs';
import {withTerminalLease} from './terminal-lease.mjs';
import {terminalState} from './delivery.mjs';import {buildLaunchSpec,launchArguments} from './launch-spec.mjs';
import {interactionDir,invalidate,ownerAlive} from './interactions.mjs';
import {migrateDelivery} from './takeover-delivery.mjs';
import {promptDraft,stableExitDraft} from './exit-draft.mjs';
import {terminalSessionId} from './provider-persistence.mjs';
import {runtimeForBinding} from './agent-launch-runtime.mjs';
import {nativeLaunchPermit} from './native-identity.mjs';
import {isDeepStrictEqual} from 'node:util';
const read=async f=>{try{return JSON.parse(await fs.readFile(f,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const names=async d=>{try{return await fs.readdir(d);}catch(e){if(e.code==='ENOENT')return [];throw e;}};
const same=(a,b)=>a?.terminalId===b?.terminalId&&a?.runId===b?.runId;
const cwdKey=s=>typeof s==='string'?path.win32.normalize(s).replace(/[\\/]+$/,'').toLowerCase():null;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export class TakeoverWorker{
 constructor(owner){this.o=owner;this.directory=owner.directory;this.runtime=owner.runtime;this.log=owner.log;this.tasks=new Map();this.seen=new Set();this.followErrors=new Map();}
 async close(){this.closing=true;await Promise.allSettled([...this.tasks.values()]);}
 file(key){return path.join(this.directory,'managed',key+'.json');}
 source(b){return {acpSessionId:b.acpSessionId,agentId:b.agentId,sessionId:b.claudeSessionId,terminalId:b.terminalId,runId:b.runId,workspaceId:b.workspaceId,terminalWorkspaceId:b.terminalWorkspaceId??b.workspaceId,cwd:b.cwd,program:this.runtime.claudePath,effectiveArgs:launchArguments({directory:this.directory,runtime:this.runtime,effectiveOptions:b.effectiveOptions}),effectiveOptions:b.effectiveOptions,terminalVisible:b.terminalVisible===true,ownerSuppressed:b.ownerSuppressed===true};}
 async poll(client,state,save,intent,b){
  const key=intent.acpSessionId;if(this.tasks.has(key))return true;
  let row=readTakeover(this.directory,key);const requested=intent.takeoverRequest&&intent.takeoverRequest!==b?.lastTakeoverRequest;
  if(!row&&!requested)return false;
  const identity=await client.fetchAgent({agentId:intent.agentId});if(identity.error)throw Error(identity.error);
  const agent=identity.agent;if(!b||b.agentId!==intent.agentId||!agent||agent.provider!=='terminal-claude'||terminalSessionId(agent.persistence)!==key||agent.workspaceId!==b.workspaceId||!cwdKey(agent.cwd)||cwdKey(agent.cwd)!==cwdKey(b.cwd))throw Error('接管 agent/ACP/project 身份不符');
  const api=this.api(client,state,save);
  const launch=work=>{const task=(async()=>{try{await work();}catch(e){this.log('takeover-error',{key,error:String(e)});if(!(e instanceof StaleEpochError))await recoveryLease(this.directory,key,async()=>{const fresh=await read(this.file(key));if(fresh){fresh.notice={id:randomUUID(),text:'接管未完成：'+e.message};await this.o.persist(this.file(key),fresh);}});}finally{
   if(requested)await recoveryLease(this.directory,key,async()=>{const fresh=await read(this.file(key));if(fresh){fresh.lastTakeoverRequest=intent.takeoverRequest;await this.o.persist(this.file(key),fresh);}});
  }})();this.tasks.set(key,task);task.finally(()=>this.tasks.delete(key)).catch(e=>this.log('takeover-task-error',{key,error:String(e)}));return true;};
  if(row?.recovery?.hiddenRestartReady&&!row.recovery.hiddenRestartCompleted){
   if(b?.state==='running'&&!b.terminalVisible&&b.runId!==row.source.runId&&b.runId!==row.recovery.fromSource?.runId)return launch(()=>api.completeHiddenRestart(key,row.epoch,this.source(b)));
   return !allowsHiddenStart(row,{explicitRestart:!!intent.restartRequest&&intent.restartRequest!==b?.lastRestartRequest})&&b?.state!=='starting';
  }
  if(requested)return launch(async()=>{const fresh=await read(this.file(key));if(row&&!row.recovery?.inPlaceRestored&&!row.recovery?.hiddenRestartCompleted){await api.recover(key,row.epoch);return;}if(!fresh||fresh.terminalVisible)throw Error('终端已经可见');await api.takeOver(this.source(fresh));this.seen.add(key);});
  if(!row)return false;
  if(row.recovery?.inPlaceRestored||row.recovery?.hiddenRestartCompleted)return false;
  if(intent.restartRequest&&intent.restartRequest!==b?.lastRestartRequest&&(row.visibleExited||row.state==='failed'))return launch(()=>api.prepareHiddenRestart(key,row.epoch));
  if(row.state==='done'){
   if(!row.visibleExited){
    try{row=await this.followVisibleSession(row,state,save);this.followErrors.delete(key);}
    catch(e){const error=String(e);if(this.followErrors.get(key)!==error){this.followErrors.set(key,error);this.log('takeover-session-follow-error',{key,error});}}
    b=await read(this.file(key));
   }
   if(!row.visibleExited&&intent.restartRequest&&intent.restartRequest!==b?.lastRestartRequest&&intent.restartRequest!==b?.lastVisibleRestartRequest){
    const next={...b,lastVisibleRestartRequest:intent.restartRequest};await recoveryLease(this.directory,key,async()=>{await this.o.persist(this.file(key),next);});
    this.o.scheduleStop(client,next,(await client.listTerminals()).terminals,state,save,intent,this.file(key),false);return true;
   }
   if(agent.archivedAt&&b?.state!=='archived'){this.o.scheduleStop(client,b,(await client.listTerminals()).terminals,state,save,intent,this.file(key));return true;}
   if(row.pendingVisibleExit)return launch(()=>api.recover(key,row.epoch));
   if(!row.visibleExited){const frame=await this.inspect(client,visibleSource(row));if(frame.processExited)return launch(async()=>{await this.resolveUnconfirmedSession(row);await api.observeVisibleExit(key,row.epoch);});}
   return true;
  }
  if(!this.seen.has(key)){this.seen.add(key);if(row.state!=='failed'||row.recovery?.mode==='restoring-in-place')return launch(()=>api.recover(key,row.epoch));}
  return true;
 }
 async followVisibleSession(row,state,save){
  return recoveryLease(this.directory,row.key,()=>withRegistrationLock(this.directory,row.target.terminalId,async()=>{
   const store=new JsonTakeoverStore(path.join(this.directory,'takeover'),{lease:(_d,_k,fn)=>fn()}),fresh=await store.read(row.key);
   if(fresh.epoch!==row.epoch||fresh.state!=='done'||fresh.visibleExited)throw new StaleEpochError();
   const current=visibleSource(fresh);let reg=await read(registrationPath(this.directory,current.terminalId)),snap=await read(registrationPath(this.directory,current.terminalId,current.runId));
   for(const r of [reg,snap])if(!r||r.v!==1||!same(r,current)||r.managedAgentId!==current.agentId||r.managedSessionId!==row.key||r.workspaceId!==current.workspaceId||r.terminalVisible!==true||!cwdKey(current.cwd)||!sameRegistrationCwd(r,current.cwd))throw Error('可见会话登记身份不符');
   if(reg.sessionId!==snap.sessionId||reg.startId!==snap.startId||reg.generation!==snap.generation)throw Error('可见会话两份登记不一致');
   const b=await read(this.file(row.key)),binding=state.bindings[current.terminalId];
   if(!same(b,current)||b?.agentId!==current.agentId||b?.acpSessionId!==row.key||b.workspaceId!==current.workspaceId||b.terminalVisible!==true||!binding||!same({...binding,terminalId:current.terminalId},current)||binding.agentId!==current.agentId||binding.workspaceId!==current.workspaceId)throw Error('当前可见绑定身份不符');
   const priorGeneration=fresh.currentVisible?.generation??fresh.registration?.generation??0;
   const validateSelection=r=>{
    if(r.sessionId!==current.sessionId){
     const start=r.sessionStart;
     if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(r.sessionId)||!start||start.sessionId!==r.sessionId||start.startId!==r.startId||start.generation!==r.generation||r.generation<=priorGeneration)throw Error('未核实的新可见 SessionStart');
    }else if(r.generation<priorGeneration)throw Error('拒绝迟到的可见会话登记');
   };
   validateSelection(reg);
   if(reg.pendingSessionStart||snap.pendingSessionStart){
    const pending=reg.pendingSessionStart;
    if(!pending||JSON.stringify(pending)!==JSON.stringify(snap.pendingSessionStart)||pending.fromSessionId!==reg.sessionId||!reg.ended)throw Error('重新选择会话的登记不符');
    const ended=pending.endEvidence?.sessionId===pending.sessionId&&pending.endEvidence?.runId===current.runId&&pending.endEvidence?.startId===pending.startId;
    // SessionEnd is an independent alternative; transcript IO cannot veto it.
    const after=ended?null:await transcriptSnapshot(pending.transcriptPath),before=pending.snapshot;
    const grown=before&&after&&before.identity===after.identity&&after.offset>before.offset;
    const error=pending.source!=='resume'?'RESUME_SOURCE_MISSING':!grown&&!ended?'RESUME_SECOND_PROOF_MISSING':null;
    if(error){
     if(pending.errorCode!==error){pending.errorCode=error;await writeRegistration(this.directory,reg);this.log('takeover-session-follow-pending',{key:row.key,startId:pending.startId,code:error});}
     // Even if two switches happened between polls, the verified intermediate
     // SessionStart must still project before waiting on the final candidate.
    }else{
    const evidence=grown?{kind:'transcript-growth',identity:after.identity,startOffset:before.offset,endOffset:after.offset}:{kind:'session-end',...pending.endEvidence};
    const {pendingSessionStart,...rest}=reg;
    reg={...rest,sessionId:pending.sessionId,transcriptPath:pending.transcriptPath,startId:pending.startId,generation:pending.generation,source:pending.source,event:pending.ended?'SessionEnd':'SessionStart',ended:pending.ended===true,endReason:pending.endReason??null,userPromptSeen:pending.userPromptSeen===true,
     sessionStart:{sessionId:pending.sessionId,startId:pending.startId,generation:pending.generation,source:pending.source,resumeEvidence:evidence},
     sessions:reg.sessions.map(s=>{if(s.sessionId!==pending.sessionId||s.transcriptPath!==pending.transcriptPath)return s;const {endOffset,snapshotIdentity,snapshotEmpty,snapshotUnavailable,...live}=s;return {...live,userPromptSeen:pending.userPromptSeen===true};})};
    await writeRegistration(this.directory,reg);snap=reg;
    }
   }
   validateSelection(reg);
   if(![current.sessionId,reg.sessionId,fresh.currentVisible?.previousSessionId].includes(b.claudeSessionId))throw Error('当前可见 UUID 已变化');
   if(reg.sessionId!==current.sessionId||!fresh.currentVisible||reg.generation!==fresh.currentVisible.generation||reg.startId!==fresh.currentVisible.startId){
    const next={...fresh,currentVisible:{...current,sessionId:reg.sessionId,previousSessionId:current.sessionId,startId:reg.startId,generation:reg.generation},revision:fresh.revision+1,updatedAt:Date.now()};
    if(!await store.compareAndSwap(row.key,fresh,next))throw new StaleEpochError();row=next;
   }else row=fresh;
   // Replayable local projection: a crash between these writes is reconciled
   // under the same leases on the next poll, without changing the audit source.
   await this.o.persist(this.file(row.key),{...b,claudeSessionId:reg.sessionId,transcriptPath:reg.transcriptPath});
   const nextBinding={...binding,claudeSessionId:reg.sessionId,lastStartId:reg.startId};
   if(JSON.stringify(binding)!==JSON.stringify(nextBinding)){state.bindings[current.terminalId]=nextBinding;await save();}
   return row;
  }));
 }
 async resolveUnconfirmedSession(row){
  return recoveryLease(this.directory,row.key,()=>withRegistrationLock(this.directory,row.target.terminalId,async()=>{
   const store=new JsonTakeoverStore(path.join(this.directory,'takeover'),{lease:(_d,_k,fn)=>fn()}),fresh=await store.read(row.key),current=visibleSource(fresh);
   if(fresh.epoch!==row.epoch)throw new StaleEpochError();
   const reg=await read(registrationPath(this.directory,current.terminalId)),snap=await read(registrationPath(this.directory,current.terminalId,current.runId));
   if(!reg?.pendingSessionStart&&!snap?.pendingSessionStart)return;
   for(const r of [reg,snap])if(!same(r,current)||r.sessionId!==current.sessionId||r.managedAgentId!==current.agentId||r.managedSessionId!==row.key||r.workspaceId!==current.workspaceId||!sameRegistrationCwd(r,current.cwd))throw Error('未确认会话收尾身份不符');
   if(JSON.stringify(reg.pendingSessionStart)!==JSON.stringify(snap.pendingSessionStart))throw Error('未确认会话两份登记不一致');
   // Persist the independent event before clearing the candidate. It survives
   // hidden recovery, bridge disconnection and ordinary takeover status acks.
   const notice=fresh.sessionFallbackNotice?.startId===reg.pendingSessionStart.startId?fresh.sessionFallbackNotice:{id:randomUUID(),startId:reg.pendingSessionStart.startId,text:'终端最后切换的会话未能确认，已恢复到此前会话。请接管终端后重新切换。'};
   if(!await store.compareAndSwap(row.key,fresh,{...fresh,sessionFallbackNotice:notice,revision:fresh.revision+1,updatedAt:Date.now()}))throw new StaleEpochError();
   const {pendingSessionStart,...confirmed}=reg;await writeRegistration(this.directory,confirmed);
  }));
 }
 async inspect(client,source){
  const workspaceId=source.terminalVisible===true?source.workspaceId:source.terminalWorkspaceId;
  const reg=await read(registrationPath(this.directory,source.terminalId,source.runId));
  if(!reg||reg.terminalId!==source.terminalId||reg.runId!==source.runId||reg.sessionId!==source.sessionId||reg.managedAgentId!==source.agentId||reg.managedSessionId!==source.acpSessionId||reg.workspaceId!==workspaceId||!cwdKey(source.cwd)||!sameRegistrationCwd(reg,source.cwd))throw Error('接管终端身份登记不符');
  const response=await client.listTerminals();if(response.error||!Array.isArray(response.terminals))throw Error(response.error??'终端查询失败');
  const terminal=response.terminals.find(t=>t.id===source.terminalId);if(terminal&&terminal.workspaceId!==workspaceId)throw Error('接管 workspace 不符');
  const exit=await read(path.join(this.directory,'launch',source.runId+'.exit.json'));
  const result={terminalId:source.terminalId,runId:source.runId,sessionId:source.sessionId,present:!!terminal,ended:false,sessionEnded:!!reg.ended,endReason:reg.endReason,processExited:exit?.runId===source.runId&&exit.agentId===source.agentId};
  if(!terminal||result.ended||result.processExited)return result;
  const capture=await client.captureTerminal(source.terminalId,{stripAnsi:true});if(capture.error||!Array.isArray(capture.lines))throw Error(capture.error??'没有终端画面');
  const frame=terminalState({lines:capture.lines}),promptText=promptDraft(capture.lines,frame);
  return {...result,ready:frame.ready,busy:frame.busy,promptEmpty:frame.reason==='ready',menu:frame.reason==='menu',promptText};
 }
 api(client,state,save){
  const directory=this.directory,keyFile=key=>this.file(key),log=this.log;
  const locked=(ctx,fn)=>recoveryLease(directory,ctx.key,async lease=>{await ctx.assertCurrent();return fn(lease);});
  const receiptFile=ctx=>path.join(directory,'takeover-effects',createHash('sha256').update(ctx.operationId).digest('hex')+'.json');
  const visibleRun=async(ctx,{runId,workspaceId})=>{
   const row=await ctx.assertCurrent(),launchEffect=row.effects.launch,launchReceipt=launchEffect?await read(receiptFile({...ctx,operationId:launchEffect.operationId})):null;
   const target=row.target??launchEffect?.value??launchReceipt?.value,job=await read(path.join(directory,'launch',runId+'.json')),reg=await read(registrationPath(directory,'unused',runId));
   const ownedReg=reg?.runId===runId&&reg.managedAgentId===row.source.agentId&&reg.managedSessionId===ctx.key&&reg.sessionId===(row.currentVisible?.sessionId??row.source.sessionId)&&reg.workspaceId===workspaceId&&sameRegistrationCwd(reg,row.source.cwd);
   const response=await client.listTerminals();if(response.error||!Array.isArray(response.terminals))throw Error(response.error??'查询失败');
   const matches=response.terminals.filter(t=>(target?.runId===runId&&t.id===target.terminalId||ownedReg&&t.id===reg.terminalId||t.name==='terminal-claude-takeover-'+runId)&&t.workspaceId===workspaceId);
   if(matches.length>1)throw Error('发现多个不确定可见终端');
   if(matches.length&&(!job||job.runId!==runId||job.agentId!==row.source.agentId||job.acpSessionId!==ctx.key||cwdKey(job.cwd)!==cwdKey(row.source.cwd)))throw Error('不确定可见终端归属');
   return {row,job,terminal:matches[0],absentCertain:!matches.length&&!!(target||ownedReg||launchReceipt?.dispatched===false)};
  };
  const launchProof=async(ctx,r,{required=false}={})=>{
   const row=await ctx.assertCurrent();
   if(r?.kind!=='launch'||r.operationId!==row.effects.launch?.operationId||r.key!==ctx.key||!isDeepStrictEqual(r.arg,row.launch))throw Error('启动历史回执归属不符');
   const {terminal,job}=await visibleRun(ctx,r.arg);
   if(!terminal){if(required)throw Error('已派发目标终端缺失');return null;}
   if(!job||job.agentId!==row.source.agentId||job.acpSessionId!==ctx.key||job.runId!==r.arg.runId||job.workspaceId!==row.source.workspaceId||job.terminalWorkspaceId!==row.source.workspaceId||job.terminalVisible!==true||job.claudeSessionId!==row.source.sessionId||cwdKey(job.cwd)!==cwdKey(row.source.cwd)||job.program!==r.arg.program||!isDeepStrictEqual(job.args,r.arg.args)||!isDeepStrictEqual(job.effectiveOptions,r.arg.effectiveOptions))throw Error('已派发目标启动身份不符');
   const context=r.arg.nativeMcpLaunchContext;
   if(context&&(!isDeepStrictEqual(job.nativeMcpRunConfig,context.runConfig)||job.nativeMcpOpenGeneration!==context.openGeneration))throw Error('已派发目标配置历史不符');
   const permit=job.nativeLaunchPermit;
   if(context||permit){
    if(permit?.version!==1||permit.operation!==row.operation||!Number.isSafeInteger(permit.epoch)||permit.epoch<1||permit.epoch>row.epoch||!Number.isSafeInteger(job.epoch)||permit.source?.epoch!==job.epoch||permit.source?.claudeSessionId!==row.source.sessionId)throw Error('已派发启动许可历史不符');
    for(const key of ['agentId','acpSessionId','runId','terminalId','cwd','workspaceId','terminalWorkspaceId'])if(permit.source[key]!==row.source[key])throw Error('已派发启动来源历史不符');
   }
   if(r.status==='applied'){
    if(r.value?.terminalId!==terminal.id||r.value.runId!==r.arg.runId||r.value.workspaceId!==r.arg.workspaceId||cwdKey(r.value.cwd)!==cwdKey(r.arg.cwd)||r.value.visible!==true)throw Error('已派发目标回执身份不符');return r.value;
   }
   return {terminalId:terminal.id,runId:r.arg.runId,workspaceId:r.arg.workspaceId,cwd:r.arg.cwd,visible:true};
  };
  const localKinds=new Set(['pause','release','invalidate','reopen','suppress','switch']);
  const applyLocal=async(ctx,kind,arg,lease)=>{
   if(kind==='pause'){await atomicJson(runGatePath(directory,arg.source.runId),{key:ctx.key,operation:(await ctx.assertCurrent()).operation,epoch:ctx.epoch});return null;}
   if(kind==='release'){
    const result=await migrateDelivery(directory,arg,ctx.assertCurrent);
    if(arg.mode==='hidden-restart'){
     const row=await ctx.assertCurrent();let changed=false;
     for(const source of [arg.source,arg.originalSource].filter(Boolean)){const old=state.bindings[source.terminalId];if(!old)continue;if(old.agentId!==row.source.agentId||old.runId!==source.runId)throw Error('退休队列映射身份不符');state.bindings[source.terminalId]={...old,archived:true,retired:true,archivedAt:old.archivedAt??new Date().toISOString(),replacedBy:arg.target.terminalId};changed=true;}
     if(changed)await save();
    }
    return result;
   }
   if(kind==='invalidate'){
    const rows=await this.cards(arg.source);for(const {file,row}of rows)if(row.state==='pending')invalidate(file,row,'take-over');
    const response=await client.fetchAgent({agentId:arg.source.agentId});if(response.error)throw Error(response.error);
    for(const p of response.agent?.pendingPermissions??[]){const raw=p.metadata?.rawRequest;if(rows.some(({row})=>raw?._meta?.['terminal-chat/request-id']===row.id&&raw.toolCall?.toolCallId===row.params?.toolCall?.toolCallId)){await ctx.assertCurrent();await client.respondToPermissionAndWait(arg.source.agentId,p.id,{behavior:'deny'});}}
    return null;
   }
   if(kind==='reopen'){
    const file=runGatePath(directory,arg.source.runId),gate=await read(file),current=await ctx.assertCurrent();
    if(!same(current.source,arg.source)||gate&&(gate.key!==ctx.key||gate.operation!==current.operation))throw Error('解除卡片墓碑归属不符');
    if(gate)await fs.unlink(file);return null;
   }
   if(kind==='suppress'){
    const file=keyFile(ctx.key),b=await read(file);if(!b||b.agentId!==arg.source.agentId)throw Error('Owner 归属不符');
    if(!same(b,arg.source)&&!arg.restartOnly)throw Error('Owner run 不符');
    await this.o.persist(file,{...b,ownerSuppressed:arg.suppressed,takeoverEpoch:ctx.epoch,...(arg.restartOnly?{state:'hidden-restart-ready'}:{})});return null;
   }
   if(kind==='switch')return withRegistrationLock(directory,arg.next.terminalId,async()=>{
    await ctx.assertCurrent();const current=await read(keyFile(ctx.key));if(!current||current.agentId!==arg.expected.agentId||!same(current,arg.expected)&&!same(current,arg.next))throw Error('接管绑定已变化');
    const row=await ctx.assertCurrent();let launch=row.launch?.nativeMcpLaunchContext,degraded=false;
    const launchReceipt=await read(receiptFile({...ctx,operationId:row.effects.launch?.operationId}));
    if(launchReceipt?.status!=='applied'||(await launchProof(ctx,launchReceipt,{required:true})).terminalId!==arg.next.terminalId)throw Error('切换目标启动回执不符');
    const reg=await read(registrationPath(directory,arg.next.terminalId)),snap=await read(registrationPath(directory,arg.next.terminalId,arg.next.runId));
    for(const r of [reg,snap])if(!same(r,arg.next)||r?.sessionId!==arg.next.sessionId||r?.startId!==arg.registration.startId||r?.terminalVisible!==true||r?.managedAgentId!==arg.next.agentId||r?.managedSessionId!==ctx.key||r?.workspaceId!==arg.next.workspaceId||r.ended)throw Error('可见登记复核失败');
    if(this.o.mcp&&launch){
     const target={...current,runId:arg.next.runId,terminalId:arg.next.terminalId,state:'running',terminalVisible:true};
     // A real SessionStart establishes the existing physical target. Rebind its
     // local file to fresh upstream; historical launch/job/receipt stays intact.
     try{launch=await this.o.mcp.prepareRun(target,{lease,pending:true,runConfig:launch.runConfig});}
     catch(error){
      if(!this.o.mcpRunDegradable(error))throw error;
      degraded=true;launch=null;delete current.nativeMcpLaunchContext;
      this.o.setMcpAvailability(current,error.code);this.log('managed-mcp-unavailable',{sessionId:ctx.key,code:error.code});
     }
    }else if(this.o.mcp&&current.nativeMcpLaunchContext)throw Object.assign(Error('MCP_UPSTREAM_UNAVAILABLE'),{code:'MCP_UPSTREAM_UNAVAILABLE'});
    const old=state.bindings[arg.expected.terminalId];if(old){if(old.agentId!==arg.expected.agentId||old.runId!==arg.expected.runId)throw Error('旧映射归属不符');state.bindings[arg.expected.terminalId]={...old,retired:true,archived:true,archivedAt:new Date().toISOString(),replacedBy:arg.next.terminalId};}
    const target=state.bindings[arg.next.terminalId];if(target&&(target.agentId!==arg.next.agentId||target.runId!==arg.next.runId))throw Error('目标映射已占用');
    state.bindings[arg.next.terminalId]={...target,agentId:arg.next.agentId,acpSessionId:ctx.key,runId:arg.next.runId,claudeSessionId:arg.next.sessionId,lastStartId:reg.startId,workspaceId:arg.next.workspaceId,createdAt:current.startedAt,managed:true,archived:false,terminalVisible:true,ownerSuppressed:true,takeoverEpoch:ctx.epoch};await save();
    const next={...current,...(launch?{nativeMcpLaunchContext:launch}:{}),terminalId:arg.next.terminalId,runId:arg.next.runId,terminalWorkspaceId:arg.next.workspaceId,claudeSessionId:arg.next.sessionId,state:'running',terminalVisible:true,ownerSuppressed:true,takeoverEpoch:ctx.epoch,transcriptPath:reg.transcriptPath,error:null,launchName:'terminal-claude-takeover-'+arg.next.runId};if(degraded)delete next.nativeMcpLaunchContext;
    await this.o.persist(keyFile(ctx.key),next);
    const intent=await read(path.join(directory,'intents',ctx.key+'.json'));
    if(intent?.viewerId&&intent.viewerId!==arg.next.terminalId){
     const response=await client.listTerminals();if(response.error||!Array.isArray(response.terminals))throw Error(response.error??'查看终端查询失败');
     const viewer=response.terminals.find(t=>t.id===intent.viewerId&&t.workspaceId===arg.next.workspaceId&&t.name===current.terminalName);
     if(viewer){await ctx.assertCurrent();const result=await client.killTerminal(viewer.id);if(result?.error)throw Error(result.error);}
    }
    return null;
   });
   throw Error('Unknown local takeover effect');
  };
  const effect=(ctx,kind,arg,work)=>locked(ctx,async lease=>{
   const file=receiptFile(ctx),old=await read(file);if(old?.status==='applied')return old.value;
   if(old&&old.dispatched!==false)throw Error('接管副作用未对账');
   await atomicJson(file,{v:1,operationId:ctx.operationId,key:ctx.key,kind,arg,status:'pending',dispatched:false});
   const markDispatch=()=>atomicJson(file,{v:1,operationId:ctx.operationId,key:ctx.key,kind,arg,status:'pending',dispatched:true});
   const value=(await work(markDispatch,lease))??null;await ctx.assertCurrent();await atomicJson(file,{v:1,operationId:ctx.operationId,key:ctx.key,kind,arg,status:'applied',value});return value;
  });
  const local=(ctx,kind,arg)=>effect(ctx,kind,arg,(_dispatch,lease)=>applyLocal(ctx,kind,arg,lease));
  const close=async(ctx,source,markDispatch=async()=>{})=>{
   const frame=await this.inspect(client,source);if(frame.present&&!frame.ended&&!frame.processExited)throw Error('Claude 尚未退出，未关闭终端');
   if(frame.present){await ctx.assertCurrent();await markDispatch();const r=await client.killTerminal(source.terminalId);if(r?.error)throw Error(r.error);}return null;
  };
  return new Takeover({store:new JsonTakeoverStore(path.join(directory,'takeover'),{lease:(_,key,fn)=>recoveryLease(directory,key,fn)}),id:randomUUID,clock:{now:Date.now,sleep:async ms=>{await sleep(ms);if(this.closing)throw new StaleEpochError();}},
   bindings:{read:async ctx=>{await ctx.assertCurrent();const b=await read(keyFile(ctx.key));if(!b)throw Error('受管绑定丢失');return this.source(b);},switch:(ctx,arg)=>local(ctx,'switch',arg)},
   registration:{read:async(ctx,{target})=>{const row=await ctx.assertCurrent();if(row.launch?.runId===target.runId){const effect=row.effects.launch,r=await read(receiptFile({...ctx,operationId:effect?.operationId}));if(r?.status!=='applied')throw Error('目标启动尚无已确认回执');const proof=await launchProof(ctx,r,{required:true});if(proof.terminalId!==target.terminalId)throw Error('目标终端回执不符');}const a=await read(registrationPath(directory,target.terminalId)),b=await read(registrationPath(directory,target.terminalId,target.runId));if(!a||!b)return null;if(!same(a,target)||!same(b,target)||a.startId!==b.startId||a.terminalVisible!==b.terminalVisible)throw Error('两份登记不一致');return a;}},
   queue:{pause:(ctx,arg)=>local(ctx,'pause',arg),release:(ctx,arg)=>local(ctx,'release',arg)},
   cards:{read:async(ctx,{source})=>{await ctx.assertCurrent();return (await this.cards(source)).filter(({row})=>row.state==='pending'||row.invalidated&&!row.httpFinished&&ownerAlive(directory,row.owner));},invalidate:(ctx,arg)=>local(ctx,'invalidate',arg),reopenRun:(ctx,arg)=>local(ctx,'reopen',arg)},
   owner:{setSuppressed:(ctx,arg)=>local(ctx,'suppress',arg)},
   terminal:{inspect:async(ctx,{source})=>{await ctx.assertCurrent();return this.inspect(client,source);},
    write:(ctx,arg)=>effect(ctx,'write',arg,markDispatch=>withTerminalLease(directory,arg.terminalId,async()=>{
     await ctx.assertCurrent();const row=await ctx.assertCurrent();let frame=await this.inspect(client,row.source);
     if(arg.input.kind==='enter')frame=await stableExitDraft(()=>this.inspect(client,row.source),{assertCurrent:ctx.assertCurrent});
     if(!same(frame,arg)||frame.ended||!frame.present||frame.menu)throw Error('按键前终端状态已变化');
     if(arg.input.kind==='text'&&(!frame.ready||!frame.promptEmpty)||arg.input.kind==='escape'&&!frame.busy)throw Error('按键前输入框不符');
     if(arg.input.kind==='enter'&&(!frame.exitDraftStable||!Object.entries(row.effects).some(([n,e])=>n.endsWith(':exit-text')&&e.status==='done')))throw Error('没有本次退出正文回执或输入框已改变');
     const data=arg.input.kind==='text'?'\x1b[200~'+arg.input.text+'\x1b[201~':arg.input.kind==='enter'?'\r':'\x1b';
     await markDispatch();const r=await client.sendTerminalInput(arg.terminalId,{type:'input',data});if(r?.error)throw Error(r.error);return {dispatched:true};
    })),close:(ctx,{source})=>effect(ctx,'close',{source},markDispatch=>close(ctx,source,markDispatch)),
    prepareLaunch:(ctx,spec)=>!this.o.mcp?spec:locked(ctx,async lease=>{
     const b=await read(keyFile(ctx.key));if(!b||b.agentId!==spec.agentId)throw Error('MCP pending launch identity mismatch');
     if(spec.nativeMcpLaunchContext){if(spec.nativeMcpLaunchContext.openGeneration!==b.nativeMcpLaunchContext?.openGeneration)throw Object.assign(Error('MCP_UPSTREAM_UNAVAILABLE'),{code:'MCP_UPSTREAM_UNAVAILABLE'});return spec;}
     try{
      const launch=await this.o.mcp.prepareRun({...b,runId:spec.runId,state:'starting',terminalVisible:true},{lease,pending:true});
      return launch?{...spec,nativeMcpLaunchContext:launch}:spec;
     }catch(error){
      if(!this.o.mcpRunDegradable(error))throw error;
      delete b.nativeMcpLaunchContext;this.o.setMcpAvailability(b,error.code);this.log('managed-mcp-unavailable',{sessionId:ctx.key,code:error.code});await this.o.persist(keyFile(ctx.key),b);
      const next={...spec};delete next.nativeMcpLaunchContext;return next;
     }
    }),
    launch:(ctx,spec)=>effect(ctx,'launch',spec,async markDispatch=>{
     const b=await read(keyFile(ctx.key)),job=path.join(directory,'launch',spec.runId+'.json'),launchName='terminal-claude-takeover-'+spec.runId;
     if(!b||b.agentId!==spec.agentId)throw Error('启动归属不符');
     const built=await buildLaunchSpec({directory,runtime:await runtimeForBinding(directory,this.runtime,b),binding:{...b,cwd:spec.cwd,workspaceId:spec.workspaceId,launchName},runId:spec.runId,sessionId:b.claudeSessionId,effectiveOptions:spec.effectiveOptions,visible:true,terminalWorkspaceId:spec.workspaceId});
     if(spec.program!==built.program||JSON.stringify(spec.args)!==JSON.stringify(built.args))throw Error('接管启动参数与共享 LaunchSpec 不一致');
     const current=await ctx.assertCurrent();
     if(this.o.mcp&&spec.nativeMcpLaunchContext?.openGeneration!==b.nativeMcpLaunchContext?.openGeneration)throw Object.assign(Error('MCP_UPSTREAM_UNAVAILABLE'),{code:'MCP_UPSTREAM_UNAVAILABLE'});
     this.o.mcp?.attachJob(built,spec.nativeMcpLaunchContext);
     built.nativeLaunchPermit=nativeLaunchPermit(b,{operation:current.operation,epoch:ctx.epoch});
     await atomicJson(job,built);
     await ctx.assertCurrent();await markDispatch();const r=await client.createTerminal(spec.cwd,launchName,undefined,{workspaceId:spec.workspaceId,command:process.execPath,args:[path.join(import.meta.dirname,'managed-launcher.mjs'),job]});if(r.error||!r.terminal?.id)throw Error(r.error??'未获得可见终端 ID');return {terminalId:r.terminal.id,runId:spec.runId,workspaceId:spec.workspaceId,cwd:spec.cwd,visible:true};
    }),
    closeRun:(ctx,arg)=>effect(ctx,'closeRun',arg,async markDispatch=>{
     const {row,job,terminal:t,absentCertain}=await visibleRun(ctx,arg);
     if(!t){if(absentCertain)return null;throw Error('可见启动结果未知，不能确认已清理');}
     const response=await client.listTerminals();if(response.error||!Array.isArray(response.terminals))throw Error(response.error??'查询失败');
     const s={...visibleSource(row),terminalId:t.id,runId:arg.runId,terminalWorkspaceId:arg.workspaceId,terminalVisible:true},frame=await this.inspect(client,s);
     if(!frame.processExited){const b={...job,claudeSessionId:s.sessionId,terminalId:t.id};await markDispatch();await this.o.stop(client,b,response.terminals);if(b.state!=='archived')throw Error(b.error??'可见终端未退出');}
     else await close(ctx,s,markDispatch);return null;
    })},
   receipts:{read:ctx=>locked(ctx,async lease=>{
    const file=receiptFile(ctx),r=await read(file);if(!r)return {status:'unknown'};if(r.operationId!==ctx.operationId||r.key!==ctx.key)throw Error('副作用回执归属不符');if(r.status==='applied')return {status:'applied',value:r.kind==='launch'?await launchProof(ctx,r,{required:true}):r.value};
    let value;
    if(!localKinds.has(r.kind)&&r.dispatched===false)return {status:'absent'};
    if(localKinds.has(r.kind))value=await applyLocal(ctx,r.kind,r.arg,lease);
    else if(r.kind==='launch'){
     value=await launchProof(ctx,r);if(!value)return {status:'unknown'};
    }else if(r.kind==='close'){
     const f=await this.inspect(client,r.arg.source);if(f.present)return {status:'unknown'};value=null;
    }else if(r.kind==='write'){
     if(r.arg.input.kind!=='enter')return {status:'unknown'};const row=await ctx.assertCurrent(),f=await this.inspect(client,row.source);if(!f.ended&&!f.processExited)return {status:'unknown'};value={ended:true};
    }else if(r.kind==='closeRun'){
     const {terminal,absentCertain}=await visibleRun(ctx,r.arg);if(terminal||!absentCertain)return {status:'unknown'};value=null;
    }else return {status:'unknown'};
    await atomicJson(file,{...r,status:'applied',value});return {status:'applied',value};
   })},
  });
 }
 async cards(source){const dir=interactionDir(this.directory,source.runId),rows=[];for(const n of await names(dir)){if(!n.endsWith('.json'))continue;const file=path.join(dir,n),row=await read(file);if(row?.context?.runEpoch===source.runId&&row.context.terminalId===source.terminalId)rows.push({file,row});}return rows;}
}
