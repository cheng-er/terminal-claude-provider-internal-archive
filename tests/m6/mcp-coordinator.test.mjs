import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {createNativeMcpCoordinator} from '../../stage/terminal-chat/native-mcp-coordinator.mjs';
import {recoveryLease,issueMcpOpen,readIssuedOpen} from '../../stage/terminal-chat/recovery-access.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
import {createHookHandler} from '../../stage/terminal-chat/hook-server.mjs';
import {HookInteractions} from '../../stage/terminal-chat/hook-interactions.mjs';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const close=server=>new Promise(resolve=>{server.closeAllConnections();if(server.listening)server.close(resolve);else resolve();});
async function fixture(t){
 const directory=path.resolve('artifacts/m6/mcp-coordinator-'+randomUUID()),privateRoot=path.join(os.tmpdir(),'m6-a-private-'+randomUUID()),sid='terminal-coordinator',file=path.join(directory,'managed',sid+'.json');await fs.mkdir(directory,{recursive:true});
 let mcp,alive=true,wire=0;
 const upstream=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const rpc=JSON.parse(body);wire++;res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:rpc.id,result:{ok:true}}));});
 const interactions=new HookInteractions({directory,recover:false}),server=http.createServer(createHookHandler({directory,interactions,handleRequest:(req,res)=>mcp.handle(req,res)}));
 t.after(async()=>{try{await mcp?.close();}finally{interactions.close();await close(server);await close(upstream);if(mcp){for(const id of await fs.readdir(privateRoot)){const row=JSON.parse(await fs.readFile(path.join(privateRoot,id,'record.json'),'utf8'));await mcp.store.revoke({version:1,kind:row.kind,id,generation:row.owner.generation},{expectedOwner:row.owner});}await fs.rmdir(privateRoot);}}});
 await listen(upstream);await listen(server);
 const bootToken=randomUUID();await atomicJson(path.join(directory,'coordinator.lock'),{pid:process.pid,token:bootToken});
 mcp=await createNativeMcpCoordinator({directory,runtime:{nativeMcpPrivateRoot:privateRoot,hookPort:server.address().port},url:'ws://127.0.0.1:19660/ws',bootToken,connectionAlive:()=>alive});
 await mcp.connected(await mcp.connecting());let binding={agentId:'actor',acpSessionId:sid,state:'new',epoch:0},intent;
 const formal=()=>recoveryLease(directory,sid,async lease=>{const issued=await issueMcpOpen(directory,sid,{agentId:'actor',lifecycleGeneration:randomUUID(),context:mcp.context.snapshot(),lease});const ref=await mcp.store.locked.createUpstreamSnapshot({owner:{agentId:'actor',sessionId:sid,generation:issued.generation},upstream:{url:'http://127.0.0.1:'+upstream.address().port+'/mcp/agents?callerAgentId=actor',headers:{}},lease});intent={agentId:'actor',acpSessionId:sid,nativeMcpOpen:{version:1,generation:issued.generation,ref}};return structuredClone(intent);});
 const accept=value=>recoveryLease(directory,sid,async lease=>{binding=await mcp.acceptOpen(binding,value,{lease,file});return binding;});
 const run=({pending=false}={})=>recoveryLease(directory,sid,async lease=>{const next={...binding,runId:randomUUID(),epoch:binding.epoch+1,state:'starting'};next.nativeMcpLaunchContext=await mcp.prepareRun(next,{lease,pending});if(!pending){binding=next;await atomicJson(file,binding);mcp.observeBinding(binding);}return next;});
 const request=async target=>{const ref=target.nativeMcpLaunchContext.runConfig,auth=await mcp.store.readRunAuth(ref,{expectedOwner:{agentId:target.agentId,sessionId:sid,runId:target.runId,epoch:target.epoch,generation:ref.generation}});const response=await fetch('http://127.0.0.1:'+server.address().port+auth.routePath,{method:'POST',headers:{authorization:'Bearer '+auth.secret,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});await response.text();for(let i=0;i<30&&nativeRunStatus({directory,sessionId:sid}).some(r=>r.phase==='in-flight');i++)await new Promise(resolve=>setTimeout(resolve,10));return response.status;};
 return {directory,sid,file,mcp,formal,accept,run,request,binding:()=>binding,wire:()=>wire,setAlive:value=>alive=value,commit:async next=>{binding=next;await atomicJson(file,next);mcp.observeBinding(next);}};
}
test('real private store guard and transport keep a physical run route through formal refresh',async t=>{
 const f=await fixture(t),first=await f.formal();await f.accept(first);const run=await f.run();assert.equal(await f.request(run),200);
 const second=await f.formal();await f.accept(second);assert.deepEqual(f.binding().nativeMcpLaunchContext.runConfig,run.nativeMcpLaunchContext.runConfig);assert.notEqual(f.binding().nativeMcpLaunchContext.openGeneration,run.nativeMcpLaunchContext.openGeneration);assert.equal(await f.request(run),200);
 const rows=nativeRunStatus({directory:f.directory,sessionId:f.sid});assert.equal(rows.length,2);assert.equal(rows.every(row=>row.phase==='complete'),true);assert.deepEqual(new Set(rows.map(row=>row.generation)),new Set([first.nativeMcpOpen.generation,second.nativeMcpOpen.generation]));assert.equal(f.wire(),2);
});
test('an old proposal cannot poison the already accepted current issued tuple',async t=>{
 const f=await fixture(t),old=await f.formal();await f.accept(old);const run=await f.run();await f.accept(await f.formal());await assert.rejects(f.accept(old));assert.equal(await f.request(run),200);
});
test('disconnect and a new connection refuse old files until a genuine new formal open',async t=>{
 const f=await fixture(t),first=await f.formal();await f.accept(first);const run=await f.run();await f.mcp.invalidate();assert.equal(await f.request(run),503);await f.mcp.connected(await f.mcp.connecting());await assert.rejects(f.accept(first));assert.equal(await f.request(run),503);await f.accept(await f.formal());assert.equal(await f.request(run),200);assert.equal(f.wire(),1);
});
test('pending target does not gain business admission before the independent binding commit',async t=>{
 const f=await fixture(t);await f.accept(await f.formal());const source=await f.run(),target=await f.run({pending:true});assert.equal(await f.request(target),503);assert.equal(f.wire(),0);await f.commit(target);assert.equal(await f.request(target),200);assert.equal(await f.request(source),503);assert.equal(f.wire(),1);
});
test('failed launch context publication revokes admission and needs another formal open',async t=>{
 const f=await fixture(t);await f.accept(await f.formal());const run=await f.run(),next=await f.formal(),rename=fs.rename,before=await fs.readFile(f.file);
 fs.rename=async(from,to)=>{if(to===f.file)throw Object.assign(Error('injected context write'),{code:'EIO'});return rename(from,to);};try{await assert.rejects(f.accept(next),{code:'EIO'});}finally{fs.rename=rename;}
 assert.deepEqual(await fs.readFile(f.file),before);assert.equal(await f.request(run),503);await assert.rejects(f.accept(next),{code:'MCP_OPEN_SUPERSEDED'});await f.accept(await f.formal());assert.equal(await f.request(run),200);assert.equal(f.wire(),1);
});
test('a verified existing target rebinds its same private run config after a formal refresh',async t=>{
 const f=await fixture(t);await f.accept(await f.formal());await f.run();const target=await f.run({pending:true}),prior=target.nativeMcpLaunchContext;
 await f.accept(await f.formal());
 await recoveryLease(f.directory,f.sid,async lease=>{target.nativeMcpLaunchContext=await f.mcp.prepareRun(target,{lease,pending:true,runConfig:prior.runConfig});});
 assert.deepEqual(target.nativeMcpLaunchContext.runConfig,prior.runConfig);assert.notEqual(target.nativeMcpLaunchContext.openGeneration,prior.openGeneration);
 assert.equal(await f.request(target),503);await f.commit(target);assert.equal(await f.request(target),200);assert.equal(f.wire(),1);
});
test('replacing coordinator ownership revokes the old listener before its next heartbeat',async t=>{
 const f=await fixture(t);await f.accept(await f.formal());const run=await f.run();assert.equal(await f.request(run),200);
 await atomicJson(path.join(f.directory,'coordinator.lock'),{pid:process.pid,token:randomUUID()});assert.equal(await f.request(run),503);assert.equal(f.wire(),1);assert.equal(nativeRunStatus({directory:f.directory,sessionId:f.sid}).length,1);
});
