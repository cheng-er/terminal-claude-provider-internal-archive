import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {createNativeMcpCoordinator} from '../../stage/terminal-chat/native-mcp-coordinator.mjs';
import {recoveryLease,issueMcpOpen} from '../../stage/terminal-chat/recovery-access.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {buildLaunchSpec} from '../../stage/terminal-chat/launch-spec.mjs';
import {nativeLaunchPermit} from '../../stage/terminal-chat/native-identity.mjs';
import http from 'node:http';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t,{status='applied',dispatched=true,refresh=true,physical='present',registered=true}={}){
 const directory=path.resolve('artifacts/m6/rework-i2-'+randomUUID()),privateRoot=path.join(os.tmpdir(),'m6-a-rework-private-'+randomUUID()),sid='terminal-recover',actor='actor',sessionId=randomUUID(),runId=randomUUID(),operation=randomUUID(),targetRun=randomUUID(),options=defaults(),file=path.join(directory,'managed',sid+'.json'),rowFile=path.join(directory,'takeover',sid+'.json');
 await fs.mkdir(directory,{recursive:true});const runtime={url:'ws://127.0.0.1:1/ws',nativeMcpPrivateRoot:privateRoot,hookPort:1,claudePath:process.execPath,claudeArgs:[],paseoCli:{program:process.execPath,args:[]},runtimeFile:path.join(directory,'runtime.json')};await atomicJson(runtime.runtimeFile,runtime);
 let mcp,b={v:1,agentId:actor,acpSessionId:sid,cwd:directory,workspaceId:'workspace',state:'new',epoch:0},intent,launches=0;
 async function coordinator(){const bootToken=randomUUID();await atomicJson(path.join(directory,'coordinator.lock'),{pid:process.pid,token:bootToken});mcp=await createNativeMcpCoordinator({directory,runtime,url:runtime.url,bootToken});await mcp.connected(await mcp.connecting());}
 await coordinator();t.after(async()=>{await mcp.close();for(const id of await fs.readdir(privateRoot)){const row=JSON.parse(await fs.readFile(path.join(privateRoot,id,'record.json'),'utf8'));await mcp.store.revoke({version:1,kind:row.kind,id,generation:row.owner.generation},{expectedOwner:row.owner});}await fs.rmdir(privateRoot);});
 async function formal(){await recoveryLease(directory,sid,async lease=>{const issued=await issueMcpOpen(directory,sid,{agentId:actor,lifecycleGeneration:randomUUID(),context:mcp.context.snapshot(),lease}),ref=await mcp.store.locked.createUpstreamSnapshot({owner:{agentId:actor,sessionId:sid,generation:issued.generation},upstream:{url:'http://127.0.0.1:1/mcp/agents?callerAgentId='+actor,headers:{}},lease});intent={agentId:actor,acpSessionId:sid,pendingOptions:options,nativeMcpOpen:{version:1,generation:issued.generation,ref},daemonEnv:{PASEO_AGENT_ID:actor,PASEO_AGENT_CWD:directory,PASEO_WORKSPACE_ID:'workspace',PASEO_HOST:runtime.url}};await atomicJson(path.join(directory,'intents',sid+'.json'),intent);b=await mcp.acceptOpen(b,intent,{lease,file});});}
 await formal();Object.assign(b,{runId,epoch:1,terminalId:'hidden',terminalWorkspaceId:'background',claudeSessionId:sessionId,state:'running',effectiveOptions:options,pendingOptions:options,ownerSuppressed:true,title:'fixture'});
 let targetContext;await recoveryLease(directory,sid,async lease=>{b.nativeMcpLaunchContext=await mcp.prepareRun(b,{lease});await atomicJson(file,b);targetContext=await mcp.prepareRun({...b,runId:targetRun,terminalVisible:true,state:'starting'},{lease,pending:true});});
 let owner=new ManagedOwner({directory,runtime,mcp,log(){}}),source=owner.takeover.source(b),launch={runId:targetRun,cwd:directory,workspaceId:'workspace',visible:true,program:source.program,args:[...source.effectiveArgs,'--resume',sessionId],effectiveOptions:options,agentId:actor,acpSessionId:sid,terminalVisible:true,env:{TERMINAL_CHAT_TERMINAL_VISIBLE:'1'},nativeMcpLaunchContext:targetContext};
 const target={terminalId:'visible',runId:targetRun,workspaceId:'workspace',cwd:directory,visible:true},row={v:1,key:sid,epoch:1,revision:1,state:'launching',source,operation,cfg:{stopTimeoutMs:200,registerTimeoutMs:200,pollMs:5,cardTimeoutMs:200,cardPolicy:'invalidate'},effects:{launch:{status:'pending',operationId:operation+':launch'}},launch,deadlines:{},createdAt:Date.now(),updatedAt:Date.now()};await atomicJson(rowFile,row);
 const job=await buildLaunchSpec({directory,runtime:{...runtime,daemonEnv:intent.daemonEnv},binding:{...b,launchName:'terminal-claude-takeover-'+targetRun},runId:targetRun,visible:true,terminalWorkspaceId:'workspace'});job.nativeLaunchPermit=nativeLaunchPermit(b,{operation,epoch:1});mcp.attachJob(job,targetContext);const jobFile=path.join(directory,'launch',targetRun+'.json');await atomicJson(jobFile,job);
 const receiptFile=path.join(directory,'takeover-effects',hash(operation+':launch')+'.json');await atomicJson(receiptFile,{v:1,operationId:operation+':launch',key:sid,kind:'launch',arg:launch,status,...(status==='applied'?{value:target}:{dispatched})});
 const reg={v:1,terminalId:'visible',runId:targetRun,sessionId,workspaceId:'workspace',cwd:directory,managedAgentId:actor,managedSessionId:sid,terminalVisible:true,startId:'target-start',generation:0,ended:false,transcriptPath:path.join(directory,'transcript.jsonl')},register=async()=>{await atomicJson(path.join(directory,'visible.json'),reg);await atomicJson(path.join(directory,'runs',targetRun+'.json'),reg);};if(registered)await register();
 await atomicJson(path.join(directory,'delivery',runId+'.json'),{v:1,terminalId:'hidden',runId,entries:[{id:'original-delivered',body:'owned synthetic',state:'delivered'}],recordMap:{original:'original-delivered'}});
 if(physical==='foreign-job')await atomicJson(jobFile,{...job,agentId:'foreign'});
 if(refresh){await mcp.close();await coordinator();await formal();owner=new ManagedOwner({directory,runtime,mcp,log(){}});}
 const terminals=physical==='missing'?[]:[{id:'visible',workspaceId:'workspace',name:'terminal-claude-takeover-'+targetRun},...(physical==='multiple'?[{id:'other',workspaceId:'workspace',name:'terminal-claude-takeover-'+targetRun}]:[])];
 const client={isConnected:true,fetchAgent:async()=>({agent:{id:actor,provider:'terminal-claude',persistence:{sessionId:sid},cwd:directory,workspaceId:'workspace'}}),listTerminals:async()=>({terminals}),captureTerminal:async()=>({lines:['─'.repeat(60),'❯ ','─'.repeat(60),'  ⏵⏵ bypass permissions on','  ● high · /effort']}),createTerminal:async()=>{launches++;throw Error('Unexpected second physical launch');}};
 const state={bindings:{hidden:{agentId:actor,runId,workspaceId:'background',managed:true}}},api=()=>owner.takeover.api(client,state,async()=>{});
 const requestTarget=async()=>{const ref=targetContext.runConfig,auth=await mcp.store.readRunAuth(ref,{expectedOwner:{agentId:actor,sessionId:sid,runId:targetRun,epoch:b.epoch,generation:ref.generation}}),server=http.createServer((req,res)=>void mcp.handle(req,res));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));try{const response=await fetch('http://127.0.0.1:'+server.address().port+auth.routePath,{method:'POST',headers:{authorization:'Bearer '+auth.secret,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});await response.text();return {status:response.status,receipts:nativeRunStatus({directory,sessionId:sid}).length};}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
 return {directory,sid,file,rowFile,jobFile,receiptFile,launch,targetContext,formalGeneration:b.nativeMcpLaunchContext.openGeneration,api,launches:()=>launches,sourceRun:runId,targetRun,register,requestTarget};
}
test('I-2 full launch recovery consumes the applied target after fresh open and coordinator loss',async t=>{
 const f=await fixture(t),job=await fs.readFile(f.jobFile),receipt=await fs.readFile(f.receiptFile),before=JSON.stringify(f.launch),result=await f.api().recover(f.sid,1);assert.equal(result.state,'done');assert.equal(f.launches(),0);assert.deepEqual(await fs.readFile(f.jobFile),job);assert.deepEqual(await fs.readFile(f.receiptFile),receipt);assert.equal(JSON.stringify(result.launch),before);
 const b=JSON.parse(await fs.readFile(f.file,'utf8'));assert.equal(b.runId,f.targetRun);assert.deepEqual(b.nativeMcpLaunchContext.runConfig,f.targetContext.runConfig);assert.equal(b.nativeMcpLaunchContext.openGeneration,f.formalGeneration);const delivery=JSON.parse(await fs.readFile(path.join(f.directory,'delivery',f.targetRun+'.json'),'utf8'));assert.deepEqual(delivery.entries.map(row=>row.id),['original-delivered']);assert.equal((await f.api().recover(f.sid)).state,'done');assert.equal(f.launches(),0);
});
test('I-2 dispatched uncertain launch never retries or guesses success',async t=>{
 const f=await fixture(t,{status:'pending',dispatched:true,physical:'missing'}),job=await fs.readFile(f.jobFile),receipt=await fs.readFile(f.receiptFile),result=await f.api().recover(f.sid,1);assert.equal(result.state,'failed');assert.match(result.failure.detail,/Effect receipt uncertain/);assert.equal(f.launches(),0);assert.deepEqual(await fs.readFile(f.jobFile),job);assert.deepEqual(await fs.readFile(f.receiptFile),receipt);
});
test('I-2 a proven not-dispatched stale job still requires valid launch authorization',async t=>{
 const f=await fixture(t,{status:'pending',dispatched:false,physical:'missing'}),result=await f.api().recover(f.sid,1);assert.equal(result.state,'failed');assert.match(result.failure.detail,/MCP_UPSTREAM_UNAVAILABLE/);assert.equal(f.launches(),0);
});
for(const physical of ['missing','foreign-job','multiple'])test('I-2 an applied '+physical+' target is rejected before switch',async t=>{
 const f=await fixture(t,{refresh:false,physical}),result=await f.api().recover(f.sid,1);assert.equal(result.state,'failed');assert.equal(f.launches(),0);assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).runId,f.sourceRun);
});
test('I-2 confirmed dispatch waits for actual dual registration without launching again',async t=>{
 const f=await fixture(t,{status:'pending',registered:false}),pending=f.api().recover(f.sid,1);const deadline=Date.now()+150;let applied=false;
 while(Date.now()<deadline){const value=JSON.parse(await fs.readFile(f.receiptFile,'utf8'));if(value.status==='applied'){applied=true;break;}await new Promise(resolve=>setTimeout(resolve,2));}assert.equal(applied,true);await f.register();assert.equal((await pending).state,'done');assert.equal(f.launches(),0);
});
test('I-2 a failed current-binding publication leaves the old run and no target business receipt',async t=>{
 const f=await fixture(t),before=await fs.readFile(f.file),job=await fs.readFile(f.jobFile),rename=fs.rename;let injected=false;
 fs.rename=async(from,to)=>{if(to===f.file&&!injected){injected=true;throw Object.assign(Error('injected switch publication'),{code:'EIO'});}return rename(from,to);};let result;try{result=await f.api().recover(f.sid,1);}finally{fs.rename=rename;}
 assert.equal(injected,true);assert.equal(result.state,'failed');assert.deepEqual(await fs.readFile(f.file),before);assert.deepEqual(await fs.readFile(f.jobFile),job);assert.deepEqual(await f.requestTarget(),{status:503,receipts:0});assert.equal(f.launches(),0);
});
