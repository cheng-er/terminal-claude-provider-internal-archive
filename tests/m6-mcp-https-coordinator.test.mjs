import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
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

test('G4/G5/G7 migrated old coordinator behaviors: periods, CA, reconnect, pending target and failed publication',async t=>{
 const h=await makeHttpsCoordinator(t),first=await h.formal();
 let b=await h.accept({agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0},first.intent);
 b={...b,runId:'independent',epoch:1,state:'starting'};b.nativeMcpLaunchContext=await h.prepare(b);await h.commit(b);
 const ref=b.nativeMcpLaunchContext.runConfig,caPath=path.join(h.f.privateRoot,ref.id,'ca.pem'),ca=await fs.readFile(caPath),auth=await h.authFor(ref,b);
 assert.equal(ca.toString(),h.ca.certPem);
 const request=()=>new Promise((resolve,reject)=>{const req=https.request(h.tlsState.origin+auth.routePath,{method:'POST',ca,rejectUnauthorized:true,agent:false,headers:{authorization:'Bearer '+auth.secret,'content-type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'}));});
 assert.equal(await request(),200);
 const second=await h.formal();b=await h.accept(b,second.intent);await h.commit(b);
 assert.deepEqual(b.nativeMcpLaunchContext.runConfig,ref);assert.deepEqual(await fs.readFile(caPath),ca);assert.equal(await request(),200);
 for(let i=0;i<50&&nativeRunStatus({directory:h.directory,sessionId:h.sid}).some(row=>row.phase==='in-flight');i++)await new Promise(resolve=>setTimeout(resolve,20));
 const rows=nativeRunStatus({directory:h.directory,sessionId:h.sid});assert.deepEqual(new Set(rows.map(row=>row.generation)),new Set([first.issued.generation,second.issued.generation]));assert(rows.every(row=>row.phase==='complete'));
 await assert.rejects(h.accept(b,first.intent));assert.equal(await request(),200);
 await h.mcp.invalidate();assert.equal(await request(),503);await h.mcp.connected(await h.mcp.connecting());await assert.rejects(h.accept(b,second.intent));assert.equal(await request(),503);
 b=await h.accept(b,(await h.formal()).intent);await h.commit(b);assert.equal(await request(),200);
 let target={...b,runId:'independent-target',epoch:2,state:'starting'};const prior=await h.prepare(target,{pending:true});target.nativeMcpLaunchContext=prior;b=await h.accept(b,(await h.formal()).intent);await h.commit(b);
 target.nativeMcpLaunchContext=await h.prepare(target,{pending:true,runConfig:prior.runConfig});assert.deepEqual(target.nativeMcpLaunchContext.runConfig,prior.runConfig);assert.notEqual(target.nativeMcpLaunchContext.openGeneration,prior.openGeneration);
 const targetAuth=await h.authFor(prior.runConfig,target),tr=()=>h.httpsRequest({routePath:targetAuth.routePath,secret:targetAuth.secret,body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})});
 assert.equal((await tr()).status,503);await h.commit(target);assert.equal((await tr()).status,200);assert.equal(await request(),503);
 const next=await h.formal(),file=path.join(h.directory,'managed',h.sid+'.json'),before=await fs.readFile(file),rename=fs.rename;
 fs.rename=async(from,to)=>{if(to===file)throw Object.assign(Error('independent injected publication'),{code:'EIO'});return rename(from,to);};
 try{await assert.rejects(h.accept(target,next.intent),{code:'EIO'});}finally{fs.rename=rename;}
 assert.deepEqual(await fs.readFile(file),before);assert.equal((await tr()).status,503);await assert.rejects(h.accept(target,next.intent),{code:'MCP_OPEN_SUPERSEDED'});
 target=await h.accept(target,(await h.formal()).intent);await h.commit(target);assert.equal((await tr()).status,200);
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

test('G7 replacing the coordinator lock rejects the next old HTTPS route request before any listener monitor',async t=>{
 const h=await makeHttpsCoordinator(t),first=await h.formal();let b=await h.accept({agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0},first.intent);
 b={...b,runId:'lock-run',epoch:1,state:'starting'};b.nativeMcpLaunchContext=await h.prepare(b);await h.commit(b);
 const auth=await h.authFor(b.nativeMcpLaunchContext.runConfig,b),request=()=>h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});
 assert.equal((await request()).status,200);await fs.writeFile(h.lock,JSON.stringify({pid:process.pid,token:randomUUID()}));assert.equal((await request()).status,503);assert.equal(h.upstreamHits(),1);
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

test('startup discovery leaves registration free to publish before reserving its receipt',async t=>{
 const h=await makeHttpsCoordinator(t),{intent}=await h.formal();
 const binding=await h.accept({agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0},intent);
 const starting={...binding,runId:'run-discovery',epoch:1,state:'starting',launchName:'terminal-claude-run-discovery'};
 const launch=await h.prepare(starting);starting.nativeMcpLaunchContext=launch;await h.commit(starting);
 const auth=await h.authFor(launch.runConfig,starting);
 const pending=h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'})});
 void pending.catch(()=>{});
 await new Promise(resolve=>setTimeout(resolve,150));
 assert.equal(h.upstreamHits(),0);assert.deepEqual(nativeRunStatus({directory:h.directory,sessionId:h.sid}),[]);
 await h.commit({...starting,state:'running'});
 assert.equal((await pending).status,200);assert.equal(h.upstreamHits(),1);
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
 await h.close();
 const rows=nativeRunStatus({directory:h.directory,sessionId:h.sid});assert(rows.length>=1,JSON.stringify(rows));assert(rows.every(row=>row.phase!=='in-flight'),JSON.stringify(rows));assert(rows.some(row=>row.phase==='complete'||row.phase==='unknown'),JSON.stringify(rows));
 const result=await request;assert(result.error||result.value);
});

test('G6 a listener server-error closes with an error and preserves settled receipt evidence',async t=>{
 const h=await makeHttpsCoordinator(t,{upstreamDelayMs:400}),{intent}=await h.formal();
 let binding={agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0};
 binding=await h.accept(binding,intent);
 const runBinding={...binding,runId:'run-g6b',epoch:1,state:'starting'};
 const launch=await h.prepare(runBinding);runBinding.nativeMcpLaunchContext=launch;await h.commit(runBinding);
 const auth=await h.authFor(launch.runConfig,runBinding);
 const request=h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}).then(value=>({value}),error=>({error}));
 for(let i=0;i<50&&h.upstreamHits()===0;i++)await new Promise(resolve=>setTimeout(resolve,20));assert.equal(h.upstreamHits(),1);
 h.serverError();await new Promise(resolve=>setTimeout(resolve,50));
 await assert.rejects(h.close());
 const rows=nativeRunStatus({directory:h.directory,sessionId:h.sid});assert(rows.length>=1,JSON.stringify(rows));assert(rows.every(row=>row.phase!=='in-flight'),JSON.stringify(rows));assert(rows.some(row=>row.phase==='complete'||row.phase==='unknown'),JSON.stringify(rows));
 const result=await request;assert(result.error||result.value);
});

test('G6 a receipt settlement write failure rejects close and preserves the exact in-flight evidence',async t=>{
 const h=await makeHttpsCoordinator(t,{upstreamDelayMs:400}),{intent}=await h.formal();
 let binding={agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0};binding=await h.accept(binding,intent);
 const runBinding={...binding,runId:'settlement-fault',epoch:1,state:'starting'},launch=await h.prepare(runBinding);runBinding.nativeMcpLaunchContext=launch;await h.commit(runBinding);
 const auth=await h.authFor(launch.runConfig,runBinding),request=h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}).then(value=>({value}),error=>({error}));
 for(let i=0;i<100&&!h.upstreamHits();i++)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(h.upstreamHits(),1);
 const before=nativeRunStatus({directory:h.directory,sessionId:h.sid});assert.equal(before.length,1);assert.equal(before[0].phase,'in-flight');
 const receiptFile=path.join(h.directory,'native-send-receipts',h.sid,before[0].attemptId+'.json'),rename=fsSync.renameSync;let rejected;
 fsSync.renameSync=(from,to)=>{if(to===receiptFile)throw Object.assign(Error('independent receipt settlement write failure'),{code:'EIO'});return rename(from,to);};
 try{await assert.rejects(h.close(),error=>{rejected=error;return true;});const after=nativeRunStatus({directory:h.directory,sessionId:h.sid});assert.equal(after.length,1);assert.equal(after[0].attemptId,before[0].attemptId);assert(['unknown','in-flight'].includes(after[0].phase));}finally{fsSync.renameSync=rename;}
 assert(rejected);await request;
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

test('G8 expanded prepareRun degradation covers MCP_TLS/MCP_PRIVATE positives, blocking codes, aggregates and non-MCP errors',async t=>{
 const directory=path.resolve('artifacts/m6-ds3b1-https-run/g8-expanded-'+randomUUID()),sid='terminal-g8x',agentId='actor',options=defaults();
 await fs.mkdir(path.join(directory,'intents'),{recursive:true});t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const intent={agentId,acpSessionId:sid,pendingOptions:options,daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:'workspace',PASEO_AGENT_CWD:directory}};await atomicJson(path.join(directory,'intents',sid+'.json'),intent);
 const runtime={hiddenTerminal:false,claudePath:process.execPath,claudeArgs:[],url:'ws://127.0.0.1:1/ws',paseoCli:{program:process.execPath,args:[]}},file=path.join(directory,'managed',sid+'.json');
 const base={v:1,agentId,acpSessionId:sid,cwd:directory,workspaceId:'workspace',state:'new',epoch:0,pendingOptions:options,effectiveOptions:options,title:'owned'};
 const run=async error=>{await atomicJson(file,base);let created=0;const client={createTerminal:async()=>{created++;return {terminal:{id:'term-g8x'}};},renameTerminal:async()=>({})};const mcp={context:{snapshot:()=>({bootToken:'b',connectionNonce:'c'})},prepareRun:async()=>{throw error;},attachJob(){},observeBinding(){},revokeAuthority(){}};const owner=new ManagedOwner({directory,runtime,log(){},mcp});let resolved=true;try{await owner.start(client,{...base},file,{});}catch{resolved=false;}const persisted=await readJson(file).catch(()=>null);return {resolved,created,persisted};};
 const tls=await run(Object.assign(Error('MCP_TLS_OWNER_REJECTED'),{code:'MCP_TLS_OWNER_REJECTED'}));assert.equal(tls.resolved,true);assert.equal(tls.created,1);assert.equal(tls.persisted.mcpAvailability?.code,'MCP_TLS_OWNER_REJECTED');
 const priv=await run(Object.assign(Error('MCP_PRIVATE_ROUTE_CONFLICT'),{code:'MCP_PRIVATE_ROUTE_CONFLICT'}));assert.equal(priv.resolved,true);assert.equal(priv.created,1);assert.equal(priv.persisted.mcpAvailability?.code,'MCP_PRIVATE_ROUTE_CONFLICT');
 const corrupt=await run(Object.assign(Error('MCP_PRIVATE_CORRUPT'),{code:'MCP_PRIVATE_CORRUPT'}));assert.equal(corrupt.resolved,true);assert.equal(corrupt.created,1);
 const leaf=Object.assign(Error('MCP_TLS_OWNER_REJECTED'),{code:'MCP_TLS_OWNER_REJECTED'}),allMcp=new AggregateError([leaf,Object.assign(Error('MCP_PRIVATE_CORRUPT'),{code:'MCP_PRIVATE_CORRUPT'})]);const aggregate=await run(allMcp);assert.equal(aggregate.resolved,true);assert.equal(aggregate.created,1);
 const duplicate=await run(new AggregateError([leaf,leaf]));assert.equal(duplicate.resolved,true);assert.equal(duplicate.created,1);
 const shared=await run(new AggregateError([leaf],'shared reference',{cause:leaf}));assert.equal(shared.resolved,true);assert.equal(shared.created,1);
 const a=Object.assign(Error('cycle-a'),{code:'MCP_TLS_OWNER_REJECTED'}),b=Object.assign(Error('cycle-b'),{code:'MCP_PRIVATE_CORRUPT'});a.cause=b;b.cause=a;const cycle=await run(a);assert.equal(cycle.resolved,false);assert.equal(cycle.created,0);
 for(const code of ['MCP_RUN_UNRESOLVED','MCP_RECEIPT_UNRESOLVED','MCP_SETTLEMENT_FAILED','MCP_RECEIPT_MISMATCH','MCP_EVIDENCE_INVALID','NATIVE_RUN_SEND_UNRESOLVED','NATIVE_RUN_RECEIPT_CORRUPT','EIO','UNKNOWN_FAILURE']){
  const result=await run(Object.assign(Error(code),{code}));assert.equal(result.resolved,false,code);assert.equal(result.created,0,code);
 }
 const mixed=await run(new AggregateError([Object.assign(Error('MCP_TLS_OWNER_REJECTED'),{code:'MCP_TLS_OWNER_REJECTED'}),Object.assign(Error('MCP_RUN_UNRESOLVED'),{code:'MCP_RUN_UNRESOLVED'})]));assert.equal(mixed.resolved,false);assert.equal(mixed.created,0);
 const caused=await run(Object.assign(Error('MCP_TLS_OWNER_REJECTED'),{code:'MCP_TLS_OWNER_REJECTED',cause:Object.assign(Error('MCP_EVIDENCE_INVALID'),{code:'MCP_EVIDENCE_INVALID'})}));assert.equal(caused.resolved,false);assert.equal(caused.created,0);
});

test('G8 acceptMcp keeps its original blockedRunCodes behavior',async t=>{
 const directory=path.resolve('artifacts/m6-ds3b1-https-run/g8-accept-'+randomUUID()),sid='terminal-g8a',agentId='actor';
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const makeMcp=code=>({context:{snapshot:()=>({bootToken:'b',connectionNonce:'c'})},acceptOpen:async()=>{throw Object.assign(Error(code),{code});},observeBinding(){},revokeAuthority(){}});
 const binding={agentId,acpSessionId:sid,state:'starting',runId:'run-g8a',epoch:1},intent={agentId,acpSessionId:sid},agent={id:agentId,archivedAt:null};
 const tolerant=new ManagedOwner({directory,runtime:{},log(){},mcp:makeMcp('MCP_UPSTREAM_UNAVAILABLE')});
 const next=await tolerant.acceptMcp({...binding},intent,agent,{lease:{},file:path.join(directory,'managed',sid+'.json')});assert.equal(next.mcpAvailability?.code,'MCP_UPSTREAM_UNAVAILABLE');
 const strict=new ManagedOwner({directory,runtime:{},log(){},mcp:makeMcp('MCP_TLS_OWNER_REJECTED')});
 await assert.rejects(strict.acceptMcp({...binding},intent,agent,{lease:{},file:path.join(directory,'managed',sid+'.json')}),{code:'MCP_TLS_OWNER_REJECTED'});
});

test('G8 takeover prepareLaunch degrades a blocked prepareRun and keeps receipt/unknown errors blocking',async t=>{
 const directory=path.resolve('artifacts/m6-ds3b1-https-run/g8-takeover-'+randomUUID()),sid='terminal-g8t',agentId='actor';
 await fs.mkdir(path.join(directory,'managed'),{recursive:true});t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const binding={v:1,agentId,acpSessionId:sid,cwd:directory,workspaceId:'workspace',runId:'source-run',epoch:1,state:'running',claudeSessionId:'session-g8t',effectiveOptions:{},pendingOptions:{},title:'owned'},file=path.join(directory,'managed',sid+'.json');
 await atomicJson(file,binding);
 const owner={directory,runtime:{},log(){},mcp:{prepareRun:async()=>{throw Object.assign(Error('MCP_TLS_OWNER_REJECTED'),{code:'MCP_TLS_OWNER_REJECTED'});}},persist:async(file,b)=>atomicJson(file,b),setMcpAvailability(b,code){b.mcpAvailability={version:1,source:'native-mcp-control',code,challengeHash:'x',state:'blocked',message:'unavailable'};},mcpDegradable(error){return ['MCP_UPSTREAM_UNAVAILABLE','MCP_OPEN_SUPERSEDED'].includes(error.code);},mcpRunDegradable(error){return ManagedOwner.prototype.mcpRunDegradable.call(owner,error);}};
 const worker=new TakeoverWorker(owner),ctx={key:sid,operation:'op',operationId:'op',epoch:1,assertCurrent:async()=>({operation:'op',effects:{},source:{runId:'source-run'}})},spec={runId:'target-run',agentId,cwd:directory,workspaceId:'workspace',visible:true,program:'x',args:[],effectiveOptions:{}};
 const result=await worker.api({}, {}, async()=>{}).d.terminal.prepareLaunch(ctx,spec);
 assert.equal(result.nativeMcpLaunchContext,undefined);const persisted=await readJson(file);assert.equal(persisted.mcpAvailability?.code,'MCP_TLS_OWNER_REJECTED');assert.equal(persisted.nativeMcpLaunchContext,undefined);
 for(const code of ['NATIVE_RUN_RECEIPT_CORRUPT','NATIVE_RUN_SEND_UNRESOLVED','UNKNOWN_FAILURE','MCP_RUN_UNRESOLVED','MCP_RECEIPT_UNRESOLVED','MCP_SETTLEMENT_FAILED','MCP_RECEIPT_MISMATCH','MCP_EVIDENCE_INVALID']){
  const bad={...owner,mcp:{prepareRun:async()=>{throw Object.assign(Error(code),{code});}},mcpDegradable:error=>owner.mcpDegradable(error),mcpRunDegradable:error=>owner.mcpRunDegradable(error)};
  const w=new TakeoverWorker(bad);await assert.rejects(w.api({}, {}, async()=>{}).d.terminal.prepareLaunch(ctx,spec));
 }
 const mixed={...owner,mcp:{prepareRun:async()=>{throw new AggregateError([Object.assign(Error('MCP_TLS_OWNER_REJECTED'),{code:'MCP_TLS_OWNER_REJECTED'}),Object.assign(Error('MCP_RUN_UNRESOLVED'),{code:'MCP_RUN_UNRESOLVED'})]);}}};
 await assert.rejects(new TakeoverWorker(mixed).api({}, {}, async()=>{}).d.terminal.prepareLaunch(ctx,spec));
});

test('G8 switch degradation matrix covers TLS/PRIVATE positives and all blocking classes',async t=>{
 const base=path.resolve('artifacts/m6-ds3b1-https-run/g8-switch-matrix-'+randomUUID()),actor='actor',sid='terminal-g8m',sourceRun='source-run',sessionId='session-g8m',terminalId='visible-g8m',workspaceId='workspace',operation='op-g8m';
 await fs.mkdir(base,{recursive:true});t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const run=async code=>{
  const directory=path.join(base,code.replace(/[^A-Za-z0-9]/g,'_')+'-'+randomUUID());
  await fs.mkdir(path.join(directory,'managed'),{recursive:true});await fs.mkdir(path.join(directory,'launch'),{recursive:true});await fs.mkdir(path.join(directory,'takeover-effects'),{recursive:true});
  const runConfig={version:1,kind:'run-config',id:randomUUID(),generation:'open-g8m'},context={version:1,runConfig,openGeneration:'open-g8m'};
  const source={agentId:actor,acpSessionId:sid,sessionId,terminalId:'hidden-g8m',runId:sourceRun,workspaceId,terminalWorkspaceId:workspaceId,cwd:directory,program:process.execPath,effectiveArgs:[],effectiveOptions:{},terminalVisible:false,ownerSuppressed:false};
  const next={terminalId,runId:'target-run',agentId:actor,sessionId,workspaceId,cwd:directory,visible:true};
  const launch={runId:'target-run',cwd:directory,workspaceId,visible:true,program:process.execPath,args:[],effectiveOptions:{},agentId:actor,acpSessionId:sid,terminalVisible:true,nativeMcpLaunchContext:context};
  const job={agentId:actor,acpSessionId:sid,runId:'target-run',workspaceId,terminalWorkspaceId:workspaceId,terminalVisible:true,claudeSessionId:sessionId,cwd:directory,program:process.execPath,args:[],effectiveOptions:{},epoch:1,nativeMcpRunConfig:runConfig,nativeMcpOpenGeneration:context.openGeneration,nativeLaunchPermit:{version:1,operation,epoch:1,source:{...source,epoch:1,claudeSessionId:sessionId}}};
  await atomicJson(path.join(directory,'launch','target-run.json'),job);
  const receipt={v:1,operationId:operation+':launch',key:sid,kind:'launch',arg:launch,status:'applied',value:next};await atomicJson(path.join(directory,'takeover-effects',createHash('sha256').update(operation+':launch').digest('hex')+'.json'),receipt);
  const reg={v:1,terminalId,runId:'target-run',sessionId,workspaceId,cwd:directory,managedAgentId:actor,managedSessionId:sid,terminalVisible:true,startId:'target-start',generation:0,ended:false,transcriptPath:path.join(directory,'transcript.jsonl')};await atomicJson(path.join(directory,terminalId+'.json'),reg);await atomicJson(path.join(directory,'runs','target-run.json'),reg);
  const current={v:1,agentId:actor,acpSessionId:sid,runId:sourceRun,epoch:1,state:'running',terminalId:'hidden-g8m',nativeMcpLaunchContext:context},file=path.join(directory,'managed',sid+'.json');await atomicJson(file,current);
  const row={operation,epoch:1,source,launch,effects:{launch:{operationId:operation+':launch'}},target:null},ctx={key:sid,operation,operationId:operation,epoch:1,assertCurrent:async()=>row},arg={expected:{agentId:actor,runId:sourceRun,terminalId:'hidden-g8m',epoch:1},next,registration:{startId:'target-start'}},client={listTerminals:async()=>({terminals:[{id:terminalId,runId:'target-run',workspaceId,name:'terminal-claude-takeover-target-run'}]})};
  const owner={directory,runtime:{},log(){},mcp:{prepareRun:async()=>{throw Object.assign(Error(code),{code});}},persist:async(file,b)=>atomicJson(file,b),setMcpAvailability(b,value){b.mcpAvailability={version:1,source:'native-mcp-control',code:value,challengeHash:'x',state:'blocked',message:'unavailable'};},mcpRunDegradable(error){return ManagedOwner.prototype.mcpRunDegradable.call(owner,error);}};
  try{await new TakeoverWorker(owner).api(client,{bindings:{'hidden-g8m':{agentId:actor,runId:sourceRun,workspaceId,managed:true}}},async()=>{}).d.bindings.switch(ctx,arg);return {resolved:true,persisted:await readJson(file)};}catch{return {resolved:false};}
 };
 for(const code of ['MCP_TLS_OWNER_REJECTED','MCP_PRIVATE_ROUTE_CONFLICT']){const result=await run(code);assert.equal(result.resolved,true,code);assert.equal(result.persisted.nativeMcpLaunchContext,undefined);assert.equal(result.persisted.mcpAvailability?.code,code);}
 for(const code of ['MCP_RUN_UNRESOLVED','MCP_RECEIPT_UNRESOLVED','MCP_SETTLEMENT_FAILED','MCP_RECEIPT_MISMATCH','MCP_EVIDENCE_INVALID','NATIVE_RUN_SEND_UNRESOLVED','NATIVE_RUN_RECEIPT_CORRUPT','EIO','UNKNOWN_FAILURE']){const result=await run(code);assert.equal(result.resolved,false,code);}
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
 const owner={directory,runtime:{},log(){},mcp:{prepareRun:async(_binding,{runConfig:given})=>{assert.equal(given,runConfig);throw Object.assign(Error('MCP_PRIVATE_ROUTE_CONFLICT'),{code:'MCP_PRIVATE_ROUTE_CONFLICT'});}},persist:async(file,b)=>atomicJson(file,b),setMcpAvailability(b,code){b.mcpAvailability={version:1,source:'native-mcp-control',code,challengeHash:'x',state:'blocked',message:'unavailable'};},mcpDegradable(error){return error.code==='MCP_UPSTREAM_UNAVAILABLE';},mcpRunDegradable(error){return ManagedOwner.prototype.mcpRunDegradable.call(owner,error);}};
 const worker=new TakeoverWorker(owner);await worker.api(client,{bindings:{'hidden-g8':{agentId:actor,runId:sourceRun,workspaceId,managed:true}}},async()=>{}).d.bindings.switch(ctx,arg);
 const persisted=await readJson(file);assert.equal(persisted.nativeMcpLaunchContext,undefined);assert.equal(persisted.mcpAvailability?.code,'MCP_PRIVATE_ROUTE_CONFLICT');
});
