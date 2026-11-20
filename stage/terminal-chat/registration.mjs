import fsSync from 'node:fs';
import fs from 'node:fs/promises';import path from 'node:path';import {randomUUID} from 'node:crypto';
export const isRegistryDirectory=value=>typeof value==='string'&&value.trim().length>0&&path.isAbsolute(value);
export const registrationPath=(directory,terminalId,runId)=>runId?path.join(directory,'runs',runId+'.json'):path.join(directory,terminalId+'.json');
export const validRegistrationId=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value);
export async function hasBindingsEvidence(directory){
 try{return (await fs.readdir(directory)).some(name=>/^bindings\.json\.corrupt-[a-f0-9-]+$/.test(name));}
 catch(error){if(error.code==='ENOENT')return false;throw error;}
}
export function identifiesManagedSession(binding,intent){
 return binding?.v===1&&validRegistrationId(intent?.agentId)&&binding.agentId===intent.agentId&&
  /^terminal-[a-zA-Z0-9-]+$/.test(intent.acpSessionId??'')&&binding.acpSessionId===intent.acpSessionId;
}
export function verifiedMaintenanceRun(directory,id,{lifecycle=false}={}){
 if(!validRegistrationId(id))return null;
 const read=(...parts)=>{
  let name=directory;
  for(const part of parts){
   name=path.join(name,part);
   try{if(fsSync.lstatSync(name).isSymbolicLink())throw Error('linked maintenance evidence');}
   catch(error){if(error.code==='ENOENT')return null;throw error;}
  }
  const row=JSON.parse(fsSync.readFileSync(name,'utf8'));
  if(!row||typeof row!=='object'||Array.isArray(row))throw Error('invalid maintenance evidence');
  return row;
 };
 try{
  let run=id,reg=read('runs',run+'.json');
  if(!reg&&lifecycle&&id.endsWith('-exit')){run=id.slice(0,-5);reg=read('runs',run+'.json');}
  if(reg?.v!==1||reg.runId!==run||!validRegistrationId(reg.terminalId)||!validRegistrationId(reg.managedAgentId)||
     !/^terminal-[a-zA-Z0-9-]+$/.test(reg.managedSessionId??'')||!reg.workspaceId)return null;
  const state=read('bindings.json');
  if(state&&(state.v!==1||!state.bindings||typeof state.bindings!=='object'||Array.isArray(state.bindings)))return null;
  const sid=reg.managedSessionId,agent=reg.managedAgentId,b=read('managed',sid+'.json');
  const current=read(reg.terminalId+'.json');
  if(current?.runId===run&&(current.v!==1||current.terminalId!==reg.terminalId||
     current.managedAgentId!==agent||current.managedSessionId!==sid||current.workspaceId!==reg.workspaceId))return null;
  if(!identifiesManagedSession(b,{agentId:agent,acpSessionId:sid})||
     !b.workspaceId||(b.terminalWorkspaceId??b.workspaceId)!==reg.workspaceId)return null;
  let owned=b.runId===run;
  if(owned&&b.terminalId!==reg.terminalId)return null;
  for(const [terminal,row] of [...Object.entries(state?.bindings??{}),...(state?.history??[]).map(r=>[r.terminalId,r])]){
   if(row.managed!==true&&(row.agentId===agent||row.acpSessionId===sid))return null;
   if(row.runId!==run)continue;
   if(row.managed!==true||terminal!==reg.terminalId||row.agentId!==agent||row.acpSessionId&&row.acpSessionId!==sid||row.workspaceId!==b.workspaceId)return null;
   owned=true;
  }
  return owned?reg:null;
 }catch{return null;}
}
export function stagedRegistrationPath(directory,runId,terminalId){
 if(!validRegistrationId(runId)||!validRegistrationId(terminalId))throw Object.assign(Error('Invalid startup registration identity'),{code:'REGISTER_IDENTITY_INVALID'});
 return path.join(directory,'launch',runId+'.'+terminalId+'.start-registration.json');
}
export function matchesStartingRegistration(binding,{managedSessionId,managedAgentId,runId,terminalId,workspaceId,cwd},{allowUnassignedTerminal=false}={}){
 return binding?.state==='starting'&&binding.terminalVisible!==true&&binding.ownerSuppressed!==true&&
  binding.acpSessionId===managedSessionId&&binding.agentId===managedAgentId&&binding.runId===runId&&
  (binding.terminalId===terminalId||allowUnassignedTerminal&&binding.terminalId===null)&&
  (binding.terminalWorkspaceId??binding.workspaceId)===workspaceId&&binding.cwd===cwd&&
  Number.isSafeInteger(binding.epoch)&&binding.epoch>=0;
}
// SessionEnd describes a session boundary, not a process-exit receipt.
export const isSessionSwitchEnd=reason=>reason==='clear'||reason==='resume';
export async function transcriptSnapshot(file){
 try{const stat=await fs.stat(file);return {identity:[stat.dev,String(stat.ino),stat.birthtimeMs].join(':'),offset:stat.size};}
 catch(e){if(e.code==='ENOENT')return null;throw e;}
}
export async function atomicJson(file,record){await fs.mkdir(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';try{await fs.writeFile(temp,JSON.stringify(record)+'\n');for(let i=0;;i++){try{await fs.rename(temp,file);break;}catch(e){if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(e.code)||i>=8)throw e;await new Promise(r=>setTimeout(r,5));}}}finally{await fs.unlink(temp).catch(()=>{});}}
export async function withRegistrationLock(directory,terminalId,work){
 await fs.mkdir(directory,{recursive:true});const lock=path.join(directory,terminalId+'.update-lock');let handle;
 for(let i=0;i<40;i++){try{handle=await fs.open(lock,'wx');break;}catch(e){if(e.code!=='EEXIST')throw e;try{if(Date.now()-(await fs.stat(lock)).mtimeMs>15000)await fs.unlink(lock);}catch{}await new Promise(r=>setTimeout(r,5));}}
 if(!handle)throw Object.assign(Error('Registration lock busy'),{code:'REGISTER_LOCK_BUSY'});try{return await work();}finally{await handle.close();await fs.unlink(lock).catch(()=>{});}
}
export async function writeRegistration(directory,record){
 if(record.managedAgentId!==undefined||record.managedSessionId!==undefined){
  const conflict=()=>Object.assign(Error('REGISTER_IDENTITY_MISMATCH'),{code:'REGISTER_IDENTITY_MISMATCH'});
  if(!validRegistrationId(record.managedAgentId)||!/^terminal-[a-zA-Z0-9-]+$/.test(record.managedSessionId??'')||
     !validRegistrationId(record.runId)||!validRegistrationId(record.terminalId)||typeof record.workspaceId!=='string'||!record.workspaceId)throw conflict();
  for(const run of [record.runId,undefined]){
   let previous;
   try{previous=JSON.parse(await fs.readFile(registrationPath(directory,record.terminalId,run),'utf8'));}
   catch(e){if(e.code==='ENOENT')continue;throw e;}
   if(previous?.managedAgentId!==record.managedAgentId||previous.managedSessionId!==record.managedSessionId||
      previous.terminalId!==record.terminalId||previous.workspaceId!==record.workspaceId||run&&previous.runId!==run)throw conflict();
  }
 }
 if(record.runId)await atomicJson(registrationPath(directory,record.terminalId,record.runId),record);
 await atomicJson(registrationPath(directory,record.terminalId),record);
}
export const runSnapshot=record=>{const {beforeStart,...snapshot}=record;return snapshot;};
export async function observeTranscript(directory,record,session){
 if(!session.awaitingTranscript)return;
 await withRegistrationLock(directory,record.terminalId,async()=>{
  const file=registrationPath(directory,record.terminalId);let current;try{current=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return;throw e;}
  if(current.runId!==record.runId)return;
  const item=current.sessions?.find(s=>s.sessionId===session.sessionId&&s.transcriptPath===session.transcriptPath);
  if(item?.awaitingTranscript){item.awaitingTranscript=false;await writeRegistration(directory,current);}
 });
}
export async function freezeRegistration(record){
 const sessions=await Promise.all((record.sessions??[{sessionId:record.sessionId,transcriptPath:record.transcriptPath}]).map(async session=>{
  if(session.endOffset!==undefined)return session;
  try{const stat=await fs.stat(session.transcriptPath);return {...session,endOffset:stat.size,snapshotIdentity:[stat.dev,String(stat.ino),stat.birthtimeMs].join(':')};}
  catch(e){if(e.code==='ENOENT'&&session.awaitingTranscript&&!session.userPromptSeen)return {...session,endOffset:0,snapshotEmpty:true};return {...session,snapshotUnavailable:e.code??'STAT_FAILED'};}
 }));return {...runSnapshot(record),sessions};
}
