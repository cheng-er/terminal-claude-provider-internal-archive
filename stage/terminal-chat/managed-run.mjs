import fs from 'node:fs';
import path from 'node:path';
import {matchesStartingRegistration,validRegistrationId} from './registration.mjs';

const sessionKey=sid=>typeof sid==='string'&&/^terminal-[A-Za-z0-9-]{1,119}$/.test(sid);

export function legacyOperationBlocks(directory,sid){
 if(!sessionKey(sid))return false;
 const folder=path.join(directory,'takeover'),file=path.join(folder,sid+'.json');
 try{
  if(!fs.lstatSync(folder).isDirectory()||!fs.lstatSync(file).isFile())return true;
  const row=JSON.parse(fs.readFileSync(file,'utf8'));
  if(row?.v!==1||row.key!==sid||!row.source)return true;
  if(row.pendingVisibleExit===true)return true;
  if(row.state==='failed'&&(row.recovery?.hiddenRestartCompleted===true||row.recovery?.inPlaceRestored===true))return false;
  return row.state!=='done'||row.visibleExited!==true;
 }catch(error){return error.code!=='ENOENT';}
}

export function currentManagedRun(directory,reg,{staged=false}={}){
 const {managedSessionId:sid,managedAgentId,runId,terminalId,workspaceId}=reg;
 if(!sessionKey(sid)||![managedAgentId,runId,terminalId].every(validRegistrationId)||typeof workspaceId!=='string'||!workspaceId)return false;
 if(legacyOperationBlocks(directory,sid))return false;
 let b;
 try{b=JSON.parse(fs.readFileSync(path.join(directory,'managed',sid+'.json'),'utf8'));}
 catch(error){if(error.code==='ENOENT')return false;throw error;}
 if(staged)return matchesStartingRegistration(b,reg,{allowUnassignedTerminal:true});
 return ['starting','running'].includes(b?.state)&&b.acpSessionId===sid&&b.agentId===managedAgentId&&
  b.runId===runId&&b.terminalId===terminalId&&(b.terminalWorkspaceId??b.workspaceId)===workspaceId;
}
