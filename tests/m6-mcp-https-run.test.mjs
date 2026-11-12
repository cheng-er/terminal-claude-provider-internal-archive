import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createNativeMcpPrivateStore} from '../stage/terminal-chat/native-mcp-private-config.mjs';
import {createNativeMcpRunAdapter,withNativeRunLease} from '../stage/terminal-chat/native-run-guard.mjs';
import {cleanupRunRoot,assertAcl,sha256} from './m6-mcp-registry-tls-fixtures.mjs';
import {httpsFixture,independentStore} from './m6-mcp-https-fixture.mjs';

after(()=>cleanupRunRoot());

test('T1 HTTPS run config is a protected three-file public-trust attachment with a fresh bearer',async()=>{
 const f=await httpsFixture(),ref=await f.create();
 assert.deepEqual(Object.keys(ref).sort(),['generation','id','kind','version']);
 assert.equal(ref.version,1);assert.equal(ref.kind,'run-config');assert.match(ref.id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);assert.ok(Object.isFrozen(ref));
 const folder=path.join(f.f.privateRoot,ref.id),names=fs.readdirSync(folder).sort();
 assert.deepEqual(names,['ca.pem','config.json','record.json']);
 assertAcl(folder);for(const name of names)assertAcl(path.join(folder,name));
 const raw=fs.readFileSync(path.join(folder,'record.json'),'utf8'),record=JSON.parse(raw),configRaw=fs.readFileSync(path.join(folder,'config.json'),'utf8'),config=JSON.parse(configRaw),caPem=fs.readFileSync(path.join(folder,'ca.pem'),'utf8');
 assert.equal(record.transport,'https');assert.equal(record.origin,f.origin);assert.deepEqual(record.tlsRef,f.tlsRef);assert.equal(record.caSha256,sha256(f.ca.certPem));assert.equal(caPem,f.ca.certPem);
 assert.ok(!raw.includes('PRIVATE KEY')&&!configRaw.includes('PRIVATE KEY')&&!configRaw.includes('SYNTHETIC'));
 const server=config.mcpServers['paseo-native-run'];assert.equal(server.type,'http');assert.ok(server.url.startsWith(f.origin+'/native-mcp/'));assert.match(server.headers.Authorization,/^Bearer [a-zA-Z0-9_-]{43}$/);
 const trust=await f.f.store.registryTls.readTrust(f.tlsRef,{assertRegistryOwner:()=>true});assert.deepEqual(record.tlsIdentity,trust.identity);
 const independent=await independentStore(f.f),verified=await independent.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:f.expected});
 assert.equal(verified.transport,'https');assert.equal(verified.origin,f.origin);assert.deepEqual(verified.tlsRef,f.tlsRef);assert.equal(verified.caPath,path.join(folder,'ca.pem'));assert.equal(verified.caSha256,record.caSha256);assert.equal(verified.sha256,sha256(configRaw));
 const auth=await independent.readRunAuth(ref,{expectedOwner:f.runOwner,https:f.expected});assert.equal(auth.transport,'https');assert.equal(auth.origin,f.origin);assert.deepEqual(auth.tlsRef,f.tlsRef);assert.ok(auth.secret.length>=32);
 const owner2={...f.runOwner,runId:'run-two',epoch:2},ref2=await f.create({owner:owner2}),auth2=await independent.readRunAuth(ref2,{expectedOwner:owner2,https:f.expected});
 assert.notEqual(auth.secret,auth2.secret);
 assert.equal(fs.existsSync(path.join(folder,'key.pem')),false);assert.equal(fs.existsSync(path.join(folder,'cert.pem')),false);
});

test('T2 HTTPS expectation is mandatory and strict; legacy HTTP and ambiguous origins are explicit rejects',async()=>{
 const f=await httpsFixture(),legacy=await f.createLegacy();
 await assert.rejects(()=>f.f.store.verifyRunConfig(legacy,{expectedOwner:f.runOwner,https:f.expected}),{code:'MCP_PRIVATE_LEGACY_HTTP'});
 await assert.rejects(()=>f.f.store.readRunAuth(legacy,{expectedOwner:f.runOwner,https:f.expected}),{code:'MCP_PRIVATE_LEGACY_HTTP'});
 assert.equal((await f.f.store.readRunAuth(legacy,{expectedOwner:f.runOwner})).routePath,'/native-mcp/abcdefgh');
 const ref=await f.create();
 await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner}),{code:'MCP_PRIVATE_HTTPS_EXPECTED'});
 await assert.rejects(()=>f.f.store.readRunAuth(ref,{expectedOwner:f.runOwner}),{code:'MCP_PRIVATE_HTTPS_EXPECTED'});
 await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:{...f.expected,origin:'https://127.0.0.1:24444'}}),{code:'MCP_PRIVATE_TLS_EXPECTATION_MISMATCH'});
 await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:{...f.expected,tlsRef:{...f.tlsRef,id:randomUUID()}}}),{code:'MCP_PRIVATE_TLS_EXPECTATION_MISMATCH'});
 await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:{...f.expected,extra:1}}),{code:'MCP_PRIVATE_TLS_EXPECTATION_INVALID'});
 const before=fs.readdirSync(f.f.privateRoot).sort();
 const https=(origin=f.origin,extra={})=>({origin,tlsRef:f.tlsRef,assertRegistryOwner:()=>true,...extra});
 for(const overrides of [
  {localUrl:'https://localhost:24443/native-mcp/abcdefgh'},
  {localUrl:'http://127.0.0.1:24443/native-mcp/abcdefgh'},
  {localUrl:'https://127.0.0.1:24443/native-mcp/abcdefgh?x=1'},
  {localUrl:'https://127.0.0.1:24443/native-mcp/abcdefgh#x'},
  {localUrl:'https://127.0.0.1:24443/native-mcp/abcdefgh/'},
  {localUrl:'https://user@127.0.0.1:24443/native-mcp/abcdefgh'},
  {localUrl:'https://127.0.0.1:443/native-mcp/abcdefgh',https:https('https://127.0.0.1:443')},
  {https:https('https://127.0.0.1:443')},
  {https:https(f.origin,{extra:1})}
 ])await assert.rejects(()=>f.create(overrides),{code:/^MCP_PRIVATE_(TARGET_INVALID|HTTPS_INVALID)$/});
 assert.deepEqual(fs.readdirSync(f.f.privateRoot).sort(),before);
});

test('T3 owner failure, unresolved sends, argument mutation, CA change and stale lease fail closed',async()=>{
 const f=await httpsFixture();
 await assert.rejects(()=>f.create({https:{origin:f.origin,tlsRef:f.tlsRef,assertRegistryOwner:()=>false}}),{code:'MCP_TLS_OWNER_REJECTED'});
 await assert.rejects(()=>f.create({https:{origin:f.origin,tlsRef:f.tlsRef,assertRegistryOwner:()=>{throw Error('owner');}}}),{code:'MCP_TLS_OWNER_REJECTED'});
 const identity={agentId:f.runOwner.agentId,sessionId:f.runOwner.sessionId,runId:f.runOwner.runId,epoch:f.runOwner.epoch},adapter=createNativeMcpRunAdapter({directory:f.f.registry,getRunSnapshot:()=>({identity,generation:'open:1',state:'committed'}),getUpstreamSnapshot:()=>({generation:'open:1',upstream:{url:'http://127.0.0.1:12345/mcp/agents?callerAgentId=agent-one',headers:{Authorization:'Bearer SYNTHETIC-UPSTREAM-CAP'}}})}),requestRef=randomUUID();
 const r=await adapter.begin({identity,requestRef,httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>{}});
 await assert.rejects(()=>f.create(),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 await adapter.complete({...r,identity,requestRef,evidence:{kind:'rpc-result',httpStatus:200,rpcId:1}});
 const servers=['other'],ref=await f.create({existingServerNames:servers,https:{origin:f.origin,tlsRef:f.tlsRef,assertRegistryOwner:async()=>{servers.push('paseo-native-run');return true;}}});
 assert.equal(ref.kind,'run-config');
 const stored=await f.f.store.readRunAuth(ref,{expectedOwner:f.runOwner,https:f.expected});assert.ok(stored.secret);
 const requestRef2=randomUUID(),r2=await adapter.begin({identity,requestRef:requestRef2,httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>{}});
 await assert.rejects(()=>f.f.store.revoke(ref,{expectedOwner:f.runOwner}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 await adapter.complete({...r2,identity,requestRef:requestRef2,evidence:{kind:'rpc-result',httpStatus:200,rpcId:2}});
 await f.f.store.revoke(ref,{expectedOwner:f.runOwner});
 await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:f.expected}));
 const g=await httpsFixture(),registryCa=path.join(g.f.privateRoot,g.tlsRef.id,'ca.pem');
 let calls=0;await assert.rejects(()=>g.create({https:{origin:g.origin,tlsRef:g.tlsRef,assertRegistryOwner:async()=>{calls++;if(calls===2)fs.appendFileSync(registryCa,' ');return true;}}}),{code:/^(MCP_TLS_CORRUPT|MCP_TLS_VERIFY_FAILED)$/});
 const h=await httpsFixture();
 await assert.rejects(()=>h.f.store.locked.createRunConfig({owner:h.runOwner,serverName:'paseo-native-run',localUrl:h.localUrl,existingServerNames:[],https:{origin:h.origin,tlsRef:h.tlsRef,assertRegistryOwner:()=>true},lease:{}}),{code:'NATIVE_RUN_LOCK_REQUIRED'});
});

test('T3b real lease release during readTrust cannot publish; late gate flip blocks creation',async()=>{
 const f=await httpsFixture(),dirs=()=>fs.readdirSync(f.f.privateRoot).filter(name=>name!==f.tlsRef.id).sort();
 let started,release;const entered=new Promise(r=>started=r),hold=new Promise(r=>release=r);let late;
 await withNativeRunLease({directory:f.f.registry,sessionId:f.runOwner.sessionId},async lease=>{
  late=f.f.store.locked.createRunConfig({owner:f.runOwner,serverName:'paseo-native-run',localUrl:f.localUrl,existingServerNames:[],https:{...f.expected,assertRegistryOwner:async()=>{started();await hold;return true;}},lease});
  await entered;
 });
 release();
 await assert.rejects(()=>late,{code:'NATIVE_RUN_LOCK_REQUIRED'});
 assert.deepEqual(dirs(),[]);
 const g=await httpsFixture();let wrote=false;
 await assert.rejects(()=>g.f.store.createRunConfig({owner:g.runOwner,serverName:'paseo-native-run',localUrl:g.localUrl,existingServerNames:[],https:{...g.expected,assertRegistryOwner:async()=>{if(!wrote){wrote=true;const dir=path.join(g.f.registry,'native-send-receipts',g.runOwner.sessionId),attemptId=randomUUID();fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,attemptId+'.json'),JSON.stringify({version:1,sessionId:g.runOwner.sessionId,attemptId,agentId:g.runOwner.agentId,runId:g.runOwner.runId,ownerPid:process.pid,phase:'in-flight'}));}return true;}}}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 assert.deepEqual(fs.readdirSync(g.f.privateRoot).filter(name=>name!==g.tlsRef.id),[]);
});

test('T3c extra caller arguments cannot displace the internal lease; expired second owner await always rejects',async()=>{
 const f=await httpsFixture(),dirs=()=>fs.readdirSync(f.f.privateRoot).filter(name=>name!==f.tlsRef.id).sort();
 for(const extra of [{},undefined,{lease:{}}]){
  let enter,release,calls=0;const entered=new Promise(r=>enter=r),hold=new Promise(r=>release=r);let late;
  await withNativeRunLease({directory:f.f.registry,sessionId:f.runOwner.sessionId},async lease=>{
   const input={owner:f.runOwner,serverName:'paseo-native-run',localUrl:f.localUrl,existingServerNames:[],https:{...f.expected,assertRegistryOwner:async()=>{calls++;if(calls===2){enter();await hold;}return true;}},lease};
   late=f.f.store.locked.createRunConfig(input,extra);await entered;
  });
  release();
  await assert.rejects(()=>late,{code:'NATIVE_RUN_LOCK_REQUIRED'});
  assert.equal(calls,2);assert.deepEqual(dirs(),[]);
 }
 let ref;await withNativeRunLease({directory:f.f.registry,sessionId:f.runOwner.sessionId},async lease=>{
  ref=await f.f.store.locked.createRunConfig({owner:f.runOwner,serverName:'paseo-native-run',localUrl:f.localUrl,existingServerNames:[],https:{...f.expected,assertRegistryOwner:()=>true},lease});
 });
 assert.equal(ref.kind,'run-config');assert.ok((await f.f.store.readRunAuth(ref,{expectedOwner:f.runOwner,https:f.expected})).secret);
});

test('T4 record/config/CA tamper, ACL, junction and registry/time mismatch are rejected without key copies',async()=>{
 const f=await httpsFixture(),ref=await f.create(),folder=path.join(f.f.privateRoot,ref.id),paths={record:path.join(folder,'record.json'),config:path.join(folder,'config.json'),ca:path.join(folder,'ca.pem')},original={record:fs.readFileSync(paths.record),config:fs.readFileSync(paths.config),ca:fs.readFileSync(paths.ca)};
 assert.equal(fs.readFileSync(path.join(f.f.privateRoot,f.tlsRef.id,'key.pem'),'utf8'),f.leaf.keyPem);assert.equal(fs.existsSync(path.join(folder,'key.pem')),false);
 fs.appendFileSync(paths.config,' ');await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:f.expected}),{code:'MCP_PRIVATE_CORRUPT'});fs.writeFileSync(paths.config,original.config);
 fs.appendFileSync(paths.ca,' ');await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:f.expected}),{code:'MCP_PRIVATE_CA_MISMATCH'});fs.writeFileSync(paths.ca,original.ca);
 const rawRecord=JSON.parse(original.record);rawRecord.serverName='tampered-server';fs.writeFileSync(paths.record,JSON.stringify(rawRecord));await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:f.expected}),{code:'MCP_PRIVATE_CORRUPT'});fs.writeFileSync(paths.record,original.record);
 const record=JSON.parse(original.record);record.tlsIdentity.caNotAfter=new Date(Date.now()-1000).toISOString();fs.writeFileSync(paths.record,JSON.stringify(record));await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:f.expected}),{code:/^MCP_PRIVATE_(CA_MISMATCH|TLS_INVALID)$/});fs.writeFileSync(paths.record,original.record);
 execFileSync('icacls.exe',[paths.ca,'/grant','*S-1-1-0:R'],{stdio:'pipe'});await assert.rejects(()=>f.f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner,https:f.expected}),{code:'MCP_PRIVATE_ACL_FAILED'});
 const j=await httpsFixture(),jref=await j.create(),jfolder=path.join(j.f.privateRoot,jref.id),away=jfolder+'-away';fs.renameSync(jfolder,away);fs.symlinkSync(away,jfolder,'junction');
 try{await assert.rejects(()=>j.f.store.verifyRunConfig(jref,{expectedOwner:j.runOwner,https:j.expected}),{code:'MCP_PRIVATE_PATH_INVALID'});}finally{fs.unlinkSync(jfolder);fs.renameSync(away,jfolder);}
 const k=await httpsFixture(),kref=await k.create(),registry=k.f.registry,old=registry+'-old';fs.renameSync(registry,old);fs.mkdirSync(registry);
 try{await assert.rejects(()=>k.f.store.verifyRunConfig(kref,{expectedOwner:k.runOwner,https:k.expected}),{code:'MCP_PRIVATE_TLS_REGISTRY_MISMATCH'});}finally{fs.rmSync(registry,{recursive:true,force:true});fs.renameSync(old,registry);}
 assert.equal(fs.existsSync(path.join(folder,'key.pem')),false);
});
