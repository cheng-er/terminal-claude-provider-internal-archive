// ACP terminal chat: durable delivery and read-only transcript projection.
import fs from 'node:fs';
import path from 'node:path';
import * as readline from './line-reader.mjs';
import {randomUUID} from 'node:crypto';
import {TranscriptReader,SubagentReader,subagentDirectory} from './plugin/server/reader.mjs';
import {Normalizer} from './plugin/server/parser.mjs';
import {ChangeHub} from './plugin/server/changes.mjs';
import {ReadinessBarrier} from './readiness.mjs';
import {StringDecoder} from 'node:string_decoder';
import {createLogger,acpSummary,processLogFile} from './logging.mjs';
import {emitDiagnostic} from './server/diagnostic-outlet.ts';
import {classifyError} from './server/error-classification.ts';
import {atomicJson,registrationPath,observeTranscript,hasBindingsEvidence,hasRebuildTrace,identifiesManagedSession,withRegistrationLock,writeRegistration,isSessionSwitchEnd,validRegistrationId} from './registration.mjs';
import {DaemonClient} from './sdk.mjs';
import {localEndpoint} from './readiness.mjs';
import {DeliveryQueue,terminalState,parseMessage,runtime as deliveryRuntime} from './delivery.mjs';
import {cleanPromptBody} from './prompt-text.mjs';
import {Activity} from './activity.mjs';
import {Streaming} from './streaming.mjs';
import {ManagedBridge,notice as resumeNotice} from './managed-bridge.mjs';
import {directFlag,directOpenError} from './direct-mcp.mjs';
import {inflightMcpReceipts,missingRecoveryNotice} from './recovery-access.mjs';
import {InteractionBridge,pendingInteraction} from './interactions.mjs';
import {discoverCommands,routeCommand,handleSettingsCommand,commandNotice,forwardNotice,NativeCommands} from './commands.mjs';
import {LocalOutputChoices} from './local-command.mjs';
import {legacyOperationBlocks} from './managed-run.mjs';

import {saveImages,MAX_IMAGES,MAX_IMAGE_BYTES} from './attachments.mjs';
import os from 'node:os';import {ResumeGuard,readResumePrompt,configOptions,initializeModelCatalog,providerCatalog} from './managed-contract.mjs';
import {fallbackNotice} from './hook/notify.mjs';
import {throwIfCancelled,pauseControl} from './control.mjs';
import {TitleSync} from './title-sync.mjs';
import {managedNoticeEvent,commandOwnsNotice} from './managed-notice.mjs';
import {nativeRunStatus} from './native-run-guard.mjs';
import {MCP_UPSTREAM_TIMEOUT,readMcpObservation,validMcpToolName} from './native-mcp-observation.mjs';
import {processCreated} from './process-created.mjs';
const insideInstall=(p,installDirectory)=>{const rel=path.relative(installDirectory,path.resolve(p));return rel===''||(!rel.startsWith('..')&&!path.isAbsolute(rel));};
export function resolveBridgeRegistry(explicit, runtime, installDirectory){
 return explicit?(path.isAbsolute(explicit)&&!insideInstall(explicit,installDirectory)?explicit:null):runtime?.registry??null;
}

if(import.meta.main??(process.argv[1]!==undefined&&path.resolve(process.argv[1])===import.meta.filename)){
if(!process.argv.includes(directFlag))throw Object.assign(Error('DIRECT_MCP_REQUIRED'),{code:'DIRECT_MCP_REQUIRED'});
function runtimeSettings(){
 const parent=path.dirname(import.meta.dirname),files=[];
 if(process.env.TERMINAL_CHAT_RUNTIME)files.push(process.env.TERMINAL_CHAT_RUNTIME);
 files.push(path.join(parent,'terminal-chat-state','terminal-chat-runtime.json'),path.join(parent,'terminal-chat-runtime.json'),path.join(import.meta.dirname,'terminal-chat-runtime.json'));
 for(const file of files){try{const c=JSON.parse(fs.readFileSync(file,'utf8'));if(typeof c.registry==='string'&&path.isAbsolute(c.registry)&&!insideInstall(c.registry,import.meta.dirname))return c;}catch{}}
 return null;
}
// The install directory is never a registry default: without an explicit or
// runtime-derived absolute location there is nothing to bind and nothing is written.
const runtimeConfig=runtimeSettings();
const directory=resolveBridgeRegistry(process.env.TERMINAL_CHAT_REGISTRY,runtimeConfig,import.meta.dirname);
let retiredMirror=['TERMINAL_CHAT_ID','TERMINAL_CHAT_RUN_ID','TERMINAL_CHAT_WORKSPACE'].some(name=>Boolean(process.env[name]));
let rebuildDenial=false,rebuildDiagnosticSent=false;
function reportRebuildDenial(){
 if(!rebuildDiagnosticSent){rebuildDiagnosticSent=true;emitDiagnostic('TYPE');}
}
async function rejectsOpen(sid,fresh){
 if(retiredMirror)return true;
 if(!directory||legacyOperationBlocks(directory,sid))return true;
 const agent=process.env.PASEO_AGENT_ID;
 let state,damaged=false;
 try{
  state=JSON.parse(await fs.promises.readFile(path.join(directory,'bindings.json'),'utf8'));
  damaged=state?.v!==1||!state.bindings||typeof state.bindings!=='object'||Array.isArray(state.bindings);
 }catch(error){if(error instanceof SyntaxError)damaged=true;else if(error.code!=='ENOENT')throw error;}
 if(!damaged&&state)retiredMirror=[...Object.values(state.bindings),...(state.history??[])].some(row=>row&&row.managed!==true&&
  (agent&&row.agentId===agent||sid&&row.acpSessionId===sid));
 if(!retiredMirror&&(damaged||state?.unprovenBindings===true||!state&&await hasBindingsEvidence(directory))){
  rebuildDenial=true;
  if(fresh&&state?.unprovenBindings===true&&!damaged){
   return hasRebuildTrace(directory,state.preRebuildFiles,{agentId:agent,acpSessionId:sid},reportRebuildDenial);
  }
  if(!/^terminal-[a-zA-Z0-9-]+$/.test(sid??''))return true;
  try{
   const binding=JSON.parse(await fs.promises.readFile(path.join(directory,'managed',sid+'.json'),'utf8'));
   return !identifiesManagedSession(binding,{agentId:agent,acpSessionId:sid});
  }catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return true;throw error;}
 }
 return retiredMirror;
}
const logDirectory=process.env.TERMINAL_CHAT_LOG_DIR??(process.env.TERMINAL_CHAT_LOG?path.dirname(process.env.TERMINAL_CHAT_LOG):undefined);
const logFile=processLogFile(logDirectory,'bridge',process.env.PASEO_AGENT_ID);
const sink=createLogger(logFile);
const startupEvents=[];
const startupLog=(event,details)=>startupEvents.push([event,details]);
let logReady=false;
const log=(event,details)=>{if(logReady)sink(event,details);};
log.count=(...args)=>{if(logReady)sink.count(...args);};
function enableProcessLog(ctx){
 if(retiredMirror||logReady)return;
 logReady=true;
 log('process',{terminalId:ctx?.terminalId,event:'start'});
 for(const [event,details] of startupEvents)sink(event,details);
 startupEvents.length=0;
}
let fatalExit=false;
const foregroundRecords=new Map();
function finishForeground(request){
 const file=foregroundRecords.get(request);
 if(!file)return;
 foregroundRecords.delete(request);
 try{fs.unlinkSync(file);}catch(error){if(error.code!=='ENOENT')emitDiagnostic('PROBE_FAILED');}
}
function clearForeground(){
 for(const request of foregroundRecords.keys())finishForeground(request);
}
async function flushBeforeExit(flush){
 let timer;
 try{
  const deadline=new Promise(resolve=>{timer=setTimeout(resolve,1000);});
  await Promise.race([flush(),deadline]);
 }finally{clearTimeout(timer);}
}
async function exitOnError(error,reason){
 clearForeground();
 if(fatalExit)process.exit(1);
 fatalExit=true;
 try{
  enableProcessLog();
  log('bridge-exit',{code:1,reason});
  emitDiagnostic(classifyError(error));
  await flushBeforeExit(sink.flush);
 }finally{process.exit(1);}
}
let detached=false;
process.on('message',message=>{if(message?.detach===true)detached=true;});
process.on('uncaughtException',error=>exitOnError(error,'uncaught-exception'));
process.on('unhandledRejection',error=>exitOnError(error,'unhandled-rejection'));
const nativeCommands=directory?new NativeCommands({directory,log,fetch:async(cwd,signal)=>{
 const client=new DaemonClient({url:localEndpoint(process.env.TERMINAL_CHAT_DAEMON_URL),clientId:'terminal-chat-command-list-'+randomUUID(),clientType:'cli',reconnect:{enabled:false}});
 const abort=()=>{void client.close();};signal.addEventListener('abort',abort,{once:true});
 try{if(signal.aborted)throw Error('command list cancelled');await client.connect();if(signal.aborted)throw Error('command list cancelled');const response=await client.listCommands({agentId:'draft-'+randomUUID(),draftConfig:{provider:'claude',cwd,model:'claude-opus-5-5',modeId:'default'}}),payload=response?.payload??response;if(payload?.error)throw Error(String(payload.error));return payload?.commands;}
 finally{signal.removeEventListener('abort',abort);await client.close();}
}}):null;
const resumeGuard=new ResumeGuard(readResumePrompt(process.env.TERMINAL_CHAT_PASEO_CONFIG??path.join(os.homedir(),'.paseo/config.json'),startupLog));
await initializeModelCatalog({installRoot:runtimeConfig?.paseoInstallRoot,claudePath:runtimeConfig?.claudePath,log:startupLog});
const acpFrame=message=>JSON.stringify(message).replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')+'\n';
const send=(ctx,message,callback,request)=>{
 const unanswered=ctx.requests?.byId;
 if((ctx!==currentSession||ctx.retired)&&!(staleReply(message)&&request!==undefined&&unanswered?.get(message.id)===request)){callback?.(Error('STALE_SESSION'));return;}
 if(message.method===undefined&&unanswered?.has(message.id)){
  finishForeground(unanswered.get(message.id));
  unanswered.delete(message.id);
  ctx.requests.held?.get(message.id)?.answered();
 }
 if(message.id===ctx.nativeTextPromptId&&(message.result!==undefined||message.error!==undefined))ctx.nativeTextPromptId=null;
 process.stdout.write(acpFrame(message),callback);
 if(!callback)log('out',acpSummary(message));
};
const staleAnswer=id=>({jsonrpc:'2.0',id,error:{code:-32603,message:'STALE_SESSION',data:{code:'STALE_SESSION'}}});
const staleReply=message=>JSON.stringify(message)===JSON.stringify(staleAnswer(message.id));
let transportClosed=false;
const displayNotice=(ctx,messageId,value)=>new Promise((resolve,reject)=>{
 if(transportClosed||process.stdout.destroyed){reject(Error('ACP transport closed'));return;}
 const message={jsonrpc:'2.0',method:'session/update',params:{sessionId:ctx.sessionId,update:{sessionUpdate:'agent_message_chunk',messageId,content:{type:'text',text:value}}}};
 send(ctx,message,error=>{if(error)reject(error);else{log('out',acpSummary(message));resolve();}});
});
process.stdout.on('error',error=>{transportClosed=true;currentPrompt?.controller.abort();log('transport-error',{error:String(error)});});
const result=(ctx,id,value)=>send(ctx,{jsonrpc:'2.0',id,result:value});
const lifecycleGeneration=process.env.TERMINAL_CHAT_LIFECYCLE_GENERATION??randomUUID();let lifecycleSequence=0;
const permissionKey=({requestId,questionIndex})=>requestId+':'+questionIndex;
const permissionNotice=(ctx,method,params)=>send(ctx,{jsonrpc:'2.0',method,params});
function closePermissionRun(ctx){
 for(const entry of ctx.permissionReplies.values()){
  permissionNotice(ctx,'_terminal_chat/permission_resolved',entry.binding);
  entry.resolve({outcome:{outcome:'cancelled'}});
 }
 ctx.permissionReplies.clear();
}
function requestPermission(ctx,params,sid,cardRun){
 const {_meta,toolCall,options}=params;
 const binding={sessionId:sid,runId:cardRun,requestId:_meta['terminal-chat/request-id'],questionIndex:_meta['terminal-chat/question-index']};
 if(sid!==ctx.sessionId||cardRun!==ctx.runId||transportClosed)return Promise.resolve({outcome:{outcome:'cancelled'}});
 return new Promise(resolve=>{
  ctx.permissionReplies.set(permissionKey(binding),{binding,resolve});
  permissionNotice(ctx,'_terminal_chat/permission_requested',{...binding,toolCall,options});
 });
}
function answerPermission(ctx,params){
 const pending=params&&ctx.permissionReplies.get(permissionKey(params));
 if(!pending||params.sessionId!==ctx.sessionId||params.runId!==ctx.runId||
    Object.keys(pending.binding).some(key=>pending.binding[key]!==params[key]))return;
 ctx.permissionReplies.delete(permissionKey(params));
 pending.resolve(params.result);
}
// A native durable timeline must not be replaced by M1's 300-row panel tail.
function flushTitle(ctx){if(!ctx.pendingTitle||ctx.titleUpdating||!ctx.terminalClient||!ctx.boundAgentId||!ctx.titleSync)return;const title=ctx.pendingTitle,agentId=ctx.boundAgentId,client=ctx.terminalClient,sync=ctx.titleSync;ctx.titleUpdating=true;void sync.apply(client,title).then(applied=>{if(!ctx.retired&&applied!==false&&ctx.boundAgentId===agentId&&ctx.pendingTitle===title)ctx.pendingTitle=null;}).catch(e=>log('title-update-error',{error:String(e)})).finally(()=>{if(!ctx.retired)ctx.titleUpdating=false;});}
const transcriptReader=ctx=>{const modelOwner={ctx};return Object.assign(new TranscriptReader({window:Infinity,getModel:()=>modelOwner.ctx.boundOptions?.model}),{modelOwner});};
const activeCallback=(ctx,fn)=>(...args)=>{if(!ctx.retired)return fn(...args);};
const projectionKey=ctx=>JSON.stringify([ctx.sessionId,ctx.managed?.intent?.agentId,ctx.terminalId,ctx.runId]);
const localOutputChoices=directory?new LocalOutputChoices({directory}):null;
function showLocalOutput(ctx,row){const chosen=(ctx.managed?.historyBinding||ctx.readOnlyProjection)?localOutputChoices?.read(row.id)??row:localOutputChoices?.choose(row)??row;text(ctx,row.id,chosen.text);ctx.localOutputSent.add(row.id);clearTimeout(ctx.localOutputs.get(row.id)?.timer);ctx.localOutputs.delete(row.id);}
function flushLocalOutputs(ctx,{force=false}={}){if(ctx.retired)return;for(const [id,item]of ctx.localOutputs){if(force||item.row.format==='markdown'||Date.now()-item.at>=1500){try{showLocalOutput(ctx,item.row);}catch(e){log('local-output-persist-failed',{id,error:String(e)});}}}}
const emitUpdate=(ctx,u)=>ctx.projectionOutput?ctx.projectionOutput.push(u):send(ctx,{jsonrpc:'2.0',method:'session/update',params:{sessionId:ctx.sessionId,update:u}});
const forward=(ctx,u)=>ctx.readOnlyProjection?emitUpdate(ctx,u):ctx.barrier?ctx.barrier.push(u):emitUpdate(ctx,u);
const update=(ctx,u)=>{if(ctx.readOnlyProjection){forward(ctx,u);return;}if(u.toolCallId&&ctx.streaming?.hasPending()){ctx.deferredTools.set(u.toolCallId,u);return;}if(u.toolCallId)ctx.deferredTools.delete(u.toolCallId);forward(ctx,u);};
function flushTools(ctx){if(ctx.streaming?.hasPending())return;for(const u of ctx.deferredTools.values())forward(ctx,u);ctx.deferredTools.clear();}
// Delivery cards belong exclusively to the foreground that created them.
// On load, replay frozen snapshots only; never update them from a later turn.
const recorded=(ctx,e)=>!!(e.recordId&&ctx.delivery?.state.recordMap[e.recordId]===e.id);
function replayDelivery(ctx,e){
 if(!e||ctx.replaySeen.has(e.id)||ctx.readOnlyProjection&&!e.cardSnapshot)return;
 ctx.replaySeen.add(e.id);
 const key=projectionKey(ctx);if(!ctx.projectedCards.has(key))ctx.projectedCards.set(key,new Set());ctx.projectedCards.get(key).add(e.id);
 if(ctx.loadTextSeen.has(e.id)&&!ctx.readOnlyProjection){
  const emit=ctx.delivery.emit;
  ctx.delivery.emit=u=>{if(u.sessionUpdate!=='user_message_chunk'&&u.messageId!=='flush-delivery-'+e.id)emit(u);};
  try{ctx.delivery.replayEntry(e);}finally{ctx.delivery.emit=emit;}
 }else ctx.delivery.replayEntry(e);
}
function replayCompletionsBefore(ctx,t){
 for(const entry of ctx.replayInteractionUpdates.filter(e=>e.at<=t).sort((a,b)=>a.at-b.at)){if(!ctx.replayProjectedInteractions.has(entry.update.toolCallId)){ctx.barrier?.excludeReplayWatermark(entry.update);update(ctx,entry.update);ctx.replayProjectedInteractions.add(entry.update.toolCallId);}}
 ctx.replayInteractionUpdates=ctx.replayInteractionUpdates.filter(e=>e.at>t);
}
function replayBefore(ctx,at){
 const t=Date.parse(at);if(!Number.isFinite(t))return;
 while(ctx.replayPending.length&&ctx.replayPending[0].createdAt<=t){const entry=ctx.replayPending.shift();replayCompletionsBefore(ctx,entry.createdAt);replayDelivery(ctx,entry);}
 replayCompletionsBefore(ctx,t);
}
const deliveryUpdate=(ctx,u)=>{if(!ctx.replayingCards&&!u.rawInput?.compaction&&!u.rawInput?.reconciled&&!u.rawInput?.claudeQueued&&u.sessionUpdate==='tool_call_update'&&!ctx.activity?.active?.entries.includes(u.rawInput?.messageId)&&!ctx.activity?.pending(u.rawInput?.messageId)&&!ctx.activity?.transferredId(u.rawInput?.messageId)&&!ctx.activity?.releasedId(u.rawInput?.messageId))return;forward(ctx,u);ctx.activity?.checkDelivery();};
const text=(ctx,messageId,value,user=false)=>update(ctx,{sessionUpdate:user?'user_message_chunk':'agent_message_chunk',messageId,content:{type:'text',text:value}});
function publish(ctx){
 const delta=ctx.normalizer.delta(ctx.version);ctx.version=delta.version;
 for(const row of delta.rows){
  if(ctx.replaying)replayBefore(ctx,row.at);
  if(row.localOutput){if(!ctx.localOutputSent.has(row.id)){if(localOutputChoices?.read(row.id))showLocalOutput(ctx,row);else{const pending=ctx.localOutputs.get(row.id);if(pending&&Date.now()-pending.at>=1500)flushLocalOutputs(ctx);if(!ctx.localOutputSent.has(row.id)){const timer=pending?.timer??setTimeout(()=>flushLocalOutputs(ctx),1500);ctx.localOutputs.set(row.id,{row,at:pending?.at??Date.now(),timer});flushLocalOutputs(ctx);}}}continue;}
  flushLocalOutputs(ctx,{force:true});
  if(row.kind==='compaction'){
   const entry=ctx.delivery?.findEntry(ctx.delivery?.state.recordMap[row.commandId])??ctx.delivery?.allEntries().find(e=>e.compactionRecordId===row.id.replace(/^compact:/,''));
   if(entry){if(ctx.replaying)replayDelivery(ctx,entry);continue;}
   const known=ctx.sentTools.has(row.id);ctx.sentTools.add(row.id);update(ctx,{sessionUpdate:known?'tool_call_update':'tool_call',toolCallId:row.id,title:row.title,kind:'other',status:row.status,content:[{type:'content',content:{type:'text',text:row.title}}]});continue;
  }
  if(['assistant','user','divider'].includes(row.kind)){
   if(row.kind==='assistant'&&!ctx.readOnlyProjection&&ctx.streaming?.suppress(row.id))continue;
   if(row.kind==='user'){
    const mapped=ctx.delivery?.state.recordMap[row.id];
    if(mapped){const entry=ctx.delivery.findEntry(mapped);if(ctx.readOnlyProjection&&!entry?.cardSnapshot)ctx.loadTextSeen.add(mapped);else{if(ctx.replaying)replayDelivery(ctx,entry);continue;}}
   }
   if(row.kind==='divider'&&row.text==='会话已清空'){ctx.clearPending=true;continue;}
   const id=row.kind==='assistant'?(ctx.messageIds.get(row.id.replace(/:\d+$/,''))??row.id):row.id;
   text(ctx,id,row.kind==='divider'?'\n── '+row.text+' ──\n':row.text,row.kind==='user');
   // Paseo buffers user chunks until a non-user update, even outside a turn.
   if(row.kind==='user')text(ctx,'flush-'+row.id,'');
  }
  else if(row.kind==='tool'){
   const known=ctx.sentTools.has(row.toolId);ctx.sentTools.add(row.toolId);
   const unknown=row.state==='unknown';
   const toolUpdate={sessionUpdate:known?'tool_call_update':'tool_call',toolCallId:row.toolId,
    title:row.description+(unknown?'（状态未知）':'')+(ctx.interactionCompletions.has(row.toolId)?' · '+ctx.interactionCompletions.get(row.toolId).title:''),kind:ctx.interactionCompletions.get(row.toolId)?.kind??({Bash:'execute',PowerShell:'execute',Read:'read',Edit:'edit',Write:'edit',Grep:'search',Glob:'search'})[row.name]??'other',
    status:({running:'in_progress',complete:'completed',failed:'failed',unknown:'failed'})[row.state],
    rawOutput:unknown?{message:'状态未知：没有收到工具结束记录'}:row.state==='failed'?{message:ctx.outputs.get(row.toolId)??'工具执行失败'}:undefined,
    rawInput:ctx.inputs.get(row.toolId),content:[...(ctx.interactionCompletions.get(row.toolId)?.content??[]),...(ctx.exitPlans.has(row.toolId)?[{type:'content',content:{type:'text',text:ctx.exitPlans.get(row.toolId)}}]:unknown?[{type:'content',content:{type:'text',text:'状态未知：没有收到工具结束记录'}}]:row.notificationText?[{type:'content',content:{type:'text',text:row.notificationText}}]:ctx.outputs.has(row.toolId)?[{type:'content',content:{type:'text',text:ctx.outputs.get(row.toolId)}}]:[]),...(row.subagentText?[{type:'content',content:{type:'text',text:row.subagentText}}]:[])]};
   update(ctx,toolUpdate);
   if(ctx.replaying&&ctx.interactionCompletions.has(row.toolId)&&!ctx.replayProjectedInteractions.has(row.toolId)){ctx.replayProjectedInteractions.add(row.toolId);if(!['complete','failed'].includes(row.state))update(ctx.interactionCompletions.get(row.toolId));}
  }
 }
}
function accept(ctx,record){
 if(record.isSidechain){ctx.normalizer.accept(record);return;}
 ctx.delivery?.displayRecord(record);
 ctx.delivery?.observeCompaction(record);
 if(!ctx.readOnlyProjection)ctx.activity?.record(record,{replay:ctx.replaying});
 if(ctx.replaying&&(!ctx.activity||ctx.readOnlyProjection)&&ctx.replayActivity&&record.type!=='queue-operation')ctx.replayActivity.replayRecord(record);
 if(!ctx.readOnlyProjection)ctx.streaming?.transcript(record);
 for(const u of ctx.reader.extras.observe(record)){if(u.sessionUpdate==='session_info_update')ctx.pendingTitle=u.title;if(u.sessionUpdate==='tool_call'){if(ctx.sentTools.has(u.toolCallId))continue;ctx.sentTools.add(u.toolCallId);ctx.exitPlans.set(u.toolCallId,u.rawInput.plan);}update(ctx,u);}
 if(record.type==='assistant')ctx.messageIds.set(record.uuid??record.id,record.message?.id??record.uuid??record.id);
 const blocks=Array.isArray(record.message?.content)?record.message.content:[];
 const unsupported=blocks.filter(b=>!['text','thinking','tool_use','tool_result','image'].includes(b.type)).length;
 if(unsupported)log.count('unsupported-blocks','blocks',{count:unsupported});
 for(const b of blocks){
  if(b.type==='tool_use')ctx.inputs.set(b.id,b.input);
  if(b.type==='tool_result'){
   const raw=typeof b.content==='string'?b.content:Array.isArray(b.content)?b.content.flatMap(c=>c.type==='text'?[c.text??'']:c.type==='image'?['[图片]']:[]).join('\n'):'';
   ctx.outputs.set(b.tool_use_id,new StringDecoder('utf8').write(Buffer.from(raw).subarray(0,4000)));
  }
 }
 const before=ctx.normalizer.version;ctx.normalizer.accept(record);
 if(ctx.normalizer.version===before)log.count('skipped-record',record.type,{type:record.type});
 // Auxiliary identities follow the same bounded window as the M1 tool cache.
 for(const map of [ctx.outputs,ctx.inputs,ctx.messageIds])while(map.size>1200)map.delete(map.keys().next().value);
}
async function refresh(ctx,{readOnly=false}={}){
 if(ctx.retired||!ctx.terminalId||!directory||!ctx.regFile)return false;
 try{
  if(!readOnly)ctx.streaming?.poll();
  if(!/^[a-zA-Z0-9_-]{1,128}$/.test(ctx.terminalId))throw Error('终端绑定无效');
  const reg=JSON.parse(await fs.promises.readFile(ctx.regFile,'utf8'));
  if(ctx.retired)return false;
  if(reg.v!==1||reg.terminalId!==ctx.terminalId||!reg.sessionId||!path.isAbsolute(reg.transcriptPath)||reg.managedAgentId!==ctx.managed.intent?.agentId||reg.managedSessionId!==ctx.managed.sid)throw Error('登记文件无效或工作区身份不符');
  if(readOnly&&(reg.runId!==ctx.runId||reg.managedAgentId!==ctx.managed.intent.agentId||reg.managedSessionId!==ctx.managed.sid))throw Error('终端历史登记身份不符');
  ctx.delivery?.observeInputRegistration?.(reg);
  if(!readOnly)await ctx.interactions?.poll();
  if(ctx.retired)return false;
  if(!readOnly&&reg.managedAgentId&&reg.terminalVisible!==true){const dir=path.join(directory,'notifications',ctx.runId);let names=[];try{names=fs.readdirSync(dir);}catch(e){if(e.code!=='ENOENT')throw e;}for(const name of names){if(!/^[a-f0-9-]+\.json$/i.test(name))continue;const n=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));if(ctx.notificationSeen.has(n.id))continue;ctx.notificationSeen.add(n.id);if(n.terminalId===ctx.terminalId&&n.runId===ctx.runId&&n.sessionId===reg.sessionId&&!pendingInteraction(directory,ctx.runId))text(ctx,'fallback-permission-'+n.id,fallbackNotice);fs.unlinkSync(path.join(dir,name));}while(ctx.notificationSeen.size>2000)ctx.notificationSeen.delete(ctx.notificationSeen.values().next().value);}
  const sessions=reg.sessions??[{sessionId:reg.sessionId,transcriptPath:reg.transcriptPath}];
  const current=ctx.reader.current;
  const index=current?sessions.findIndex(s=>s.sessionId===current.sessionId&&s.transcriptPath===current.path):0;
  let count=0;
  for(const session of sessions.slice(Math.max(index,0))){
   const pendingFirstWrite=ctx.delivery?.state.entries.some(e=>e.sessionId===session.sessionId&&e.awaitingTranscript&&['writing','verifying'].includes(e.state)&&Date.now()<e.verifyDeadline);
   if(pendingFirstWrite){try{await fs.promises.stat(session.transcriptPath);}catch(e){if(ctx.retired)return false;if(e.code==='ENOENT')continue;throw e;}}
   if(ctx.retired)return false;
   const switching=ctx.reader.current&&(ctx.reader.current.sessionId!==session.sessionId||ctx.reader.current.path!==session.transcriptPath);
   const polled=await pollReader(ctx,ctx.reader,{...session,userPromptSeen:session.userPromptSeen||(session.sessionId===reg.sessionId&&reg.userPromptSeen)});if(ctx.retired)return false;count+=polled.records.length;
   if(!readOnly&&!polled.waiting&&!session.snapshotEmpty)await observeTranscript(directory,reg,session,()=>!ctx.retired);
   if(ctx.retired)return false;
   // Auxiliary reads must never discard main records whose cursor advanced.
   let children;
   try{children=await pollReader(ctx,ctx.childReader,session);}
   catch(e){if(ctx.retired)return false;const warnings=[];ctx.childReader.warn(subagentDirectory(session.transcriptPath),e,warnings);children={agents:[],warnings};}
   if(ctx.retired)return false;
   let childrenAccepted=false;
   const acceptChildren=()=>{if(childrenAccepted)return;childrenAccepted=true;for(const child of children.agents){ctx.normalizer.acceptSubagent(null,child);publish(ctx);for(const record of child.records){ctx.normalizer.acceptSubagent(record,child);publish(ctx);}count+=child.records.length;}};
   const boundary=()=>{ctx.normalizer.endUnresolved();publish(ctx);ctx.normalizer.segment++;ctx.normalizer.subagents.agents.clear();text(ctx,'segment-'+ctx.normalizer.segment,ctx.clearPending?'\n── 会话已清空并切换 ──\n':'\n── 会话已切换 ──\n');ctx.clearPending=false;};
   // Buffer history before parent declarations, as native sidechain replay does.
   // Completed parent cards can leave the ordinary window later in this pass.
   if(!polled.rotated||!switching)acceptChildren();
   for(let i=0;i<polled.records.length;i++){
    if(polled.rotated&&switching&&i===polled.previousCount){boundary();acceptChildren();}
    accept(ctx,polled.records[i]);publish(ctx);
   }
   if(polled.rotated&&switching&&polled.records.length===polled.previousCount)boundary();
   acceptChildren();
   ctx.publishedCursor=projectionCursor(ctx);
   for(const w of children.warnings)log('warning',{warning:w});
   for(const w of polled.warnings)log.count('warning',String(w).replace(/\d+/g,'#'),{warning:w});
  }
  publish(ctx);flushLocalOutputs(ctx,{force:ctx.replaying});if(!readOnly){flushTools(ctx);flushTitle(ctx);ctx.streaming?.drainLifecycle();}
  if(reg.ended&&!isSessionSwitchEnd(reg.endReason)&&!ctx.registration?.ended){ctx.normalizer.endUnresolved();publish(ctx);text(ctx,'terminal-ended','终端已结束');}
  ctx.registration=reg;ctx.warning=null;
  if(!readOnly)ctx.hub?.watch([directory,path.dirname(ctx.regFile),path.dirname(reg.transcriptPath),subagentDirectory(reg.transcriptPath),path.join(directory,'streams'),...(ctx.runId?[path.join(directory,'interactions',ctx.runId)]:[])]);
  return count>0;
 }catch(e){
  if(ctx.retired)return false;
  const message='无法读取终端会话：'+(e.code??e.message);
  if(ctx.warning!==message){ctx.warning=message;text(ctx,'warning-'+randomUUID(),message);log('warning',message);}
  return false;
 }
}
function pollReader(ctx,target,session){
 const task=target.poll(session);
 let tasks=ctx.readerTasks.get(target);
 if(!tasks){tasks=new Set();ctx.readerTasks.set(target,tasks);}
 tasks.add(task);
 return task.finally(()=>{
  if(ctx.retired)return;
  tasks.delete(task);
  if(!tasks.size)ctx.readerTasks.delete(target);
 });
}
function registrationSessions(reg){
 return Array.isArray(reg?.sessions)?reg.sessions:reg?.sessionId&&reg.transcriptPath?[{sessionId:reg.sessionId,transcriptPath:reg.transcriptPath}]:[];
}
function cursorSnapshot(value){
 const current=value?.current;
 return current?{path:current.path,sessionId:current.sessionId,identity:current.identity,offset:current.offset,maxBytes:current.maxBytes}:null;
}
function projectionCursor(ctx){
 const main=cursorSnapshot(ctx.reader);
 if(!main)return null;
 return {main,childSession:ctx.childReader.session,children:[...ctx.childReader.readers].map(([id,reader])=>[id,cursorSnapshot(reader)])};
}
async function restoreCursor(ctx,target,cursor){
 if(!cursor||ctx.retired)return;
 const handle=await fs.promises.open(cursor.path,'r').catch(error=>{if(error.code!=='ENOENT'&&!ctx.retired)throw error;});
 if(!handle)return;
 let installed=false;
 try{
  if(ctx.retired)return;
  const stat=await handle.stat();
  if(ctx.retired)return;
  const identity=[stat.dev,String(stat.ino),stat.birthtimeMs].join(':');
  if(!stat.isFile()||identity!==cursor.identity||stat.size<cursor.offset)return;
  target.current={...cursor,handle};
  installed=true;
 }finally{if(!installed)await handle.close();}
}
async function resetProjection(ctx){
 const oldReader=ctx.reader,oldChildReader=ctx.childReader;
 ctx.reader=transcriptReader(ctx);ctx.childReader=new SubagentReader();ctx.normalizer=new Normalizer();ctx.version=0;
 ctx.publishedCursor=null;
 for(const item of ctx.localOutputs.values())clearTimeout(item.timer);ctx.localOutputs.clear();ctx.localOutputSent.clear();ctx.sentTools.clear();ctx.outputs.clear();ctx.inputs.clear();ctx.messageIds.clear();ctx.exitPlans.clear();
 await Promise.all([oldReader.close(),oldChildReader.close()]);
}
async function restoreProjectionCursor(ctx,snapshot){
 const cursor=snapshot.main;
 await restoreCursor(ctx,ctx.reader,cursor);
 if(ctx.retired)return false;
 if(ctx.reader.current){
  ctx.childReader.session=snapshot.childSession;
  for(const [id,childCursor] of snapshot.children){
   const child=transcriptReader(ctx);
   await restoreCursor(ctx,child,childCursor);
   if(ctx.retired){await child.close();return false;}
   if(child.current)ctx.childReader.readers.set(id,child);
  }
 }
 return !ctx.retired;
}

async function adoptLoadProjection(ctx,sessions){
 const view=ctx.loadProjection;
 if(!view)return true;
 ctx.loadProjection=null;
 const snapshot=view.publishedCursor,cursor=snapshot?.main;
 if(!cursor||projectionKey(view)!==projectionKey(ctx)||!sessions.some(item=>item.sessionId===cursor.sessionId&&item.transcriptPath===cursor.path))return true;
 await resetProjection(ctx);
 if(ctx.retired||!await restoreProjectionCursor(ctx,snapshot))return false;
 if(!ctx.reader.current)return true;
 const {normalizer,version,outputs,inputs,sentTools,messageIds,localOutputSent,exitPlans,clearPending}=view;
 Object.assign(ctx,{normalizer,version,outputs,inputs,sentTools,messageIds,localOutputSent,exitPlans,clearPending,publishedCursor:snapshot});
 ctx.reader.extras=view.reader.extras;view.reader.modelOwner.ctx=ctx;
 return true;
}

async function bind(ctx,sid){
 if(ctx.retired)return false;
 let nextReg=null;
 try{nextReg=JSON.parse(await fs.promises.readFile(ctx.regFile,'utf8'));}catch(error){if(ctx.retired)return false;log('registration-read-error',{code:error.code??'INVALID_JSON'});}
 if(ctx.retired)return false;
 const owner=ctx.projectedOwner;
 const sessions=registrationSessions(nextReg);
 const valid=sessions.length>0&&nextReg?.v===1&&nextReg.terminalId===ctx.terminalId&&nextReg.runId===ctx.runId&&nextReg.managedAgentId===ctx.managed?.intent?.agentId&&nextReg.managedSessionId===sid;
 const snapshot=ctx.loadProjection?.publishedCursor??projectionCursor(ctx)??ctx.cursorHandoff;
 const cursor=snapshot?.main;
 const continuous=!!(valid&&ctx.projectedSid===sid&&owner?.sid===sid&&owner.agentId===ctx.managed.intent.agentId&&cursor&&sessions.some(item=>item.sessionId===cursor.sessionId&&item.transcriptPath===cursor.path));
 const preserve=continuous&&owner.terminalId===ctx.terminalId&&owner.runId===ctx.runId&&ctx.reader.current;
 if(!preserve)ctx.interactionCompletions.clear();
 ctx.interactions?.close();ctx.interactions=null;closePermissionRun(ctx);
 for(const item of ctx.deferredTools.values())emitUpdate(ctx,item);
 ctx.deferredTools.clear();ctx.streaming=null;ctx.replaying=false;ctx.replayingCards=false;ctx.replaySeen=new Set();ctx.replayPending=[];ctx.replayInteractionUpdates=[];ctx.replayProjectedInteractions.clear();
 await ctx.activity?.close();if(ctx.retired)return false;ctx.activity=null;
 await ctx.delivery?.close();if(ctx.retired)return false;await ctx.terminalClient?.close();if(ctx.retired)return false;ctx.terminalClient=null;
 await ctx.hub?.close();if(ctx.retired)return false;await ctx.barrier?.close();if(ctx.retired)return false;
 if(!preserve){
  await resetProjection(ctx);if(ctx.retired)return false;
  ctx.cursorHandoff=snapshot;
  if(continuous&&!ctx.loadProjection){
   if(!await restoreProjectionCursor(ctx,snapshot))return false;
  }
 }
 ctx.registration=null;ctx.warning=null;ctx.clearPending=false;
 ctx.sessionId=sid;
 ctx.pendingTitle=null;ctx.boundAgentId=null;ctx.titleSync=null;
 if(!valid){ctx.loadProjection=null;return false;}
 if(!await connectRun(ctx,sid)||ctx.retired)return false;
 if(ctx.loadProjection&&(!await adoptLoadProjection(ctx,sessions)||ctx.retired))return false;
 // I5: turns from the previous bridge process are gone. Never deliver their
 // unwritten entries; surface one visible notice instead.
 const formal=process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1';
 const guardedUpdate=activeCallback(ctx,value=>update(ctx,value));
 const restarted=formal?0:ctx.delivery.cancelQueued('对话程序重启');
 ctx.delivery.freezeWritten(ctx.delivery.state.entries.map(e=>e.id));
 ctx.activity=new Activity({queue:ctx.delivery,formal:process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1',lifecycle:event=>{if(!ctx.retired&&process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1')send(ctx,{jsonrpc:'2.0',method:'_terminal_chat/turn',params:{...event,generation:lifecycleGeneration,sequence:++lifecycleSequence}});},result:activeCallback(ctx,(id,stopReason)=>result(ctx,id,{stopReason})),fail:activeCallback(ctx,(id,error)=>send(ctx,{jsonrpc:'2.0',id,error:{code:-32001,message:error.type+': '+error.message,data:{type:error.type}}})),emit:guardedUpdate,log});
 ctx.streaming=new Streaming({directory,terminalId:ctx.terminalId,runId:ctx.runId,emit:guardedUpdate,activity:ctx.activity,log});ctx.streaming.poll({replay:true});
 const loadHandoff=ctx.projectedOwner?.sid===sid&&ctx.projectedOwner.agentId===ctx.managed.intent.agentId&&ctx.projectedOwner.terminalId===ctx.terminalId&&ctx.projectedOwner.runId===ctx.runId;
 if(loadHandoff){for(const id of ctx.loadSeen)ctx.replaySeen.add(id);for(const id of ctx.projectedCards.get(projectionKey(ctx))??[])ctx.replaySeen.add(id);}else ctx.loadTextSeen.clear();
 if(loadHandoff&&ctx.replayActivity?.recoveryRecord&&formal)ctx.activity.recoveryRecord=ctx.replayActivity.recoveryRecord;
 ctx.replayPending=ctx.delivery.allEntries().filter(e=>!recorded(ctx,e)).sort((a,b)=>(a.createdAt??0)-(b.createdAt??0));
 ctx.replayingCards=true;ctx.replaying=true;
 try{await refresh(ctx);}
 finally{
  // Recorded entries were emitted at their user row. Whatever never matched a
  // transcript row goes last; undated leftovers keep queue order.
  const tailEntries=ctx.retired?[]:[...ctx.replayPending,...ctx.delivery.allEntries().filter(e=>!ctx.replaySeen.has(e.id))].filter((e,i,a)=>a.findIndex(x=>x.id===e.id)===i).sort((a,b)=>(a.createdAt??0)-(b.createdAt??0));
  for(const e of tailEntries){replayCompletionsBefore(ctx,e.createdAt??-Infinity);replayDelivery(ctx,e);}
  if(!ctx.retired){ctx.replayPending=[];if(loadHandoff)for(const id of ctx.replaySeen)ctx.loadSeen.add(id);replayCompletionsBefore(ctx,Infinity);ctx.replayInteractionUpdates=[];ctx.replayProjectedInteractions.clear();ctx.replaying=false;ctx.replayingCards=false;}
 }
 if(ctx.retired)return false;
 ctx.streaming.finishReplay();
 if(ctx.retired)return false;
 if(formal){const frame=await ctx.delivery.inspect();if(ctx.retired)return false;ctx.activity.recover(ctx.streaming.recoveryActivity(),frame);}
 if(restarted)text(ctx,'restart-cancelled-'+randomUUID(),`重启前有 ${restarted} 条消息没有送出，已取消，请重新发送。`);
 ctx.delivery.kick();
 ctx.hub=new ChangeHub(()=>refresh(ctx),{interval:1000,coalesce:20,watch:process.env.TERMINAL_CHAT_NO_WATCH!=='1'});ctx.hub.watch([directory]);ctx.hub.start();
 update(ctx,ctx.commands.update);
 ctx.projectedSid=sid;ctx.projectedOwner={sid,agentId:ctx.managed.intent.agentId,terminalId:ctx.terminalId,runId:ctx.runId};
 ctx.loadSeen.clear();ctx.loadTextSeen.clear();ctx.replayActivity=null;ctx.cursorHandoff=null;
 return true;
}
async function connectRun(ctx,sid){
 if(ctx.retired)return false;
 const owner=ctx.managed,boundTerminal=ctx.terminalId,boundRun=ctx.runId,boundRegFile=ctx.regFile;
 const currentRun=()=>!ctx.retired&&ctx.terminalId===boundTerminal&&ctx.runId===boundRun;
 let registration;
 if(directory&&boundTerminal&&boundRegFile){
  try{registration=JSON.parse(await fs.promises.readFile(boundRegFile,'utf8'));}catch{}
  if(ctx.retired)return false;
 }
 if(registration?.v!==1||registration.terminalId!==boundTerminal||boundRun&&registration.runId!==boundRun||registration.managedAgentId!==owner.intent?.agentId||registration.managedSessionId!==sid){
  // No terminal binding: no queue, no files, no daemon connection.
  ctx.delivery=null;ctx.activity=null;ctx.streaming=null;ctx.registration=null;ctx.barrier=null;return false;
 }
 await withRegistrationLock(directory,boundTerminal,async()=>{
  if(ctx.retired)return;
  const reg=JSON.parse(await fs.promises.readFile(boundRegFile,'utf8'));
  if(ctx.retired)return;
  const current=JSON.parse(await fs.promises.readFile(registrationPath(directory,boundTerminal),'utf8'));
  if(ctx.retired)return;
  if(reg.runId===boundRun&&current.runId===reg.runId&&current.managedAgentId===owner.intent.agentId&&current.managedSessionId===sid)await writeRegistration(directory,{...current,acpSessionId:sid});
 });
 if(ctx.retired)return false;
 const cardRun=ctx.runId;
 permissionNotice(ctx,'_terminal_chat/permission_bind',{sessionId:sid,runId:cardRun});
 ctx.interactions=new InteractionBridge({directory,terminalId:ctx.terminalId,runId:ctx.runId,sessionId:sid,requestPermission:params=>currentRun()?requestPermission(ctx,params,sid,cardRun):Promise.resolve({outcome:{outcome:'cancelled'}}),withdrawPermission:async row=>{
  if(!currentRun())return;
  const binding={sessionId:sid,runId:cardRun,requestId:row.id,questionIndex:row.questionIndex};
  const key=permissionKey(binding),pending=ctx.permissionReplies.get(key);
  if(!pending||pending.binding.sessionId!==sid||pending.binding.runId!==cardRun)return;
  ctx.permissionReplies.delete(key);
  permissionNotice(ctx,'_terminal_chat/permission_resolved',binding);
  pending.resolve({outcome:{outcome:'cancelled'}});
 },emit:(u,meta)=>{if(!currentRun())return;if(meta?.completion&&u.sessionUpdate==='tool_call_update')ctx.interactionCompletions.set(u.toolCallId,u);if(ctx.replaying&&meta?.completion)ctx.replayInteractionUpdates.push({update:u,at:meta?.at??-Infinity});else update(ctx,u);},log});
 const commandCwd=registration.cwd;
 const hidden=registration.terminalVisible!==true&&owner.runtime.hiddenTerminal!==false;
 const fallbackCommands=await discoverCommands({homeDir:os.homedir(),cwd:commandCwd,managed:hidden});
 if(ctx.retired)return false;
 ctx.commands=nativeCommands&&commandCwd?nativeCommands.open(commandCwd,{fresh:ctx.freshCommands,fallback:fallbackCommands,onUpdate:(u,next)=>{if(!ctx.retired&&ctx.sessionId===sid&&!transportClosed){ctx.commands=next;update(ctx,u);}}}):fallbackCommands;ctx.freshCommands=false;
 const agentId=ctx.managed.intent.agentId;
 ctx.boundAgentId=agentId;
 if(agentId){ctx.titleSync=new TitleSync({directory,agentId,log});await ctx.titleSync.ready;}
 if(ctx.retired)return false;
 ctx.barrier=new ReadinessBarrier({agentId,url:process.env.TERMINAL_CHAT_DAEMON_URL??process.env.TERMINAL_MIRROR_DAEMON_URL,emit:activeCallback(ctx,value=>emitUpdate(ctx,value)),log,keepAlive:true,userReplaySuppressed:()=>ctx.nativeTextPromptId!==null,timeoutMs:Math.min(10000,Math.max(25,Number(process.env.TERMINAL_CHAT_READY_TIMEOUT_MS??10000)))});
 await ctx.barrier.prepare();
 if(ctx.retired)return false;
 ctx.terminalClient=ctx.barrier.observation?.client??null;
 const boundTerminalId=ctx.terminalId,boundRunId=ctx.runId;
 let inputBinding;
 const connectionEvidence=new WeakMap();
 ctx.delivery=new DeliveryQueue({directory,terminalId:ctx.terminalId,runId:ctx.runId,managed:hidden,log,emit:activeCallback(ctx,value=>deliveryUpdate(ctx,value)),
  echo:()=>{if(!currentRun())throw Error('STALE_SESSION');return inputBinding.client.captureTerminal(boundTerminalId,{stripAnsi:true});},
  inputInvalidated:()=>{
   if(ctx.retired||inputBinding?.invalidated||ctx.terminalId!==boundTerminalId||ctx.runId!==boundRunId||ctx.terminalClient!==inputBinding?.client||ctx.terminalClient?.isConnected===false)return true;
   if(inputBinding?.connection.losses!==inputBinding?.losses)return true;
   // refresh has already observed this record; never read registration here.
   const r=ctx.registration;
   return r&&r!==inputBinding?.observedRegistration&&(r.terminalId!==boundTerminalId||r.runId!==boundRunId||r.sessionId!==inputBinding?.sessionId||r.transcriptPath!==inputBinding?.transcriptPath||r.ended&&!isSessionSwitchEnd(r.endReason));
  },
  inspect:async()=>{
   if(!currentRun())throw Error('STALE_SESSION');
   // Activity shares inspect. An in-flight input unit keeps its original binding;
   // concurrent polls must neither capture again nor replace its loss baseline.
   if(ctx.delivery?.state.entries.some(e=>e.state==='writing'))return {ready:false,reason:'writing'};
   const reg=JSON.parse(await fs.promises.readFile(ctx.regFile,'utf8'));
   if(!currentRun())throw Error('STALE_SESSION');
   if(reg.v!==1||reg.terminalId!==ctx.terminalId||(ctx.runId&&reg.runId!==ctx.runId)||reg.managedAgentId!==ctx.managed.intent?.agentId||reg.managedSessionId!==ctx.managed.sid)throw Error('写入登记身份无效');
   if(reg.ended)return {ready:false,reason:isSessionSwitchEnd(reg.endReason)?'正在切换会话':'ended'};
   if(pendingInteraction(directory,ctx.runId))return {ready:false,reason:'请先处理上面的审批或提问，处理完会自动发送；如果直接在对话里发新消息，上面的卡片可能会被取消'};
   if(!ctx.terminalClient){
    const {terminalId}=ctx;
    let candidate;
    {
     let terminalClient=null;
   if(!terminalClient){const c=new DaemonClient({url:localEndpoint(process.env.TERMINAL_CHAT_DAEMON_URL),clientId:'terminal-chat-delivery-'+terminalId,clientType:'cli',reconnect:{enabled:false}});try{await c.connect();terminalClient=c;}catch(e){await c.close();throw e;}}
     candidate=terminalClient;
    }
    if(!currentRun()){await candidate.close();throw Error('STALE_SESSION');}
    if(!ctx.terminalClient)ctx.terminalClient=candidate;
    else{
     await candidate.close();
     if(!currentRun())throw Error('STALE_SESSION');
    }
   }
   const {terminals}=await ctx.terminalClient.listTerminals();if(!currentRun())throw Error('STALE_SESSION');const present=terminals.some(t=>t.id===ctx.terminalId&&(!t.workspaceId||t.workspaceId===reg.workspaceId));
   if(!present)return {ready:false,reason:'ended'};
   const capture=await ctx.terminalClient.captureTerminal(ctx.terminalId,{stripAnsi:true});
   if(!currentRun())throw Error('STALE_SESSION');
   // An inspect already awaiting RPCs can finish after paste. Keep the binding
   // fixed for the whole writing unit, including its latched loss evidence.
   if(ctx.delivery?.state.entries.some(e=>e.state==='writing'))return {ready:false,reason:'writing'};
   let connection=connectionEvidence.get(ctx.terminalClient);
   if(!connection){connection={losses:0};connectionEvidence.set(ctx.terminalClient,connection);ctx.terminalClient.subscribeConnectionStatus?.(state=>{if(state.status!=='connected')connection.losses++;});}
   inputBinding={client:ctx.terminalClient,connection,losses:connection.losses,sessionId:reg.sessionId,transcriptPath:reg.transcriptPath,observedRegistration:ctx.registration};
   return {...terminalState({lines:capture.lines,present}),lines:capture.lines,sessionId:reg.sessionId,transcriptPath:reg.transcriptPath,awaitingTranscript:!reg.userPromptSeen&&reg.sessions?.some(s=>s.sessionId===reg.sessionId&&s.transcriptPath===reg.transcriptPath&&s.awaitingTranscript&&!s.userPromptSeen)===true};
  },
  write:async(target,data)=>{if(!currentRun()||target!==ctx.terminalId)throw Error('终端写入绑定不符');ctx.terminalClient.sendTerminalInput(ctx.terminalId,{type:'input',data});}
 });
 ctx.delivery.canCloseMenu=()=>!ctx.retired&&!pendingInteraction(directory,ctx.runId)&&!ctx.activity?.active?.busySeen;
 ctx.delivery.observeInputRegistration=r=>{if(!ctx.retired&&inputBinding&&(r.terminalId!==boundTerminalId||r.runId!==boundRunId||r.sessionId!==inputBinding.sessionId||r.transcriptPath!==inputBinding.transcriptPath||r.ended&&!isSessionSwitchEnd(r.endReason)))inputBinding.invalidated=true;};
 return true;
}

const managedRuntime=process.env.TERMINAL_CHAT_RUNTIME;
const makeManaged=()=>directory&&managedRuntime?new ManagedBridge({directory,runtimeFile:managedRuntime,log,directMcp:process.argv.includes(directFlag)}):null;
function makeSession(sessionId,managed=makeManaged()){
 const ctx={
  sessionId,managed,retired:false,bound:false,managedPolling:false,managedOpening:false,freshCommands:false,
  sessionWork:Promise.resolve(),requests:{pending:null},
  nativeTextPromptId:null,permissionReplies:new Map(),deferredTools:new Map(),
  childReader:new SubagentReader(),normalizer:new Normalizer(),version:0,readerTasks:new Map(),
  localOutputs:new Map(),localOutputSent:new Set(),sentTools:new Set(),outputs:new Map(),inputs:new Map(),messageIds:new Map(),exitPlans:new Map(),
  clearPending:false,projectedSid:null,projectedOwner:null,projectedCards:new Map(),loadSeen:new Set(),loadTextSeen:new Set(),
  cursorHandoff:null,publishedCursor:null,readOnlyProjection:false,replayActivity:null,
  replaying:false,replayingCards:false,replaySeen:new Set(),replayPending:[],replayInteractionUpdates:[],replayProjectedInteractions:new Set(),
  interactionCompletions:new Map(),notificationSeen:new Set(),
  noticeInFlight:new Set(),mcpWaitNotices:new Set(),mcpTimeoutNotices:new Set(),mcpTimeoutCheckAt:0
 };
 ctx.reader=transcriptReader(ctx);
 return ctx;
}
let currentSession=makeSession(),managedTimer;
function switchSession(ctx,next){
 for(const item of ctx.deferredTools.values())emitUpdate(ctx,item);
 closePermissionRun(ctx);
 ctx.retired=true;
 ctx.interactions?.close();
 for(const item of ctx.localOutputs.values())clearTimeout(item.timer);
 const close=async(value,tasks)=>{
  try{if(tasks?.size)await Promise.allSettled(tasks);await value?.close();}
  catch(error){log('old-session-close-error',{error:String(error)});}
 };
 for(const value of [ctx.hub,ctx.activity,ctx.delivery,ctx.barrier,ctx.terminalClient,ctx.reader,ctx.childReader])void close(value,ctx.readerTasks.get(value));
 currentSession=next;
 return next;
}
function selectRun(ctx,binding){
 const {terminalId,runId,effectiveOptions}=binding;
 const previous=ctx.runId?ctx:ctx.projectedOwner;
 if(previous&&(previous.runId!==runId||previous.terminalId!==terminalId)){
  const next=makeSession(ctx.sessionId,ctx.managed);
  next.projectedSid=ctx.projectedSid;
  next.projectedOwner=ctx.projectedOwner;
  next.cursorHandoff=ctx.publishedCursor??ctx.cursorHandoff;
  next.freshCommands=ctx.freshCommands;
  next.nativeTextPromptId=ctx.nativeTextPromptId;
  next.requests=ctx.requests;
  ctx.successor=next;
  ctx=switchSession(ctx,next);
  for(const record of ctx.requests.held?.values()??[])if(record.owner.retired)record.retire();
 }
 ctx.terminalId=terminalId;ctx.runId=runId;ctx.regFile=registrationPath(directory,terminalId,runId);ctx.boundOptions=effectiveOptions;
 return ctx;
}
async function deliverManagedNotice(ctx,binding,suffix=''){
 if(ctx.retired)return false;
 const owner=ctx.managed;
 const event=managedNoticeEvent(binding);
 if(!event||ctx.managed.intent.noticeAck===event.id||ctx.noticeInFlight.has(event.id))return false;
 ctx.noticeInFlight.add(event.id);
 try{
  // Go through the transport callback, not a readiness buffer: an enqueued
  // update is not evidence of display. No ack is saved on a failed write.
  await displayNotice(ctx,'managed-notice-'+event.id,event.text+suffix);
  if(ctx.retired)return false;await owner.acknowledgeNotice(event.id,()=>!ctx.retired);return !ctx.retired;
 }finally{if(!ctx.retired)ctx.noticeInFlight.delete(event.id);}
}
function mcpCallLabel(row){
 if(row.rpcMethod==='initialize')return 'Paseo initialize';
 if(row.rpcMethod==='tools/list')return 'Paseo tools/list';
 try{const name=readMcpObservation(directory,row)?.toolName;if(validMcpToolName(name))return name;}
 catch(error){log('paseo-mcp-observation-read-error',{code:error.code??'INVALID_MCP_OBSERVATION'});}
 return row.rpcMethod==='tools/call'?'Paseo 工具（名称不可用）':'Paseo MCP 请求';
}
function announceMcpWait(ctx,action,row){
 if(!row&&ctx.managed?.sid&&ctx.runId){
  try{row=inflightMcpReceipts(directory,ctx.managed.sid).find(item=>item.runId===ctx.runId&&item.agentId===ctx.managed.intent?.agentId);}
  catch(error){log('paseo-mcp-wait-read-error',{code:error.code??'INVALID_MCP_RECEIPT'});return;}
 }
 if(!row)return;
 const id='mcp-wait-'+action+'-'+row.attemptId;
 if(ctx.mcpWaitNotices.has(id))return;
 ctx.mcpWaitNotices.add(id);
 const label=mcpCallLabel(row);
 text(ctx,id,action==='停止'? `终端正在停止本轮，Paseo 仍在等待 ${label} 返回并记下结果。请勿重复调用。`:`正在等待 ${label} 返回并结算，之后才能重启终端。请勿重复调用。`);
}
async function showMcpTimeouts(ctx,{replay=false}={}){
 if(ctx.retired)return;
 const owner=ctx.managed;
 if(!replay&&Date.now()<ctx.mcpTimeoutCheckAt)return;
 ctx.mcpTimeoutCheckAt=Date.now()+1000;
 const rows=nativeRunStatus({directory,sessionId:ctx.managed.sid});
 for(const row of rows){
  if(ctx.retired)return;
  if(row.agentId!==owner.intent.agentId||row.channel!=='mcp'||row.phase!=='unknown'||row.errorCode!==MCP_UPSTREAM_TIMEOUT||ctx.mcpTimeoutNotices.has(row.attemptId))continue;
  await displayNotice(ctx,'paseo-mcp-timeout-'+row.attemptId,`Paseo 调用 ${mcpCallLabel(row)} 于 ${row.startedAt} 发起。已超过等待上限，结果尚未确认。请在 Paseo 按工具和发起时间核对实际结果（如创建子任务，请检查父会话下的子任务）。核对前请勿重试。核对结果后如需重启终端或切换模式，请联系维护处理。`);
  if(ctx.retired)return;ctx.mcpTimeoutNotices.add(row.attemptId);
 }
}
async function replayManagedHistory(ctx,binding){
 await replayLoadHistory(ctx,binding);
 if(ctx.retired)return;
 await showMcpTimeouts(ctx,{replay:true});
}
async function replayLoadHistory(ctx,binding){
 if(ctx.retired||ctx.delivery)return;
 if(!validRegistrationId(binding?.terminalId)||!validRegistrationId(binding?.runId))return;
 const {terminalId,runId,effectiveOptions}=binding,{sid,intent}=ctx.managed,agentId=intent?.agentId;
 const owner={sid,agentId,terminalId,runId};
 const sameOwner=ctx.projectedOwner?.sid===sid&&ctx.projectedOwner.agentId===agentId&&ctx.projectedOwner.terminalId===terminalId&&ctx.projectedOwner.runId===runId;
 if(sameOwner&&(ctx.loadProjection||ctx.reader.current))return;
 const candidate=registrationPath(directory,terminalId,runId);
 let ledger;
 try{ledger=JSON.parse(await fs.promises.readFile(path.join(directory,'delivery',binding.runId+'.json'),'utf8'));}
 catch(error){if(ctx.retired)return;if(error.code!=='ENOENT')throw error;ledger={v:1,terminalId:binding.terminalId,runId:binding.runId,entries:[],recordMap:{}};}
 if(ctx.retired)return;
 if(ledger.v!==1||ledger.terminalId!==binding.terminalId||ledger.runId!==binding.runId||!Array.isArray(ledger.entries))throw Error('DELIVERY_IDENTITY_INVALID');
 let archived=[];
 try{const archive=JSON.parse(await fs.promises.readFile(path.join(directory,'delivery-replay',binding.runId+'.json'),'utf8'));if(!Array.isArray(archive.entries))throw Error('DELIVERY_ARCHIVE_INVALID');archived=archive.entries;}
 catch(error){if(ctx.retired)return;if(error.code!=='ENOENT')throw error;}
 if(ctx.retired)return;
 const entries=[...archived,...ledger.entries],byId=id=>entries.find(e=>e.id===id);
 const view=makeSession(ctx.sessionId,{sid,intent:{agentId}});
 Object.defineProperty(view,'retired',{get:()=>ctx.retired});
 Object.assign(view,{terminalId,runId,regFile:candidate,boundOptions:effectiveOptions,projectionOutput:[],readOnlyProjection:true,replaying:true,replayingCards:true});
 view.delivery={state:ledger,allEntries:()=>entries,findEntry:byId,displayRecord(){},observeCompaction(){},observeInputRegistration(){},replayEntry(e){text(view,e.id,e.display,true);text(view,'flush-delivery-'+e.id,'');if(e.cardSnapshot)update(view,e.cardSnapshot);}};
 const key=projectionKey(view);
 view.replaySeen=new Set(ctx.projectedCards.get(key)??[]);
 view.replayPending=entries.filter(e=>!recorded(view,e)).sort((a,b)=>(a.createdAt??0)-(b.createdAt??0));
 if(process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1')view.replayActivity=new Activity({formal:true});
 try{
  const cursor=ctx.cursorHandoff?.main;
  if(sameOwner&&cursor){
   try{
    const reg=JSON.parse(await fs.promises.readFile(candidate,'utf8'));
    if(ctx.retired||ctx.delivery)return;
    if(reg.v===1&&reg.terminalId===terminalId&&reg.runId===runId&&reg.managedAgentId===agentId&&reg.managedSessionId===sid&&registrationSessions(reg).some(item=>item.sessionId===cursor.sessionId&&item.transcriptPath===cursor.path)){
     await restoreCursor(view,view.reader,cursor);
     if(ctx.retired||ctx.delivery)return;
     if(view.reader.current){
      view.loadTextSeen=new Set(ctx.loadTextSeen);
      if(view.replayActivity)view.replayActivity.recoveryRecord=ctx.replayActivity?.recoveryRecord;
     }
    }
   }catch(error){if(ctx.retired)return;log('registration-read-error',{code:error.code??'INVALID_JSON'});}
  }
  if(ctx.retired||ctx.delivery)return;
  await refresh(view,{readOnly:true});
  if(ctx.retired||ctx.delivery)return;
  if(view.registration?.runId===runId&&view.registration?.terminalId===terminalId){
   for(const e of [...view.replayPending,...entries].sort((a,b)=>(a.createdAt??0)-(b.createdAt??0)))replayDelivery(view,e);
   flushLocalOutputs(view,{force:true});
   ctx.projectedSid=sid;ctx.projectedOwner=owner;ctx.loadSeen=view.replaySeen;ctx.loadTextSeen=view.loadTextSeen;
   if(view.projectedCards.has(key))ctx.projectedCards.set(key,view.projectedCards.get(key));
   ctx.replayActivity=view.replayActivity;
   ctx.publishedCursor=view.publishedCursor;ctx.cursorHandoff=view.publishedCursor;
   if(view.publishedCursor)ctx.loadProjection=view;
  }
  for(const update of view.projectionOutput)emitUpdate(ctx,update);
 }finally{
  view.projectionOutput.length=0;
  for(const item of view.localOutputs.values())clearTimeout(item.timer);
  const closed=await Promise.allSettled([view.reader.close(),view.childReader.close()]);
  for(const result of closed)if(result.status==='rejected')log('old-reader-close-error',{error:String(result.reason)});
 }
}
function runSessionWork(ctx,work){
 const task=ctx.sessionWork.then(()=>{if(!ctx.retired)return work();});
 ctx.sessionWork=task.then(()=>{},()=>{});
 return task;
}
async function pollManaged(ctx){
 if(transportClosed||ctx.retired||!ctx.managed?.sid||ctx.managed.unbound||!ctx.managed.intent?.agentId||ctx.managedPolling||ctx.managedOpening)return;
 ctx.managedPolling=true;
 const owner=ctx.managed;
 try{
  const isCurrent=()=>!transportClosed&&!ctx.retired&&!ctx.managedOpening;
  await showMcpTimeouts(ctx);
  if(!isCurrent())return;
  const b=await owner.binding({isCurrent});
  if(!isCurrent()||!b)return;
  const event=managedNoticeEvent(b);
  if(event&&!commandOwnsNotice(event,currentPrompt,transportClosed)){
   const displayed=await deliverManagedNotice(ctx,b);
   if(!isCurrent())return;
   if(displayed)update(ctx,{sessionUpdate:'available_commands_update',availableCommands:[{name:'restart-terminal',description:'核验终端状态并重试失败的启动'}]});
  }
  if(b.state==='running'&&b.terminalId&&(!ctx.bound||ctx.terminalId!==b.terminalId||ctx.runId!==b.runId)){
   ctx=selectRun(ctx,b);
   ctx.managedPolling=true;
   // Managed binding exists only after daemon registration and configured overrides.
   // Unlike terminal-first load, that commit has already happened before bind().
   await runSessionWork(ctx,async()=>{
    if(!await bind(ctx,owner.sid)||ctx.retired)return;
    ctx.barrier?.arm();
    await ctx.barrier?.open(true);
    if(ctx.retired)return;
    ctx.bound=true;
    if(b.effectiveOptions)update(ctx,{sessionUpdate:'config_option_update',configOptions:configOptions(b.effectiveOptions)});
    if(ctx.commands)update(ctx,ctx.commands.update);
   });
  }
 }catch(e){if(!ctx.retired)log.count('managed-poll-error',(e.code??'ERROR')+':'+String(e.message??e).slice(0,160),{error:String(e)});}
 finally{if(!ctx.retired)ctx.managedPolling=false;}
}
function watchManaged(ctx){
 if(ctx.retired||ctx.managed.unbound||!ctx.managed.intent?.agentId)return;
 if(!managedTimer)managedTimer=setInterval(()=>{void pollManaged(currentSession);},250);
 void pollManaged(ctx);
}
function promptRun(ctx){
 while(ctx.successor)ctx=ctx.successor;
 return ctx;
}
async function readyManaged(ctx,restart=false,signal,explicit=false){
 throwIfCancelled(signal);
 const owner=ctx.managed;
 let restartRequest;
 const isCurrent=()=>!signal?.aborted&&!promptRun(ctx).retired;
 const before=await owner.binding({isCurrent});
 ctx=promptRun(ctx);throwIfCancelled(signal);
 if(restart){
  const requestId=randomUUID();currentPrompt.noticeOperation=requestId;
  restartRequest=await owner.requestResume({restart:true,explicit,requestId,signal,onMcpWait:row=>{if(!ctx.retired)announceMcpWait(ctx,'重启',row);}});
  ctx=promptRun(ctx);currentPrompt.noticeOperation=restartRequest;watchManaged(ctx);
 }
 await pollManaged(ctx);
 ctx=promptRun(ctx);
 let b=await owner.binding({isCurrent});
 ctx=promptRun(ctx);
 if(b?.state==='recovery-missing'&&!restart)throw Error(b.error);
 if(['stopped','start-failed','close-timeout'].includes(b?.state)){throwIfCancelled(signal);await owner.requestResume();ctx=promptRun(ctx);}
 const restartFromRunId=owner.intent.restartTarget?.runId??before?.runId;
 const end=Date.now()+40000;
 while(Date.now()<end){
  throwIfCancelled(signal);
  await pollManaged(ctx);
  ctx=promptRun(ctx);
  b=await owner.binding({isCurrent});
  ctx=promptRun(ctx);
  if(b?.state==='recovery-missing'&&!restart)throw Error(b.error);
  const restartReady=!restart||owner.restartReady(b,restartRequest,restartFromRunId);
  if(!ctx.managedPolling&&ctx.bound&&b?.state==='running'&&ctx.activity&&ctx.delivery&&ctx.runId===b.runId&&restartReady)return {ctx,b};
  await pauseControl(100,signal);
  ctx=promptRun(ctx);
 }
 throw Error('终端尚未就绪，请检查启动日志后重试');
}
let queue=Promise.resolve(),cancelEpoch=0,currentPrompt;
function showBlockedMode(ctx,error){
 update(ctx,{sessionUpdate:'config_option_update',configOptions:error.modeConfig.configOptions});
 update(ctx,{sessionUpdate:'current_mode_update',currentModeId:error.modeConfig.mode});
 text(ctx,'managed-mode-blocked-'+randomUUID(),error.message);
}
async function fastCancel(message){
 const ctx=currentSession;
 if(message.params?.sessionId&&message.params.sessionId!==ctx.sessionId){if(message.id!==undefined)send(ctx,{jsonrpc:'2.0',id:message.id,error:{code:-32602,message:'Session identity mismatch'}});return;}
 cancelEpoch++;currentPrompt?.controller.abort();log('in',acpSummary(message));
 try{
  announceMcpWait(ctx,'停止');
  await ctx.activity?.cancel();
  if(ctx.retired)return;
  if(message.id!==undefined&&ctx.requests.byId.get(message.id)===message)result(ctx,message.id,{});
 }catch(e){if(ctx.retired)return;log('cancel-error',{error:String(e)});if(message.id!==undefined&&ctx.requests.byId.get(message.id)===message)send(ctx,{jsonrpc:'2.0',id:message.id,error:{code:-32603,message:String(e)}});}
}
function openSessionContext(ctx,sid,fresh){
 ctx=promptRun(ctx);
 enableProcessLog(ctx);
 if(ctx.sessionId!==sid){
  currentPrompt?.controller.abort();currentPrompt=null;
  const old=ctx;
  ctx=switchSession(ctx,makeSession(sid));
  for(const record of old.requests.held?.values()??[])if(record.owner.retired)record.retire();
  ctx.freshCommands=fresh;
 }
 return ctx;
}

function dispatchSessionRequest(ctx,m,p,receivedCancelEpoch){
 const lane=ctx.requests,previous=lane.pending;
 const {promise:hostWait,resolve:allowHostWait}=Promise.withResolvers();
 if(m.id!==undefined){
  if(lane.byId?.has(m.id))return;
  (lane.byId??=new Map()).set(m.id,m);
 }
 const run=()=>handleSessionRequest(promptRun(ctx),m,p,receivedCancelEpoch,allowHostWait);
 const task=(previous?previous.then(run):run()).then(()=>answerStale(ctx,lane,m)).catch(error=>exitOnError(error,'request-dispatch'));
 const settled=task.finally(()=>{acceptedRequests.delete(settled);if(lane.pending===settled)lane.pending=null;});
 lane.pending=settled;
 acceptedRequests.add(settled);
 if(previous)return;
 return Promise.race([settled,hostWait]);
}
function answerStale(ctx,lane,m){
 const latest=promptRun(ctx);
 if(m.id===undefined||lane.byId.get(m.id)!==m||lane.held?.has(m.id))return;
 if(latest.retired||ctx.retired)send(latest,staleAnswer(m.id),undefined,m);
 lane.byId.delete(m.id);
}
function oweAnswer(ctx,request,release){
 const id=request.id;
 const lane=ctx.requests,{promise,resolve}=Promise.withResolvers();
 const record={owner:ctx,request,release,answered(){if(lane.held.get(id)===record)lane.held.delete(id);finishForeground(request);clearTimeout(record.timer);resolve();},retire(){if(lane.byId.get(id)===request)send(ctx,staleAnswer(id),undefined,request);record.answered();}};
 (lane.held??=new Map()).set(id,record);
 const settled=promise.finally(()=>acceptedRequests.delete(settled));
 acceptedRequests.add(settled);
 return record;
}
function holdAnswer(ctx,request){
 const id=request.id;
 const activity=ctx.activity;
 if(id===undefined||ctx.requests.byId.get(id)!==request)return;
 const record=oweAnswer(ctx,request,()=>{if(activity.release?.(id)===false)result(ctx,id,{stopReason:'cancelled'});});
 if(transportClosed)record.release();
}
function acceptCancel(message){
 const ctx=currentSession,lane=ctx.requests,id=message.id,limit=ctx.activity?.stopTimeoutMs;
 if(id===undefined){void fastCancel(message);return;}
 (lane.byId??=new Map()).set(id,message);
 const record=oweAnswer(ctx,message,()=>{if(limit!==undefined)record.timer=setTimeout(record.retire,limit);});
 void fastCancel(message).then(()=>{if(ctx.retired)record.retire();record.answered();});
}
const acceptedRequests=new Set();
async function settleAcceptedRequests(){
 while(acceptedRequests.size)await Promise.allSettled(acceptedRequests);
}

const STEER_IMAGE_TYPES=new Set(['image/png','image/jpeg','image/gif','image/webp']);
async function handleSteer(ctx,p,receivedCancelEpoch,receivedMono=typeof performance==='object'&&typeof performance?.now==='function'?performance.now():Date.now()){
 const replySteer=(accepted,reason='')=>{
  if(transportClosed||process.stdout.destroyed)return;
  const msg={jsonrpc:'2.0',method:'_terminal_chat/steer_result',params:{sessionId:p?.sessionId??ctx?.sessionId??'',clientMessageId:p?.clientMessageId??'',accepted,reason}};
  process.stdout.write(acpFrame(msg));
  log('out',acpSummary(msg));
 };
 try{
  if(transportClosed||process.stdout.destroyed)return;
  if(retiredMirror||!ctx||ctx.retired){replySteer(false,'会话已退役，无法插入消息');return;}
  if(receivedCancelEpoch!==cancelEpoch){replySteer(false,'当前轮次正在取消，无法插入消息');return;}
  if(!p||typeof p.clientMessageId!=='string'||!p.clientMessageId||typeof p.expectedTurnId!=='string'||!p.expectedTurnId||p.sessionId!==ctx.sessionId){replySteer(false,'插入请求参数或会话身份不匹配');return;}
  const hasExpiresAt=p.expiresAt!==undefined;
  const hasTtlMs=p.ttlMs!==undefined;
  if((hasExpiresAt&&!Number.isFinite(p.expiresAt))||(hasTtlMs&&(!Number.isFinite(p.ttlMs)||p.ttlMs<=0))){replySteer(false,'插入请求失效时间无效');return;}
  const nowMono=()=>typeof performance==='object'&&typeof performance?.now==='function'?performance.now():Date.now();
  const remainingMs=()=>{
   let rem=Infinity;
   if(hasExpiresAt)rem=Math.min(rem,p.expiresAt-Date.now());
   if(hasTtlMs)rem=Math.min(rem,receivedMono+p.ttlMs-nowMono());
   return rem;
  };
  const isExpired=()=>remainingMs()<=0;
  const awaitBeforeExpiry=promise=>{
   if(isExpired()){void Promise.resolve(promise).catch(()=>{});return Promise.resolve({expired:true});}
   const rem=remainingMs();
   if(!Number.isFinite(rem))return Promise.resolve(promise).then(value=>({expired:false,value}));
   return new Promise((resolve,reject)=>{
    let done=false;
    const timer=setTimeout(()=>{
     if(done)return;
     done=true;
     resolve({expired:true});
    },Math.max(0,rem));
    timer.unref?.();
    Promise.resolve(promise).then(
     value=>{if(done)return;done=true;clearTimeout(timer);resolve({expired:false,value});},
     error=>{if(done)return;done=true;clearTimeout(timer);reject(error);},
    );
   });
  };
  if(isExpired()){replySteer(false,'插入请求已超时失效，无法插入消息');return;}
  if(ctx.managed?.unbound||ctx.managed?.historyGuard||ctx.managed?.openFailed||ctx.managedOpening||ctx.managedPolling||ctx.replaying||!ctx.delivery||!ctx.activity||(ctx.managed&&!ctx.bound)||(directory&&legacyOperationBlocks(directory,ctx.sessionId))){replySteer(false,'终端会话未就绪或处于管理待处理状态，无法插入消息');return;}
  if(ctx.managed?.intent?.restartRequest){replySteer(false,'终端正在等待重启，无法插入消息');return;}
  if(!ctx.activity.canSteer(p.expectedTurnId)){replySteer(false,'当前没有匹配的前台轮次或处于取消状态，无法插入消息');return;}
  if(ctx.permissionReplies?.size>0||(directory&&ctx.runId&&pendingInteraction(directory,ctx.runId))){replySteer(false,'当前有待确认的权限卡片或提问，无法插入消息');return;}
  if(!Array.isArray(p.prompt)||!p.prompt.length){replySteer(false,'没有可插入的消息内容');return;}
  if(p.prompt.some(b=>!b||(b.type!=='text'&&b.type!=='image')||(b.type==='text'&&typeof b.text!=='string'))){replySteer(false,'包含不支持的附件或内容块，无法插入消息');return;}
  const imageBlocks=p.prompt.filter(b=>b.type==='image');
  const raw=p.prompt.filter(b=>b.type==='text').map(b=>b.text??'').join('\n');
  const parts=raw.split(/(?<=<\/paseo-system>)\n+(?=<paseo-system )/);
  if(imageBlocks.length&&parts.length!==1){replySteer(false,'多来源批量消息的图片归属不明确，无法插入消息');return;}
  if(ctx.managed){
   const pendingCheck=await awaitBeforeExpiry(ctx.managed.hasPendingOptions());
   if(transportClosed||process.stdout.destroyed)return;
   if(pendingCheck.expired||isExpired()){replySteer(false,'插入请求已超时失效，无法插入消息');return;}
   if(pendingCheck.value){replySteer(false,'有待生效的配置改动需要重启终端，无法插入消息');return;}
  }
  ctx=promptRun(ctx);
  if(transportClosed||process.stdout.destroyed)return;
  if(isExpired()){replySteer(false,'插入请求已超时失效，无法插入消息');return;}
  if(retiredMirror||ctx.retired||receivedCancelEpoch!==cancelEpoch||!ctx.activity?.canSteer(p.expectedTurnId)||ctx.permissionReplies?.size>0||(directory&&ctx.runId&&pendingInteraction(directory,ctx.runId))){replySteer(false,'终端状态已变化，无法插入消息');return;}
  const hiddenManaged=!!ctx.delivery.managed;
  for(const part of parts){
   const parsed=parseMessage(part),cleaned=cleanPromptBody(parsed.body);
   if(routeCommand(parsed.body,{managed:hiddenManaged})||routeCommand(cleaned,{managed:hiddenManaged})||ctx.commands?.route?.(cleaned.trim())||/^\s*\//.test(cleaned)||/^\s*\//.test(parsed.body)||resumeGuard.intercept(ctx.sessionId,parsed.body)||forwardNotice(parsed.body)){replySteer(false,'命令消息不能插入当前轮次');return;}
   if(Array.from(parsed.human?cleaned:cleaned.slice(cleaned.indexOf('\n')+1)).length>20000){replySteer(false,'消息超过 20000 字，无法插入当前轮次');return;}
   if(!parsed.human&&!part.trim()){replySteer(false,'没有可插入的消息内容');return;}
   if(!parsed.human&&directory&&deliveryRuntime(directory).agentMessages==='block'){replySteer(false,'智能体消息已关闭，无法插入当前轮次');return;}
  }
  if(!imageBlocks.length&&!parts.some(part=>cleanPromptBody(parseMessage(part).body).trim())){replySteer(false,'没有可插入的消息内容');return;}
  const existing=ctx.delivery.findEntry?.(p.clientMessageId);
  if(existing){
   if(ctx.activity.active.entries.includes(existing.id)){replySteer(true,'');return;}
   replySteer(false,'消息编号已使用，无法重复插入');return;
  }
  if(typeof ctx.delivery.inspect==='function'){
   const inspected=await awaitBeforeExpiry(ctx.delivery.inspect());
   ctx=promptRun(ctx);
   if(transportClosed||process.stdout.destroyed)return;
   if(inspected.expired||isExpired()){replySteer(false,'插入请求已超时失效，无法插入消息');return;}
   const frame=inspected.value;
   if(retiredMirror||ctx.retired||receivedCancelEpoch!==cancelEpoch||!ctx.activity?.canSteer(p.expectedTurnId)||ctx.permissionReplies?.size>0||(directory&&ctx.runId&&pendingInteraction(directory,ctx.runId))){replySteer(false,'终端状态已变化，无法插入消息');return;}
   if(frame?.reason==='menu'){replySteer(false,'终端正在显示交互菜单或确认框，无法插入消息');return;}
   if(frame?.reason==='ended'){replySteer(false,'终端里的 Claude 已退出，无法插入消息');return;}
  }
  let attachmentPaths=[];
  if(imageBlocks.length){
   if(!ctx.boundAgentId||imageBlocks.length>MAX_IMAGES){replySteer(false,'图片附件数量或对话身份无效，无法插入消息');return;}
   for(const img of imageBlocks){
    if(!STEER_IMAGE_TYPES.has(img.mimeType)||typeof img.data!=='string'||!img.data.length||img.data.length>Math.ceil(MAX_IMAGE_BYTES/3)*4){replySteer(false,'包含不支持或无效的图片附件，无法插入消息');return;}
   }
   const saved=await awaitBeforeExpiry(saveImages({agentId:ctx.boundAgentId,messageKey:p.clientMessageId,blocks:p.prompt},{root:path.join(directory,'attachments')}));
   ctx=promptRun(ctx);
   if(transportClosed||process.stdout.destroyed)return;
   if(saved.expired||isExpired()){replySteer(false,'插入请求已超时失效，无法插入消息');return;}
   const images=saved.value;
   if(retiredMirror||ctx.retired||receivedCancelEpoch!==cancelEpoch||!ctx.activity?.canSteer(p.expectedTurnId)||ctx.permissionReplies?.size>0||(directory&&ctx.runId&&pendingInteraction(directory,ctx.runId))){replySteer(false,'终端状态已变化，无法插入消息');return;}
   if(images.rejected.length>0||(!images.paths.length&&!raw.trim())){replySteer(false,images.rejected[0]?.reason??'图片附件无效，无法插入消息');return;}
   attachmentPaths=images.paths;
  }
  if(isExpired()){replySteer(false,'插入请求已超时失效，无法插入消息');return;}
  const entries=ctx.delivery.enqueue({prompt:p.prompt.filter(b=>b.type!=='image'),messageId:p.clientMessageId,attachmentPaths},ctx.activity.active.id);
  ctx.activity.append(entries);
  replySteer(true,'');
 }catch(error){
  log('steer-error',{error:String(error)});
  replySteer(false,'桥接处理插入请求失败');
 }
}
async function handleSessionRequest(ctx,m,p,receivedCancelEpoch,allowHostWait){
 let promptTask;
 if(ctx.retired)return;
 try{
   if(m.method==='session/new'){
    ctx.managedOpening=true;
    try{
     const response=await ctx.managed.open(ctx.sessionId,p.cwd,false,{mcpServers:p.mcpServers,allowHostWait,isCurrent:()=>!ctx.retired});
     if(ctx.retired)return;
     result(ctx,m.id,{sessionId:ctx.sessionId,...response});
    }finally{if(!ctx.retired)ctx.managedOpening=false;}
    watchManaged(ctx);
   }
   else if(m.method==='session/load'){
    ctx.managedOpening=true;let watchAfterLoad=false;
    try{
     const response=await ctx.managed.open(ctx.sessionId,p.cwd,true,{mcpServers:p.mcpServers,allowHostWait,isCurrent:()=>!ctx.retired});
     if(ctx.retired)return;
     if(ctx.managed.historyBinding){
      await replayManagedHistory(ctx,ctx.managed.historyBinding);
      if(ctx.retired)return;
      result(ctx,m.id,response);
     }else{
      if(ctx.managed.loadedBinding)await replayLoadHistory(ctx,ctx.managed.loadedBinding);
      if(ctx.retired)return;
      result(ctx,m.id,response);watchAfterLoad=true;
      if(ctx.managed.unbound)text(ctx,'managed-unbound-'+randomUUID(),missingRecoveryNotice);
     }
     resumeGuard.loaded(ctx.sessionId);
    }finally{if(!ctx.retired)ctx.managedOpening=false;}
    if(watchAfterLoad)watchManaged(ctx);
   }
   else if(m.method==='session/close'&&ctx.managed?.directMcp&&p.sessionId===ctx.sessionId){allowHostWait();await ctx.managed.closeDirect();ctx=promptRun(ctx);result(ctx,m.id,{});}
   else if(ctx.managed?.historyGuard){
    if(!['session/set_config_option','session/set_mode'].includes(m.method)||p.sessionId!==ctx.sessionId)throw ctx.managed.historyGuard;
    result(ctx,m.id,ctx.managed.confirmHistoryOption(m.method==='session/set_mode'?'mode':p.configId,p.value??p.modeId));
   }
   else if(ctx.managed&&['session/set_config_option','session/set_mode'].includes(m.method)){
    try{allowHostWait();const {notice,...response}=await ctx.managed.set(m.method==='session/set_mode'?'mode':p.configId,p.value??p.modeId);ctx=promptRun(ctx);result(ctx,m.id,response);if(notice)text(ctx,'managed-options-'+randomUUID(),notice);}
    catch(error){
     if(error.modeConfig)showBlockedMode(ctx,error);
     throw error;
    }
   }
   else if(m.method==='session/prompt'){
    allowHostWait();
    if(receivedCancelEpoch!==cancelEpoch){result(ctx,m.id,{stopReason:'cancelled'});return;}
    ctx.nativeTextPromptId=(p.prompt??[]).filter(b=>b.type==='text').map(b=>b.text??'').join('\n').trim()?m.id:null;
    promptTask={id:m.id,controller:new AbortController()};currentPrompt=promptTask;const signal=promptTask.controller.signal;throwIfCancelled(signal);
    const body=parseMessage((p.prompt??[]).filter(b=>b.type==='text').map(b=>b.text??'').join('\n')).body;
    const isCurrent=()=>!signal.aborted&&!promptRun(ctx).retired;
    const currentBinding=ctx.managed?await ctx.managed.binding({forPrompt:true,isCurrent}):null;
    throwIfCancelled(signal);ctx=promptRun(ctx);
    const hiddenManaged=!!ctx.managed&&ctx.managed.runtime.hiddenTerminal!==false&&currentBinding?.terminalVisible!==true;
    const settingsRoute=routeCommand(body,{managed:hiddenManaged});
    if(settingsRoute){clearTimeout(ctx.activity?.cancelTimer);if(ctx.activity)ctx.activity.cancelTimer=null;const {notice,configOptions:options}=['menu','resume'].includes(settingsRoute.destination)?{notice:commandNotice(settingsRoute)}:await handleSettingsCommand(settingsRoute,ctx.managed);ctx=promptRun(ctx);if(options)update(ctx,{sessionUpdate:'config_option_update',configOptions:options});text(ctx,'settings-command-'+randomUUID(),notice);result(ctx,m.id,{stopReason:'end_turn'});return;}
    if(resumeGuard.intercept(p.sessionId,body)){text(ctx,'managed-resume-'+randomUUID(),resumeNotice);result(ctx,m.id,{stopReason:'end_turn'});return;}
    if(ctx.managed&&body.trim()==='/restart-terminal'){
     if(ctx.managed.unbound){text(ctx,'managed-unbound-'+randomUUID(),missingRecoveryNotice);result(ctx,m.id,{stopReason:'end_turn'});return;}
     let restarted;try{({ctx,b:restarted}=await readyManaged(ctx,true,signal,true));}catch(e){ctx=promptRun(ctx);throwIfCancelled(signal);const failed=await ctx.managed.binding({isCurrent});throwIfCancelled(signal);ctx=promptRun(ctx);if(failed?.state!=='close-timeout'||failed.terminalVisible!==true)throw e;await deliverManagedNotice(ctx,failed);result(ctx,m.id,{stopReason:'end_turn'});return;}
     throwIfCancelled(signal);if(!await deliverManagedNotice(ctx,restarted,'\n终端 Claude 已就绪'))text(ctx,'managed-restart-'+randomUUID(),'终端 Claude 已就绪');result(ctx,m.id,{stopReason:'end_turn'});return;
    }
    if(ctx.managed?.unbound){text(ctx,'managed-unbound-'+randomUUID(),missingRecoveryNotice);result(ctx,m.id,{stopReason:'end_turn'});return;}
    if(ctx.managed)({ctx}=await readyManaged(ctx,false,signal));
    const pendingOptions=ctx.managed&&await ctx.managed.hasPendingOptions();ctx=promptRun(ctx);
    const blockedMode=pendingOptions&&await ctx.managed.discardBlockedMode();ctx=promptRun(ctx);
    if(blockedMode)showBlockedMode(ctx,blockedMode);
    if(pendingOptions&&!blockedMode){
     clearTimeout(ctx.activity?.cancelTimer);if(ctx.activity)ctx.activity.cancelTimer=null;
     announceMcpWait(ctx,'重启');
     const end=Date.now()+1800000;
     for(;;){
      const waiting=ctx.activity?.active||pendingInteraction(directory,ctx.runId)||(await ctx.delivery.inspect()).busy;
      if(ctx.retired)return;
      if(!waiting)break;
      throwIfCancelled(signal);
      if(Date.now()>=end)throw Error('仍在等待本轮结束或审批/提问，请处理后重发');
      await pauseControl(100,signal);
      if(ctx.retired)return;
     }
     throwIfCancelled(signal);const prior=(await ctx.managed.binding({isCurrent}))?.effectiveOptions??{};
     ctx=promptRun(ctx);
     const labels={effort:'思考强度',model:'模型',mode:'权限模式'},changed=Object.keys(labels).filter(k=>prior[k]!==ctx.managed.options[k]).map(k=>labels[k]+' '+ctx.managed.options[k]);
     try{({ctx}=await readyManaged(ctx,true,signal));text(ctx,'options-restarted-'+randomUUID(),'已按新的'+changed.join('、')+' 重启终端');}
     catch(e){
      ctx=promptRun(ctx);throwIfCancelled(signal);
      const blocked=e.code==='NATIVE_RUN_SEND_UNRESOLVED'&&await ctx.managed.discardBlockedMode();ctx=promptRun(ctx);
      if(blocked)showBlockedMode(ctx,blocked);
      else{
       if(e.code==='OPTIONS_RESTART_CANCELLED'){const b=await ctx.managed.binding({isCurrent});throwIfCancelled(signal);ctx=promptRun(ctx);update(ctx,{sessionUpdate:'config_option_update',configOptions:configOptions(ctx.managed.options)});update(ctx,{sessionUpdate:'current_mode_update',currentModeId:ctx.managed.options.mode});await deliverManagedNotice(ctx,b);}
       else text(ctx,'options-restart-failed-'+randomUUID(),'按新选项重启失败：'+e.message+'。消息尚未送出；可以用 /restart-terminal 重试，成功后请重新发送消息。');
       result(ctx,m.id,{stopReason:'end_turn'});return;
      }
     }
    }
    throwIfCancelled(signal);if(!ctx.delivery){emitUpdate(ctx,{sessionUpdate:'agent_message_chunk',messageId:'unbound-'+randomUUID(),content:{type:'text',text:'这个对话没有绑定终端'}});result(ctx,m.id,{stopReason:'end_turn'});}
    else{
     let attachmentPaths=[];
     if(p.prompt?.some(b=>b.type==='image')){
      try{
       if(!ctx.boundAgentId||typeof p.messageId!=='string'||!p.messageId)throw Error('图片缺少稳定的对话或消息编号，请重新发送');
       const raw=p.prompt.filter(b=>b.type==='text').map(b=>b.text??'').join('\n');
       if(raw.split(/(?<=<\/paseo-system>)\n+(?=<paseo-system )/).length!==1)throw Error('多来源批量消息的图片归属不明确，请分开发送');
       const images=await saveImages({agentId:ctx.boundAgentId,messageKey:p.messageId,blocks:p.prompt},{root:path.join(directory,'attachments')});
       ctx=promptRun(ctx);attachmentPaths=images.paths;
       for(const rejected of images.rejected)text(ctx,'image-rejected-'+randomUUID(),`第 ${p.prompt.slice(0,rejected.index+1).filter(b=>b.type==='image').length} 张图片未接收：${rejected.reason}`);
       if(!attachmentPaths.length&&!body.trim()){result(ctx,m.id,{stopReason:'end_turn'});return;}
      }catch(error){ctx=promptRun(ctx);text(ctx,'image-error-'+randomUUID(),'图片未发送：'+error.message);result(ctx,m.id,{stopReason:'end_turn'});return;}
     }
     if(m.id!==undefined&&directory&&process.env.TERMINAL_CHAT_HOT_STATE_ROOT){
      const created=await processCreated(process.pid,log);
      throwIfCancelled(signal);
      if(!created)throw Error('FOREGROUND_RECORD_UNAVAILABLE');
      const file=path.join(directory,'foreground',randomUUID()+'.json');
      try{await atomicJson(file,{v:1,pid:process.pid,processCreated:created,state:'foreground'});}
      catch{throw Error('FOREGROUND_RECORD_UNAVAILABLE');}
      foregroundRecords.set(m,file);
      ctx=promptRun(ctx);
      if(fatalExit||transportClosed||ctx.requests.byId.get(m.id)!==m)return;
     }
     throwIfCancelled(signal);if(ctx.retired)return;const notice=forwardNotice(body);if(notice)text(ctx,'command-forward-'+randomUUID(),notice);const entries=ctx.delivery.enqueue({...p,prompt:p.prompt?.filter(b=>b.type!=='image'),attachmentPaths},m.id);const turnId=typeof p.turnId==='string'&&p.turnId?p.turnId:(typeof p.messageId==='string'&&p.messageId?'acp:'+p.messageId:String(m.id));ctx.activity.open(m.id,entries,turnId);holdAnswer(ctx,m);
    }
   }
   else if(m.id!==undefined)send(ctx,{jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Unsupported ACP method'}});
  }catch(e){
   ctx=promptRun(ctx);
   if(ctx.retired)return;
   if(ctx.managed?.directMcp&&(m?.method==='session/new'||m?.method==='session/load')){
    const code=directOpenError(e);
    log('error',{code});
    if(m.id!==undefined)send(ctx,{jsonrpc:'2.0',id:m.id,error:{code:-32603,message:code==='NATIVE_RUN_SEND_UNRESOLVED'?'工具调用结果未确认':code,data:{code}}});
    return;
   }
   if(promptTask?.controller.signal.aborted){if(m?.id!==undefined)result(ctx,m.id,{stopReason:'cancelled'});return;}log('error',{error:String(e),code:e.code});if(e.message===missingRecoveryNotice&&m?.method==='session/prompt'){text(ctx,'managed-missing-'+randomUUID(),missingRecoveryNotice);result(ctx,m.id,{stopReason:'end_turn'});}else if(e.code==='NATIVE_RUN_SEND_UNRESOLVED'&&m?.method==='session/prompt'){text(ctx,'managed-run-busy-'+randomUUID(),/[\u4e00-\u9fff]/.test(e.message??'')?e.message:'Claude 还有未确认的发送结果，暂时不能继续；请稍后重新发送或联系维护。');result(ctx,m.id,{stopReason:'end_turn'});}else if(m?.id!==undefined)send(ctx,{jsonrpc:'2.0',id:m.id,error:{code:-32603,message:String(e),...(e.code==='NATIVE_RUN_SEND_UNRESOLVED'?{data:{code:e.code}}:{})}});}
  finally{
   if(promptRun(ctx).requests.held?.get(m.id)?.request!==m)finishForeground(m);
   if(promptTask)try{ctx=promptRun(ctx);if(!ctx.retired)await ctx.managed?.finishPrompt();}catch(e){log('managed-prompt-finalize-error',{error:String(e)});}
   if(currentPrompt===promptTask){currentPrompt=null;if(ctx.managed&&!transportClosed)void pollManaged(ctx);}
  }
}
if(process.argv.includes('--terminal-chat-read-catalog'))result(currentSession,'catalog',providerCatalog());
else readline.createInterface({input:process.stdin}).on('line',line=>{
 try{const reply=JSON.parse(line);if(reply.method==='_terminal_chat/detach'){detached=true;return;}if(reply.method==='session/cancel'){acceptCancel(reply);return;}if(reply.method==='_terminal_chat/permission_reply'){answerPermission(currentSession,reply.params);return;}}catch{}
 const receivedCancelEpoch=cancelEpoch;
 const receivedMono=typeof performance==='object'&&typeof performance?.now==='function'?performance.now():Date.now();
 queue=queue.then(async()=>{
  let ctx=currentSession,m;
  try{
   m=JSON.parse(line);log('in',acpSummary(m));const p=m.params??{};
   const freshSid=m.method==='session/new'?'terminal-'+randomUUID():undefined;
   const opening=m.method==='session/new'||m.method==='session/load';
   if(m.method==='initialize'){result(ctx,m.id,{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}},agentInfo:{name:'terminal-claude',version:'0.2'},authMethods:[]});return;}
   if(m.method==='_terminal_chat/steer'){await handleSteer(promptRun(ctx),p,receivedCancelEpoch,receivedMono);return;}
   if(m.method.startsWith('session/')&&(retiredMirror||opening&&(!ctx.managed||await rejectsOpen(freshSid??p.sessionId,!!freshSid)))){
    retiredMirror=true;
    if(rebuildDenial)reportRebuildDenial();else emitDiagnostic('TYPE');
    if(m.id!==undefined)send(promptRun(ctx),{jsonrpc:'2.0',id:m.id,error:{code:-32602,message:'Invalid input',data:{code:'TYPE'}}});
    return;
   }
   ctx=opening?openSessionContext(ctx,freshSid??p.sessionId,!!freshSid):promptRun(ctx);
   await dispatchSessionRequest(ctx,m,p,receivedCancelEpoch);
  }catch(error){log('error',{error:String(error),code:error.code});if(m?.id!==undefined)send(promptRun(ctx),{jsonrpc:'2.0',id:m.id,error:{code:-32603,message:String(error)}});}
 });
}).on('close',async()=>{transportClosed=true;for(const item of currentSession.localOutputs.values())clearTimeout(item.timer);cancelEpoch++;currentPrompt?.controller.abort();for(const record of currentSession.requests.held?.values()??[])record.release();clearInterval(managedTimer);currentSession.interactions?.close();closePermissionRun(currentSession);
 clearForeground();
 if(detached){
  const {activity,delivery,terminalClient,hub,barrier,reader,childReader}=currentSession;
  const deadline=setTimeout(()=>process.exit(0),350);
  enableProcessLog(currentSession);
  log('bridge-exit',{code:0,reason:'plugin-detach'});
  await Promise.allSettled([activity?.close(),delivery?.close(),terminalClient?.close(),hub?.close(),
    barrier?.close(),reader.close(),childReader.close(),nativeCommands?.close(),sink.flushCounts()]);
  clearTimeout(deadline);
  process.exit(0);
 }
 await queue;await settleAcceptedRequests();
 const {managed,activity,delivery,terminalClient,hub,barrier,reader,childReader}=currentSession;
 let closeCode=0;
 try{await managed?.closeDirect();}catch(error){closeCode=['DIRECT_MCP_EXIT_UNCONFIRMED','DIRECT_MCP_PENDING_LAUNCHER_GONE'].includes(error.code)?73:1;}
 await activity?.close();await delivery?.close();await terminalClient?.close();await hub?.close();await barrier?.close();await reader.close();await childReader.close();await nativeCommands?.close();
 if(fatalExit)return;
 enableProcessLog(currentSession);
 log('bridge-exit',{code:closeCode,reason:'transport-closed'});
 await flushBeforeExit(sink.flushCounts);
 if(!fatalExit)process.exit(closeCode);
});
}
