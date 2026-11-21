import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {createNativeMcpCoordinator} from '../../stage/terminal-chat/native-mcp-coordinator.mjs';
import {recoveryLease,issueMcpOpen} from '../../stage/terminal-chat/recovery-access.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
import {projectRun} from './project-run-fixture.mjs';

test('failed MCP binding publication keeps the prior binding and refuses the unpublished route without a receipt',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'mcp-publication-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const run=await projectRun(directory,{hiddenTerminal:true});
 await run.owner.drain();
 const binding=JSON.parse(await fs.readFile(run.file)),{acpSessionId:sid,agentId:actor}=binding;
 const file=path.join(directory,'managed',sid+'.json'),bootToken=randomUUID(),url='ws://127.0.0.1:1/ws';
 const privateRoot=path.join(os.tmpdir(),'mcp-config-'+randomUUID());
 await atomicJson(path.join(directory,'coordinator.lock'),{pid:process.pid,token:bootToken});
 const mcp=await createNativeMcpCoordinator({directory,runtime:{url,hiddenTerminal:true,hookPort:1,nativeMcpPrivateRoot:privateRoot},url,bootToken});
 await mcp.connected(await mcp.connecting());
 t.after(async()=>{await mcp.close();for(const id of await fs.readdir(privateRoot)){const row=JSON.parse(await fs.readFile(path.join(privateRoot,id,'record.json'),'utf8'));await mcp.store.revoke({version:1,kind:row.kind,id,generation:row.owner.generation},{expectedOwner:row.owner});}await fs.rmdir(privateRoot);});
 const formal=lease=>issueMcpOpen(directory,sid,{agentId:actor,lifecycleGeneration:randomUUID(),context:mcp.context.snapshot(),lease});
 async function proposal(lease){
  const issued=await formal(lease);
  const ref=await mcp.store.locked.createUpstreamSnapshot({owner:{agentId:actor,sessionId:sid,generation:issued.generation},upstream:{url:'http://127.0.0.1:1/mcp/agents?callerAgentId='+actor,headers:{}},lease});
  return {agentId:actor,acpSessionId:sid,nativeMcpOpen:{version:1,generation:issued.generation,ref}};
 }
 let auth;
 await recoveryLease(directory,sid,async lease=>{
  const b=await mcp.acceptOpen(binding,await proposal(lease),{lease,file});
  b.nativeMcpLaunchContext=await mcp.prepareRun(b,{lease});
  await atomicJson(file,b);mcp.observeBinding(b);
  const ref=b.nativeMcpLaunchContext.runConfig;
  auth=await mcp.store.locked.readRunAuth(ref,{expectedOwner:{agentId:actor,sessionId:sid,runId:b.runId,epoch:b.epoch,generation:ref.generation},lease});
  const next=await proposal(lease),before=await fs.readFile(file),rename=fs.rename;
  let injected=false;
  fs.rename=async(from,to)=>{if(to===file){injected=true;throw Object.assign(Error('injected publication failure'),{code:'EIO'});}return rename(from,to);};
  try{await assert.rejects(mcp.acceptOpen(b,next,{lease,file}),{code:'EIO'});}finally{fs.rename=rename;}
  assert.equal(injected,true);
  assert.deepEqual(await fs.readFile(file),before);
 });
 const server=http.createServer((req,res)=>void mcp.handle(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const response=await fetch('http://127.0.0.1:'+server.address().port+auth.routePath,{method:'POST',headers:{authorization:'Bearer '+auth.secret,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});
  await response.text();assert.equal(response.status,503);assert.equal(nativeRunStatus({directory,sessionId:sid}).length,0);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
