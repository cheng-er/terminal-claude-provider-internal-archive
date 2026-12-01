// ACP terminal chat: durable delivery and read-only transcript projection.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {TranscriptReader,SubagentReader,subagentDirectory,ChangeHub} from './plugin/server/reader.mjs';
import {Normalizer} from './plugin/server/parser.mjs';
import {ReadinessBarrier} from './readiness.mjs';
import {EventEmitter} from 'node:events';
import {StringDecoder} from 'node:string_decoder';
import {createLogger,acpSummary,processLogFile} from './logging.mjs';
import {emitDiagnostic} from './server/diagnostic-outlet.ts';
import {classifyError} from './server/error-classification.ts';
import {
 atomicJson,registrationPath,observeTranscript,hasBindingsEvidence,hasRebuildTrace,
 identifiesManagedSession,withRegistrationLock,writeRegistration,isSessionSwitchEnd,validRegistrationId,sameStat,
} from './registration.mjs';
import {DaemonClient} from './sdk.mjs';
import {localEndpoint} from './readiness.mjs';
import {DeliveryQueue,terminalState,parseMessage} from './delivery.mjs';
import {cleanPromptBody} from './prompt-text.mjs';
import {PLUGIN_GRACE_MS} from './shared/close-budgets.mjs';
import {Activity} from './activity.mjs';
import {Streaming} from './streaming.mjs';
import {ManagedBridge} from './managed-bridge.mjs';
import {managedExit,managedPath,readJson} from './managed-owner.mjs';
import {directFlag,directOpenError} from './direct-mcp.mjs';
import {inflightMcpReceipts,MCP_UPSTREAM_TIMEOUT,missingRecoveryNotice,pauseControl,throwIfCancelled} from './recovery-access.mjs';
import {InteractionBridge,pendingInteraction} from './interactions.mjs';
import {fallbackNotice} from './hook/notify.mjs';
import {discoverCommands,routeCommand,handleSettingsCommand,commandNotice,forwardNotice,NativeCommands} from './commands.mjs';
import {LocalOutputChoices} from './local-command.mjs';
import {legacyOperationBlocks} from './managed-run.mjs';

import {saveImages,rollbackImages,MAX_IMAGES,MAX_IMAGE_BYTES} from './attachments.mjs';
import os from 'node:os';import {ResumeGuard,readResumePrompt,configOptions,initializeModelCatalog,providerCatalog} from './managed-contract.mjs';
import {TitleSync} from './title-sync.mjs';
import {managedNoticeEvent,commandOwnsNotice} from './managed-notice.mjs';
import {nativeRunStatus} from './native-run-guard.mjs';
import {noticeUpdate} from './server/notice-transformer.mjs';
const readline={
 createInterface({input}){
  const lines=new EventEmitter(),decoder=new StringDecoder('utf8');
  let buffer='',closed=false;
  const emitLine=line=>lines.emit('line',line.endsWith('\r')?line.slice(0,-1):line);
  input.on('data',chunk=>{
   buffer+=typeof chunk==='string'?chunk:decoder.write(chunk);
   let start=0;
   for(let end=buffer.indexOf('\n');end>=0;end=buffer.indexOf('\n',start)){emitLine(buffer.slice(start,end));start=end+1;}
   buffer=buffer.slice(start);
  });
  input.on('end',()=>{
   buffer+=decoder.end();
   if(buffer.length>0){const tail=buffer;buffer='';emitLine(tail);}
   if(closed)return;
   closed=true;
   lines.emit('close');
  });
  return lines;
 },
};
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
function removeForegroundFile(file){
 try{fs.unlinkSync(file);}catch(error){if(error.code!=='ENOENT')emitDiagnostic('PROBE_FAILED');}
}
function startForeground(request,created){
 if(!directory||!process.env.TERMINAL_CHAT_HOT_STATE_ROOT||fatalExit||transportClosed)return;
 if(foregroundRecords.has(request))return;
 const shared=created===undefined?foregroundRecords.values().next().value:undefined;
 if(shared){foregroundRecords.set(request,shared);return;}
 const file=path.join(directory,'foreground',randomUUID()+'.json');
 const temp=file+'.'+randomUUID()+'.tmp';
 let pending=false;
 try{
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(temp,JSON.stringify({v:1,pid:process.pid,state:'foreground',...(created?{processCreated:created}:{})})+'\n',{flag:'wx'});
  pending=true;
  fs.renameSync(temp,file);
  pending=false;
  const timer=created?undefined:setInterval(()=>{
   try{const now=new Date();fs.utimesSync(file,now,now);}
   catch(error){if(error.code!=='ENOENT')log('foreground-record-error',{code:error.code??'REFRESH_FAILED'});}
  },2500);
  timer?.unref?.();
  foregroundRecords.set(request,{file,timer});
 }catch(error){log('foreground-record-error',{code:error.code??'WRITE_FAILED'});}
 finally{if(pending)removeForegroundFile(temp);}
}
function finishForeground(request){
 const record=foregroundRecords.get(request);
 if(!record)return;
 foregroundRecords.delete(request);
 for(const other of foregroundRecords.values())if(other===record)return;
 clearInterval(record.timer);
 removeForegroundFile(record.file);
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
  if(typeof finishForeground==='function')finishForeground(unanswered.get(message.id));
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
const displayNotice=(ctx,id,level,message)=>new Promise((resolve,reject)=>{
 if(transportClosed||process.stdout.destroyed){reject(Error('ACP transport closed'));return;}
 const frame={jsonrpc:'2.0',...noticeUpdate(level,message,undefined,id)};
 send(ctx,frame,error=>{if(error)reject(error);else{log('out',acpSummary(frame));resolve();}});
});
process.stdout.on('error',error=>{transportClosed=true;currentPrompt?.controller.abort();clearForeground();log('transport-error',{error:String(error)});});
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
const emitUpdate=(ctx,u)=>ctx.projectionOutput?ctx.projectionOutput.push(u):send(ctx,u.method==='_terminal_chat/notice'?{jsonrpc:'2.0',...u}:{jsonrpc:'2.0',method:'session/update',params:{sessionId:ctx.sessionId,update:u}});
const forward=(ctx,u)=>ctx.readOnlyProjection?emitUpdate(ctx,u):ctx.barrier?ctx.barrier.push(u):emitUpdate(ctx,u);
const update=(ctx,u)=>{if(ctx.readOnlyProjection){forward(ctx,u);return;}if(u.toolCallId&&ctx.streaming?.hasPending()){ctx.deferredTools.set(u.toolCallId,u);return;}if(u.toolCallId)ctx.deferredTools.delete(u.toolCallId);forward(ctx,u);};
const notice=(ctx,level,message,code,id)=>emitUpdate(ctx,noticeUpdate(level,message,code,id));
function failPrompt(ctx,id,message,code='PromptNotSent'){
 notice(ctx,'error',message,code);
 send(ctx,{jsonrpc:'2.0',id,error:{code:-32001,message:'发送失败',data:{type:code}}});
}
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
   if(entry&&ctx.replaying)replayDelivery(ctx,entry);
   update(ctx,{sessionUpdate:'compaction_update',compactionId:row.id,status:row.status});continue;
  }
  if(['assistant','user','divider'].includes(row.kind)){
   if(row.kind==='assistant'&&!ctx.readOnlyProjection&&ctx.streaming?.suppress(row.id))continue;
   if(row.kind==='user'){
    const mapped=ctx.delivery?.state.recordMap[row.id];
    if(mapped){const entry=ctx.delivery.findEntry(mapped);if(ctx.readOnlyProjection&&!entry?.cardSnapshot)ctx.loadTextSeen.add(mapped);else{if(ctx.replaying)replayDelivery(ctx,entry);continue;}}
   }
   if(row.kind==='divider'&&row.text==='会话已清空'){ctx.clearPending=true;continue;}
   const id=row.kind==='assistant'?(ctx.messageIds.get(row.id.replace(/:\d+$/,''))??row.id):row.id;
   if(row.kind==='divider')notice(ctx,'info',row.text,undefined,id);
   else text(ctx,id,row.text,row.kind==='user');
  }
  else if(row.kind==='tool'){
   const known=ctx.sentTools.has(row.toolId);ctx.sentTools.add(row.toolId);
   const unknown=row.state==='unknown';
   const toolUpdate={sessionUpdate:known?'tool_call_update':'tool_call',toolCallId:row.toolId,
    title:row.description+(unknown?'（状态未知）':'')+(ctx.interactionCompletions.has(row.toolId)?' · '+ctx.interactionCompletions.get(row.toolId).title:''),kind:ctx.interactionCompletions.get(row.toolId)?.kind??({Bash:'execute',PowerShell:'execute',Read:'read',Edit:'edit',Write:'edit',Grep:'search',Glob:'search'})[row.name]??'other',
    status:({running:'in_progress',complete:'completed',failed:'failed',unknown:'failed'})[row.state],
    rawOutput:unknown?{message:'状态未知：没有收到工具结束记录'}:row.state==='failed'?{message:ctx.outputs.get(row.toolId)??'工具执行失败'}:undefined,
    rawInput:{...ctx.inputs.get(row.toolId),_terminalChatTool:row.name},content:[...(ctx.interactionCompletions.get(row.toolId)?.content??[]),...(ctx.exitPlans.has(row.toolId)?[{type:'content',content:{type:'text',text:ctx.exitPlans.get(row.toolId)}}]:unknown?[{type:'content',content:{type:'text',text:'状态未知：没有收到工具结束记录'}}]:row.notificationText?[{type:'content',content:{type:'text',text:row.notificationText}}]:ctx.outputs.has(row.toolId)?[{type:'content',content:{type:'text',text:ctx.outputs.get(row.toolId)}}]:[]),...(row.subagentText?[{type:'content',content:{type:'text',text:row.subagentText}}]:[])]};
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
   const buf=Buffer.from(raw);
   const output=buf.length<=16000?raw:new StringDecoder('utf8').write(buf.subarray(0,16000))+
    `\n…（已截断，共 ${(buf.length / 1024).toFixed(1)} KB，完整输出请看终端）`;
   ctx.outputs.set(b.tool_use_id,output);
  }
 }
 const before=ctx.normalizer.version;ctx.normalizer.accept(record);
 if(ctx.normalizer.version===before)log.count('skipped-record',record.type,{type:record.type});
 // Auxiliary identities follow the same bounded window as the M1 tool cache.
 for(const map of [ctx.outputs,ctx.inputs,ctx.messageIds])while(map.size>1200)map.delete(map.keys().next().value);
}
const isEmptyDirCacheHit=(cache,dir,stat,nowMs,maxSkips)=>Boolean(
 stat&&!stat.isSymbolicLink()&&stat.isDirectory()&&cache&&cache.dir===dir&&stat.ino!==0n&&
 sameStat(cache,stat)&&nowMs-cache.scannedAt<1000&&cache.skips<maxSkips&&
 cache.cachedAtNs-(stat.mtimeNs>stat.ctimeNs?stat.mtimeNs:stat.ctimeNs)>=100_000_000n
);
const makeEmptyDirCache=(dir,stat,nowMs)=>({
 dir,dev:stat.dev,ino:stat.ino,size:stat.size,nlink:stat.nlink,mtimeNs:stat.mtimeNs,ctimeNs:stat.ctimeNs,
 cachedAtNs:BigInt(nowMs)*1_000_000n,scannedAt:nowMs,skips:0,
});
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
  if(!readOnly&&reg.managedAgentId&&reg.terminalVisible!==true){
   const dir=path.join(directory,'notifications',ctx.runId);
   const dirStat=fs.lstatSync(dir,{bigint:true,throwIfNoEntry:false}),nowMs=Date.now();
   if(isEmptyDirCacheHit(ctx.notificationDirEmpty,dir,dirStat,nowMs,4)){ctx.notificationDirEmpty.skips++;}
   else if(dirStat){
    let names=[];try{names=fs.readdirSync(dir);}catch(e){if(e.code!=='ENOENT')throw e;}
    ctx.notificationDirEmpty=!names.length&&!dirStat.isSymbolicLink()&&dirStat.isDirectory()?makeEmptyDirCache(dir,dirStat,nowMs):null;
    for(const name of names){
     if(!/^[a-f0-9-]+\.json$/i.test(name))continue;
     const n=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
     if(ctx.notificationSeen.has(n.id))continue;
     ctx.notificationSeen.add(n.id);
     if(n.terminalId===ctx.terminalId&&n.runId===ctx.runId&&n.sessionId===reg.sessionId&&!pendingInteraction(directory,ctx.runId)){
      notice(ctx,'warning',fallbackNotice,undefined,'fallback-permission-'+n.id);
     }
     fs.unlinkSync(path.join(dir,name));
    }
    while(ctx.notificationSeen.size>2000)ctx.notificationSeen.delete(ctx.notificationSeen.values().next().value);
   }
  }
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
   const boundary=()=>{ctx.normalizer.endUnresolved();publish(ctx);ctx.normalizer.segment++;ctx.normalizer.subagents.agents.clear();notice(ctx,'info',ctx.clearPending?'会话已清空并切换。':'会话已切换。',undefined,'segment-'+ctx.normalizer.segment);ctx.clearPending=false;};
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
  if(reg.ended&&!isSessionSwitchEnd(reg.endReason)&&!ctx.registration?.ended){ctx.normalizer.endUnresolved();publish(ctx);if(ctx.activity)ctx.activity.terminalEnded(await managedExit(directory,ctx.terminalId,ctx.runId));}
  ctx.registration=reg;ctx.warning=null;
  if(!readOnly)ctx.hub?.watch([directory,path.dirname(ctx.regFile),path.dirname(reg.transcriptPath),subagentDirectory(reg.transcriptPath),path.join(directory,'streams'),...(ctx.runId?[path.join(directory,'interactions',ctx.runId)]:[])]);
  return count>0;
 }catch(e){
  if(ctx.retired)return false;
  const message='无法读取终端会话：'+(e.code??e.message);
  if(ctx.warning!==message){ctx.warning=message;notice(ctx,'warning','聊天记录暂时无法完整显示。请重新打开对话。');log('warning',message);}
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
 if(typeof finishForeground==='function')finishForeground(ctx);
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
 const formal=process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1';
 const guardedUpdate=activeCallback(ctx,value=>update(ctx,value));
 ctx.delivery.freezeWritten?.(ctx.delivery.state.entries.map(e=>e.id));
 ctx.activity=new Activity({queue:ctx.delivery,formal,lifecycle:event=>{
  if(ctx.retired)return;
  if(event.state!=='started'){if(typeof finishForeground==='function')finishForeground(ctx);}
  else if(typeof startForeground==='function')startForeground(ctx);
  if(formal)send(ctx,{jsonrpc:'2.0',method:'_terminal_chat/turn',params:{...event,generation:lifecycleGeneration,sequence:++lifecycleSequence}});
 },result:activeCallback(ctx,(id,stopReason)=>result(ctx,id,{stopReason})),fail:activeCallback(ctx,(id,error)=>send(ctx,{jsonrpc:'2.0',id,error:{code:-32001,message:'本轮失败',data:{type:error.type}}})),emit:guardedUpdate,log});
 ctx.activity.trackRecoveredDelivery();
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
 let fallbackCommands;
 try{
  fallbackCommands=await discoverCommands({homeDir:os.homedir(),cwd:commandCwd,managed:hidden});
 }catch(error){
  if(typeof log==='function')log('commands-discover-warning',{error:String(error)});
  fallbackCommands=await discoverCommands({managed:hidden});
 }
 if(ctx.retired)return false;
 const commandErrors=fallbackCommands.errors;
 if(commandErrors?.length){
  if(typeof log==='function')log('commands-discover-warning',{errors:commandErrors});
  if(typeof notice==='function'){
   const sample=commandErrors.slice(0,3).map(({file,name,code,message})=>file.split(/[\\/]/).at(-1)+' ('+(code===name?message:code)+')');
   const more=commandErrors.length>sample.length?'，另有 '+(commandErrors.length-sample.length)+' 项':'';
   notice(ctx,'warning','已跳过自定义命令文件或目录：'+sample.join('、')+more);
  }
 }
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
 const stopSamples=new WeakMap();
 let inputBinding;
 const connectionEvidence=new WeakMap();
 let connecting, retryAt=0;
 const connectionLost=binding=>!binding||binding.client.isConnected===false||binding.connection.losses!==binding.losses;
 async function ensureTerminalClient(){
  if(ctx.terminalClient&&ctx.terminalClient.isConnected!==false)return ctx.terminalClient;
  if(connecting)return connecting;
  if(Date.now()<retryAt)throw Error('终端连接正在恢复');
  const old=ctx.terminalClient;
  connecting=(async()=>{
   await old?.close();
   if(!currentRun())throw Error('STALE_SESSION');
   const client=new DaemonClient({url:localEndpoint(process.env.TERMINAL_CHAT_DAEMON_URL),clientId:'terminal-chat-delivery-'+boundTerminalId,clientType:'cli',reconnect:{enabled:false}});
   try{
    await client.connect();
    if(!currentRun())throw Error('STALE_SESSION');
    ctx.terminalClient=client;
    return client;
   }catch(error){retryAt=Date.now()+1000;await client.close();throw error;}
  })();
  try{return await connecting;}finally{connecting=undefined;}
 }
 ctx.delivery=new DeliveryQueue({directory,terminalId:ctx.terminalId,runId:ctx.runId,managed:hidden,log,emit:activeCallback(ctx,value=>deliveryUpdate(ctx,value)),
  echo:()=>{if(!currentRun())throw Error('STALE_SESSION');return inputBinding.client.captureTerminal(boundTerminalId,{stripAnsi:true});},
  watchWriteConnection:()=>{const binding=inputBinding;return ()=>connectionLost(binding);},
  inputInvalidated:()=>{
   if(ctx.retired||inputBinding?.invalidated||ctx.terminalId!==boundTerminalId||ctx.runId!==boundRunId||ctx.terminalClient!==inputBinding?.client||connectionLost(inputBinding))return true;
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
   if(reg.ended&&isSessionSwitchEnd(reg.endReason))return {ready:false,reason:'正在切换会话'};
   if(reg.ended)return {ready:false,reason:'ended',exit:await managedExit(directory,boundTerminalId,boundRunId)};
   if(pendingInteraction(directory,ctx.runId))return {ready:false,reason:'请先处理上面的审批或提问，处理完会自动发送；如果直接在对话里发新消息，上面的卡片可能会被取消'};
   const client=await ensureTerminalClient();
   if(!currentRun())throw Error('STALE_SESSION');
   let connection=connectionEvidence.get(client);
   if(!connection){connection={losses:0};connectionEvidence.set(client,connection);client.subscribeConnectionStatus?.(state=>{if(state.status!=='connected')connection.losses++;});}
   const losses=connection.losses;
   const {terminals}=await client.listTerminals();if(!currentRun())throw Error('STALE_SESSION');const present=terminals.some(t=>t.id===ctx.terminalId&&(!t.workspaceId||t.workspaceId===reg.workspaceId));
   if(!present)return {ready:false,reason:'ended',exit:await managedExit(directory,boundTerminalId,boundRunId)};
   const capture=await client.captureTerminal(ctx.terminalId,{stripAnsi:true});
   if(!currentRun())throw Error('STALE_SESSION');
   if(ctx.terminalClient!==client||connectionLost({client,connection,losses}))return {ready:false,reason:'no-capture'};
   // An inspect already awaiting RPCs can finish after paste. Keep the binding
   // fixed for the whole writing unit, including its latched loss evidence.
   if(ctx.delivery?.state.entries.some(e=>e.state==='writing'))return {ready:false,reason:'writing'};
   inputBinding={client,connection,losses,workspaceId:reg.workspaceId,sessionId:reg.sessionId,transcriptPath:reg.transcriptPath,observedRegistration:ctx.registration};
   if(Array.isArray(capture.lines))stopSamples.set(capture.lines,inputBinding);
   return {...terminalState({lines:capture.lines,present}),lines:capture.lines,sessionId:reg.sessionId,transcriptPath:reg.transcriptPath,awaitingTranscript:!reg.userPromptSeen&&reg.sessions?.some(s=>s.sessionId===reg.sessionId&&s.transcriptPath===reg.transcriptPath&&s.awaitingTranscript&&!s.userPromptSeen)===true};
  },
  write:async(target,data)=>{if(!currentRun()||target!==ctx.terminalId)throw Error('终端写入绑定不符');ctx.terminalClient.sendTerminalInput(ctx.terminalId,{type:'input',data});}
 });
 const registeredInput=frame=>{
  const r=JSON.parse(fs.readFileSync(ctx.regFile,'utf8'));
  return currentRun()&&!r.ended&&r.v===1&&r.terminalId===boundTerminalId&&r.runId===boundRunId&&
   r.managedAgentId===ctx.managed.intent.agentId&&r.managedSessionId===ctx.managed.sid&&
   !!r.workspaceId&&r.workspaceId===inputBinding?.workspaceId&&validRegistrationId(r.sessionId)&&r.sessionId===frame.sessionId&&
   typeof r.transcriptPath==='string'&&path.isAbsolute(r.transcriptPath)&&r.transcriptPath===frame.transcriptPath;
 };
 ctx.delivery.controlInputCurrent=(first,latest)=>{
  const original=stopSamples.get(first.lines),fresh=stopSamples.get(latest.lines);
  return !!original&&!!fresh&&original.workspaceId===fresh.workspaceId&&original.client===fresh.client&&ctx.terminalClient===fresh.client&&!original.invalidated&&!connectionLost(original)&&registeredInput(latest);
 };
 ctx.delivery.detachedInputCurrent=registeredInput;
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
 if(typeof finishForeground==='function')finishForeground(ctx);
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
async function deliverManagedNotice(ctx,binding){
 if(ctx.retired)return false;
 const owner=ctx.managed;
 const event=managedNoticeEvent(binding);
 if(!event||ctx.managed.intent.noticeAck===event.id||ctx.noticeInFlight.has(event.id))return false;
 ctx.noticeInFlight.add(event.id);
 try{
  // Go through the transport callback, not a readiness buffer: an enqueued
  // update is not evidence of display. No ack is saved on a failed write.
  await displayNotice(ctx,'managed-notice-'+event.id,event.level,event.message);
  if(ctx.retired)return false;await owner.acknowledgeNotice(event.id,()=>!ctx.retired);return !ctx.retired;
 }finally{if(!ctx.retired)ctx.noticeInFlight.delete(event.id);}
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
 notice(ctx,'info',action==='停止'?'工具仍在运行，本轮正在停止。请等待结果，避免重复调用。':'工具仍在运行，终端需等待结果后才能重开。请稍候。',undefined,id);
}
async function showMcpTimeouts(ctx,{replay=false}={}){
 if(ctx.retired)return;
 const owner=ctx.managed;
 if(!replay&&Date.now()<ctx.mcpTimeoutCheckAt)return;
 ctx.mcpTimeoutCheckAt=Date.now()+1000;
 const receiptsDir=path.join(directory,'native-send-receipts',owner.sid);
 const rootStat=fs.lstatSync(path.join(directory,'native-send-receipts'),{bigint:true,throwIfNoEntry:false});
 if(!rootStat)return;
 const dirStat=rootStat.isDirectory()&&!rootStat.isSymbolicLink()?fs.lstatSync(receiptsDir,{bigint:true,throwIfNoEntry:false}):null;
 if(rootStat.isDirectory()&&!rootStat.isSymbolicLink()&&!dirStat)return;
 const nowMs=Date.now();
 if(isEmptyDirCacheHit(ctx.mcpReceiptsEmpty,receiptsDir,dirStat,nowMs,2)){ctx.mcpReceiptsEmpty.skips++;return;}
 const rows=nativeRunStatus({directory,sessionId:ctx.managed.sid});
 ctx.mcpReceiptsEmpty=dirStat&&!dirStat.isSymbolicLink()&&dirStat.isDirectory()&&!rows.length?makeEmptyDirCache(receiptsDir,dirStat,nowMs):null;
 for(const row of rows){
  if(ctx.retired)return;
  if(row.agentId!==owner.intent.agentId||row.channel!=='mcp'||row.phase!=='unknown'||row.errorCode!==MCP_UPSTREAM_TIMEOUT||ctx.mcpTimeoutNotices.has(row.attemptId))continue;
  await displayNotice(ctx,'paseo-mcp-timeout-'+row.attemptId,'warning','工具等待超时，结果待确认。请到 Paseo 核对结果后再决定是否重试。');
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
let closeRequested=false;
function showBlockedMode(ctx,error){
 update(ctx,{sessionUpdate:'config_option_update',configOptions:error.modeConfig.configOptions});
 update(ctx,{sessionUpdate:'current_mode_update',currentModeId:error.modeConfig.mode});
 notice(ctx,'warning','工具结果待确认，权限模式未切换。请核对工具结果后再试。');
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
 const record={owner:ctx,request,release,answered(){if(lane.held.get(id)===record)lane.held.delete(id);if(typeof finishForeground==='function')finishForeground(request);clearTimeout(record.timer);resolve();},retire(){if(lane.byId.get(id)===request)send(ctx,staleAnswer(id),undefined,request);record.answered();}};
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
 const frameBlocks={
  menu:'终端正在显示交互菜单或确认框，无法插入消息',
  ended:'终端里的 Claude 已退出，无法插入消息',
  draft:'终端输入框里已有未发送内容，无法插入消息',
  'transcript-view':'终端正处于详细记录视图，无法插入消息',
 };
 let imageSave,unsentImages,outcome;
 const replySteer=(accepted,reason='')=>{outcome={accepted,reason};};
 const dead=()=>transportClosed||process.stdout.destroyed;
 const stateChanged=()=>retiredMirror||ctx.retired||receivedCancelEpoch!==cancelEpoch||!ctx.activity?.canSteer(p.expectedTurnId)||
  ctx.permissionReplies?.size>0||(directory&&ctx.runId&&pendingInteraction(directory,ctx.runId));
 try{
  if(dead())return;
  if(retiredMirror||!ctx||ctx.retired){replySteer(false,'会话已退役，无法插入消息');return;}
  if(receivedCancelEpoch!==cancelEpoch){replySteer(false,'当前轮次正在取消，无法插入消息');return;}
  if(!p||typeof p.clientMessageId!=='string'||!p.clientMessageId||typeof p.expectedTurnId!=='string'||!p.expectedTurnId||p.sessionId!==ctx.sessionId){replySteer(false,'插入请求参数或会话身份不匹配');return;}
  const hasExpiresAt=p.expiresAt!==undefined,hasTtlMs=p.ttlMs!==undefined;
  if((hasExpiresAt&&!Number.isFinite(p.expiresAt))||(hasTtlMs&&(!Number.isFinite(p.ttlMs)||p.ttlMs<=0))){replySteer(false,'插入请求失效时间无效');return;}
  const nowMono=()=>typeof performance==='object'&&typeof performance?.now==='function'?performance.now():Date.now();
  const remainingMs=()=>Math.min(hasExpiresAt?p.expiresAt-Date.now():Infinity,hasTtlMs?receivedMono+p.ttlMs-nowMono():Infinity);
  const isExpired=()=>remainingMs()<=0;
  const awaitBeforeExpiry=promise=>{
   if(isExpired()){void Promise.resolve(promise).catch(()=>{});return Promise.resolve({expired:true});}
   const rem=remainingMs();
   if(!Number.isFinite(rem))return Promise.resolve(promise).then(value=>({expired:false,value}));
   return new Promise((resolve,reject)=>{
    let done=false;
    const timer=setTimeout(()=>{if(!done){done=true;resolve({expired:true});}},Math.max(0,rem));
    timer.unref?.();
    Promise.resolve(promise).then(
     value=>{if(!done){done=true;clearTimeout(timer);resolve({expired:false,value});}},
     error=>{if(!done){done=true;clearTimeout(timer);reject(error);}},
    );
   });
  };
  const expiredFail=()=>{if(!isExpired())return false;replySteer(false,'插入请求已超时失效，无法插入消息');return true;};
  if(expiredFail())return;
  if(ctx.managed?.unbound||ctx.managed?.historyGuard||ctx.managed?.openFailed||ctx.managedOpening||ctx.managedPolling||ctx.replaying||!ctx.delivery||!ctx.activity||(ctx.managed&&!ctx.bound)||(directory&&legacyOperationBlocks(directory,ctx.sessionId))){replySteer(false,'终端会话未就绪或处于管理待处理状态，无法插入消息');return;}
  if(ctx.managed?.intent?.restartRequest){replySteer(false,'终端正在等待重启，无法插入消息');return;}
  if(!ctx.activity.canSteer(p.expectedTurnId)){replySteer(false,'当前没有匹配的前台轮次或处于取消状态，无法插入消息');return;}
  if(ctx.permissionReplies?.size>0||(directory&&ctx.runId&&pendingInteraction(directory,ctx.runId))){replySteer(false,'当前有待确认的权限卡片或提问，无法插入消息');return;}
  if(!Array.isArray(p.prompt)||!p.prompt.length){replySteer(false,'没有可插入的消息内容');return;}
  if(p.prompt.some(b=>!b||(b.type!=='text'&&b.type!=='image')||(b.type==='text'&&typeof b.text!=='string'))){replySteer(false,'包含不支持的附件或内容块，无法插入消息');return;}
  const imageBlocks=p.prompt.filter(b=>b.type==='image'),raw=p.prompt.filter(b=>b.type==='text').map(b=>b.text??'').join('\n');
  const parts=raw.split(/(?<=<\/paseo-system>)\n+(?=<paseo-system )/);
  if(imageBlocks.length&&parts.length!==1){replySteer(false,'多来源批量消息的图片归属不明确，无法插入消息');return;}
  const checkGuarded=async(promise,onExpired)=>{
   const res=await awaitBeforeExpiry(promise);
   if(res.expired&&onExpired)onExpired();
   ctx=promptRun(ctx);
   if(dead())return null;
   if(res.expired||expiredFail()){if(res.expired)replySteer(false,'插入请求已超时失效，无法插入消息');return null;}
   return res;
  };
  if(ctx.managed){
   const pendingCheck=await checkGuarded(ctx.managed.hasPendingOptions());
   if(!pendingCheck)return;
   if(pendingCheck.value){replySteer(false,'有待生效的配置改动需要重启终端，无法插入消息');return;}
  }else{ctx=promptRun(ctx);if(dead()||expiredFail())return;}
  if(stateChanged()){replySteer(false,'终端状态已变化，无法插入消息');return;}
  const hiddenManaged=!!ctx.delivery.managed;
  for(const part of parts){
   const parsed=parseMessage(part),cleaned=cleanPromptBody(parsed.body);
   if(routeCommand(parsed.body,{managed:hiddenManaged})||routeCommand(cleaned,{managed:hiddenManaged})||ctx.commands?.route?.(cleaned.trim())||/^\s*\//.test(cleaned)||/^\s*\//.test(parsed.body)||resumeGuard.intercept(ctx.sessionId,parsed.body)||forwardNotice(parsed.body)){replySteer(false,'命令消息不能插入当前轮次');return;}
  }
  if(!imageBlocks.length&&!parts.some(part=>cleanPromptBody(parseMessage(part).body).trim())){replySteer(false,'没有可插入的消息内容');return;}
  const existing=ctx.delivery.findEntry?.(p.clientMessageId);
  if(existing){replySteer(ctx.activity.active.entries.includes(existing.id)&&existing.state!=='expired',ctx.activity.active.entries.includes(existing.id)&&existing.state!=='expired'?'':'消息编号已使用，无法重复插入');return;}
  if(typeof ctx.delivery.inspect==='function'){
   const inspected=await checkGuarded(ctx.delivery.inspect());
   if(!inspected)return;
   if(stateChanged()){replySteer(false,'终端状态已变化，无法插入消息');return;}
   const blocked=frameBlocks[inspected.value?.reason];
   if(blocked){replySteer(false,blocked);return;}
  }
  let attachmentPaths=[];
  if(imageBlocks.length){
   if(!ctx.boundAgentId||imageBlocks.length>MAX_IMAGES){replySteer(false,'图片附件数量或对话身份无效，无法插入消息');return;}
   if(imageBlocks.some(img=>!STEER_IMAGE_TYPES.has(img.mimeType)||typeof img.data!=='string'||!img.data.length||img.data.length>Math.ceil(MAX_IMAGE_BYTES/3)*4)){replySteer(false,'包含不支持或无效的图片附件，无法插入消息');return;}
   const imageContext=ctx,controller=new AbortController();
   imageSave=beginPromptImages({agentId:ctx.boundAgentId,messageKey:p.clientMessageId,blocks:p.prompt},controller.signal);
   const saved=await awaitBeforeExpiry(imageSave.result);
   if(saved.expired){
    controller.abort(Error('Steer attachment save expired'));
    void imageSave.result.then(discardPromptImages,error=>{if(error!==controller.signal.reason)log('image-rollback-error',{error:String(error)});}).finally(imageSave.finish);
    imageSave=null;
   }else unsentImages=saved.value;
   ctx=promptRun(ctx);
   if(dead())return;
   if(saved.expired||expiredFail()){if(saved.expired)replySteer(false,'插入请求已超时失效，无法插入消息');return;}
   if(ctx!==imageContext||stateChanged()){replySteer(false,'终端状态已变化，无法插入消息');return;}
   if(unsentImages.rejected.length>0||(!unsentImages.paths.length&&!raw.trim())){replySteer(false,unsentImages.rejected[0]?.reason??'图片附件无效，无法插入消息');return;}
   attachmentPaths=unsentImages.paths;
  }
  if(expiredFail())return;
  let entries;
  try{entries=ctx.delivery.enqueue({prompt:p.prompt.filter(b=>b.type!=='image'),messageId:p.clientMessageId,attachmentPaths},ctx.activity.active.id);}
  catch(error){log('delivery-enqueue-error',{error:String(error)});replySteer(false,'无法保存消息队列，消息未入队');return;}
  const rejected=entries.find(entry=>entry.state==='expired'||entry.state!=='queued'&&!ctx.activity.active?.entries.includes(entry.id));
  if(!entries.length||rejected){replySteer(false,rejected?.reason||'消息未入队');return;}
  if(entries.some(entry=>entry.attachmentPaths===attachmentPaths))unsentImages=null;
  replySteer(true,'');
  try{ctx.activity.append(entries);}catch(error){log('steer-projection-error',{error:String(error)});}
 }catch(error){
  log('steer-error',{error:String(error)});
  replySteer(false,'桥接处理插入请求失败');
 }finally{
  if(unsentImages)await discardPromptImages(unsentImages);
  imageSave?.finish();
  if(outcome&&!dead()){
   const msg={jsonrpc:'2.0',method:'_terminal_chat/steer_result',params:{sessionId:p?.sessionId??ctx?.sessionId??'',clientMessageId:p?.clientMessageId??'',...outcome}};
   process.stdout.write(acpFrame(msg));
   log('out',acpSummary(msg));
  }
 }
}
async function archiveManagedSession(sid){
 const managed=currentSession.managed;
 if(!managed)throw Error('Managed archive unavailable');
 managedPath(directory,sid);
 const intent=await readJson(path.join(directory,'intents',sid+'.json'))??await readJson(path.join(directory,'intents-done',sid+'.json'));
 if(!intent||intent.directClosed)return;
 managed.sid=sid;
 managed.intent=intent;
 managed.runtime=await readJson(managedRuntime);
 await managed.closeDirect();
}
async function handleSessionRequest(ctx,m,p,_receivedCancelEpoch,allowHostWait){
 let promptTask,imageSave,unsentImages;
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
      if(ctx.managed.unbound)notice(ctx,'error','缺少恢复信息，无法接回终端。请打开新对话。');
     }
     resumeGuard.loaded(ctx.sessionId);
    }finally{if(!ctx.retired)ctx.managedOpening=false;}
    if(watchAfterLoad)watchManaged(ctx);
   }
   else if(m.method==='session/close'&&ctx.managed?.directMcp&&p.sessionId===ctx.sessionId){allowHostWait();await ctx.managed.closeDirect();ctx=promptRun(ctx);ctx.activity?.terminalEnded({kind:'user_closed'});result(ctx,m.id,{});}
   else if(ctx.managed?.historyGuard&&(m.method!=='session/prompt'||p.sessionId!==ctx.sessionId)){
    if(!['session/set_config_option','session/set_mode'].includes(m.method)||p.sessionId!==ctx.sessionId)throw ctx.managed.historyGuard;
    result(ctx,m.id,ctx.managed.confirmHistoryOption(m.method==='session/set_mode'?'mode':p.configId,p.value??p.modeId));
   }
   else if(ctx.managed&&['session/set_config_option','session/set_mode'].includes(m.method)){
    try{allowHostWait();const {notice:_notice,...response}=await ctx.managed.set(m.method==='session/set_mode'?'mode':p.configId,p.value??p.modeId);ctx=promptRun(ctx);result(ctx,m.id,response);}
    catch(error){
     if(error.modeConfig)showBlockedMode(ctx,error);
     throw error;
    }
   }
   else if(m.method==='session/prompt'){
    allowHostWait();
    const rawText=(p.prompt??[]).filter(b=>b.type==='text').map(b=>b.text??'').join('\n');
    ctx.nativeTextPromptId=rawText.trim()?m.id:null;
    promptTask={id:m.id,controller:new AbortController()};currentPrompt=promptTask;
    const signal=promptTask.controller.signal;
    const sync=()=>{throwIfCancelled(signal);ctx=promptRun(ctx);};
    throwIfCancelled(signal);
    if(m.id!==undefined&&typeof startForeground==='function')startForeground(m);
    const body=parseMessage(rawText).body,isCurrent=()=>!signal.aborted&&!promptRun(ctx).retired;
    if(ctx.managed?.historyGuard){
     const guarded=ctx.managed;
     const owns=()=>!signal.aborted&&!transportClosed&&!ctx.retired&&ctx.managed===guarded&&_receivedCancelEpoch===cancelEpoch;
     const promoted=await guarded.promoteHistory({signal,allowHostWait,isCurrent:owns});
     if(!owns())throw guarded.historyGuard;
     ctx.managed=promoted;
     watchManaged(ctx);
    }
    const currentBinding=ctx.managed?await ctx.managed.binding({forPrompt:true,isCurrent}):null;
    sync();
    const hiddenManaged=!!ctx.managed&&ctx.managed.runtime.hiddenTerminal!==false&&currentBinding?.terminalVisible!==true;
    const settingsRoute=routeCommand(body,{managed:hiddenManaged});
    if(settingsRoute){
     clearTimeout(ctx.activity?.cancelTimer);if(ctx.activity)ctx.activity.cancelTimer=null;
     const {notice,configOptions:options}=['menu','resume'].includes(settingsRoute.destination)?{notice:commandNotice(settingsRoute)}:await handleSettingsCommand(settingsRoute,ctx.managed);
     ctx=promptRun(ctx);if(options)update(ctx,{sessionUpdate:'config_option_update',configOptions:options});
     emitUpdate(ctx,noticeUpdate(['resume','menu'].includes(settingsRoute.destination)?'warning':'info',notice));
     result(ctx,m.id,{stopReason:'end_turn'});return;
    }
    if(resumeGuard.intercept(p.sessionId,body)){failPrompt(ctx,m.id,'恢复命令未送出。请继续在当前对话发送消息。');return;}
    if(ctx.managed&&body.trim()==='/restart-terminal'){
     if(ctx.managed.unbound){failPrompt(ctx,m.id,'缺少恢复信息，无法重开终端。请打开新对话。');return;}
     let restarted;
     try{({ctx,b:restarted}=await readyManaged(ctx,true,signal,true));}
     catch(e){sync();const failed=await ctx.managed.binding({isCurrent});sync();if(failed?.state!=='close-timeout'||failed.terminalVisible!==true)throw e;failPrompt(ctx,m.id,'终端未按时关闭，重开失败。请检查终端后再重试。');return;}
     throwIfCancelled(signal);if(!await deliverManagedNotice(ctx,restarted))notice(ctx,'info','终端 Claude 已就绪。可以继续发送消息。');
     result(ctx,m.id,{stopReason:'end_turn'});return;
    }
    if(ctx.managed?.unbound){failPrompt(ctx,m.id,'缺少恢复信息，消息未送出。请打开新对话。');return;}
    if(ctx.managed)({ctx}=await readyManaged(ctx,false,signal));
    const pendingOptions=ctx.managed&&await ctx.managed.hasPendingOptions();ctx=promptRun(ctx);
    const blockedMode=pendingOptions&&await ctx.managed.discardBlockedMode();ctx=promptRun(ctx);
    if(blockedMode)showBlockedMode(ctx,blockedMode);
    if(pendingOptions&&!blockedMode){
     clearTimeout(ctx.activity?.cancelTimer);if(ctx.activity)ctx.activity.cancelTimer=null;
     announceMcpWait(ctx,'重启');
     for(const end=Date.now()+1800000;;){
      const waiting=ctx.activity?.active||pendingInteraction(directory,ctx.runId)||(await ctx.delivery.inspect()).busy;
      if(ctx.retired)return;if(!waiting)break;
      throwIfCancelled(signal);if(Date.now()>=end)throw Error('仍在等待本轮结束或审批/提问，请处理后重发');
      await pauseControl(100,signal);if(ctx.retired)return;
     }
     throwIfCancelled(signal);
     try{({ctx}=await readyManaged(ctx,true,signal));}
     catch(e){
      sync();const blocked=e.code==='NATIVE_RUN_SEND_UNRESOLVED'&&await ctx.managed.discardBlockedMode();ctx=promptRun(ctx);
      if(blocked)showBlockedMode(ctx,blocked);
      else{
       if(e.code==='OPTIONS_RESTART_CANCELLED'){
        const b=await ctx.managed.binding({isCurrent});sync();
        update(ctx,{sessionUpdate:'config_option_update',configOptions:configOptions(ctx.managed.options)});
        update(ctx,{sessionUpdate:'current_mode_update',currentModeId:ctx.managed.options.mode});
        await deliverManagedNotice(ctx,b);
       }
       failPrompt(ctx,m.id,'按新设置重开失败，消息未送出。请用 /restart-terminal 重开后再发。');return;
      }
     }
    }
    throwIfCancelled(signal);
    if(!ctx.delivery){failPrompt(ctx,m.id,'当前对话未连接终端，消息未送出。请打开新对话。');return;}
    let attachmentPaths=[];
    if(p.prompt?.some(b=>b.type==='image')){
     try{
      if(!ctx.boundAgentId||typeof p.messageId!=='string'||!p.messageId)throw Error('图片缺少稳定的对话或消息编号，请重新发送');
      if(rawText.split(/(?<=<\/paseo-system>)\n+(?=<paseo-system )/).length!==1)throw Error('多来源批量消息的图片归属不明确，请分开发送');
      imageSave=beginPromptImages({agentId:ctx.boundAgentId,messageKey:p.messageId,blocks:p.prompt},signal);
      unsentImages=await imageSave.result;
     }catch(error){sync();log('image-save-error',{error:String(error)});failPrompt(ctx,m.id,'图片无法保存，消息未送出。请重新添加图片后再发。');return;}
     throwIfCancelled(signal);
     if(ctx!==promptRun(ctx)||ctx.retired||transportClosed||process.stdout.destroyed)return;
     attachmentPaths=unsentImages.paths;
     if(!attachmentPaths.length&&!body.trim()){failPrompt(ctx,m.id,'图片无法接收，消息未送出。请重新添加图片后再发。');return;}
     if(unsentImages.rejected.length)notice(ctx,'warning','部分图片无法接收，其余内容将继续发送。请检查附件后再补发。');
    }
    throwIfCancelled(signal);if(ctx.retired)return;
    const note=forwardNotice(body);if(note)emitUpdate(ctx,noticeUpdate('info',note));
    let entries;
    try{entries=ctx.delivery.enqueue({...p,prompt:p.prompt?.filter(b=>b.type!=='image'),attachmentPaths},m.id);}
    catch(error){log('delivery-enqueue-error',{error:String(error)});failPrompt(ctx,m.id,'无法保存消息队列，消息未入队');return;}
    const rejected=entries.find(entry=>entry.state==='expired');
    if(rejected){failPrompt(ctx,m.id,rejected.reason||'消息未入队');return;}
    if(entries.some(entry=>entry.state==='queued'&&entry.attachmentPaths===attachmentPaths))unsentImages=null;
    const turnId=typeof p.turnId==='string'&&p.turnId?p.turnId:(typeof p.messageId==='string'&&p.messageId?'acp:'+p.messageId:String(m.id));
    ctx.activity.open(m.id,entries,turnId);holdAnswer(ctx,m);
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
   if(promptTask?.controller.signal.aborted){if(m.id!==undefined)result(ctx,m.id,{stopReason:'cancelled'});return;}
   log('error',{error:String(e),code:e.code});
   if(m.method==='session/prompt'){
    const message=e.message===missingRecoveryNotice?'缺少恢复信息，消息未送出。请打开新对话。':
     e.code==='NATIVE_RUN_SEND_UNRESOLVED'?'上一次操作结果待确认，本条消息未送出。请核对后再发。':
     '终端处理消息时出错。请检查终端和对话记录后再决定是否重发。';
    failPrompt(ctx,m.id,message);
   }else if(m.id!==undefined)send(ctx,{jsonrpc:'2.0',id:m.id,error:{code:-32603,message:String(e),...(e.code==='NATIVE_RUN_SEND_UNRESOLVED'?{data:{code:e.code}}:{})}});
  }
  finally{
   if(typeof finishForeground==='function'&&promptRun(ctx).requests.held?.get(m.id)?.request!==m)finishForeground(m);
   if(unsentImages)await discardPromptImages(unsentImages);
   imageSave?.finish();
   if(promptTask)try{ctx=promptRun(ctx);if(!ctx.retired)await ctx.managed?.finishPrompt();}catch(e){log('managed-prompt-finalize-error',{error:String(e)});}
   if(currentPrompt===promptTask){currentPrompt=null;if(ctx.managed&&!transportClosed)void pollManaged(ctx);}
  }
}
async function discardPromptImages(images){
 if(!images)return;
 try{await rollbackImages(images);}
 catch(error){log('image-rollback-error',{error:String(error)});}
}
const pendingImageSaves=new Map();
function beginPromptImages(input,signal){
 const key=JSON.stringify([input.agentId.toLowerCase(),input.messageKey]);
 const previous=pendingImageSaves.get(key)??Promise.resolve();
 const {promise,resolve}=Promise.withResolvers();
 const tail=previous.then(()=>promise);
 pendingImageSaves.set(key,tail);
 return {
  result:previous.then(()=>saveImages(input,{root:path.join(directory,'attachments'),signal})),
  finish(){resolve();if(pendingImageSaves.get(key)===tail)pendingImageSaves.delete(key);},
 };
}
if(process.argv.includes('--terminal-chat-read-catalog'))result(currentSession,'catalog',providerCatalog());
else if(process.argv.includes('--terminal-chat-archive')){
 void archiveManagedSession(process.argv[process.argv.indexOf('--terminal-chat-archive')+1]).catch(error=>{
  log('archive-error',{error:String(error)});process.exitCode=1;
 });
}
else readline.createInterface({input:process.stdin}).on('line',line=>{
 try{const reply=JSON.parse(line);if(reply.method==='_terminal_chat/detach'){detached=true;return;}if(reply.method==='_terminal_chat/close'){closeRequested=true;return;}if(reply.method==='session/close'&&reply.params?.sessionId===currentSession.sessionId)closeRequested=true;if(reply.method==='session/cancel'){acceptCancel(reply);return;}if(reply.method==='_terminal_chat/permission_reply'){answerPermission(currentSession,reply.params);return;}}catch{}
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
}).on('close',async()=>{
 const detachAt=performance.now();
 let drainEnd=detachAt+PLUGIN_GRACE_MS;
 const expire=()=>{emitDiagnostic('PROBE_FAILED');process.exit(1);};
 let deadline=detached?setTimeout(expire,PLUGIN_GRACE_MS):null;
 transportClosed=true;
 for(const item of currentSession.localOutputs.values())clearTimeout(item.timer);
 cancelEpoch++;currentPrompt?.controller.abort();
 for(const record of currentSession.requests.held?.values()??[])record.release();
 clearInterval(managedTimer);currentSession.interactions?.close();closePermissionRun(currentSession);clearForeground();
 const closeTargets=s=>[s.activity,s.delivery,s.terminalClient,s.hub,s.barrier,s.reader,s.childReader,nativeCommands];
 if(detached){
  const delivery=currentSession.delivery,activity=currentSession.activity;
  if(delivery)delivery.drainExpired=()=>performance.now()>=drainEnd;
  if(process.env.TERMINAL_CHAT_DRAIN_BUDGET==='1'&&delivery?.state.entries.some(e=>e.state==='writing')){
   delivery.drainBudget=new Promise(resolve=>{
    const grant=ms=>{
     process.off('message',receive);process.off('disconnect',lost);
     drainEnd=Math.min(drainEnd,detachAt+ms);
     clearTimeout(deadline);deadline=setTimeout(expire,Math.max(0,drainEnd-performance.now()));
     resolve();
    };
    const lost=()=>grant(0);
    const receive=message=>{
     if(Number.isSafeInteger(message?.drainRemainingMs)&&message.drainRemainingMs>=0)grant(message.drainRemainingMs);
    };
    if(!process.connected){lost();return;}
    process.on('message',receive);process.once('disconnect',lost);
    process.send({draining:true},error=>{if(error)lost();});
   });
  }
  enableProcessLog(currentSession);
  await Promise.all([activity?.close(),delivery?.close()]);
  await Promise.allSettled([...closeTargets(currentSession).slice(2).map(x=>x?.close()),...pendingImageSaves.values()]);
  log('bridge-exit',{code:0,reason:'plugin-detach'});
  await sink.flushCounts();
  clearTimeout(deadline);process.exit(0);
 }
 await queue;await Promise.allSettled(pendingImageSaves.values());await settleAcceptedRequests();
 let closeCode=0;
 if(closeRequested)try{await currentSession.managed?.closeDirect();}catch(error){closeCode=['DIRECT_MCP_EXIT_UNCONFIRMED','DIRECT_MCP_PENDING_LAUNCHER_GONE'].includes(error.code)?73:1;}
 for(const target of closeTargets(currentSession))await target?.close();
 if(fatalExit)return;
 enableProcessLog(currentSession);log('bridge-exit',{code:closeCode,reason:'transport-closed'});
 await flushBeforeExit(sink.flushCounts);
 if(!fatalExit)process.exit(closeCode);
});
}
