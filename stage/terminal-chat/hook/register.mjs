import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import fsSync from 'node:fs';
import {spawn} from 'node:child_process';
import {createLogger,processLogFile} from '../logging.mjs';
import {withRegistrationLock,writeRegistration,freezeRegistration,isRegistryDirectory,isSessionSwitchEnd,transcriptSnapshot} from '../registration.mjs';
import {currentManagedRun,activeVisibleManagedRun} from '../takeover-state.mjs';
import {appendStream} from '../streaming.mjs';
import {recoveryLease} from '../recovery-access.mjs';

export const defaultRegistry=fileURLToPath(new URL('../registry/',import.meta.url));
const text=v=>typeof v==='string'&&v.length>0;
async function managedLaunchCwd(dir,env,previous){
 const runId=env.TERMINAL_CHAT_MANAGED_RUN;
 if(!runId)return null;
 if(previous?.runId===runId&&Object.hasOwn(previous,'hookCwd'))return previous.cwd;
 if(text(env.TERMINAL_CHAT_LAUNCH_CWD)&&path.isAbsolute(env.TERMINAL_CHAT_LAUNCH_CWD))return env.TERMINAL_CHAT_LAUNCH_CWD;
 const read=async file=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
 if(!/^[a-zA-Z0-9_-]{1,128}$/.test(runId))return null;
 const job=await read(path.join(dir,'launch',runId+'.json'));
 if(job?.runId===runId&&job.agentId===env.TERMINAL_CHAT_MANAGED_AGENT&&job.acpSessionId===env.TERMINAL_CHAT_MANAGED_SESSION&&(job.terminalWorkspaceId??job.workspaceId)===env.PASEO_WORKSPACE_ID&&text(job.cwd)&&path.isAbsolute(job.cwd))return job.cwd;
 const sid=env.TERMINAL_CHAT_MANAGED_SESSION;
 if(!/^terminal-[a-zA-Z0-9-]+$/.test(sid??''))return null;
 const b=await read(path.join(dir,'managed',sid+'.json'));
 if(b?.runId===runId&&b.agentId===env.TERMINAL_CHAT_MANAGED_AGENT&&b.acpSessionId===sid&&b.terminalId===env.PASEO_TERMINAL_ID&&(b.terminalWorkspaceId??b.workspaceId)===env.PASEO_WORKSPACE_ID&&b.claudeSessionId===previous?.sessionId&&text(b.cwd)&&path.isAbsolute(b.cwd))return b.cwd;
 return null;
}
export async function register(input,env=process.env){
 const terminalId=env.PASEO_TERMINAL_ID;
 if(!text(terminalId)||!/^[a-zA-Z0-9_-]{1,128}$/.test(terminalId))return {written:false};
 const dir=env.TERMINAL_MIRROR_REGISTRY??defaultRegistry;
 if(!isRegistryDirectory(dir)){process.stderr.write('terminal-chat: registry must be a non-empty absolute path\n');return {written:false};}
 try{
  let p;try{p=JSON.parse(input);}catch{return {written:false};}
  if(!p||typeof p!=='object')return {written:false};
  if(!['SessionStart','UserPromptSubmit','SessionEnd'].includes(p.hook_event_name)||!text(p.session_id)||!text(p.transcript_path)||!path.isAbsolute(p.transcript_path)||!text(p.cwd)||!text(env.PASEO_WORKSPACE_ID))return {written:false};
  const write=()=>withRegistrationLock(dir,terminalId,async()=>{
  const file=path.join(dir,terminalId+'.json');let previous=null;
  try{previous=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  if(env.TERMINAL_CHAT_MANAGED_SESSION&&!currentManagedRun(dir,{managedSessionId:env.TERMINAL_CHAT_MANAGED_SESSION,managedAgentId:env.TERMINAL_CHAT_MANAGED_AGENT,runId:env.TERMINAL_CHAT_MANAGED_RUN,terminalId,workspaceId:env.PASEO_WORKSPACE_ID}))return {written:false};
  if(env.TERMINAL_CHAT_MANAGED_RUN&&previous?.runId===env.TERMINAL_CHAT_MANAGED_RUN&&(previous.managedAgentId!==env.TERMINAL_CHAT_MANAGED_AGENT||previous.managedSessionId!==env.TERMINAL_CHAT_MANAGED_SESSION||previous.workspaceId!==env.PASEO_WORKSPACE_ID))return {written:false};
  const following=previous?.runId===env.TERMINAL_CHAT_MANAGED_RUN&&activeVisibleManagedRun(dir,{managedSessionId:env.TERMINAL_CHAT_MANAGED_SESSION,managedAgentId:env.TERMINAL_CHAT_MANAGED_AGENT,runId:env.TERMINAL_CHAT_MANAGED_RUN,terminalId});
  const switching=reason=>following?isSessionSwitchEnd(reason):reason==='clear';
  const newRun=!previous||p.hook_event_name==='SessionStart'&&previous.ended&&!switching(previous.endReason);
  const launchCwd=await managedLaunchCwd(dir,env,previous)??(!newRun?previous.cwd:p.cwd);
  const directoryChanged=previous&&(previous.cwd!==launchCwd||previous.hookCwd!==p.cwd);
  if(previous&&!newRun)previous={...previous,cwd:launchCwd,hookCwd:p.cwd};
  // Only SessionStart may select a different UUID. A reselected UUID also needs
  // source=resume and either a same-file append or a matching SessionEnd
  // AFTER this candidate was observed, within the same visible run.
  // Keep the old selection until the owner verifies that second piece of proof.
  if(following&&previous.sessionId!==p.session_id){
   if(p.hook_event_name!=='SessionStart'){
    if(previous.pendingSessionStart?.sessionId===p.session_id){
     if(p.hook_event_name==='UserPromptSubmit')previous.pendingSessionStart.userPromptSeen=true;
     if(p.hook_event_name==='SessionEnd'){previous.pendingSessionStart.ended=true;previous.pendingSessionStart.endReason=p.reason??null;previous.pendingSessionStart.endEvidence={sessionId:p.session_id,runId:previous.runId,startId:previous.pendingSessionStart.startId};}
     await writeRegistration(dir,previous);
    }
    return {written:false};
   }
   if(previous.sessions?.some(s=>s.sessionId===p.session_id)){
    const known=previous.sessions.find(s=>s.sessionId===p.session_id);if(path.resolve(known.transcriptPath).toLowerCase()!==path.resolve(p.transcript_path).toLowerCase())return {written:false};
    if(!(previous.ended&&isSessionSwitchEnd(previous.endReason)))return {written:false};
    const pending=previous.pendingSessionStart;
    if(pending&&pending.sessionId!==p.session_id)return {written:false};
    previous.pendingSessionStart=pending??{sessionId:p.session_id,transcriptPath:p.transcript_path,source:p.source??null,startId:randomUUID(),generation:(previous.generation??0)+1,fromSessionId:previous.sessionId,snapshot:await transcriptSnapshot(p.transcript_path)};
    await writeRegistration(dir,previous);return {written:true,pending:true};
   }
  }
  if(p.hook_event_name==='SessionEnd'&&previous?.sessionId!==p.session_id)return {written:false};
  const activity=async record=>{if(p.hook_event_name==='UserPromptSubmit')await appendStream(dir,terminalId,record.runId,{receivedAt:Date.now(),terminalId,runId:record.runId,session_id:p.session_id,hook_event_name:'UserPromptSubmit'});};
  if(p.hook_event_name==='UserPromptSubmit'&&previous?.sessionId===p.session_id&&previous?.transcriptPath===p.transcript_path){
   if(!previous.userPromptSeen||directoryChanged){previous.userPromptSeen=true;previous.sessions=(previous.sessions??[{sessionId:previous.sessionId,transcriptPath:previous.transcriptPath}]).map(s=>s.sessionId===p.session_id&&s.transcriptPath===p.transcript_path?{...s,userPromptSeen:true}:s);await writeRegistration(dir,previous);}
   await activity(previous);return {written:false};
  }
  const beforeStart=p.hook_event_name==='SessionStart'&&previous?await freezeRegistration(previous):previous?.beforeStart;
  const sessions=newRun?[]:(previous?.sessions??(previous?[{sessionId:previous.sessionId,transcriptPath:previous.transcriptPath}]:[])).map(s=>({...s}));
  if(!sessions.some(s=>s.sessionId===p.session_id&&s.transcriptPath===p.transcript_path)){
   let awaitingTranscript=false;
   if(p.hook_event_name==='SessionStart'&&(following?['startup','clear'].includes(p.source)||env.TERMINAL_CHAT_MANAGED_FRESH==='1':newRun&&(p.source==='startup'||env.TERMINAL_CHAT_MANAGED_FRESH==='1'))){try{await fs.stat(p.transcript_path);}catch(e){if(e.code!=='ENOENT')throw e;awaitingTranscript=true;}}
   sessions.push({sessionId:p.session_id,transcriptPath:p.transcript_path,...(awaitingTranscript?{awaitingTranscript:true}:{})});
  }
  const record={v:1,...(env.TERMINAL_CHAT_TERMINAL_VISIBLE==='1'||previous?.terminalVisible===true&&!newRun?{terminalVisible:true}:{}),...(previous?.userPromptSeen&&!newRun&&(!following||previous.sessionId===p.session_id)?{userPromptSeen:true}:{}),...(env.TERMINAL_CHAT_MANAGED_AGENT?{managedAgentId:env.TERMINAL_CHAT_MANAGED_AGENT,managedSessionId:env.TERMINAL_CHAT_MANAGED_SESSION}:{}),terminalId,workspaceId:env.PASEO_WORKSPACE_ID,sessionId:p.session_id,transcriptPath:p.transcript_path,cwd:launchCwd,hookCwd:p.cwd,event:p.hook_event_name,source:typeof p.source==='string'?p.source:null,generation:(previous?.generation??0)+(previous?.sessionId===p.session_id?0:1),runId:env.TERMINAL_CHAT_MANAGED_RUN??(newRun?randomUUID():previous.runId)??'legacy-'+terminalId,startId:p.hook_event_name==='SessionStart'?randomUUID():previous?.startId,updatedAt:new Date().toISOString(),ended:p.hook_event_name==='SessionEnd',endReason:p.reason??null,sessions,...(beforeStart?{beforeStart}:{})};
  record.sessionStart=p.hook_event_name==='SessionStart'?{sessionId:record.sessionId,startId:record.startId,generation:record.generation,source:record.source}:previous?.sessionStart;
  await writeRegistration(dir,record.ended&&!switching(record.endReason)?await freezeRegistration(record):record);
  await activity(record);
  return {written:true};
  });
  return env.TERMINAL_CHAT_MANAGED_SESSION?await recoveryLease(dir,env.TERMINAL_CHAT_MANAGED_SESSION,write):await write();
 }catch(e){
  // Never record exception messages or hook payloads: they may contain prompt text or secrets.
  const log=createLogger(processLogFile(dir,'register',terminalId));log('register-error',{terminalId,code:/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'INVALID_INPUT'});await log.flush();
  return {written:false};
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{if(process.env.PASEO_TERMINAL_ID){
  let input='';for await(const chunk of process.stdin){input+=chunk;if(input.length>2*1024*1024)break;}
  const configArg=process.argv.indexOf('--runtime');
  const configFile=configArg>=0?process.argv[configArg+1]:path.resolve(import.meta.dirname,'../runtime.json');
  const config=fsSync.existsSync(configFile)?JSON.parse(fsSync.readFileSync(configFile,'utf8')):{};
  const directory=process.env.TERMINAL_MIRROR_REGISTRY??config.registry??defaultRegistry;
  if(!isRegistryDirectory(directory)){process.stderr.write('terminal-chat: registry must be a non-empty absolute path\n');throw Error('Invalid registry');}
  await register(input,{...process.env,TERMINAL_MIRROR_REGISTRY:directory});
  // Keep all daemon work out of the startup hook.
  const url=process.env.TERMINAL_CHAT_DAEMON_URL??config.url;
  if(url){const child=spawn(process.execPath,[path.resolve(import.meta.dirname,'../coordinator.mjs'),'--registry',directory,'--url',url],{detached:true,stdio:'ignore',windowsHide:true,env:{...process.env,...(configArg>=0?{TERMINAL_CHAT_RUNTIME:configFile}:{})}});child.on('error',()=>{});child.unref();}
 }}catch{}
 process.exitCode=0;
}
