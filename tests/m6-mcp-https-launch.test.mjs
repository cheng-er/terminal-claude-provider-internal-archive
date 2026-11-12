import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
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

test('T5c launcher rechecks original binding and independent context after its last await',async()=>{
 const f=await launchFixture();f.persist();const managed=path.join(f.f.registry,'managed',f.job.acpSessionId+'.json'),preload=path.join(f.f.base,'gap-preload.mjs');
 fs.writeFileSync(preload,`import fs from 'node:fs';import path from 'node:path';const read=fs.readFileSync;let once=false;fs.readFileSync=function(file,...args){const data=read.call(fs,file,...args);if(!once&&path.resolve(String(file))===path.resolve(${JSON.stringify(process.execPath)})){once=true;queueMicrotask(()=>{const p=${JSON.stringify(managed)},row=JSON.parse(read(p,'utf8'));row.nativeMcpLaunchContext.openGeneration='formal:2';fs.writeFileSync(p,JSON.stringify(row));});}return data;};`);
 const r=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,path.resolve('stage/terminal-chat/managed-launcher.mjs'),f.file],{env:f.env,encoding:'utf8',windowsHide:true,timeout:20000});
 assert.notEqual(r.status,0);assert.match(r.stderr,/MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH/);assert.equal(fs.existsSync(f.marker),false);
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

test('T8b child-process create write failure and write+cleanup failure keep primary failure and protected orphan',async()=>{
 const evidence=path.resolve('artifacts/m6-ds-https-run/rework1');fs.mkdirSync(evidence,{recursive:true});const dir=fs.mkdtempSync(path.join(evidence,'fault-')),script=path.join(dir,'fault-child.mjs');
 const fixtureUrl=pathToFileURL(path.resolve('tests/m6-mcp-https-fixture.mjs')).href,registryUrl=pathToFileURL(path.resolve('tests/m6-mcp-registry-tls-fixtures.mjs')).href;
 fs.writeFileSync(script,`import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
import {httpsFixture} from ${JSON.stringify(fixtureUrl)};
import {cleanupRunRoot,assertAcl} from ${JSON.stringify(registryUrl)};
const out={};
try{
 const f=await httpsFixture(),original=cp.execFileSync,orphans=()=>fs.readdirSync(f.f.privateRoot).filter(n=>n!==f.tlsRef.id).sort();
 const patch=fn=>{cp.execFileSync=fn;syncBuiltinESMExports();};
 const inject=(args,script)=>{const copy=[...args],i=copy.indexOf('-EncodedCommand')+1;copy[i]=Buffer.from(script,'utf16le').toString('base64');return copy;};
 patch(function(exe,args,options){let p;try{p=JSON.parse(options?.input);}catch{};if(p?.operation==='create'&&p.root===f.f.privateRoot&&p.files?.some(x=>x.name==='config.json')){const copy=[...args],i=copy.indexOf('-EncodedCommand')+1;let s=Buffer.from(copy[i],'base64').toString('utf16le').replace('$stream.Flush($true)','$stream.Flush($true);throw "INJECTED_WRITE_EIO"');copy[i]=Buffer.from(s,'utf16le').toString('base64');return original.call(cp,exe,copy,options);}return original.call(cp,exe,args,options);});
 const failed=[];let primary;const before=orphans();try{await f.create();}catch(e){primary=e;}const failed1=orphans().filter(id=>!before.includes(id));failed.push(...failed1);
 out.create={code:primary?.code,causeStatus:primary?.cause?.status,orphans:failed1.map(id=>({id,files:fs.readdirSync(path.join(f.f.privateRoot,id)).sort()}))};
 assert.ok(primary);assert.equal(out.create.code,'MCP_PRIVATE_ACL_FAILED');assert.equal(out.create.orphans.length,1);assert.ok(out.create.orphans[0].files.includes('record.json'));assertAcl(path.join(f.f.privateRoot,out.create.orphans[0].id));
 patch(original);const good=await f.create(),before2=orphans();
 patch(function(exe,args,options){let p;try{p=JSON.parse(options?.input);}catch{};if(p?.root===f.f.privateRoot){const copy=[...args],i=copy.indexOf('-EncodedCommand')+1;let s=Buffer.from(copy[i],'base64').toString('utf16le');if(p.operation==='create'&&p.files?.some(x=>x.name==='config.json')){s=s.replace('$stream.Flush($true)','$stream.Flush($true);throw "INJECTED_WRITE_EIO"');copy[i]=Buffer.from(s,'utf16le').toString('base64');return original.call(cp,exe,copy,options);}if(p.operation==='remove'){s=s.replace('foreach($name in $v.names){[IO.File]::Delete','throw "INJECTED_REMOVE_EIO";foreach($name in $v.names){[IO.File]::Delete');copy[i]=Buffer.from(s,'utf16le').toString('base64');return original.call(cp,exe,copy,options);}}return original.call(cp,exe,args,options);});
 let primary2;try{await f.create({owner:{...f.runOwner,runId:'run-two',epoch:2}});}catch(e){primary2=e;}const failed2=orphans().filter(id=>!before2.includes(id));failed.push(...failed2);
 let cleanup;try{await f.f.store.revoke(good,{expectedOwner:f.runOwner});}catch(e){cleanup=e;}
 out.combo={primary:primary2?.code,cleanup:cleanup?.code,goodStill:!!(await f.f.store.readRunAuth(good,{expectedOwner:f.runOwner,https:f.expected})).secret,orphans:failed.length,failed:failed.map(id=>({id,files:fs.readdirSync(path.join(f.f.privateRoot,id)).sort()}))};
 assert.ok(primary2);assert.ok(cleanup);assert.equal(out.combo.goodStill,true);assert.equal(out.combo.orphans,2);assert.equal(out.combo.failed.length,2);for(const row of out.combo.failed)assertAcl(path.join(f.f.privateRoot,row.id));
 patch(original);const fresh=await f.create({owner:{...f.runOwner,runId:'run-three',epoch:3}});out.combo.freshId=fresh.id;out.combo.orphansAfter=failed.filter(id=>fs.existsSync(path.join(f.f.privateRoot,id))).length;
 assert.notEqual(fresh.id,failed1[0]);assert.ok(fs.existsSync(path.join(f.f.privateRoot,failed1[0])));assert.equal(out.combo.orphansAfter,2);
}finally{cleanupRunRoot();}
console.log(JSON.stringify(out));
`);
 const r=spawnSync(process.execPath,[script],{cwd:process.cwd(),env:{...process.env,M6_TLS_SHORT_ROOT:'1'},encoding:'utf8',timeout:120000});
 try{assert.equal(r.status,0,r.stderr||r.stdout);const out=JSON.parse(r.stdout.trim().split(/\r?\n/).at(-1));fs.writeFileSync(path.join(evidence,'fault-result.json'),JSON.stringify(out,null,2)+'\n');assert.equal(out.create.code,'MCP_PRIVATE_ACL_FAILED');assert.equal(out.create.orphans.length,1);assert.ok(out.create.orphans[0].files.includes('record.json'));assert.ok(out.combo.primary);assert.ok(out.combo.cleanup);assert.equal(out.combo.goodStill,true);assert.equal(out.combo.orphans,2);assert.equal(out.combo.orphansAfter,2);}finally{fs.rmSync(dir,{recursive:true,force:true});}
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
