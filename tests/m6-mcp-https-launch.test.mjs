import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {verifiedNativeMcpLaunchConfig} from '../stage/terminal-chat/native-mcp-private-config.mjs';
import {nativeIdentity,nativeLaunchPermit} from '../stage/terminal-chat/native-identity.mjs';
import {cleanupRunRoot,sha256} from './m6-mcp-registry-tls-fixtures.mjs';
import {launchFixture,httpsFixture,nodeSha256,digestFile} from './m6-mcp-https-fixture.mjs';

after(()=>cleanupRunRoot());

function marker(f){return fs.existsSync(f.marker)?JSON.parse(fs.readFileSync(f.marker,'utf8')):null;}
function runtime(f,overrides={}){return {...f.fullRuntime(),...overrides};}

test('T5 current, pending and post-await formal checks reject stale authority; same physical refresh keeps run CA/ref',async()=>{
 const f=await launchFixture(),r=f.invoke();assert.equal(r.status,0,r.stderr);
 const m=marker(f);assert.deepEqual(m.argv,['--existing-option','--mcp-config',path.join(f.f.privateRoot,f.ref.id,'config.json')]);assert.equal(m.ca,path.join(f.f.privateRoot,f.ref.id,'ca.pem'));assert.equal(m.caSha,sha256(f.ca.certPem));fs.unlinkSync(f.marker);
 f.job.nativeMcpOpenGeneration='formal:2';f.setAuthority({version:1,runConfig:f.ref,openGeneration:'formal:2'});const before=await f.f.store.readRunAuth(f.ref,{expectedOwner:f.runOwner,https:f.expected}),caBefore=digestFile(path.join(f.f.privateRoot,f.ref.id,'ca.pem'));
 let r2=f.invoke();assert.equal(r2.status,0,r2.stderr);assert.equal(marker(f).caSha,sha256(f.ca.certPem));fs.unlinkSync(f.marker);assert.deepEqual(await f.f.store.readRunAuth(f.ref,{expectedOwner:f.runOwner,https:f.expected}),before);assert.equal(digestFile(path.join(f.f.privateRoot,f.ref.id,'ca.pem')),caBefore);
 const next=await f.create({owner:{...f.runOwner,generation:'config:2'}});f.setAuthority({version:1,runConfig:next,openGeneration:'formal:2'});r2=f.invoke();assert.equal(r2.status,1);assert.match(r2.stderr,/MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH/);assert.equal(fs.existsSync(f.marker),false);
 f.job.nativeMcpRunConfig=next;r2=f.invoke();assert.equal(r2.status,0,r2.stderr);assert.equal(marker(f).argv.at(-1),path.join(f.f.privateRoot,next.id,'config.json'));fs.unlinkSync(f.marker);
 f.persist();let calls=0;const assertLaunch=()=>{calls++;if(calls===2){const p=path.join(f.f.registry,'managed',f.job.acpSessionId+'.json'),b=JSON.parse(fs.readFileSync(p));b.nativeMcpLaunchContext.openGeneration='formal:3';fs.writeFileSync(p,JSON.stringify(b));}return 'current';};
 await assert.rejects(()=>verifiedNativeMcpLaunchConfig(f.job,assertLaunch),{code:'MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH'});
});

test('T5b pending takeover HTTPS target passes only with dispatched target context and current source generation',async()=>{
 const f=await launchFixture(),sid='11111111-1111-1111-1111-111111111111',source={...f.job,terminalId:'source-terminal',claudeSessionId:sid,nativeMcpLaunchContext:{version:1,runConfig:f.ref,openGeneration:'formal:1'}},targetRef=await f.create({owner:{...f.runOwner,runId:'target-run',generation:'config:target'}});
 const target={...source,runId:'target-run',args:[source.args[0],'--resume',sid],freshSession:false,terminalVisible:true,nativeMcpRunConfig:targetRef,nativeMcpOpenGeneration:'formal:1',nativeLaunchPermit:nativeLaunchPermit(source,{operation:'mcp-takeover',epoch:2})};delete target.nativeMcpLaunchContext;
 target.nativeIdentity=nativeIdentity({binding:target,daemonEnv:{PASEO_AGENT_ID:target.agentId,PASEO_WORKSPACE_ID:'project',PASEO_AGENT_CWD:f.f.base},url:target.url});target.env={...target.nativeIdentity.env};
 const spec={...Object.fromEntries(['runId','agentId','acpSessionId','cwd','workspaceId','program','args','effectiveOptions'].map(k=>[k,target[k]])),visible:true,terminalVisible:true,nativeMcpLaunchContext:{version:1,runConfig:targetRef,openGeneration:'formal:1'}},operationId='mcp-takeover:launch',row={v:1,key:source.acpSessionId,operation:'mcp-takeover',epoch:2,state:'launching',source:{...source,sessionId:sid},launch:spec,effects:{launch:{status:'pending',operationId}}};
 const effect={v:1,operationId,key:row.key,kind:'launch',arg:spec,status:'pending',dispatched:true},effectFile=path.join(f.f.registry,'takeover-effects',createHash('sha256').update(operationId).digest('hex')+'.json'),rowFile=path.join(f.f.registry,'takeover',source.acpSessionId+'.json'),file=path.join(f.f.registry,'launch','target-run.json');
 fs.mkdirSync(path.dirname(rowFile));fs.mkdirSync(path.dirname(effectFile));fs.writeFileSync(rowFile,JSON.stringify(row));fs.writeFileSync(effectFile,JSON.stringify(effect));fs.writeFileSync(file,JSON.stringify(target));
 const invoke=()=>{fs.writeFileSync(path.join(f.f.registry,'managed',source.acpSessionId+'.json'),JSON.stringify(source));return spawnSync(process.execPath,[path.resolve('stage/terminal-chat/managed-launcher.mjs'),file],{env:{...f.env,PASEO_TERMINAL_ID:'target-terminal'},encoding:'utf8',timeout:20000});};
 let r=invoke();assert.equal(r.status,0,r.stderr);assert.equal(marker(f).argv.at(-1),path.join(f.f.privateRoot,targetRef.id,'config.json'));fs.unlinkSync(f.marker);
 source.nativeMcpLaunchContext.openGeneration='formal:2';r=invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH/);assert.equal(fs.existsSync(f.marker),false);
});

test('T6 program/hash/runtime/CA mismatches refuse before spawn; normal child env carries only the verified CA',async()=>{
 const f=await launchFixture();f.persist();
 fs.writeFileSync(f.runtimeFile,JSON.stringify(runtime(f,{claudeSha256:'0'.repeat(64)})));let r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_LAUNCH_PROGRAM_MISMATCH/);assert.equal(fs.existsSync(f.marker),false);
 fs.writeFileSync(f.runtimeFile,JSON.stringify(runtime(f,{claudePath:process.env.ComSpec??'C:/Windows/System32/cmd.exe'})));r=f.invoke();assert.equal(r.status,1);assert.equal(fs.existsSync(f.marker),false);
 fs.writeFileSync(f.runtimeFile,JSON.stringify(runtime(f)));f.job.program=path.join(f.f.base,'fake.cmd');fs.writeFileSync(f.job.program,'@echo off\r\n');r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_LAUNCH_PROGRAM_INVALID/);assert.equal(fs.existsSync(f.marker),false);
 f.job.program=process.execPath;const other=path.join(f.f.base,'other-runtime.json');fs.writeFileSync(other,JSON.stringify(runtime(f)));f.job.runtimeFile=other;r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_RUNTIME_UNSUPPORTED/);assert.equal(fs.existsSync(f.marker),false);
 f.job.runtimeFile=f.runtimeFile;const missing=runtime(f);delete missing.claudeSha256;fs.writeFileSync(f.runtimeFile,JSON.stringify(missing));r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_RUNTIME_REQUIRED/);assert.equal(fs.existsSync(f.marker),false);
 fs.writeFileSync(f.runtimeFile,JSON.stringify(runtime(f)));const ca=path.join(f.f.privateRoot,f.ref.id,'ca.pem');fs.appendFileSync(ca,' ');r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_(CA_MISMATCH|CORRUPT|TLS_INVALID)/);assert.equal(fs.existsSync(f.marker),false);
 fs.writeFileSync(ca,f.ca.certPem);r=f.invoke();assert.equal(r.status,0,r.stderr);const m=marker(f),exitFile=JSON.parse(fs.readFileSync(path.join(f.f.registry,'launch',f.job.runId+'.exit.json'),'utf8'));
 assert.deepEqual(m.argv,['--existing-option','--mcp-config',path.join(f.f.privateRoot,f.ref.id,'config.json')]);assert.equal(m.ca,ca);assert.equal(m.caSha,sha256(f.ca.certPem));assert.deepEqual(m.keys,['NODE_EXTRA_CA_CERTS']);assert.equal(exitFile.code,0);assert.equal(exitFile.error,undefined);
});

test('T7 CA env is local, empty/same-path accepted, conflicts rejected without reading or changing user files',async()=>{
 const f=await launchFixture(),caPath=path.join(f.f.privateRoot,f.ref.id,'ca.pem'),saved=process.env.NODE_EXTRA_CA_CERTS;
 try{
  for(const key of Object.keys(f.env))if(key.toUpperCase()==='NODE_EXTRA_CA_CERTS')delete f.env[key];
  let r=f.invoke();assert.equal(r.status,0,r.stderr);assert.equal(marker(f).ca,caPath);fs.unlinkSync(f.marker);
  r=f.invoke({NODE_EXTRA_CA_CERTS:''});assert.equal(r.status,0,r.stderr);assert.equal(marker(f).ca,caPath);fs.unlinkSync(f.marker);
  r=f.invoke({NODE_EXTRA_CA_CERTS:caPath});assert.equal(r.status,0,r.stderr);assert.equal(marker(f).ca,caPath);fs.unlinkSync(f.marker);
  const other=path.join(f.f.base,'synthetic-user-ca.pem');fs.writeFileSync(other,'synthetic placeholder\n');const otherSha=sha256(fs.readFileSync(other));
  r=f.invoke({NODE_EXTRA_CA_CERTS:other});assert.equal(r.status,1);assert.match(r.stderr,/MCP_LAUNCH_CA_CONFLICT/);assert.equal(fs.existsSync(f.marker),false);assert.equal(sha256(fs.readFileSync(other)),otherSha);
  r=f.invoke({NODE_EXTRA_CA_CERTS:caPath+path.delimiter+other});assert.equal(r.status,1);assert.match(r.stderr,/MCP_LAUNCH_CA_CONFLICT/);assert.equal(fs.existsSync(f.marker),false);
  f.job.env.NODE_EXTRA_CA_CERTS=other;r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_LAUNCH_CA_CONFLICT/);assert.equal(fs.existsSync(f.marker),false);delete f.job.env.NODE_EXTRA_CA_CERTS;
  f.job.env.Node_Extra_Ca_Certs=caPath;r=f.invoke({NODE_EXTRA_CA_CERTS:caPath});assert.equal(r.status,1);assert.match(r.stderr,/MCP_LAUNCH_CA_CONFLICT/);assert.equal(fs.existsSync(f.marker),false);delete f.job.env.Node_Extra_Ca_Certs;
  assert.equal(process.env.NODE_EXTRA_CA_CERTS,saved);assert.equal(sha256(fs.readFileSync(other)),otherSha);
 }finally{if(saved===undefined)delete process.env.NODE_EXTRA_CA_CERTS;else process.env.NODE_EXTRA_CA_CERTS=saved;}
});

test('T8 read EIO and removal failure preserve the primary failure and never publish a usable reference',async()=>{
 const f=await httpsFixture(),caPath=path.join(f.f.privateRoot,f.tlsRef.id,'ca.pem'),before=fs.readdirSync(f.f.privateRoot).sort(),readFileSync=fs.readFileSync;
 try{
  fs.readFileSync=function(file,...args){if(path.resolve(String(file))===path.resolve(caPath))throw Object.assign(Error('EIO'),{code:'EIO'});return readFileSync.call(fs,file,...args);};
  await assert.rejects(()=>f.create(),{code:'EIO'});
 }finally{fs.readFileSync=readFileSync;}
 assert.deepEqual(fs.readdirSync(f.f.privateRoot).sort(),before);
 const g=await httpsFixture(),ref=await g.create(),privateRoot=g.f.privateRoot,away=privateRoot+'-away';fs.renameSync(privateRoot,away);fs.writeFileSync(privateRoot,'not a directory');
 try{await assert.rejects(()=>g.f.store.revoke(ref,{expectedOwner:g.runOwner}),{code:/^MCP_PRIVATE_(ACL_FAILED|PATH_INVALID|CORRUPT)$/});}finally{fs.unlinkSync(privateRoot);fs.renameSync(away,privateRoot);}
 assert.ok(fs.existsSync(path.join(privateRoot,ref.id,'record.json')));
 await g.f.store.revoke(ref,{expectedOwner:g.runOwner});assert.equal(fs.existsSync(path.join(privateRoot,ref.id)),false);
});
