import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {atomicJson,writeRegistration} from '../../stage/terminal-chat/registration.mjs';

export async function hiddenRun(directory,{terminalId='t',runId='r',agentId='a',sid='terminal-s',
  ended=true,endReason='process-exit',archivedAt=new Date().toISOString(),onRunning}={}){
  const file=name=>path.join(directory,name);
  const state=await fs.readFile(file('bindings.json'),'utf8').then(JSON.parse,error=>{
    if(error.code==='ENOENT')return {v:1,bindings:{}};
    throw error;
  });
  const save=()=>atomicJson(file('bindings.json'),state);
  const agent={id:agentId,provider:'terminal-claude',workspaceId:'project',cwd:directory,persistence:{sessionId:sid}};
  const binding={v:1,agentId,acpSessionId:sid,terminalId,runId,workspaceId:agent.workspaceId,terminalWorkspaceId:'background',
    state:'starting',startedAt:new Date().toISOString(),epoch:1,cwd:directory};
  const reg={v:1,terminalId,runId,managedAgentId:agentId,managedSessionId:sid,workspaceId:'background',
    sessionId:'claude-'+runId,startId:'start-'+runId,ended:false};
  const owner=new ManagedOwner({directory,runtime:{hiddenTerminal:true},log(){}});
  const record=file('managed/'+sid+'.json');
  await atomicJson(record,binding);
  await writeRegistration(directory,reg);
  const client={fetchAgent:async()=>({agent})};
  try{
    await owner.tickBinding(client,[{id:terminalId,workspaceId:'background'}],state,save,{agentId,acpSessionId:sid},record,binding);
    assert.equal(state.bindings[terminalId]?.workspaceId,'project');
    if(onRunning)onRunning(await fs.readFile(record));
    if(ended){
      Object.assign(reg,{ended:true,endReason});
      await writeRegistration(directory,reg);
      Object.assign(binding,{state:'archived',nativeArchived:true,terminalAt:archivedAt});
      await atomicJson(record,binding);
      await owner.archiveBinding(binding,state,save);
      state.bindings[terminalId].archivedAt=archivedAt;
      await save();
    }
  }finally{await owner.drain();}
  return {binding,reg,state,agent};
}
