import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {after} from 'node:test';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {prepareDirectOpen,recordDirectLaunch,completeDirectLaunch} from '../../stage/terminal-chat/direct-mcp.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';

export function directServers(url,agentId){
 const endpoint=new URL('/mcp/agents',url);
 endpoint.protocol='http:';
 endpoint.searchParams.set('callerAgentId',agentId);
 return [{name:'paseo',type:'http',url:endpoint.href,headers:[]}];
}

export async function projectRun(directory,{hiddenTerminal=false,starting=false,deferRegistration=false,onCreate,sid='terminal-'+randomUUID(),agentId=randomUUID()}={}){
 const terminalId=randomUUID(),workspaceId='project',uuid=randomUUID();
 const runtime={hiddenTerminal,managedEnabled:true,url:'ws://127.0.0.1:1/ws',claudePath:process.execPath,paseoCli:{program:process.execPath,args:[]}};
 const agent={id:agentId,provider:'terminal-claude',workspaceId,cwd:directory,persistence:{sessionId:sid}};
 const intent={agentId,acpSessionId:sid,pendingOptions:defaults(),activateRequest:randomUUID(),
  daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_AGENT_CWD:directory,PASEO_WORKSPACE_ID:workspaceId}};
 await fs.mkdir(directory,{recursive:true});
 const sandbox=await fs.mkdtemp(path.join(tmpdir(),'m6-p-'));
 after(()=>fs.rm(sandbox,{recursive:true,force:true,maxRetries:20,retryDelay:100}));
 runtime.nativeMcpPrivateRoot=path.join(sandbox,'keys');
 intent.directMcp=prepareDirectOpen(runtime.nativeMcpPrivateRoot,sid,{url:'http://127.0.0.1:1/mcp/agents?callerAgentId='+agentId,headers:{}});
 const file=path.join(directory,'managed',sid+'.json'),intentFile=path.join(directory,'intents',sid+'.json');
 await atomicJson(intentFile,intent);
 const state=await fs.readFile(path.join(directory,'bindings.json')).then(JSON.parse,error=>{
  if(error.code==='ENOENT')return {v:1,bindings:{}};
  throw error;
 }),save=()=>atomicJson(path.join(directory,'bindings.json'),state);
 const owner=new ManagedOwner({directory,runtime,log(){}});
 let creates=0;
 const terminalWorkspaceId=hiddenTerminal?'background':workspaceId;
 const client={createWorkspace:async()=>({workspace:{id:'background'}}),fetchAgent:async()=>({agent}),createTerminal:async(_cwd,_name,_unused,args)=>{
  assert.equal(args.workspaceId,terminalWorkspaceId);creates++;await onCreate?.(terminalId);return {terminal:{id:terminalId}};
 },renameTerminal:async()=>({})};
 const terminals=[{id:terminalId,workspaceId:terminalWorkspaceId}];
 const tick=()=>owner.tick(client,terminals,state,save);
 try{
  await tick();
  const binding=JSON.parse(await fs.readFile(file));
  assert.equal(binding.state,'starting',binding.error);
  const env={PASEO_TERMINAL_ID:terminalId,PASEO_WORKSPACE_ID:terminalWorkspaceId,TERMINAL_MIRROR_REGISTRY:directory,TERMINAL_CHAT_LAUNCH_CWD:directory,
   TERMINAL_CHAT_MANAGED_AGENT:agentId,TERMINAL_CHAT_MANAGED_SESSION:sid,TERMINAL_CHAT_MANAGED_RUN:binding.runId};
  const event={hook_event_name:'SessionStart',session_id:uuid,cwd:directory,source:'startup',transcript_path:path.join(directory,'transcript.jsonl')};
  await fs.writeFile(event.transcript_path,'');
  if(!deferRegistration){
   const registration=await register(JSON.stringify(event),env);
   assert.ok(registration.staged||registration.written);
   if(!starting){
    await tick();
    assert.equal(state.bindings[terminalId].managed,true);
   }
  }
  return {file,intentFile,runtime,owner,env,event,client,tick,intent,state,save,terminals,creates:()=>creates};
 }catch(error){await owner.drain();throw error;}
}

export async function recordExitedDirectChild(directory,binding){
 const child=spawn(process.execPath,['-e','process.stdin.resume()'],{stdio:['pipe','ignore','ignore'],windowsHide:true});
 const exited=once(child,'close');
 try{
  await once(child,'spawn');
  const launch=await recordDirectLaunch(directory,binding,child.pid,binding.terminalId);
  await completeDirectLaunch(directory,launch,AbortSignal.timeout(15000));
  const proof=JSON.parse(await fs.readFile(path.join(directory,'launch',binding.runId+'.started.json')));
  assert.equal(proof.pid,child.pid);
  assert.ok(proof.createdAt);
 }finally{
  child.stdin.end();await exited;
 }
}
