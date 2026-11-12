import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {makeHttpsCoordinator} from './m6-mcp-https-coordinator-fixture.mjs';
import {createHookHandler} from '../stage/terminal-chat/hook-server.mjs';
import {recoveryLease} from '../stage/terminal-chat/recovery-access.mjs';
import {nativeRunStatus} from '../stage/terminal-chat/native-run-guard.mjs';
import {ManagedOwner,readJson} from '../stage/terminal-chat/managed-owner.mjs';
import {TakeoverWorker} from '../stage/terminal-chat/takeover-worker.mjs';
import {atomicJson} from '../stage/terminal-chat/registration.mjs';
import {defaults} from '../stage/terminal-chat/managed-contract.mjs';

test('G1 prepareRun signs an HTTPS run bound to the live listener origin and public CA',async t=>{
 const h=await makeHttpsCoordinator(t),{intent}=await h.formal();
 let binding={agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0};
 binding=await h.accept(binding,intent);
 const runBinding={...binding,runId:'run-g1',epoch:1,state:'starting'};
 const launch=await h.prepare(runBinding);assert(launch);
 runBinding.nativeMcpLaunchContext=launch;await h.commit(runBinding);
 const auth=await h.authFor(launch.runConfig,runBinding);
 assert.equal(auth.transport,'https');assert.equal(auth.origin,h.tlsState.origin);assert.deepEqual(auth.tlsRef,h.tlsRef);
 assert(new RegExp('^/native-mcp/[a-zA-Z0-9_-]{8,128}$').test(auth.routePath));
 const dir=path.join(h.f.privateRoot,launch.runConfig.id),record=await h.readJson(path.join(dir,'record.json')),config=await h.readJson(path.join(dir,'config.json'));
 assert.equal(record.transport,'https');assert.equal(record.origin,h.tlsState.origin);assert.deepEqual(record.tlsRef,h.tlsRef);
 assert.equal(config.mcpServers.paseo.url,h.tlsState.origin+auth.routePath);
 assert.equal(config.mcpServers.paseo.headers.Authorization,'Bearer '+auth.secret);
 await fs.access(path.join(dir,'ca.pem'));
 await h.mcp.store.verifyRunConfig(launch.runConfig,{expectedOwner:{agentId:'actor',sessionId:h.sid,runId:'run-g1',epoch:1,generation:launch.runConfig.generation},https:{origin:h.tlsState.origin,tlsRef:h.tlsRef}});
 for(const method of ['initialize','tools/list']){
  const {response}=await h.mcpRequest(runBinding,{body:JSON.stringify({jsonrpc:'2.0',id:method==='initialize'?1:2,method})});
  assert.equal(response.status,200);const body=JSON.parse(response.body);assert.equal(body.id,method==='initialize'?1:2);assert(body.result);
 }
});

test('G2/G4 formal refresh reuses the same HTTPS run config through existingRun and revokes the stale formal',async t=>{
 const h=await makeHttpsCoordinator(t),first=await h.formal();
 let binding={agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0};
 binding=await h.accept(binding,first.intent);
 const runBinding={...binding,runId:'run-g2',epoch:1,state:'starting'};
 const launch=await h.prepare(runBinding);runBinding.nativeMcpLaunchContext=launch;await h.commit(runBinding);
 const firstAuth=await h.authFor(launch.runConfig,runBinding);assert.equal((await h.httpsRequest({routePath:firstAuth.routePath,secret:firstAuth.secret,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})})).status,200);
 const second=await h.formal(),refreshed=await h.accept(runBinding,second.intent);await h.commit(refreshed);
 assert.equal(refreshed.nativeMcpLaunchContext.runConfig.id,launch.runConfig.id);
 assert.notEqual(refreshed.nativeMcpLaunchContext.openGeneration,launch.openGeneration);
 const secondAuth=await h.authFor(refreshed.nativeMcpLaunchContext.runConfig,refreshed);
 assert.equal(secondAuth.routePath,firstAuth.routePath);assert.equal(secondAuth.secret,firstAuth.secret);
 assert.equal((await h.httpsRequest({routePath:secondAuth.routePath,secret:secondAuth.secret,body:JSON.stringify({jsonrpc:'2.0',id:2,method:'initialize'})})).status,200);
 await assert.rejects(h.accept(refreshed,first.intent));
});

test('G3 HTTP namespace rejects the HTTPS bearer and legacy HTTP records are explicit',async t=>{
 const h=await makeHttpsCoordinator(t),{intent}=await h.formal();
 let binding={agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0};
 binding=await h.accept(binding,intent);
 const runBinding={...binding,runId:'run-g3',epoch:1,state:'starting'};
 const launch=await h.prepare(runBinding);runBinding.nativeMcpLaunchContext=launch;await h.commit(runBinding);
 const auth=await h.authFor(launch.runConfig,runBinding);
 let handled=0;const server=http.createServer(createHookHandler({directory:h.directory,handleRequest:(req,res)=>{handled++;return h.mcp.handle(req,res);}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const response=await new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:server.address().port,path:auth.routePath,method:'POST',agent:false,headers:{authorization:'Bearer '+auth.secret,'content-type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'}));});
 assert.equal(response,404);assert.equal(handled,0);
 let legacy;await recoveryLease(h.directory,h.sid,async lease=>{legacy=await h.mcp.store.locked.createRunConfig({owner:{agentId:'actor',sessionId:h.sid,runId:'legacy-run',epoch:1,generation:'legacy:1'},serverName:'paseo',localUrl:'http://127.0.0.1:1/native-mcp/abcdefgh',existingServerNames:[],lease});});
 await assert.rejects(h.mcp.store.verifyRunConfig(legacy,{expectedOwner:{agentId:'actor',sessionId:h.sid,runId:'legacy-run',epoch:1,generation:'legacy:1'},https:{origin:h.tlsState.origin,tlsRef:h.tlsRef}}),{code:'MCP_PRIVATE_LEGACY_HTTP'});
});

test('G5 a pending HTTPS target has no admission until the binding commit',async t=>{
 const h=await makeHttpsCoordinator(t),{intent}=await h.formal();
 let binding={agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0};
 binding=await h.accept(binding,intent);
 const pendingBinding={...binding,runId:'run-g5',epoch:1,state:'starting'};
 const launch=await h.prepare(pendingBinding,{pending:true});pendingBinding.nativeMcpLaunchContext=launch;
 const auth=await h.authFor(launch.runConfig,pendingBinding);
 const before=await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});assert.equal(before.status,503);
 await h.commit(pendingBinding);
 const after=await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})});assert.equal(after.status,200);
});

test('G6 an in-flight HTTPS flow is settled before close resolves',async t=>{
 const h=await makeHttpsCoordinator(t,{upstreamDelayMs:400}),{intent}=await h.formal();
 let binding={agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0};
 binding=await h.accept(binding,intent);
 const runBinding={...binding,runId:'run-g6',epoch:1,state:'starting'};
 const launch=await h.prepare(runBinding);runBinding.nativeMcpLaunchContext=launch;await h.commit(runBinding);
 const auth=await h.authFor(launch.runConfig,runBinding);
 const request=h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}).then(value=>({value}),error=>({error}));
 for(let i=0;i<50&&h.upstreamHits()===0;i++)await new Promise(resolve=>setTimeout(resolve,20));assert.equal(h.upstreamHits(),1);
 await h.close();const result=await request;assert(result.error||result.value);
 const rows=nativeRunStatus({directory:h.directory,sessionId:h.sid});assert(rows.some(row=>row.phase==='complete'||row.phase==='unknown'),JSON.stringify(rows));
});

test('G7 a restarted coordinator rejects the old HTTPS route and requires a new formal open',async t=>{
 const h=await makeHttpsCoordinator(t),first=await h.formal();
 let binding={agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0};
 binding=await h.accept(binding,first.intent);
 const runBinding={...binding,runId:'run-g7',epoch:1,state:'starting'};
 const launch=await h.prepare(runBinding);runBinding.nativeMcpLaunchContext=launch;await h.commit(runBinding);
 const auth=await h.authFor(launch.runConfig,runBinding);assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})})).status,200);
 await h.restart();
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})})).status,503);
 const second=await h.formal();let fresh={agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0};fresh=await h.accept(fresh,second.intent);
 const freshRun={...fresh,runId:'run-g7b',epoch:1,state:'starting'},freshLaunch=await h.prepare(freshRun);freshRun.nativeMcpLaunchContext=freshLaunch;await h.commit(freshRun);
 const freshAuth=await h.authFor(freshLaunch.runConfig,freshRun);assert.equal((await h.httpsRequest({routePath:freshAuth.routePath,secret:freshAuth.secret,body:JSON.stringify({jsonrpc:'2.0',id:3,method:'tools/list'})})).status,200);
});

test('G8 managed-owner start degrades blocked prepareRun codes but keeps receipt/unknown errors blocking',async t=>{
 const directory=path.resolve('artifacts/m6-ds3b1-https-run/g8-'+randomUUID()),sid='terminal-g8',agentId='actor',options=defaults();
 await fs.mkdir(path.join(directory,'intents'),{recursive:true});t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const intent={agentId,acpSessionId:sid,pendingOptions:options,daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:'workspace',PASEO_AGENT_CWD:directory}};
 await atomicJson(path.join(directory,'intents',sid+'.json'),intent);
 const runtime={hiddenTerminal:false,claudePath:process.execPath,claudeArgs:[],url:'ws://127.0.0.1:1/ws',paseoCli:{program:process.execPath,args:[]}};
 const binding={v:1,agentId,acpSessionId:sid,cwd:directory,workspaceId:'workspace',state:'new',epoch:0,pendingOptions:options,effectiveOptions:options,title:'owned'},file=path.join(directory,'managed',sid+'.json');
 let created=0;const client={createTerminal:async()=>{created++;return {terminal:{id:'term-g8'}};},renameTerminal:async()=>({})};
 const makeMcp=code=>({context:{snapshot:()=>({bootToken:'b',connectionNonce:'c'})},prepareRun:async()=>{throw Object.assign(Error(code),{code});},attachJob(){},observeBinding(){},revokeAuthority(){}});
 const owner=new ManagedOwner({directory,runtime,log(){},mcp:makeMcp('MCP_UPSTREAM_UNAVAILABLE')});await owner.start(client,binding,file,{});
 const persisted=await readJson(file);assert.equal(created,1);assert.equal(persisted.nativeMcpLaunchContext,undefined);assert.equal(persisted.mcpAvailability?.code,'MCP_UPSTREAM_UNAVAILABLE');assert.equal(persisted.notice?.kind,'mcp-control-unavailable');
 const job=JSON.parse(await fs.readFile(path.join(directory,'launch',persisted.runId+'.json'),'utf8'));assert.equal(job.nativeMcpRunConfig,undefined);assert.equal(job.nativeMcpOpenGeneration,undefined);
 for(const code of ['NATIVE_RUN_RECEIPT_CORRUPT','NATIVE_RUN_SEND_UNRESOLVED','UNKNOWN_FAILURE']){
  const b={...binding,runId:undefined,epoch:0};const owner2=new ManagedOwner({directory,runtime,log(){},mcp:makeMcp(code)});let launched=0;const client2={createTerminal:async()=>{launched++;return {terminal:{id:'never'}};},renameTerminal:async()=>({})};
  await assert.rejects(owner2.start(client2,b,file,{}));assert.equal(launched,0,code);
 }
});

test('G8 takeover prepareLaunch degrades a blocked prepareRun and keeps receipt/unknown errors blocking',async t=>{
 const directory=path.resolve('artifacts/m6-ds3b1-https-run/g8-takeover-'+randomUUID()),sid='terminal-g8t',agentId='actor';
 await fs.mkdir(path.join(directory,'managed'),{recursive:true});t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const binding={v:1,agentId,acpSessionId:sid,cwd:directory,workspaceId:'workspace',runId:'source-run',epoch:1,state:'running',claudeSessionId:'session-g8t',effectiveOptions:{},pendingOptions:{},title:'owned'},file=path.join(directory,'managed',sid+'.json');
 await atomicJson(file,binding);
 const owner={directory,runtime:{},log(){},mcp:{prepareRun:async()=>{throw Object.assign(Error('MCP_UPSTREAM_UNAVAILABLE'),{code:'MCP_UPSTREAM_UNAVAILABLE'});}},persist:async(file,b)=>atomicJson(file,b),setMcpAvailability(b,code){b.mcpAvailability={version:1,source:'native-mcp-control',code,challengeHash:'x',state:'blocked',message:'unavailable'};},mcpDegradable(error){return ['MCP_UPSTREAM_UNAVAILABLE','MCP_OPEN_SUPERSEDED'].includes(error.code);}};
 const worker=new TakeoverWorker(owner),ctx={key:sid,operation:'op',operationId:'op',epoch:1,assertCurrent:async()=>({operation:'op',effects:{},source:{runId:'source-run'}})},spec={runId:'target-run',agentId,cwd:directory,workspaceId:'workspace',visible:true,program:'x',args:[],effectiveOptions:{}};
 const result=await worker.api({}, {}, async()=>{}).d.terminal.prepareLaunch(ctx,spec);
 assert.equal(result.nativeMcpLaunchContext,undefined);const persisted=await readJson(file);assert.equal(persisted.mcpAvailability?.code,'MCP_UPSTREAM_UNAVAILABLE');assert.equal(persisted.nativeMcpLaunchContext,undefined);
 for(const code of ['NATIVE_RUN_RECEIPT_CORRUPT','NATIVE_RUN_SEND_UNRESOLVED','UNKNOWN_FAILURE']){
  const bad={...owner,mcp:{prepareRun:async()=>{throw Object.assign(Error(code),{code});}},mcpDegradable:error=>owner.mcpDegradable(error)};
  const w=new TakeoverWorker(bad);await assert.rejects(w.api({}, {}, async()=>{}).d.terminal.prepareLaunch(ctx,spec));
 }
});

test('G8 takeover switch degrades a blocked prepareRun and persists no MCP context',async t=>{
 const directory=path.resolve('artifacts/m6-ds3b1-https-run/g8-switch-'+randomUUID()),sid='terminal-g8s',actor='actor',sourceRun='source-run',targetRun='target-run',sessionId='session-g8s',terminalId='visible-g8',workspaceId='workspace',operation='op-g8s';
 await fs.mkdir(path.join(directory,'managed'),{recursive:true});await fs.mkdir(path.join(directory,'launch'),{recursive:true});await fs.mkdir(path.join(directory,'takeover-effects'),{recursive:true});t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const runConfig={version:1,kind:'run-config',id:randomUUID(),generation:'open-g8s'},context={version:1,runConfig,openGeneration:'open-g8s'};
 const source={agentId:actor,acpSessionId:sid,sessionId,terminalId:'hidden-g8',runId:sourceRun,workspaceId,terminalWorkspaceId:workspaceId,cwd:directory,program:process.execPath,effectiveArgs:[],effectiveOptions:{},terminalVisible:false,ownerSuppressed:false};
 const next={terminalId,runId:targetRun,agentId:actor,sessionId,workspaceId,cwd:directory,visible:true};
 const launch={runId:targetRun,cwd:directory,workspaceId,visible:true,program:process.execPath,args:[],effectiveOptions:{},agentId:actor,acpSessionId:sid,terminalVisible:true,nativeMcpLaunchContext:context};
 const job={agentId:actor,acpSessionId:sid,runId:targetRun,workspaceId,terminalWorkspaceId:workspaceId,terminalVisible:true,claudeSessionId:sessionId,cwd:directory,program:process.execPath,args:[],effectiveOptions:{},epoch:1,nativeMcpRunConfig:runConfig,nativeMcpOpenGeneration:context.openGeneration,nativeLaunchPermit:{version:1,operation,epoch:1,source:{...source,epoch:1,claudeSessionId:sessionId}}};
 await atomicJson(path.join(directory,'launch',targetRun+'.json'),job);
 const receipt={v:1,operationId:operation+':launch',key:sid,kind:'launch',arg:launch,status:'applied',value:next};
 await atomicJson(path.join(directory,'takeover-effects',createHash('sha256').update(operation+':launch').digest('hex')+'.json'),receipt);
 const reg={v:1,terminalId,runId:targetRun,sessionId,workspaceId,cwd:directory,managedAgentId:actor,managedSessionId:sid,terminalVisible:true,startId:'target-start',generation:0,ended:false,transcriptPath:path.join(directory,'transcript.jsonl')};
 await atomicJson(path.join(directory,terminalId+'.json'),reg);await atomicJson(path.join(directory,'runs',targetRun+'.json'),reg);
 const current={v:1,agentId:actor,acpSessionId:sid,runId:sourceRun,epoch:1,state:'running',terminalId:'hidden-g8',nativeMcpLaunchContext:context},file=path.join(directory,'managed',sid+'.json');await atomicJson(file,current);
 const row={operation,epoch:1,source,launch,effects:{launch:{operationId:operation+':launch'}},target:null};
 const ctx={key:sid,operation,operationId:operation,epoch:1,assertCurrent:async()=>row};
 const arg={expected:{agentId:actor,runId:sourceRun,terminalId:'hidden-g8',epoch:1},next,registration:{startId:'target-start'}};
 const client={listTerminals:async()=>({terminals:[{id:terminalId,runId:targetRun,workspaceId,name:'terminal-claude-takeover-'+targetRun}]})};
 const owner={directory,runtime:{},log(){},mcp:{prepareRun:async(_binding,{runConfig:given})=>{assert.equal(given,runConfig);throw Object.assign(Error('MCP_UPSTREAM_UNAVAILABLE'),{code:'MCP_UPSTREAM_UNAVAILABLE'});}},persist:async(file,b)=>atomicJson(file,b),setMcpAvailability(b,code){b.mcpAvailability={version:1,source:'native-mcp-control',code,challengeHash:'x',state:'blocked',message:'unavailable'};},mcpDegradable(error){return error.code==='MCP_UPSTREAM_UNAVAILABLE';}};
 const worker=new TakeoverWorker(owner);await worker.api(client,{bindings:{'hidden-g8':{agentId:actor,runId:sourceRun,workspaceId,managed:true}}},async()=>{}).d.bindings.switch(ctx,arg);
 const persisted=await readJson(file);assert.equal(persisted.nativeMcpLaunchContext,undefined);assert.equal(persisted.mcpAvailability?.code,'MCP_UPSTREAM_UNAVAILABLE');
});
