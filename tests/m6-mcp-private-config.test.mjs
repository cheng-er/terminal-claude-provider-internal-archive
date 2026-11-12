import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {execFileSync,spawnSync,spawn} from 'node:child_process';
import {createNativeMcpPrivateStore} from '../stage/terminal-chat/native-mcp-private-config.mjs';
import {withNativeRunChange,createNativeMcpRunAdapter} from '../stage/terminal-chat/native-run-guard.mjs';
import {nativeIdentity,nativeLaunchPermit} from '../stage/terminal-chat/native-identity.mjs';
const root=path.resolve('artifacts/m6-b/mcp-private-'+process.pid+'-'+Date.now());
async function fixture(){
 const directory=path.join(root,randomUUID()),privateRoot=path.join(directory,'private');fs.mkdirSync(directory,{recursive:true});
 const owner={agentId:'agent-one',sessionId:'terminal-private-test',generation:'open:1'},runOwner={...owner,runId:'run-one',epoch:1};
 return {directory,privateRoot,owner,runOwner,store:await createNativeMcpPrivateStore({directory,privateRoot}),upstream:{url:'http://127.0.0.1:12345/mcp/agents?callerAgentId=agent-one',headers:{Authorization:'Bearer SYNTHETIC-UPSTREAM-CAP'}}};
}
const createRun=f=>f.store.createRunConfig({owner:f.runOwner,serverName:'paseo-native-run',localUrl:'http://127.0.0.1:23456/native-mcp/abcdefghijk',existingServerNames:['other-server']});

test('snapshot references contain no cap/path; reading requires exact freshly supplied formal open and generation type',async()=>{
 const f=await fixture(),ref=await f.store.createUpstreamSnapshot({owner:f.owner,upstream:f.upstream});
 assert.deepEqual(Object.keys(ref).sort(),['generation','id','kind','version']);assert.equal(ref.kind,'upstream-open');assert.ok(!JSON.stringify(ref).includes('SYNTHETIC'));
 const value=await f.store.readUpstreamSnapshot(ref,{expectedOpen:f.owner});assert.equal(value.upstream.headers.authorization,f.upstream.headers.Authorization);
 for(const expectedOpen of [{...f.owner,generation:'open:2'},{...f.owner,agentId:'wrong'},{...f.owner,sessionId:'terminal-other'}])await assert.rejects(()=>f.store.readUpstreamSnapshot(ref,{expectedOpen}),{code:'MCP_PRIVATE_OWNER_MISMATCH'});
 const second=await createNativeMcpPrivateStore({directory:f.directory,privateRoot:f.privateRoot});await assert.rejects(()=>second.readUpstreamSnapshot(ref,{expectedOpen:{...f.owner,generation:'restart:2'}}),{code:'MCP_PRIVATE_OWNER_MISMATCH'});
 const numeric={...f.owner,generation:0},numericRef=await f.store.createUpstreamSnapshot({owner:numeric,upstream:f.upstream});assert.equal((await f.store.readUpstreamSnapshot(numericRef,{expectedOpen:numeric})).owner.generation,0);await assert.rejects(()=>f.store.readUpstreamSnapshot(numericRef,{expectedOpen:{...numeric,generation:'0'}}),{code:'MCP_PRIVATE_OWNER_MISMATCH'});
});
test('run config contains independent local bearer and no upstream cap or snapshot ref; Windows owner/protected DACL is verified',async()=>{
 const f=await fixture(),snapshot=await f.store.createUpstreamSnapshot({owner:f.owner,upstream:f.upstream}),ref=await createRun(f),verified=await f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner}),auth=await f.store.readRunAuth(ref,{expectedOwner:f.runOwner});
 const config=JSON.parse(fs.readFileSync(verified.path,'utf8')),server=config.mcpServers['paseo-native-run'];assert.equal(server.type,'http');assert.equal(server.url,'http://127.0.0.1:23456'+auth.routePath);assert.equal(server.headers.Authorization,'Bearer '+auth.secret);assert.ok(auth.secret.length>=32);
 assert.ok(!JSON.stringify(config).includes('SYNTHETIC'));assert.ok(!JSON.stringify(config).includes(snapshot.id));assert.match(verified.sha256,/^[a-f0-9]{64}$/);assert.match(verified.aclEvidenceId,/^[a-f0-9]{64}$/);
 const proof=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$a=Get-Acl -LiteralPath $env:M6_ACL_FILE; @{owner=$a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value;protected=$a.AreAccessRulesProtected;rules=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | ForEach-Object { @{sid=$_.IdentityReference.Value;inherited=$_.IsInherited;rights=[int]$_.FileSystemRights;type=$_.AccessControlType.ToString()} })} | ConvertTo-Json -Depth 5 -Compress"],{env:{...process.env,M6_ACL_FILE:verified.path},encoding:'utf8'}));
 assert.equal(proof.protected,true);assert.equal(proof.rules.length,1);assert.equal(proof.rules[0].sid,proof.owner);assert.equal(proof.rules[0].inherited,false);assert.equal(proof.rules[0].type,'Allow');fs.writeFileSync(path.join(root,'windows-acl-proof.json'),JSON.stringify(proof,null,2));
});
test('run config rejects generation syntax collisions arbitrary targets and unexpected reference fields',async()=>{
 const f=await fixture();
 for(const fields of [{owner:{...f.runOwner,generation:'bad space'}},{serverName:'other-server'},{localUrl:'http://example.com/native-mcp/abcdefgh'},{localUrl:'http://127.0.0.1/native-mcp/abcdefgh?upstream=evil'}])await assert.rejects(()=>f.store.createRunConfig({owner:f.runOwner,serverName:'paseo-native-run',localUrl:'http://127.0.0.1/native-mcp/abcdefgh',existingServerNames:['other-server'],...fields}));
 const ref=await createRun(f);await assert.rejects(()=>f.store.verifyRunConfig({...ref,path:'C:\\forged'},{expectedOwner:f.runOwner}),{code:'MCP_PRIVATE_REF_INVALID'});
 const snapshot=await f.store.createUpstreamSnapshot({owner:f.owner,upstream:f.upstream});await assert.rejects(()=>f.store.verifyRunConfig(snapshot,{expectedOwner:f.runOwner}),{code:'MCP_PRIVATE_REF_INVALID'});
});
test('config content digest and owner are checked each read; no arbitrary file path is accepted',async()=>{
 const f=await fixture(),ref=await createRun(f),verified=await f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner});
 fs.appendFileSync(verified.path,' ');await assert.rejects(()=>f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner}),{code:'MCP_PRIVATE_CORRUPT'});
 await assert.rejects(()=>f.store.verifyRunConfig({...ref,id:'../escape'},{expectedOwner:f.runOwner}),{code:'MCP_PRIVATE_REF_INVALID'});
});
test('ACL broadening and private-root reparse are rejected without silently repairing access',async()=>{
 const f=await fixture(),ref=await createRun(f),verified=await f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner});
 execFileSync('icacls.exe',[verified.path,'/grant','*S-1-1-0:R'],{stdio:'pipe'});
 await assert.rejects(()=>f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner}),{code:'MCP_PRIVATE_ACL_FAILED'});
 const other=path.join(f.directory,'junction');fs.symlinkSync(f.privateRoot,other,'junction');await assert.rejects(()=>createNativeMcpPrivateStore({directory:f.directory,privateRoot:other}),{code:'MCP_PRIVATE_PATH_INVALID'});
});
test('locked methods consume scoped opaque lease without reacquiring; ordinary calls cannot borrow another task lock',async()=>{
 const f=await fixture(),arg={owner:f.owner,upstream:f.upstream};
 await assert.rejects(()=>f.store.locked.createUpstreamSnapshot(arg),{code:'NATIVE_RUN_LOCK_REQUIRED'});
 await withNativeRunChange({directory:f.directory,sessionId:f.owner.sessionId},async lease=>{
  await assert.rejects(()=>f.store.createUpstreamSnapshot(arg),{code:'NATIVE_RUN_LOCK_REENTRY'});
  const ref=await f.store.locked.createUpstreamSnapshot({...arg,lease});assert.equal((await f.store.locked.readUpstreamSnapshot(ref,{expectedOpen:f.owner,lease})).owner.generation,'open:1');await f.store.locked.revoke(ref,{expectedOwner:f.owner,lease});
 });
});
test('shared unresolved request blocks new snapshots run configs and revocation, and settlement releases exactly that fence',async()=>{
 const f=await fixture(),ref=await createRun(f),identity={agentId:f.runOwner.agentId,sessionId:f.runOwner.sessionId,runId:f.runOwner.runId,epoch:f.runOwner.epoch},adapter=createNativeMcpRunAdapter({directory:f.directory,getRunSnapshot:()=>({identity,generation:f.owner.generation,state:'committed'}),getUpstreamSnapshot:()=>({generation:f.owner.generation,upstream:f.upstream})}),requestRef=randomUUID();
 const r=await adapter.begin({identity,requestRef,httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>{}});
 await assert.rejects(()=>createRun(f),{code:'NATIVE_RUN_SEND_UNRESOLVED'});await assert.rejects(()=>f.store.createUpstreamSnapshot({owner:f.owner,upstream:f.upstream}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});await assert.rejects(()=>f.store.revoke(ref,{expectedOwner:f.runOwner}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 await adapter.complete({...r,identity,requestRef,evidence:{kind:'rpc-result',httpStatus:200,rpcId:1}});await f.store.revoke(ref,{expectedOwner:f.runOwner});await assert.rejects(()=>f.store.verifyRunConfig(ref,{expectedOwner:f.runOwner}));
});
async function launchFixture(){
 const f=await fixture(),ref=await createRun(f),marker=path.join(f.directory,'child-argv.json'),script=path.join(f.directory,'fake-claude.mjs'),runtimeFile=path.join(f.directory,'terminal-chat-runtime.json');
 fs.writeFileSync(script,`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify(process.argv.slice(2)));`);fs.writeFileSync(runtimeFile,JSON.stringify({nativeMcpPrivateRoot:f.privateRoot}));
 const job={registry:f.directory,runtimeFile,state:'running',agentId:f.runOwner.agentId,acpSessionId:f.runOwner.sessionId,runId:f.runOwner.runId,epoch:f.runOwner.epoch,workspaceId:'project',terminalWorkspaceId:'project',cwd:f.directory,url:'ws://127.0.0.1:9/ws',program:process.execPath,args:[script,'--existing-option'],paseoCli:{program:process.execPath,args:[]},nativeMcpRunConfig:ref,nativeMcpOpenGeneration:'formal:1'};
 job.nativeIdentity=nativeIdentity({binding:job,daemonEnv:{PASEO_AGENT_ID:job.agentId,PASEO_WORKSPACE_ID:'project',PASEO_AGENT_CWD:f.directory},url:job.url});job.env={...job.nativeIdentity.env};
 fs.mkdirSync(path.join(f.directory,'managed'));fs.mkdirSync(path.join(f.directory,'launch'));const file=path.join(f.directory,'launch',job.runId+'.json');
 let authority={version:1,runConfig:ref,openGeneration:'formal:1'};
 const persist=()=>{fs.writeFileSync(file,JSON.stringify(job));fs.writeFileSync(path.join(f.directory,'managed',job.acpSessionId+'.json'),JSON.stringify({...job,nativeMcpLaunchContext:authority}));};
 const env={...process.env,PASEO_TERMINAL_ID:'synthetic-terminal',PASEO_WORKSPACE_ID:'project'};
 const invoke=()=>{persist();return spawnSync(process.execPath,[path.resolve('stage/terminal-chat/managed-launcher.mjs'),file],{env,encoding:'utf8',timeout:15000});};
 return {...f,job,marker,invoke,ref,runtimeFile,persist,file,env,setAuthority:v=>{authority=v;}};
}
test('managed launcher appends only the verified private local config without strict mode or exposing secrets in job/receipt',async()=>{
 const f=await launchFixture(),r=f.invoke();assert.equal(r.status,0,r.stderr);const args=JSON.parse(fs.readFileSync(f.marker,'utf8'));
 assert.deepEqual(args,['--existing-option','--mcp-config',path.join(f.privateRoot,f.ref.id,'config.json')]);assert.ok(!args.includes('--strict-mcp-config'));
 const ordinary=JSON.stringify(f.job)+fs.readFileSync(path.join(f.directory,'launch',f.job.runId+'.exit.json'),'utf8');assert.ok(!ordinary.includes('SYNTHETIC-UPSTREAM'));assert.ok(!ordinary.includes((await f.store.readRunAuth(f.ref,{expectedOwner:f.runOwner})).secret));
});
test('managed launcher refuses upstream refs wrong run metadata digest corruption and absent trusted root before child starts',async()=>{
 const f=await launchFixture(),original={...f.job};
 const snapshot=await f.store.createUpstreamSnapshot({owner:f.owner,upstream:f.upstream});f.job.nativeMcpRunConfig=snapshot;let r=f.invoke();assert.equal(r.status,1);assert.equal(fs.existsSync(f.marker),false);
 f.job.nativeMcpRunConfig=undefined;r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_REF_REQUIRED/);assert.equal(fs.existsSync(f.marker),false);
 f.job.nativeMcpRunConfig=f.ref;fs.writeFileSync(f.runtimeFile,'{}');r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_RUNTIME_REQUIRED/);assert.equal(fs.existsSync(f.marker),false);
 fs.writeFileSync(f.runtimeFile,JSON.stringify({nativeMcpPrivateRoot:f.privateRoot}));
 for(const field of ['runId','epoch']){Object.assign(f.job,original,{[field]:field==='epoch'?2:'other-run'});f.job.nativeIdentity=nativeIdentity({binding:f.job,daemonEnv:{PASEO_AGENT_ID:f.job.agentId,PASEO_WORKSPACE_ID:'project',PASEO_AGENT_CWD:f.directory},url:f.job.url});r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_OWNER_MISMATCH/);assert.equal(fs.existsSync(f.marker),false);}
 Object.assign(f.job,original);fs.appendFileSync(path.join(f.privateRoot,f.ref.id,'config.json'),' ');r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_CORRUPT/);assert.equal(fs.existsSync(f.marker),false);
});
test('formal refresh preserves local run route/config while old launch job and rotated config refs lose authority',async()=>{
 const f=await launchFixture(),before=await f.store.readRunAuth(f.ref,{expectedOwner:f.runOwner});
 f.setAuthority({version:1,runConfig:f.ref,openGeneration:'formal:2'});let r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH/);assert.equal(fs.existsSync(f.marker),false);
 f.job.nativeMcpOpenGeneration='formal:2';r=f.invoke();assert.equal(r.status,0,r.stderr);assert.deepEqual(await f.store.readRunAuth(f.ref,{expectedOwner:f.runOwner}),before);fs.unlinkSync(f.marker);
 const next=await f.store.createRunConfig({owner:{...f.runOwner,generation:'config:2'},serverName:'paseo-native-run',localUrl:'http://127.0.0.1:23456/native-mcp/newrouteabcdefgh',existingServerNames:[]});f.setAuthority({version:1,runConfig:next,openGeneration:'formal:2'});
 r=f.invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH/);assert.equal(fs.existsSync(f.marker),false);
 f.job.nativeMcpRunConfig=next;r=f.invoke();assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(fs.readFileSync(f.marker,'utf8')).at(-1),path.join(f.privateRoot,next.id,'config.json'));
});
test('launcher waits for parent recovery lease release; parent returns terminal creation before waiting for child readiness',async()=>{
 const f=await launchFixture();f.persist();let child,exited,stderr='';
 try{
  await withNativeRunChange({directory:f.directory,sessionId:f.owner.sessionId},async()=>{
   child=spawn(process.execPath,[path.resolve('stage/terminal-chat/managed-launcher.mjs'),f.file],{env:f.env,stdio:['ignore','ignore','pipe'],windowsHide:true});child.stderr.on('data',v=>stderr+=v);exited=new Promise((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject);});
   const ready=path.join(f.directory,'launch',f.job.runId+'.bin','paseo-command.json'),end=Date.now()+5000;
   while(!fs.existsSync(ready)){if(Date.now()>end)throw Error('Launcher did not reach config verification');await new Promise(r=>setTimeout(r,10));}
   await new Promise(r=>setTimeout(r,30));assert.equal(child.exitCode,null);assert.equal(fs.existsSync(f.marker),false);
   // This is the required A createTerminal-return contract, not an assertion
   // that real daemon SessionStart currently obeys it.
   return {terminal:{id:'synthetic-created-terminal'}};
  });assert.equal(await exited,0,stderr);assert.ok(fs.existsSync(f.marker));
 }finally{if(child&&child.exitCode===null){child.kill();await exited;}}
});
test('pending takeover config requires dispatched target context and independently current source formal generation',async()=>{
 const f=await launchFixture(),sid='11111111-1111-1111-1111-111111111111',source={...f.job,terminalId:'source-terminal',claudeSessionId:sid,nativeMcpLaunchContext:{version:1,runConfig:f.ref,openGeneration:'formal:1'}},targetRef=await f.store.createRunConfig({owner:{...f.runOwner,runId:'target-run',generation:'config:target'},serverName:'paseo-native-run',localUrl:'http://127.0.0.1:23456/native-mcp/targetrouteabc',existingServerNames:[]});
 const target={...source,runId:'target-run',args:[source.args[0],'--resume',sid],freshSession:false,terminalVisible:true,nativeMcpRunConfig:targetRef,nativeMcpOpenGeneration:'formal:1',nativeLaunchPermit:nativeLaunchPermit(source,{operation:'mcp-takeover',epoch:2})};delete target.nativeMcpLaunchContext;
 target.nativeIdentity=nativeIdentity({binding:target,daemonEnv:{PASEO_AGENT_ID:target.agentId,PASEO_WORKSPACE_ID:'project',PASEO_AGENT_CWD:f.directory},url:target.url});target.env={...target.nativeIdentity.env};
 const spec={...Object.fromEntries(['runId','agentId','acpSessionId','cwd','workspaceId','program','args','effectiveOptions'].map(k=>[k,target[k]])),visible:true,terminalVisible:true,nativeMcpLaunchContext:{version:1,runConfig:targetRef,openGeneration:'formal:1'}},operationId='mcp-takeover:launch',row={v:1,key:source.acpSessionId,operation:'mcp-takeover',epoch:2,state:'launching',source:{...source,sessionId:sid},launch:spec,effects:{launch:{status:'pending',operationId}}};
 const effect={v:1,operationId,key:row.key,kind:'launch',arg:spec,status:'pending',dispatched:true},effectFile=path.join(f.directory,'takeover-effects',createHash('sha256').update(operationId).digest('hex')+'.json'),rowFile=path.join(f.directory,'takeover',source.acpSessionId+'.json'),file=path.join(f.directory,'launch','target-run.json');
 fs.mkdirSync(path.dirname(rowFile));fs.mkdirSync(path.dirname(effectFile));fs.writeFileSync(rowFile,JSON.stringify(row));fs.writeFileSync(effectFile,JSON.stringify(effect));fs.writeFileSync(file,JSON.stringify(target));
 const invoke=()=>{fs.writeFileSync(path.join(f.directory,'managed',source.acpSessionId+'.json'),JSON.stringify(source));return spawnSync(process.execPath,[path.resolve('stage/terminal-chat/managed-launcher.mjs'),file],{env:{...f.env,PASEO_TERMINAL_ID:'target-terminal'},encoding:'utf8',timeout:15000});};
 let r=invoke();assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(fs.readFileSync(f.marker,'utf8')).at(-1),path.join(f.privateRoot,targetRef.id,'config.json'));fs.unlinkSync(f.marker);
 source.nativeMcpLaunchContext.openGeneration='formal:2';r=invoke();assert.equal(r.status,1);assert.match(r.stderr,/MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH/);assert.equal(fs.existsSync(f.marker),false);
});
