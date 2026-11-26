// ACP terminal chat: durable delivery and read-only transcript projection.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {randomUUID} from 'node:crypto';
import {TranscriptReader,SubagentReader,subagentDirectory} from './plugin/server/reader.mjs';
import {Normalizer} from './plugin/server/parser.mjs';
import {ChangeHub} from './plugin/server/changes.mjs';
import {ReadinessBarrier} from './readiness.mjs';
import {StringDecoder} from 'node:string_decoder';
import {createLogger,acpSummary,processLogFile} from './logging.mjs';
import {emitDiagnostic} from './server/diagnostic-outlet.ts';
import {classifyError} from './server/error-classification.ts';
import {registrationPath,observeTranscript,hasBindingsEvidence,hasRebuildTrace,identifiesManagedSession,withRegistrationLock,writeRegistration,isSessionSwitchEnd,validRegistrationId} from './registration.mjs';
import {DaemonClient} from './sdk.mjs';
import {localEndpoint} from './readiness.mjs';
import {DeliveryQueue,terminalState,parseMessage} from './delivery.mjs';
import {Activity} from './activity.mjs';
import {Streaming} from './streaming.mjs';
import {ManagedBridge,notice as resumeNotice} from './managed-bridge.mjs';
import {directFlag,directOpenError} from './direct-mcp.mjs';
import {inflightMcpReceipts,missingRecoveryNotice} from './recovery-access.mjs';
import {InteractionBridge,pendingInteraction} from './interactions.mjs';
import {discoverCommands,routeCommand,handleSettingsCommand,commandNotice,forwardNotice,NativeCommands} from './commands.mjs';
import {LocalOutputChoices} from './local-command.mjs';
import {legacyOperationBlocks} from './managed-run.mjs';

import {saveImages} from './attachments.mjs';
import os from 'node:os';import {ResumeGuard,readResumePrompt,configOptions,initializeModelCatalog,providerCatalog} from './managed-contract.mjs';
import {fallbackNotice} from './hook/notify.mjs';
import {throwIfCancelled,pauseControl} from './control.mjs';
import {TitleSync} from './title-sync.mjs';
import {managedNoticeEvent,commandOwnsNotice} from './managed-notice.mjs';
import {nativeRunStatus} from './native-run-guard.mjs';
import {MCP_UPSTREAM_TIMEOUT,readMcpObservation,validMcpToolName} from './native-mcp-observation.mjs';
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
let terminalId,runId,regFile;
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
const logFile=processLogFile(logDirectory,'bridge',process.env.PASEO_AGENT_ID||terminalId);
const sink=createLogger(logFile);
const startupEvents=[];
const startupLog=(event,details)=>startupEvents.push([event,details]);
let logReady=false;
const log=(event,details)=>{if(logReady)sink(event,details);};
log.count=(...args)=>{if(logReady)sink.count(...args);};
function enableProcessLog(){
 if(retiredMirror||logReady)return;
 logReady=true;
 log('process',{terminalId,event:'start'});
 for(const [event,details] of startupEvents)sink(event,details);
 startupEvents.length=0;
}
let fatalExit=false;
async function flushBeforeExit(flush){
 let timer;
 try{
  const deadline=new Promise(resolve=>{timer=setTimeout(resolve,1000);});
  await Promise.race([flush(),deadline]);
 }finally{clearTimeout(timer);}
}
async function exitOnError(error,reason){
 if(fatalExit)process.exit(1);
 fatalExit=true;
 try{
  enableProcessLog();
  log('bridge-exit',{code:1,reason});
  emitDiagnostic(classifyError(error));
  await flushBeforeExit(sink.flush);
 }finally{process.exit(1);}
}
process.on('uncaughtException',error=>exitOnError(error,'uncaught-exception'));
process.on('unhandledRejection',error=>exitOnError(error,'unhandled-rejection'));
let freshCommands=false;
const nativeCommands=directory?new NativeCommands({directory,log,fetch:async(cwd,signal)=>{
 const client=new DaemonClient({url:localEndpoint(process.env.TERMINAL_CHAT_DAEMON_URL),clientId:'terminal-chat-command-list-'+randomUUID(),clientType:'cli',reconnect:{enabled:false}});
 const abort=()=>{void client.close();};signal.addEventListener('abort',abort,{once:true});
 try{if(signal.aborted)throw Error('command list cancelled');await client.connect();if(signal.aborted)throw Error('command list cancelled');const response=await client.listCommands({agentId:'draft-'+randomUUID(),draftConfig:{provider:'claude',cwd,model:'claude-opus-5-5',modeId:'default'}}),payload=response?.payload??response;if(payload?.error)throw Error(String(payload.error));return payload?.commands;}
 finally{signal.removeEventListener('abort',abort);await client.close();}
}}):null;
const resumeGuard=new ResumeGuard(readResumePrompt(process.env.TERMINAL_CHAT_PASEO_CONFIG??path.join(os.homedir(),'.paseo/config.json'),startupLog));
await initializeModelCatalog({installRoot:runtimeConfig?.paseoInstallRoot,claudePath:runtimeConfig?.claudePath,log:startupLog});
let nativeTextPromptId=null;
const acpFrame=message=>JSON.stringify(message).replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')+'\n';
const send=message=>{if(message.id===nativeTextPromptId&&(message.result!==undefined||message.error!==undefined))nativeTextPromptId=null;process.stdout.write(acpFrame(message));log('out',acpSummary(message));};
let transportClosed=false;
const displayNotice=(messageId,value)=>new Promise((resolve,reject)=>{
 if(transportClosed||process.stdout.destroyed){reject(Error('ACP transport closed'));return;}
 const message={jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',messageId,content:{type:'text',text:value}}}};
 process.stdout.write(acpFrame(message),error=>{if(error)reject(error);else{log('out',acpSummary(message));resolve();}});
});
process.stdout.on('error',error=>{transportClosed=true;currentPrompt?.controller.abort();log('transport-error',{error:String(error)});});
const result=(id,value)=>send({jsonrpc:'2.0',id,result:value});
const lifecycleGeneration=process.env.TERMINAL_CHAT_LIFECYCLE_GENERATION??randomUUID();let lifecycleSequence=0;
const permissionReplies=new Map();
const permissionKey=({requestId,questionIndex})=>requestId+':'+questionIndex;
const permissionNotice=(method,params)=>send({jsonrpc:'2.0',method,params});
function closePermissionRun(){
 for(const entry of permissionReplies.values()){
  permissionNotice('_terminal_chat/permission_resolved',entry.binding);
  entry.resolve({outcome:{outcome:'cancelled'}});
 }
 permissionReplies.clear();
}
function requestPermission(params,sid,cardRun){
 const {_meta,toolCall,options}=params;
 const binding={sessionId:sid,runId:cardRun,requestId:_meta['terminal-chat/request-id'],questionIndex:_meta['terminal-chat/question-index']};
 if(sid!==sessionId||cardRun!==runId||transportClosed)return Promise.resolve({outcome:{outcome:'cancelled'}});
 return new Promise(resolve=>{
  permissionReplies.set(permissionKey(binding),{binding,resolve});
  permissionNotice('_terminal_chat/permission_requested',{...binding,toolCall,options});
 });
}
function answerPermission(params){
 const pending=params&&permissionReplies.get(permissionKey(params));
 if(!pending||params.sessionId!==sessionId||params.runId!==runId||
    Object.keys(pending.binding).some(key=>pending.binding[key]!==params[key]))return;
 permissionReplies.delete(permissionKey(params));
 pending.resolve(params.result);
}
// A native durable timeline must not be replaced by M1's 300-row panel tail.
let boundOptions,interactions,commands,boundAgentId,pendingTitle,titleSync,titleUpdating=false;
function flushTitle(){if(!pendingTitle||titleUpdating||!terminalClient||!boundAgentId||!titleSync)return;const title=pendingTitle,agentId=boundAgentId,client=terminalClient,sync=titleSync;titleUpdating=true;void sync.apply(client,title).then(applied=>{if(applied!==false&&boundAgentId===agentId&&pendingTitle===title)pendingTitle=null;}).catch(e=>log('title-update-error',{error:String(e)})).finally(()=>titleUpdating=false);}
const transcriptReader=()=>new TranscriptReader({window:Infinity,getModel:()=>boundOptions?.model});
let sessionGeneration=0;
const generationCallback=(generation,fn)=>{const ownerTerminal=terminalId,ownerRun=runId;return (...args)=>{if(generation===sessionGeneration&&terminalId===ownerTerminal&&runId===ownerRun)return fn(...args);};};
let sessionId, hub, barrier, delivery, activity, streaming, terminalClient, reader=transcriptReader(), childReader=new SubagentReader(), normalizer=new Normalizer(), version=0, registration, warning,clearPending=false,projectedSid=null,projectedOwner=null,loadSeen=new Set(),loadTextSeen=new Set(),readOnlyProjection=false,replayActivity=null,cursorHandoff=null;
const outputs=new Map(),inputs=new Map(),sentTools=new Set(),messageIds=new Map();
const localOutputs=new Map(),localOutputSent=new Set();
const projectedCards=new Map();
const projectionKey=()=>JSON.stringify([sessionId,managed?.intent?.agentId,terminalId,runId]);
const localOutputChoices=directory?new LocalOutputChoices({directory}):null;
function showLocalOutput(row){const chosen=(managed?.historyBinding||readOnlyProjection)?localOutputChoices?.read(row.id)??row:localOutputChoices?.choose(row)??row;text(row.id,chosen.text);localOutputSent.add(row.id);clearTimeout(localOutputs.get(row.id)?.timer);localOutputs.delete(row.id);}
function flushLocalOutputs({force=false}={}){for(const [id,item]of localOutputs){if(force||item.row.format==='markdown'||Date.now()-item.at>=1500){try{showLocalOutput(item.row);}catch(e){log('local-output-persist-failed',{id,error:String(e)});}}}}
const exitPlans=new Map();
const interactionCompletions=new Map();
const notificationSeen=new Set();
const emitUpdate=u=>send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:u}});
const deferredTools=new Map();
const forward=u=>readOnlyProjection?emitUpdate(u):barrier?barrier.push(u):emitUpdate(u);
const update=u=>{if(readOnlyProjection){forward(u);return;}if(u.toolCallId&&streaming?.hasPending()){deferredTools.set(u.toolCallId,u);return;}if(u.toolCallId)deferredTools.delete(u.toolCallId);forward(u);};
function flushTools(){if(streaming?.hasPending())return;for(const u of deferredTools.values())forward(u);deferredTools.clear();}
// Delivery cards belong exclusively to the foreground that created them.
// On load, replay frozen snapshots only; never update them from a later turn.
let replayingCards=false,replaying=false,replaySeen=new Set(),replayPending=[],replayInteractionUpdates=[],replayProjectedInteractions=new Set();
const recorded=e=>!!(e.recordId&&delivery?.state.recordMap[e.recordId]===e.id);
function replayDelivery(e){
 if(!e||replaySeen.has(e.id)||readOnlyProjection&&!e.cardSnapshot)return;
 replaySeen.add(e.id);
 const key=projectionKey();if(!projectedCards.has(key))projectedCards.set(key,new Set());projectedCards.get(key).add(e.id);
 if(loadTextSeen.has(e.id)&&!readOnlyProjection){
  const emit=delivery.emit;
  delivery.emit=u=>{if(u.sessionUpdate!=='user_message_chunk'&&u.messageId!=='flush-delivery-'+e.id)emit(u);};
  try{delivery.replayEntry(e);}finally{delivery.emit=emit;}
 }else delivery.replayEntry(e);
}
function replayCompletionsBefore(t){
 for(const entry of replayInteractionUpdates.filter(e=>e.at<=t).sort((a,b)=>a.at-b.at)){if(!replayProjectedInteractions.has(entry.update.toolCallId)){barrier?.excludeReplayWatermark(entry.update);update(entry.update);replayProjectedInteractions.add(entry.update.toolCallId);}}
 replayInteractionUpdates=replayInteractionUpdates.filter(e=>e.at>t);
}
function replayBefore(at){
 const t=Date.parse(at);if(!Number.isFinite(t))return;
 while(replayPending.length&&replayPending[0].createdAt<=t){const entry=replayPending.shift();replayCompletionsBefore(entry.createdAt);replayDelivery(entry);}
 replayCompletionsBefore(t);
}
const deliveryUpdate=u=>{if(!replayingCards&&!u.rawInput?.compaction&&!u.rawInput?.reconciled&&!u.rawInput?.claudeQueued&&u.sessionUpdate==='tool_call_update'&&!activity?.active?.entries.includes(u.rawInput?.messageId)&&!activity?.pending(u.rawInput?.messageId)&&!activity?.transferredId(u.rawInput?.messageId))return;forward(u);activity?.checkDelivery();};
const text=(messageId,value,user=false)=>update({sessionUpdate:user?'user_message_chunk':'agent_message_chunk',messageId,content:{type:'text',text:value}});
function publish(){
 const delta=normalizer.delta(version);version=delta.version;
 for(const row of delta.rows){
  if(replaying)replayBefore(row.at);
  if(row.localOutput){if(!localOutputSent.has(row.id)){if(localOutputChoices?.read(row.id))showLocalOutput(row);else{const pending=localOutputs.get(row.id);if(pending&&Date.now()-pending.at>=1500)flushLocalOutputs();if(!localOutputSent.has(row.id)){const timer=pending?.timer??setTimeout(()=>flushLocalOutputs(),1500);localOutputs.set(row.id,{row,at:pending?.at??Date.now(),timer});flushLocalOutputs();}}}continue;}
  flushLocalOutputs({force:true});
  if(row.kind==='compaction'){
   const entry=delivery?.findEntry(delivery?.state.recordMap[row.commandId])??delivery?.allEntries().find(e=>e.compactionRecordId===row.id.replace(/^compact:/,''));
   if(entry){if(replaying)replayDelivery(entry);continue;}
   const known=sentTools.has(row.id);sentTools.add(row.id);update({sessionUpdate:known?'tool_call_update':'tool_call',toolCallId:row.id,title:row.title,kind:'other',status:row.status,content:[{type:'content',content:{type:'text',text:row.title}}]});continue;
  }
  if(['assistant','user','divider'].includes(row.kind)){
   if(row.kind==='assistant'&&!readOnlyProjection&&streaming?.suppress(row.id))continue;
   if(row.kind==='user'){
    const mapped=delivery?.state.recordMap[row.id];
    if(mapped){const entry=delivery.findEntry(mapped);if(readOnlyProjection&&!entry?.cardSnapshot)loadTextSeen.add(mapped);else{if(replaying)replayDelivery(entry);continue;}}
   }
   if(row.kind==='divider'&&row.text==='会话已清空'){clearPending=true;continue;}
   const id=row.kind==='assistant'?(messageIds.get(row.id.replace(/:\d+$/,''))??row.id):row.id;
   text(id,row.kind==='divider'?'\n── '+row.text+' ──\n':row.text,row.kind==='user');
   // Paseo buffers user chunks until a non-user update, even outside a turn.
   if(row.kind==='user')text('flush-'+row.id,'');
  }
  else if(row.kind==='tool'){
   const known=sentTools.has(row.toolId);sentTools.add(row.toolId);
   const unknown=row.state==='unknown';
   const toolUpdate={sessionUpdate:known?'tool_call_update':'tool_call',toolCallId:row.toolId,
    title:row.description+(unknown?'（状态未知）':'')+(interactionCompletions.has(row.toolId)?' · '+interactionCompletions.get(row.toolId).title:''),kind:interactionCompletions.get(row.toolId)?.kind??({Bash:'execute',PowerShell:'execute',Read:'read',Edit:'edit',Write:'edit',Grep:'search',Glob:'search'})[row.name]??'other',
    status:({running:'in_progress',complete:'completed',failed:'failed',unknown:'failed'})[row.state],
    rawOutput:unknown?{message:'状态未知：没有收到工具结束记录'}:row.state==='failed'?{message:outputs.get(row.toolId)??'工具执行失败'}:undefined,
    rawInput:inputs.get(row.toolId),content:[...(interactionCompletions.get(row.toolId)?.content??[]),...(exitPlans.has(row.toolId)?[{type:'content',content:{type:'text',text:exitPlans.get(row.toolId)}}]:unknown?[{type:'content',content:{type:'text',text:'状态未知：没有收到工具结束记录'}}]:row.notificationText?[{type:'content',content:{type:'text',text:row.notificationText}}]:outputs.has(row.toolId)?[{type:'content',content:{type:'text',text:outputs.get(row.toolId)}}]:[]),...(row.subagentText?[{type:'content',content:{type:'text',text:row.subagentText}}]:[])]};
   update(toolUpdate);
   if(replaying&&interactionCompletions.has(row.toolId)&&!replayProjectedInteractions.has(row.toolId)){replayProjectedInteractions.add(row.toolId);if(!['complete','failed'].includes(row.state))update(interactionCompletions.get(row.toolId));}
  }
 }
}
function accept(record){
 if(record.isSidechain){normalizer.accept(record);return;}
 delivery?.displayRecord(record);
 delivery?.observeCompaction(record);
 if(!readOnlyProjection)activity?.record(record,{replay:replaying});
 if(replaying&&(!activity||readOnlyProjection)&&replayActivity&&record.type!=='queue-operation')replayActivity.replayRecord(record);
 if(!readOnlyProjection)streaming?.transcript(record);
 for(const u of reader.extras.observe(record)){if(u.sessionUpdate==='session_info_update')pendingTitle=u.title;if(u.sessionUpdate==='tool_call'){if(sentTools.has(u.toolCallId))continue;sentTools.add(u.toolCallId);exitPlans.set(u.toolCallId,u.rawInput.plan);}update(u);}
 if(record.type==='assistant')messageIds.set(record.uuid??record.id,record.message?.id??record.uuid??record.id);
 const blocks=Array.isArray(record.message?.content)?record.message.content:[];
 const unsupported=blocks.filter(b=>!['text','thinking','tool_use','tool_result','image'].includes(b.type)).length;
 if(unsupported)log.count('unsupported-blocks','blocks',{count:unsupported});
 for(const b of blocks){
  if(b.type==='tool_use')inputs.set(b.id,b.input);
  if(b.type==='tool_result'){
   const raw=typeof b.content==='string'?b.content:Array.isArray(b.content)?b.content.flatMap(c=>c.type==='text'?[c.text??'']:c.type==='image'?['[图片]']:[]).join('\n'):'';
   outputs.set(b.tool_use_id,new StringDecoder('utf8').write(Buffer.from(raw).subarray(0,4000)));
  }
 }
 const before=normalizer.version;normalizer.accept(record);
 if(normalizer.version===before)log.count('skipped-record',record.type,{type:record.type});
 // Auxiliary identities follow the same bounded window as the M1 tool cache.
 for(const map of [outputs,inputs,messageIds])while(map.size>1200)map.delete(map.keys().next().value);
}
async function refresh({readOnly=false,generation=sessionGeneration}={}){
 if(generation!==sessionGeneration||!terminalId||!directory||!regFile)return false;
 try{
  if(!readOnly)streaming?.poll();
  if(!/^[a-zA-Z0-9_-]{1,128}$/.test(terminalId))throw Error('终端绑定无效');
  const reg=JSON.parse(await fs.promises.readFile(regFile,'utf8'));
  if(generation!==sessionGeneration)return false;
  if(reg.v!==1||reg.terminalId!==terminalId||!reg.sessionId||!path.isAbsolute(reg.transcriptPath)||reg.managedAgentId!==managed.intent?.agentId||reg.managedSessionId!==managed.sid)throw Error('登记文件无效或工作区身份不符');
  if(readOnly&&(reg.runId!==runId||reg.managedAgentId!==managed.intent.agentId||reg.managedSessionId!==managed.sid))throw Error('终端历史登记身份不符');
  delivery?.observeInputRegistration?.(reg);
  if(!readOnly)await interactions?.poll();
  if(generation!==sessionGeneration)return false;
  if(!readOnly&&reg.managedAgentId&&reg.terminalVisible!==true){const dir=path.join(directory,'notifications',runId);let names=[];try{names=fs.readdirSync(dir);}catch(e){if(e.code!=='ENOENT')throw e;}for(const name of names){if(!/^[a-f0-9-]+\.json$/i.test(name))continue;const n=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));if(notificationSeen.has(n.id))continue;notificationSeen.add(n.id);if(n.terminalId===terminalId&&n.runId===runId&&n.sessionId===reg.sessionId&&!pendingInteraction(directory,runId))text('fallback-permission-'+n.id,fallbackNotice);fs.unlinkSync(path.join(dir,name));}while(notificationSeen.size>2000)notificationSeen.delete(notificationSeen.values().next().value);}
  const sessions=reg.sessions??[{sessionId:reg.sessionId,transcriptPath:reg.transcriptPath}];
  const current=reader.current;
  const index=current?sessions.findIndex(s=>s.sessionId===current.sessionId&&s.transcriptPath===current.path):0;
  let count=0;
  for(const session of sessions.slice(Math.max(index,0))){
   const pendingFirstWrite=delivery?.state.entries.some(e=>e.sessionId===session.sessionId&&e.awaitingTranscript&&['writing','verifying'].includes(e.state)&&Date.now()<e.verifyDeadline);
   if(pendingFirstWrite){try{await fs.promises.stat(session.transcriptPath);}catch(e){if(e.code==='ENOENT')continue;throw e;}}
   const switching=reader.current&&(reader.current.sessionId!==session.sessionId||reader.current.path!==session.transcriptPath);
   const polled=await reader.poll({...session,userPromptSeen:session.userPromptSeen||(session.sessionId===reg.sessionId&&reg.userPromptSeen)});if(generation!==sessionGeneration)return false;count+=polled.records.length;
   if(!readOnly&&!polled.waiting&&!session.snapshotEmpty)await observeTranscript(directory,reg,session);
  if(generation!==sessionGeneration)return false;
   // Auxiliary reads must never discard main records whose cursor advanced.
   let children;try{children=await childReader.poll(session);if(generation!==sessionGeneration)return false;}catch(e){const warnings=[];childReader.warn(subagentDirectory(session.transcriptPath),e,warnings);children={agents:[],warnings};}let childrenAccepted=false;
   const acceptChildren=()=>{if(childrenAccepted)return;childrenAccepted=true;for(const child of children.agents){normalizer.acceptSubagent(null,child);publish();for(const record of child.records){normalizer.acceptSubagent(record,child);publish();}count+=child.records.length;}};
   const boundary=()=>{normalizer.endUnresolved();publish();normalizer.segment++;normalizer.subagents.agents.clear();text('segment-'+normalizer.segment,clearPending?'\n── 会话已清空并切换 ──\n':'\n── 会话已切换 ──\n');clearPending=false;};
   // Buffer history before parent declarations, as native sidechain replay does.
   // Completed parent cards can leave the ordinary window later in this pass.
   if(!polled.rotated||!switching)acceptChildren();
   for(let i=0;i<polled.records.length;i++){
    if(polled.rotated&&switching&&i===polled.previousCount){boundary();acceptChildren();}
    accept(polled.records[i]);publish();
   }
   if(polled.rotated&&switching&&polled.records.length===polled.previousCount)boundary();
   acceptChildren();
   for(const w of children.warnings)log('warning',{warning:w});
   for(const w of polled.warnings)log.count('warning',String(w).replace(/\d+/g,'#'),{warning:w});
  }
  publish();flushLocalOutputs({force:replaying});if(!readOnly){flushTools();flushTitle();streaming?.drainLifecycle();}
  if(reg.ended&&!isSessionSwitchEnd(reg.endReason)&&!registration?.ended){normalizer.endUnresolved();publish();text('terminal-ended','终端已结束');}
  registration=reg;warning=null;
  if(!readOnly)hub?.watch([directory,path.dirname(regFile),path.dirname(reg.transcriptPath),subagentDirectory(reg.transcriptPath),path.join(directory,'streams'),...(runId?[path.join(directory,'interactions',runId)]:[])]);
  return count>0;
 }catch(e){
  if(generation!==sessionGeneration)return false;
  const message='无法读取终端会话：'+(e.code??e.message);
  if(warning!==message){warning=message;text('warning-'+randomUUID(),message);log('warning',message);}
  return false;
 }
}
function cursorSnapshot(value){
 const current=value?.current;
 return current?{path:current.path,sessionId:current.sessionId,identity:current.identity,offset:current.offset,maxBytes:current.maxBytes}:null;
}
async function restoreCursor(target,cursor){
 if(!cursor)return;
 let handle;
 try{
  handle=await fs.promises.open(cursor.path,'r');
  const stat=await handle.stat();
  const identity=[stat.dev,String(stat.ino),stat.birthtimeMs].join(':');
  if(!stat.isFile()||identity!==cursor.identity||stat.size<cursor.offset){await handle.close();return;}
  target.current={...cursor,handle};
 }catch(error){if(handle)await handle.close();if(error.code!=='ENOENT')throw error;}
}
async function resetProjection({detached=false}={}){
 const oldReader=reader,oldChildReader=childReader;
 reader=transcriptReader();childReader=new SubagentReader();normalizer=new Normalizer();version=0;
 for(const item of localOutputs.values())clearTimeout(item.timer);localOutputs.clear();localOutputSent.clear();sentTools.clear();outputs.clear();inputs.clear();messageIds.clear();exitPlans.clear();
 if(detached){for(const old of [oldReader,oldChildReader])void old.close().catch(error=>log('old-reader-close-error',{error:String(error)}));}
 else{await oldReader.close();await oldChildReader.close();}
}
async function bind(sid){
 const generation=sessionGeneration,bindingTerminal=terminalId,bindingRun=runId;
 const currentBinding=()=>generation===sessionGeneration&&terminalId===bindingTerminal&&runId===bindingRun;
 let nextReg=null;
 try{nextReg=JSON.parse(await fs.promises.readFile(regFile,'utf8'));}catch(error){log('registration-read-error',{code:error.code??'INVALID_JSON'});}
 if(generation!==sessionGeneration)return false;
 const owner=projectedOwner;
 const sessions=Array.isArray(nextReg?.sessions)?nextReg.sessions:nextReg?.sessionId&&nextReg?.transcriptPath?[{sessionId:nextReg.sessionId,transcriptPath:nextReg.transcriptPath}]:[];
 const valid=sessions.length>0&&nextReg?.v===1&&nextReg.terminalId===terminalId&&nextReg.runId===runId&&nextReg.managedAgentId===managed?.intent?.agentId&&nextReg.managedSessionId===sid;
 const snapshot=reader.current?{main:cursorSnapshot(reader),childSession:childReader.session,children:[...childReader.readers].map(([id,r])=>[id,cursorSnapshot(r)]),owner}:cursorHandoff;
 const cursor=snapshot?.main;
 const continuous=!!(valid&&projectedSid===sid&&owner?.sid===sid&&owner.agentId===managed.intent.agentId&&cursor&&sessions.some(item=>item.sessionId===cursor.sessionId&&item.transcriptPath===cursor.path));
 const preserve=continuous&&owner.terminalId===terminalId&&owner.runId===runId&&reader.current;
 if(!preserve)interactionCompletions.clear();
 interactions?.close();interactions=null;closePermissionRun();
 for(const item of deferredTools.values())emitUpdate(item);
 deferredTools.clear();streaming=null;replaying=false;replayingCards=false;replaySeen=new Set();replayPending=[];replayInteractionUpdates=[];replayProjectedInteractions.clear();
 await activity?.close();if(generation!==sessionGeneration)return false;activity=null;
 await delivery?.close();if(generation!==sessionGeneration)return false;await terminalClient?.close();if(generation!==sessionGeneration)return false;terminalClient=null;
 await hub?.close();if(generation!==sessionGeneration)return false;await barrier?.close();if(generation!==sessionGeneration)return false;
 if(!preserve){
  await resetProjection();if(generation!==sessionGeneration)return false;
  cursorHandoff=snapshot;
  if(continuous){
   await restoreCursor(reader,cursor);if(generation!==sessionGeneration)return false;
   if(reader.current){childReader.session=snapshot.childSession;for(const [id,childCursor]of snapshot.children){const child=transcriptReader();await restoreCursor(child,childCursor);if(child.current)childReader.readers.set(id,child);}}
  }
 }
 registration=null;warning=null;clearPending=false;
 sessionId=sid;
 pendingTitle=null;boundAgentId=null;titleSync=null;
 if(!valid||!await connectRun(sid,generation)||generation!==sessionGeneration)return false;
 cursorHandoff=null;
 // I5: turns from the previous bridge process are gone. Never deliver their
 // unwritten entries; surface one visible notice instead.
 const formal=process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1';
 const guardedUpdate=generationCallback(generation,update);
 const restarted=formal?0:delivery.cancelQueued('对话程序重启');
 delivery.freezeWritten(delivery.state.entries.map(e=>e.id));
 activity=new Activity({queue:delivery,formal:process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1',lifecycle:event=>{if(currentBinding()&&process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1')send({jsonrpc:'2.0',method:'_terminal_chat/turn',params:{...event,generation:lifecycleGeneration,sequence:++lifecycleSequence}});},result:generationCallback(generation,(id,stopReason)=>result(id,{stopReason})),fail:generationCallback(generation,(id,error)=>send({jsonrpc:'2.0',id,error:{code:-32001,message:error.type+': '+error.message,data:{type:error.type}}})),emit:guardedUpdate,log});
 streaming=new Streaming({directory,terminalId,runId,emit:guardedUpdate,activity,log});streaming.poll({replay:true});
 const loadHandoff=projectedOwner?.sid===sid&&projectedOwner.agentId===managed.intent.agentId&&projectedOwner.terminalId===terminalId&&projectedOwner.runId===runId;
 if(loadHandoff){for(const id of loadSeen)replaySeen.add(id);for(const id of projectedCards.get(projectionKey())??[])replaySeen.add(id);}else loadTextSeen.clear();
 if(loadHandoff&&replayActivity?.recoveryRecord&&formal)activity.recoveryRecord=replayActivity.recoveryRecord;
 replayPending=delivery.allEntries().filter(e=>!recorded(e)).sort((a,b)=>(a.createdAt??0)-(b.createdAt??0));
 replayingCards=true;replaying=true;
 try{await refresh({generation});}
 finally{
  // Recorded entries were emitted at their user row. Whatever never matched a
  // transcript row goes last; undated leftovers keep queue order.
  const tailEntries=generation!==sessionGeneration?[]:[...replayPending,...delivery.allEntries().filter(e=>!replaySeen.has(e.id))].filter((e,i,a)=>a.findIndex(x=>x.id===e.id)===i).sort((a,b)=>(a.createdAt??0)-(b.createdAt??0));
  for(const e of tailEntries){replayCompletionsBefore(e.createdAt??-Infinity);replayDelivery(e);}
  if(generation===sessionGeneration){replayPending=[];if(loadHandoff)for(const id of replaySeen)loadSeen.add(id);replayCompletionsBefore(Infinity);replayInteractionUpdates=[];replayProjectedInteractions.clear();replaying=false;replayingCards=false;}
 }
 if(generation!==sessionGeneration)return false;
 streaming.finishReplay();
 if(generation!==sessionGeneration)return false;
 if(formal){const frame=await delivery.inspect();if(generation!==sessionGeneration)return false;activity.recover(streaming.recoveryActivity(),frame);}
 if(restarted)text('restart-cancelled-'+randomUUID(),`重启前有 ${restarted} 条消息没有送出，已取消，请重新发送。`);
 delivery.kick();
 hub=new ChangeHub(()=>refresh({generation}),{interval:1000,coalesce:20,watch:process.env.TERMINAL_CHAT_NO_WATCH!=='1'});hub.watch([directory]);hub.start();
 update(commands.update);
 projectedSid=sid;projectedOwner={sid,agentId:managed.intent.agentId,terminalId,runId};
 loadSeen.clear();loadTextSeen.clear();replayActivity=null;
 return true;
}
async function connectRun(sid,generation=sessionGeneration){
 const owner=managed,boundTerminal=terminalId,boundRun=runId,boundRegFile=regFile;
 const currentRun=()=>generation===sessionGeneration&&terminalId===boundTerminal&&runId===boundRun;
 let valid=false;
 if(directory&&terminalId&&regFile){try{const reg=JSON.parse(await fs.promises.readFile(regFile,'utf8'));valid=reg.v===1&&reg.terminalId===terminalId&&(!runId||reg.runId===runId)&&reg.managedAgentId===managed.intent?.agentId&&reg.managedSessionId===sid;}catch{}}
 if(!valid){
  // No terminal binding: no queue, no files, no daemon connection.
  delivery=null;activity=null;streaming=null;registration=null;barrier=null;return false;
 }
 await withRegistrationLock(directory,boundTerminal,async()=>{const reg=JSON.parse(await fs.promises.readFile(boundRegFile,'utf8'));const current=JSON.parse(await fs.promises.readFile(registrationPath(directory,boundTerminal),'utf8'));if(generation===sessionGeneration&&reg.runId===boundRun&&current.runId===reg.runId&&current.managedAgentId===owner.intent.agentId&&current.managedSessionId===sid)await writeRegistration(directory,{...current,acpSessionId:sid});});
 if(generation!==sessionGeneration)return false;
 const cardRun=runId;
 permissionNotice('_terminal_chat/permission_bind',{sessionId:sid,runId:cardRun});
 interactions=new InteractionBridge({directory,terminalId,runId,sessionId:sid,requestPermission:params=>currentRun()?requestPermission(params,sid,cardRun):Promise.resolve({outcome:{outcome:'cancelled'}}),withdrawPermission:async row=>{
  if(!currentRun())return;
  const binding={sessionId:sid,runId:cardRun,requestId:row.id,questionIndex:row.questionIndex};
  const key=permissionKey(binding),pending=permissionReplies.get(key);
  if(!pending||pending.binding.sessionId!==sid||pending.binding.runId!==cardRun)return;
  permissionReplies.delete(key);
  permissionNotice('_terminal_chat/permission_resolved',binding);
  pending.resolve({outcome:{outcome:'cancelled'}});
 },emit:(u,meta)=>{if(!currentRun())return;if(meta?.completion&&u.sessionUpdate==='tool_call_update')interactionCompletions.set(u.toolCallId,u);if(replaying&&meta?.completion)replayInteractionUpdates.push({update:u,at:meta?.at??-Infinity});else update(u);},log});
 const commandCwd=JSON.parse(await fs.promises.readFile(regFile,'utf8')).cwd;
 const fallbackCommands=await discoverCommands({homeDir:os.homedir(),cwd:commandCwd,managed:!!managed&&JSON.parse(fs.readFileSync(regFile,'utf8')).terminalVisible!==true&&managed.runtime.hiddenTerminal!==false});
 if(generation!==sessionGeneration)return false;
 commands=nativeCommands&&commandCwd?nativeCommands.open(commandCwd,{fresh:freshCommands,fallback:fallbackCommands,onUpdate:(u,next)=>{if(generation===sessionGeneration&&sessionId===sid&&!transportClosed){commands=next;update(u);}}}):fallbackCommands;freshCommands=false;
 const agentId=managed.intent.agentId;
 boundAgentId=agentId;
 if(agentId){titleSync=new TitleSync({directory,agentId,log});await titleSync.ready;}
 if(generation!==sessionGeneration)return false;
 barrier=new ReadinessBarrier({agentId,url:process.env.TERMINAL_CHAT_DAEMON_URL??process.env.TERMINAL_MIRROR_DAEMON_URL,emit:generationCallback(generation,emitUpdate),log,keepAlive:true,userReplaySuppressed:()=>nativeTextPromptId!==null,timeoutMs:Math.min(10000,Math.max(25,Number(process.env.TERMINAL_CHAT_READY_TIMEOUT_MS??10000)))});
 await barrier.prepare();
 if(generation!==sessionGeneration)return false;
 terminalClient=barrier.observation?.client??null;
 const boundTerminalId=terminalId,boundRunId=runId;
 let inputBinding;
 const connectionEvidence=new WeakMap();
 delivery=new DeliveryQueue({directory,terminalId,runId,managed:!!managed&&JSON.parse(fs.readFileSync(regFile,'utf8')).terminalVisible!==true&&managed.runtime.hiddenTerminal!==false,log,emit:generationCallback(generation,deliveryUpdate),
  echo:()=>inputBinding.client.captureTerminal(boundTerminalId,{stripAnsi:true}),
  inputInvalidated:()=>{
   if(inputBinding?.invalidated||terminalId!==boundTerminalId||runId!==boundRunId||terminalClient!==inputBinding?.client||terminalClient?.isConnected===false)return true;
   if(inputBinding?.connection.losses!==inputBinding?.losses)return true;
   // refresh has already observed this record; never read registration here.
   const r=registration;
   return r&&r!==inputBinding?.observedRegistration&&(r.terminalId!==boundTerminalId||r.runId!==boundRunId||r.sessionId!==inputBinding?.sessionId||r.transcriptPath!==inputBinding?.transcriptPath||r.ended&&!isSessionSwitchEnd(r.endReason));
  },
  inspect:async()=>{
   if(!currentRun())throw Error('STALE_SESSION');
   // Activity shares inspect. An in-flight input unit keeps its original binding;
   // concurrent polls must neither capture again nor replace its loss baseline.
   if(delivery?.state.entries.some(e=>e.state==='writing'))return {ready:false,reason:'writing'};
   const reg=JSON.parse(await fs.promises.readFile(regFile,'utf8'));
   if(!currentRun())throw Error('STALE_SESSION');
   if(reg.v!==1||reg.terminalId!==terminalId||(runId&&reg.runId!==runId)||reg.managedAgentId!==managed.intent?.agentId||reg.managedSessionId!==managed.sid)throw Error('写入登记身份无效');
   if(reg.ended)return {ready:false,reason:isSessionSwitchEnd(reg.endReason)?'正在切换会话':'ended'};
   if(pendingInteraction(directory,runId))return {ready:false,reason:'请先处理上面的审批或提问，处理完会自动发送；如果直接在对话里发新消息，上面的卡片可能会被取消'};
   if(!terminalClient){
    let candidate;
    {
     let terminalClient=null;
   if(!terminalClient){const c=new DaemonClient({url:localEndpoint(process.env.TERMINAL_CHAT_DAEMON_URL),clientId:'terminal-chat-delivery-'+terminalId,clientType:'cli',reconnect:{enabled:false}});try{await c.connect();terminalClient=c;}catch(e){await c.close();throw e;}}
     candidate=terminalClient;
    }
    if(!currentRun()){await candidate.close();throw Error('STALE_SESSION');}
    if(!terminalClient)terminalClient=candidate;else await candidate.close();
   }
   const {terminals}=await terminalClient.listTerminals();if(!currentRun())throw Error('STALE_SESSION');const present=terminals.some(t=>t.id===terminalId&&(!t.workspaceId||t.workspaceId===reg.workspaceId));
   if(!present)return {ready:false,reason:'ended'};
   const capture=await terminalClient.captureTerminal(terminalId,{stripAnsi:true});
   if(!currentRun())throw Error('STALE_SESSION');
   // An inspect already awaiting RPCs can finish after paste. Keep the binding
   // fixed for the whole writing unit, including its latched loss evidence.
   if(delivery?.state.entries.some(e=>e.state==='writing'))return {ready:false,reason:'writing'};
   let connection=connectionEvidence.get(terminalClient);
   if(!connection){connection={losses:0};connectionEvidence.set(terminalClient,connection);terminalClient.subscribeConnectionStatus?.(state=>{if(state.status!=='connected')connection.losses++;});}
   inputBinding={client:terminalClient,connection,losses:connection.losses,sessionId:reg.sessionId,transcriptPath:reg.transcriptPath,observedRegistration:registration};
   return {...terminalState({lines:capture.lines,present}),lines:capture.lines,sessionId:reg.sessionId,transcriptPath:reg.transcriptPath,awaitingTranscript:!reg.userPromptSeen&&reg.sessions?.some(s=>s.sessionId===reg.sessionId&&s.transcriptPath===reg.transcriptPath&&s.awaitingTranscript&&!s.userPromptSeen)===true};
  },
  write:async(target,data)=>{if(!currentRun()||target!==terminalId)throw Error('终端写入绑定不符');terminalClient.sendTerminalInput(terminalId,{type:'input',data});}
 });
 delivery.canCloseMenu=()=>!pendingInteraction(directory,runId)&&!activity?.active?.busySeen;
 delivery.observeInputRegistration=r=>{if(inputBinding&&(r.terminalId!==boundTerminalId||r.runId!==boundRunId||r.sessionId!==inputBinding.sessionId||r.transcriptPath!==inputBinding.transcriptPath||r.ended&&!isSessionSwitchEnd(r.endReason)))inputBinding.invalidated=true;};
 return true;
}

const managedRuntime=process.env.TERMINAL_CHAT_RUNTIME;
const makeManaged=()=>directory&&managedRuntime?new ManagedBridge({directory,runtimeFile:managedRuntime,log,directMcp:process.argv.includes(directFlag)}):null;
let managed=makeManaged();
let managedTimer,managedPolling=false,managedOpening=false;
const noticeInFlight=new Set();
async function deliverManagedNotice(binding,suffix=''){
 const generation=sessionGeneration,owner=managed;
 const event=managedNoticeEvent(binding);
 if(!event||managed.intent.noticeAck===event.id||noticeInFlight.has(event.id))return false;
 noticeInFlight.add(event.id);
 try{
  // Go through the transport callback, not a readiness buffer: an enqueued
  // update is not evidence of display. No ack is saved on a failed write.
  await displayNotice('managed-notice-'+event.id,event.text+suffix);
  if(generation!==sessionGeneration)return false;await owner.acknowledgeNotice(event.id);return generation===sessionGeneration;
 }finally{noticeInFlight.delete(event.id);}
}
const mcpWaitNotices=new Set(),mcpTimeoutNotices=new Set();
let mcpTimeoutCheckAt=0;
function mcpCallLabel(row){
 if(row.rpcMethod==='initialize')return 'Paseo initialize';
 if(row.rpcMethod==='tools/list')return 'Paseo tools/list';
 try{const name=readMcpObservation(directory,row)?.toolName;if(validMcpToolName(name))return name;}
 catch(error){log('paseo-mcp-observation-read-error',{code:error.code??'INVALID_MCP_OBSERVATION'});}
 return row.rpcMethod==='tools/call'?'Paseo 工具（名称不可用）':'Paseo MCP 请求';
}
function announceMcpWait(action,row){
 if(!row&&managed?.sid&&runId){
  try{row=inflightMcpReceipts(directory,managed.sid).find(item=>item.runId===runId&&item.agentId===managed.intent?.agentId);}
  catch(error){log('paseo-mcp-wait-read-error',{code:error.code??'INVALID_MCP_RECEIPT'});return;}
 }
 if(!row)return;
 const id='mcp-wait-'+action+'-'+row.attemptId;
 if(mcpWaitNotices.has(id))return;
 mcpWaitNotices.add(id);
 const label=mcpCallLabel(row);
 text(id,action==='停止'? `终端正在停止本轮，Paseo 仍在等待 ${label} 返回并记下结果。请勿重复调用。`:`正在等待 ${label} 返回并结算，之后才能重启终端。请勿重复调用。`);
}
async function showMcpTimeouts({replay=false}={}){
 const generation=sessionGeneration,owner=managed;
 if(!replay&&Date.now()<mcpTimeoutCheckAt)return;
 mcpTimeoutCheckAt=Date.now()+1000;
 const rows=nativeRunStatus({directory,sessionId:managed.sid});
 for(const row of rows){
  if(generation!==sessionGeneration)return;
  if(row.agentId!==owner.intent.agentId||row.channel!=='mcp'||row.phase!=='unknown'||row.errorCode!==MCP_UPSTREAM_TIMEOUT||mcpTimeoutNotices.has(row.attemptId))continue;
  await displayNotice('paseo-mcp-timeout-'+row.attemptId,`Paseo 调用 ${mcpCallLabel(row)} 于 ${row.startedAt} 发起。已超过等待上限，结果尚未确认。请在 Paseo 按工具和发起时间核对实际结果（如创建子任务，请检查父会话下的子任务）。核对前请勿重试。核对结果后如需重启终端或切换模式，请联系维护处理。`);
  if(generation!==sessionGeneration)return;mcpTimeoutNotices.add(row.attemptId);
 }
}
async function replayManagedHistory(binding){
 await replayLoadHistory(binding);
 await showMcpTimeouts({replay:true});
}
async function replayLoadHistory(binding){
 let restored=false;
 if(!reader.current&&cursorHandoff?.main&&projectedOwner?.sid===managed.sid&&projectedOwner.agentId===managed.intent?.agentId&&projectedOwner.terminalId===binding?.terminalId&&projectedOwner.runId===binding?.runId){
  try{const reg=JSON.parse(await fs.promises.readFile(registrationPath(directory,binding.terminalId,binding.runId),'utf8'));const current=cursorHandoff.main;if(reg.v===1&&reg.terminalId===binding.terminalId&&reg.runId===binding.runId&&reg.managedAgentId===managed.intent.agentId&&reg.managedSessionId===managed.sid&&Array.isArray(reg.sessions)&&reg.sessions.some(item=>item.sessionId===current.sessionId&&item.transcriptPath===current.path)){await restoreCursor(reader,current);restored=!!reader.current;}}catch(error){log('registration-read-error',{code:error.code??'INVALID_JSON'});}
 }
 if(!restored&&projectedOwner?.sid===managed.sid&&projectedOwner.agentId===managed.intent?.agentId&&(delivery||reader.current&&projectedOwner.terminalId===binding?.terminalId&&projectedOwner.runId===binding?.runId))return;
 if(!validRegistrationId(binding?.terminalId)||!validRegistrationId(binding?.runId))return;
 const candidate=registrationPath(directory,binding.terminalId,binding.runId);
 let ledger;
 try{ledger=JSON.parse(await fs.promises.readFile(path.join(directory,'delivery',binding.runId+'.json'),'utf8'));}
 catch(error){if(error.code!=='ENOENT')throw error;ledger={v:1,terminalId:binding.terminalId,runId:binding.runId,entries:[],recordMap:{}};}
 if(ledger.v!==1||ledger.terminalId!==binding.terminalId||ledger.runId!==binding.runId||!Array.isArray(ledger.entries))throw Error('DELIVERY_IDENTITY_INVALID');
 let archived=[];
 try{const archive=JSON.parse(await fs.promises.readFile(path.join(directory,'delivery-replay',binding.runId+'.json'),'utf8'));if(!Array.isArray(archive.entries))throw Error('DELIVERY_ARCHIVE_INVALID');archived=archive.entries;}
 catch(error){if(error.code!=='ENOENT')throw error;}
 const entries=[...archived,...ledger.entries],byId=id=>entries.find(e=>e.id===id);
 const previous={terminalId,runId,regFile,boundOptions,delivery};
 terminalId=binding.terminalId;runId=binding.runId;regFile=candidate;boundOptions=binding.effectiveOptions;
 delivery={state:ledger,allEntries:()=>entries,findEntry:byId,displayRecord(){},observeCompaction(){},observeInputRegistration(){},replayEntry(e){text(e.id,e.display,true);text('flush-delivery-'+e.id,'');if(e.cardSnapshot)update(e.cardSnapshot);}};
 if(!restored)loadTextSeen.clear();replaySeen=new Set(projectedCards.get(projectionKey())??[]);replayPending=entries.filter(e=>!recorded(e)).sort((a,b)=>(a.createdAt??0)-(b.createdAt??0));
 registration=null;warning=null;replaying=true;replayingCards=true;readOnlyProjection=true;
 replayActivity=process.env.TERMINAL_CHAT_FORMAL_PROVIDER==='1'?(restored&&replayActivity?replayActivity:new Activity({formal:true})):null;
 try{
  await refresh({readOnly:true});
  if(registration?.runId===binding.runId&&registration?.terminalId===binding.terminalId){
   for(const e of [...replayPending,...entries].sort((a,b)=>(a.createdAt??0)-(b.createdAt??0)))replayDelivery(e);
   flushLocalOutputs({force:true});
   projectedSid=managed.sid;projectedOwner={sid:managed.sid,agentId:managed.intent.agentId,terminalId:binding.terminalId,runId:binding.runId};loadSeen=new Set(replaySeen);
  }
 }finally{replaying=false;replayingCards=false;readOnlyProjection=false;replayPending=[];({terminalId,runId,regFile,boundOptions,delivery}=previous);}
}
async function pollManaged(){
 if(!managed?.sid||managed.unbound||!managed.intent?.agentId||managedPolling||managedOpening)return;managedPolling=true;
 const generation=sessionGeneration,owner=managed;
 let rebindBefore;
 try{await showMcpTimeouts();if(generation!==sessionGeneration)return;const b=await owner.binding();if(generation!==sessionGeneration||!b)return;
  const event=managedNoticeEvent(b);
  if(event&&!commandOwnsNotice(event,currentPrompt,transportClosed)&&await deliverManagedNotice(b)&&generation===sessionGeneration)update({sessionUpdate:'available_commands_update',availableCommands:[{name:'restart-terminal',description:'核验终端状态并重试失败的启动'}]});
  if(b.state==='running'&&b.terminalId&&(terminalId!==b.terminalId||runId!==b.runId)){
   await hub?.close();if(generation!==sessionGeneration)return;
   rebindBefore={terminalId,runId,regFile,boundOptions};
   boundOptions=b.effectiveOptions;
   terminalId=b.terminalId;runId=b.runId;regFile=registrationPath(directory,terminalId,runId);
   if(!await bind(owner.sid)){if(generation===sessionGeneration)({terminalId,runId,regFile,boundOptions}=rebindBefore);rebindBefore=null;return;}if(generation!==sessionGeneration)return;barrier?.arm();
   rebindBefore=null;
   // Managed binding exists only after daemon registration and configured overrides.
   // Unlike terminal-first load, that commit has already happened before bind().
   await barrier?.open(true);if(generation!==sessionGeneration)return;
   if(b.effectiveOptions)update({sessionUpdate:'config_option_update',configOptions:configOptions(b.effectiveOptions)});
   if(commands)update(commands.update);
  }
 }catch(e){if(generation===sessionGeneration){if(rebindBefore)({terminalId,runId,regFile,boundOptions}=rebindBefore);log.count('managed-poll-error',(e.code??'ERROR')+':'+String(e.message??e).slice(0,160),{error:String(e)});}}finally{if(generation===sessionGeneration)managedPolling=false;}
}
function watchManaged(){if(managed.unbound||!managed.intent?.agentId)return;if(!managedTimer)managedTimer=setInterval(()=>{void pollManaged();},250);void pollManaged();}
async function readyManaged(restart=false,signal,explicit=false){
 throwIfCancelled(signal);
 let restartRequest;const before=await managed.binding();throwIfCancelled(signal);
 if(restart){throwIfCancelled(signal);const requestId=randomUUID();currentPrompt.noticeOperation=requestId;restartRequest=await managed.requestResume({restart:true,explicit,requestId,signal,onMcpWait:row=>announceMcpWait('重启',row)});currentPrompt.noticeOperation=restartRequest;watchManaged();}
 await pollManaged();let b=await managed.binding();if(b?.state==='recovery-missing'&&!restart)throw Error(b.error);if(['stopped','start-failed','close-timeout'].includes(b?.state)){throwIfCancelled(signal);await managed.requestResume();}
 const restartFromRunId=managed.intent.restartTarget?.runId??before?.runId;
 const end=Date.now()+40000;
 while(Date.now()<end){throwIfCancelled(signal);await pollManaged();b=await managed.binding();if(b?.state==='recovery-missing'&&!restart)throw Error(b.error);const restartReady=!restart||managed.restartReady(b,restartRequest,restartFromRunId);if(!managedPolling&&b?.state==='running'&&activity&&delivery&&runId===b.runId&&restartReady)return b;await pauseControl(100,signal);}
 throw Error('终端尚未就绪，请检查启动日志后重试');
}
let queue=Promise.resolve(),cancelEpoch=0,currentPrompt;
function showBlockedMode(error){
 update({sessionUpdate:'config_option_update',configOptions:error.modeConfig.configOptions});
 update({sessionUpdate:'current_mode_update',currentModeId:error.modeConfig.mode});
 text('managed-mode-blocked-'+randomUUID(),error.message);
}
async function fastCancel(message){
 if(message.params?.sessionId&&message.params.sessionId!==sessionId){if(message.id!==undefined)send({jsonrpc:'2.0',id:message.id,error:{code:-32602,message:'Session identity mismatch'}});return;}
 cancelEpoch++;currentPrompt?.controller.abort();log('in',acpSummary(message));
 try{announceMcpWait('停止');await activity?.cancel();if(message.id!==undefined)result(message.id,{});}catch(e){log('cancel-error',{error:String(e)});if(message.id!==undefined)send({jsonrpc:'2.0',id:message.id,error:{code:-32603,message:String(e)}});}
}
if(process.argv.includes('--terminal-chat-read-catalog'))result('catalog',providerCatalog());
else readline.createInterface({input:process.stdin}).on('line',line=>{
 // Reverse RPC responses cannot wait behind an outstanding prompt or restart.
 try{const reply=JSON.parse(line);if(reply.method==='session/cancel'){void fastCancel(reply);return;}if(reply.method==='_terminal_chat/permission_reply'){answerPermission(reply.params);return;}}catch{}
 const receivedCancelEpoch=cancelEpoch;
 queue=queue.then(async()=>{
  let m,promptTask;try{m=JSON.parse(line);log('in',acpSummary(m));const p=m.params??{};
   const freshSid=m.method==='session/new'?'terminal-'+randomUUID():undefined;
   if(m.method==='initialize')result(m.id,{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}},agentInfo:{name:'terminal-claude',version:'0.2'},authMethods:[]});
   else if(m.method.startsWith('session/')&&(retiredMirror||(['session/new','session/load'].includes(m.method)&&(!managed||await rejectsOpen(freshSid??p.sessionId,!!freshSid))))){
    retiredMirror=true;
    if(rebuildDenial)reportRebuildDenial();else emitDiagnostic('TYPE');
    if(m.id!==undefined)send({jsonrpc:'2.0',id:m.id,error:{code:-32602,message:'Invalid input',data:{code:'TYPE'}}});
   }
   else if(m.method==='session/new'){
    enableProcessLog();
    freshCommands=true;sessionId=freshSid;
    const response=await managed.open(sessionId,p.cwd,false,{mcpServers:p.mcpServers});
    result(m.id,{sessionId,...response});watchManaged();
   }
   else if(m.method==='session/load'){
    enableProcessLog();
    managedOpening=true;let watchAfterLoad=false;
    try{
     if(sessionId&&sessionId!==p.sessionId){
      sessionGeneration++;managedPolling=false;
      for(const item of deferredTools.values())emitUpdate(item);deferredTools.clear();
      closePermissionRun();interactions?.close();interactions=null;
      for(const old of [activity,delivery,hub,barrier,terminalClient])if(old?.close)void Promise.resolve(old.close()).catch(error=>log('old-session-close-error',{error:String(error)}));
      activity=null;delivery=null;hub=null;barrier=null;terminalClient=null;streaming=null;
      await resetProjection({detached:true});interactionCompletions.clear();clearPending=false;cursorHandoff=null;projectedSid=null;projectedOwner=null;projectedCards.clear();loadSeen.clear();loadTextSeen.clear();replayActivity=null;managed=makeManaged();
     }
     sessionId=p.sessionId;
     const response=await managed.open(sessionId,p.cwd,true,{mcpServers:p.mcpServers});
     if(managed.historyBinding){await replayManagedHistory(managed.historyBinding);result(m.id,response);}
     else{if(managed.loadedBinding)await replayLoadHistory(managed.loadedBinding);result(m.id,response);watchAfterLoad=true;if(managed.unbound)text('managed-unbound-'+randomUUID(),missingRecoveryNotice);}
     resumeGuard.loaded(sessionId);
    }finally{managedOpening=false;}
    if(watchAfterLoad)watchManaged();
   }
   else if(m.method==='session/close'&&managed?.directMcp&&p.sessionId===sessionId){await managed.closeDirect();result(m.id,{});}
   else if(managed?.historyGuard){
    if(!['session/set_config_option','session/set_mode'].includes(m.method)||p.sessionId!==sessionId)throw managed.historyGuard;
    result(m.id,managed.confirmHistoryOption(m.method==='session/set_mode'?'mode':p.configId,p.value??p.modeId));
   }
   else if(managed&&['session/set_config_option','session/set_mode'].includes(m.method)){
    try{const {notice,...response}=await managed.set(m.method==='session/set_mode'?'mode':p.configId,p.value??p.modeId);result(m.id,response);if(notice)text('managed-options-'+randomUUID(),notice);}
    catch(error){
     if(error.modeConfig)showBlockedMode(error);
     throw error;
    }
   }
   else if(m.method==='session/prompt'){
    if(receivedCancelEpoch!==cancelEpoch){result(m.id,{stopReason:'cancelled'});return;}
    nativeTextPromptId=(p.prompt??[]).filter(b=>b.type==='text').map(b=>b.text??'').join('\n').trim()?m.id:null;
    promptTask={id:m.id,controller:new AbortController()};currentPrompt=promptTask;const signal=promptTask.controller.signal;throwIfCancelled(signal);
    const body=parseMessage((p.prompt??[]).filter(b=>b.type==='text').map(b=>b.text??'').join('\n')).body;
    const currentBinding=managed?await managed.binding({forPrompt:true}):null,hiddenManaged=!!managed&&managed.runtime.hiddenTerminal!==false&&currentBinding?.terminalVisible!==true;
    const settingsRoute=routeCommand(body,{managed:hiddenManaged});
    if(settingsRoute){clearTimeout(activity?.cancelTimer);if(activity)activity.cancelTimer=null;const {notice,configOptions:options}=['menu','resume'].includes(settingsRoute.destination)?{notice:commandNotice(settingsRoute)}:await handleSettingsCommand(settingsRoute,managed);if(options)update({sessionUpdate:'config_option_update',configOptions:options});text('settings-command-'+randomUUID(),notice);result(m.id,{stopReason:'end_turn'});return;}
    if(resumeGuard.intercept(p.sessionId,body)){text('managed-resume-'+randomUUID(),resumeNotice);result(m.id,{stopReason:'end_turn'});return;}
    if(managed&&body.trim()==='/restart-terminal'){
     if(managed.unbound){text('managed-unbound-'+randomUUID(),missingRecoveryNotice);result(m.id,{stopReason:'end_turn'});return;}
     let restarted;try{restarted=await readyManaged(true,signal,true);}catch(e){throwIfCancelled(signal);const failed=await managed.binding();if(failed?.state!=='close-timeout'||failed.terminalVisible!==true)throw e;await deliverManagedNotice(failed);result(m.id,{stopReason:'end_turn'});return;}
     throwIfCancelled(signal);if(!await deliverManagedNotice(restarted,'\n终端 Claude 已就绪'))text('managed-restart-'+randomUUID(),'终端 Claude 已就绪');result(m.id,{stopReason:'end_turn'});return;
    }
    if(managed?.unbound){text('managed-unbound-'+randomUUID(),missingRecoveryNotice);result(m.id,{stopReason:'end_turn'});return;}
    if(managed)await readyManaged(false,signal);
    const pendingOptions=managed&&await managed.hasPendingOptions(),blockedMode=pendingOptions&&await managed.discardBlockedMode();
    if(blockedMode)showBlockedMode(blockedMode);
    if(pendingOptions&&!blockedMode){
     clearTimeout(activity?.cancelTimer);if(activity)activity.cancelTimer=null;
     announceMcpWait('重启');
     const end=Date.now()+1800000;
     while(activity?.active||pendingInteraction(directory,runId)||(await delivery.inspect()).busy){throwIfCancelled(signal);if(Date.now()>=end)throw Error('仍在等待本轮结束或审批/提问，请处理后重发');await pauseControl(100,signal);}
     throwIfCancelled(signal);const prior=(await managed.binding())?.effectiveOptions??{},labels={effort:'思考强度',model:'模型',mode:'权限模式'},changed=Object.keys(labels).filter(k=>prior[k]!==managed.options[k]).map(k=>labels[k]+' '+managed.options[k]);
     try{await readyManaged(true,signal);text('options-restarted-'+randomUUID(),'已按新的'+changed.join('、')+' 重启终端');}
     catch(e){
      throwIfCancelled(signal);
      const blocked=e.code==='NATIVE_RUN_SEND_UNRESOLVED'&&await managed.discardBlockedMode();
      if(blocked)showBlockedMode(blocked);
      else{
       if(e.code==='OPTIONS_RESTART_CANCELLED'){const b=await managed.binding();update({sessionUpdate:'config_option_update',configOptions:configOptions(managed.options)});update({sessionUpdate:'current_mode_update',currentModeId:managed.options.mode});await deliverManagedNotice(b);}
       else text('options-restart-failed-'+randomUUID(),'按新选项重启失败：'+e.message+'。消息尚未送出；可以用 /restart-terminal 重试，成功后请重新发送消息。');
       result(m.id,{stopReason:'end_turn'});return;
      }
     }
    }
    throwIfCancelled(signal);if(!delivery){emitUpdate({sessionUpdate:'agent_message_chunk',messageId:'unbound-'+randomUUID(),content:{type:'text',text:'这个对话没有绑定终端'}});result(m.id,{stopReason:'end_turn'});}
    else{
     let attachmentPaths=[];
     if(p.prompt?.some(b=>b.type==='image')){
      try{
       if(!boundAgentId||typeof p.messageId!=='string'||!p.messageId)throw Error('图片缺少稳定的对话或消息编号，请重新发送');
       const raw=p.prompt.filter(b=>b.type==='text').map(b=>b.text??'').join('\n');
       if(raw.split(/(?<=<\/paseo-system>)\n+(?=<paseo-system )/).length!==1)throw Error('多来源批量消息的图片归属不明确，请分开发送');
       const images=await saveImages({agentId:boundAgentId,messageKey:p.messageId,blocks:p.prompt},{root:path.join(directory,'attachments')});
       attachmentPaths=images.paths;
       for(const rejected of images.rejected)text('image-rejected-'+randomUUID(),`第 ${p.prompt.slice(0,rejected.index+1).filter(b=>b.type==='image').length} 张图片未接收：${rejected.reason}`);
       if(!attachmentPaths.length&&!body.trim()){result(m.id,{stopReason:'end_turn'});return;}
      }catch(error){text('image-error-'+randomUUID(),'图片未发送：'+error.message);result(m.id,{stopReason:'end_turn'});return;}
     }
     throwIfCancelled(signal);const notice=forwardNotice(body);if(notice)text('command-forward-'+randomUUID(),notice);const entries=delivery.enqueue({...p,prompt:p.prompt?.filter(b=>b.type!=='image'),attachmentPaths},m.id);activity.open(m.id,entries);
    }
   }
   else if(m.id!==undefined)send({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Unsupported ACP method'}});
  }catch(e){
   if(managed?.directMcp&&(m?.method==='session/new'||m?.method==='session/load')){
    const code=directOpenError(e);
    log('error',{code});
    if(m.id!==undefined)send({jsonrpc:'2.0',id:m.id,error:{code:-32603,message:code==='NATIVE_RUN_SEND_UNRESOLVED'?'工具调用结果未确认':code,data:{code}}});
    return;
   }
   if(promptTask?.controller.signal.aborted){if(m?.id!==undefined)result(m.id,{stopReason:'cancelled'});return;}log('error',{error:String(e),code:e.code});if(e.message===missingRecoveryNotice&&m?.method==='session/prompt'){text('managed-missing-'+randomUUID(),missingRecoveryNotice);result(m.id,{stopReason:'end_turn'});}else if(e.code==='NATIVE_RUN_SEND_UNRESOLVED'&&m?.method==='session/prompt'){text('managed-run-busy-'+randomUUID(),/[\u4e00-\u9fff]/.test(e.message??'')?e.message:'Claude 还有未确认的发送结果，暂时不能继续；请稍后重新发送或联系维护。');result(m.id,{stopReason:'end_turn'});}else if(m?.id!==undefined)send({jsonrpc:'2.0',id:m.id,error:{code:-32603,message:String(e),...(e.code==='NATIVE_RUN_SEND_UNRESOLVED'?{data:{code:e.code}}:{})}});}
  finally{if(promptTask)try{await managed?.finishPrompt();}catch(e){log('managed-prompt-finalize-error',{error:String(e)});}if(currentPrompt===promptTask){currentPrompt=null;if(managed&&!transportClosed)void pollManaged();}}
 });
}).on('close',async()=>{transportClosed=true;for(const item of localOutputs.values())clearTimeout(item.timer);cancelEpoch++;currentPrompt?.controller.abort();clearInterval(managedTimer);interactions?.close();closePermissionRun();await queue;
 let closeCode=0;
 try{await managed?.closeDirect();}catch(error){closeCode=['DIRECT_MCP_EXIT_UNCONFIRMED','DIRECT_MCP_PENDING_LAUNCHER_GONE'].includes(error.code)?73:1;}
 await activity?.close();await delivery?.close();await terminalClient?.close();await hub?.close();await barrier?.close();await reader.close();await childReader.close();await nativeCommands?.close();
 if(fatalExit)return;
 enableProcessLog();
 log('bridge-exit',{code:closeCode,reason:'transport-closed'});
 await flushBeforeExit(sink.flushCounts);
 if(!fatalExit)process.exit(closeCode);
});
}
