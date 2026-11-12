// Control-plane recovery only. Never reissues a cached capability, sends a
// prompt, or treats an RPC acknowledgement as MCP authorization.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {recoveryLease} from './recovery-access.mjs';
import {terminalSessionId} from './provider-persistence.mjs';
const failure=code=>Object.assign(Error(code),{code});
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
export function createMcpRefreshScheduler({directory,mcp,log=()=>{},changed=async()=>{},now=Date.now,rpcDeadlineMs=15000,openDeadlineMs=5000}){
 const entries=new Map();let closed=false;
 const challenge=()=>{const value=mcp.context.snapshot();return value.ready===true?value.bootToken+':'+value.connectionNonce:null;};
 const current=entry=>!closed&&entries.get(entry.sessionId)===entry&&!entry.cancelled&&challenge()===entry.challenge;
 const emit=entry=>{void Promise.resolve().then(()=>changed(entry.sessionId)).catch(error=>log('managed-mcp-notice-failed',{sessionId:entry.sessionId,code:error.code??'MCP_NOTICE_WRITE_FAILED'}));};
 const status=sid=>{
  const entry=entries.get(sid);if(!entry)return null;
  if(entry.state==='awaiting-open'&&now()>=entry.openDeadline){entry.state='failed';entry.code='MCP_REFRESH_NO_FRESH_OPEN';emit(entry);}
  return {state:entry.state,code:entry.code,challengeHash:createHash('sha256').update(entry.challenge).digest('hex'),attempts:entry.attempts};
 };
 const cancel=sid=>{const entry=entries.get(sid);if(entry){entry.cancelled=true;clearTimeout(entry.timer);entry.state='cancelled';entry.next=null;}};
 const request=({agentId,sessionId})=>{
  const key=challenge();if(closed||!key)return null;const old=entries.get(sessionId);
  if(old?.challenge===key&&!old.cancelled)return status(sessionId);
  const next={agentId,sessionId,challenge:key,state:'queued',code:'MCP_REFRESH_QUEUED',attempts:0};
  if(old?.promise){old.cancelled=true;old.next=next;clearTimeout(old.timer);return status(sessionId);}
  entries.set(sessionId,next);return status(sessionId);
 };
 async function run(client,entry){
  try{
   // This callback only validates. It is fully released before refreshAgent,
   // whose real provider open must acquire the same original recovery lease.
   await recoveryLease(directory,entry.sessionId,async()=>{
    const [intent,binding]=await Promise.all([read(path.join(directory,'intents',entry.sessionId+'.json')),read(path.join(directory,'managed',entry.sessionId+'.json'))]);
    if(!current(entry)||!intent.nativeMcpOpen||intent.agentId!==entry.agentId||binding.agentId!==entry.agentId||binding.acpSessionId!==entry.sessionId||['archived','stopped'].includes(binding.state))throw failure('MCP_REFRESH_CANCELLED');
    const response=await client.fetchAgent({agentId:entry.agentId});if(response?.error)throw failure('MCP_REFRESH_IDENTITY_UNAVAILABLE');const agent=response?.agent;
    if(!agent||agent.id!==entry.agentId||agent.archivedAt||agent.provider!=='terminal-claude'||terminalSessionId(agent.persistence)!==entry.sessionId)throw failure('MCP_REFRESH_IDENTITY_REJECTED');
   });
   if(!current(entry)||client.isConnected!==true)throw failure('MCP_REFRESH_CANCELLED');
   entry.attempts++;entry.state='running';entry.code='MCP_REFRESH_RUNNING';emit(entry);
   entry.timer=setTimeout(()=>{if(current(entry)&&entry.state==='running'){entry.state='failed';entry.code='MCP_REFRESH_TIMEOUT';emit(entry);}},rpcDeadlineMs);entry.timer.unref?.();
   await client.refreshAgent(entry.agentId);
   if(current(entry)&&entry.state!=='done'){entry.state='awaiting-open';entry.code='MCP_REFRESH_AWAITING_OPEN';entry.openDeadline=now()+openDeadlineMs;emit(entry);}
  }catch(error){
   if(current(entry)){entry.state='failed';entry.code=error.code==='NATIVE_RUN_SEND_UNRESOLVED'||error.code==='NATIVE_RUN_RECEIPT_CORRUPT'?error.code:'MCP_REFRESH_FAILED';emit(entry);log('managed-mcp-refresh-failed',{sessionId:entry.sessionId,code:entry.code});}
  }finally{
   clearTimeout(entry.timer);entry.promise=null;
   if(entry.next&&!closed){entries.set(entry.sessionId,entry.next);entry.next=null;}
  }
 }
 return Object.freeze({request,status,cancel,
  recovered(sid){const entry=entries.get(sid);if(entry){entry.cancelled=false;entry.next=null;entry.state='done';entry.code='MCP_REFRESH_RECOVERED';clearTimeout(entry.timer);}},
  flush(client){
   if(closed||client.isConnected!==true)return;
   for(const entry of entries.values())if(entry.state==='queued'&&!entry.promise&&!entry.cancelled){entry.state='validating';entry.code='MCP_REFRESH_VALIDATING';entry.promise=run(client,entry);}
  },
  close(){closed=true;for(const sid of entries.keys())cancel(sid);},
 });
}
