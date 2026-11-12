import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {spawn,ChildProcess} from 'node:child_process';
import {nativeRunStatus,withNativeRunLease,assertNativeRunLease} from '../stage/terminal-chat/native-run-guard.mjs';
import {nativeIdentity,prepareNativeCli} from '../stage/terminal-chat/native-identity.mjs';
import {evidence,pause,barrier,until,alive,fixture,ownCleanup,begin,settle} from './m6-cli-phases-fixture.mjs';
import {loadFixedC} from './m6-fixed-c-fixture.mjs';

for(const stage of ['pre-ready','response'])for(const unknown of [false,true])test(`existing MCP ${unknown?'unknown':'complete'} settles while CLI waits outside the lease at ${stage}`,async()=>{
 const f=await fixture(stage),parent=await begin(f),running=f.adapter.createCliSender(f.runtime).send(['send','target','message']).then(value=>({value}),error=>({error}));
 try{await until(()=>fs.existsSync(f.entered));const started=Date.now();await settle(f,parent,unknown);assert.ok(Date.now()-started<500);await pause(200);assert.equal(fs.existsSync(f.release),false);fs.writeFileSync(f.release,'go');const outcome=await running;
  assert.equal(outcome.value?.receipt.result,stage==='pre-ready'&&unknown?'not-started':'admitted',outcome.error?.stack);assert.equal(fs.existsSync(f.wire),!(stage==='pre-ready'&&unknown));const row=nativeRunStatus(f.context).find(r=>r.channel==='mcp');assert.equal(row.phase,unknown?'unknown':'complete');
  if(!unknown){const next=await begin(f);await settle(f,next);}else await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
 }finally{await ownCleanup(f);await running;}
});

test('resident send returns failed not-started promptly without depending on a never-exiting child',async()=>{
 const f=await fixture(),running=f.adapter.createCliSender(f.runtime).send(['send','target','message']);running.catch(()=>{});
 try{await until(()=>fs.existsSync(f.entered));const at=Date.now();f.period.abort();const r=await Promise.race([running,pause(800).then(()=>{throw Error('send still waits for child completion');})]);assert.equal(r.code,1);assert.equal(r.error.code,'NATIVE_CLI_CANCELLED');assert.equal(r.receipt.result,'not-started');assert.equal(fs.existsSync(f.wire),false);await until(()=>r.error.cleanup.status==='closed');assert.equal(alive(r.receipt.childPid),false);evidence.push({kind:'resident-cancel',elapsed:Date.now()-at,cleanup:r.error.cleanup,receipt:r.receipt});
 }finally{await ownCleanup(f);}
});

test('failed cleanup is observable and bounded without replacing the original admission error',async()=>{
 const f=await fixture(),kill=ChildProcess.prototype.kill;ChildProcess.prototype.kill=function(...args){return this.spawnargs.includes(f.entry)?false:Reflect.apply(kill,this,args);};const running=f.adapter.createCliSender(f.runtime).send(['send','target','message']);
 try{await until(()=>fs.existsSync(f.entered));f.period.abort();const r=await running;assert.equal(r.code,1);assert.equal(r.error.code,'NATIVE_CLI_CANCELLED');await until(()=>r.error.cleanup.timedOut);assert.equal(r.error.cleanup.status,'kill-failed');assert.equal(alive(r.receipt.childPid),true);assert.equal(fs.existsSync(f.wire),false);assert.equal(nativeRunStatus(f.context)[0].result,'not-started');evidence.push({kind:'cleanup-failed',error:r.error.code,cleanup:{...r.error.cleanup}});}finally{ChildProcess.prototype.kill=kill;await ownCleanup(f);}
});

for(const mode of ['identity','generation'])test(`authority ${mode} changes between registration and request deny the single write`,async()=>{
 const f=await fixture(),running=f.adapter.createCliSender(f.runtime).send(['send','target','message']);
 try{await until(()=>fs.existsSync(f.entered));f.setCurrent({identity:mode==='identity'?{...f.identity,runId:'other-run'}:f.identity,generation:mode==='generation'?'formal:new':f.generation,state:'committed'});fs.writeFileSync(f.release,'go');const r=await running;assert.equal(r.code,1);assert.equal(r.receipt.result,'not-started');assert.equal(fs.existsSync(f.wire),false);}finally{await ownCleanup(f);}
});

test('spawned cancellation before any verified gate stays unknown even after own child cleanup',async()=>{
 const f=await fixture('pre-ready'),outcome=f.adapter.createCliSender(f.runtime).send(['send','target','message']).then(value=>({value}),error=>({error}));
 try{await until(()=>fs.existsSync(f.entered));f.period.abort();const r=await outcome;assert.equal(r.error.code,'NATIVE_CLI_CANCELLED');assert.equal(r.error.receipt.phase,'unknown');assert.equal(fs.existsSync(f.wire),false);}finally{await ownCleanup(f);}assert.equal(nativeRunStatus(f.context)[0].phase,'unknown');await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
});

for(const mode of ['cancel','changed-authority','registration-failure'])test(`late writer registration after ${mode} cannot go or resurrect its receipt`,async()=>{
 const f=await fixture(),entered=barrier(),release=barrier();let reads=0;
 f.setReader(async(id,{lease})=>{assertNativeRunLease(f.context,lease);if(++reads===2){entered.resolve();await release.promise;}if(mode==='registration-failure'&&reads===2)throw Error('SYNTHETIC_REGISTRATION_IO');return {identity:id,generation:mode==='changed-authority'&&reads===2?'formal:new':f.generation,state:'committed'};});
 let ended=false;const outcome=f.adapter.createCliSender(f.runtime).send(['send','target','message']).then(value=>({value}),error=>({error})).finally(()=>{ended=true;});
 try{await entered.promise;await until(()=>fs.existsSync(f.readySent));await pause(30);if(mode==='cancel')f.period.abort();assert.equal(fs.existsSync(f.entered),false);await pause(120);assert.equal(ended,false);const before=nativeRunStatus(f.context)[0];assert.equal(before.childPid,null);assert.equal(before.phase,'in-flight');release.resolve();const r=await outcome;assert.equal(r.value?.receipt.result,'not-started',r.error?.stack);assert.equal(fs.existsSync(f.entered),false);assert.equal(fs.existsSync(f.wire),false);const row=nativeRunStatus(f.context)[0];assert.equal(row.childPid,null);assert.equal(row.phase,'complete');await pause(120);assert.deepEqual(nativeRunStatus(f.context)[0],row);
 }finally{release.resolve();await ownCleanup(f);}
});

test('cancellation after durable reservation but before spawn never creates a child',async()=>{
 const f=await fixture(),rename=fs.renameSync;fs.renameSync=(from,to)=>{const r=rename(from,to);if(String(to).includes('native-send-receipts')){const row=JSON.parse(fs.readFileSync(to,'utf8'));if(row.phase==='in-flight'&&!row.childPid)f.period.abort();}return r;};
 try{const r=await f.adapter.createCliSender(f.runtime).send(['send','target','message']);assert.equal(r.code,1);assert.equal(r.receipt.childPid,null);assert.equal(r.receipt.result,'not-started');assert.equal(r.error.code,'NATIVE_CLI_CANCELLED');assert.equal(fs.existsSync(f.entered),false);assert.equal(fs.existsSync(f.wire),false);}finally{fs.renameSync=rename;}
});

test('result settlement uses the original tuple after formal generation changes following ack',async()=>{
 const f=await fixture('response'),running=f.adapter.createCliSender(f.runtime).send(['send','target','message']);
 try{await until(()=>fs.existsSync(f.entered));f.setCurrent({identity:{...f.identity,runId:'new-run'},generation:'formal:new',state:'committed'});fs.writeFileSync(f.release,'go');const r=await running;assert.equal(r.receipt.result,'admitted');assert.equal(r.receipt.runId,f.identity.runId);assert.equal(r.receipt.generation,f.generation);assert.equal(fs.readFileSync(f.wire,'utf8'),'one-write');}finally{await ownCleanup(f);}
});

test('result lock failure retains original admission evidence and pending receipt without replay',async()=>{
 const f=await fixture('response'),entered=barrier(),release=barrier(),running=f.adapter.createCliSender(f.runtime).send(['send','target','message']).then(value=>({value}),error=>({error}));
 try{await until(()=>fs.existsSync(f.entered));const held=withNativeRunLease(f.context,async()=>{entered.resolve();await release.promise;});await entered.promise;fs.writeFileSync(f.release,'go');const r=await running;assert.equal(r.error.code,'NATIVE_RUN_RECEIPT_WRITE_FAILED');assert.equal(r.error.admissionEvidence.kind,'admitted');assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');release.resolve();await held;await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});assert.equal(fs.readFileSync(f.wire,'utf8'),'one-write');}finally{release.resolve();await ownCleanup(f);}
});

test('a lock release error after durable admitted cannot downgrade it or abort the original wait',async()=>{
 const f=await fixture('response'),waited=f.file('wait.entered'),go=f.file('wait.go'),script=f.file('wait.mjs');fs.writeFileSync(script,`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(waited)},'wait');while(!fs.existsSync(${JSON.stringify(go)}))await new Promise(r=>setTimeout(r,10));process.exitCode=23;`);
 const rename=fs.renameSync,close=fs.closeSync;let trap=false;fs.renameSync=(from,to)=>{const r=rename(from,to);if(String(to).includes('native-send-receipts')){const row=JSON.parse(fs.readFileSync(to,'utf8'));if(row.phase==='complete'&&row.result==='admitted')trap=true;}return r;};fs.closeSync=fd=>{close(fd);if(trap){trap=false;fs.unlinkSync(path.join(f.directory,'terminal-writes','recovery-'+f.identity.sessionId+'.lock'));throw Object.assign(Error('SYNTHETIC_LOCK_RELEASE_FAILED'),{code:'EIO'});}};
 const running=f.adapter.createCliSender({...f.runtime,env:{...f.runtime.env,NATIVE_TEST_WAIT_SCRIPT:script}}).send(['send','target','message']).then(value=>({value}),error=>({error}));
 try{await until(()=>fs.existsSync(f.entered));fs.writeFileSync(f.release,'go');const r=await running;assert.equal(nativeRunStatus(f.context)[0].result,'admitted');assert.equal(r.error.code,'EIO');assert.equal(r.error.receipt.result,'admitted');await until(()=>fs.existsSync(waited));assert.equal(alive(r.error.receipt.childPid),true);fs.writeFileSync(go,'go');await until(()=>!alive(r.error.receipt.childPid));assert.equal(nativeRunStatus(f.context)[0].result,'admitted');}finally{fs.renameSync=rename;fs.closeSync=close;fs.writeFileSync(go,'go');await ownCleanup(f);}
});

test('real C loopback completes its long request while CLI is still waiting on its admitted write response',async t=>{
 const f=await fixture('response'),arrived=barrier(),release=barrier();const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));
 const upstream=http.createServer(async(req,res)=>{for await(const c of req){}arrived.resolve();await release.promise;if(!res.destroyed)res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:1,result:{ok:true}}));}),port=await listen(upstream);t.after(async()=>{release.resolve();if(upstream.listening){upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}});f.setUpstream({url:`http://127.0.0.1:${port}/mcp/agents?callerAgentId=phase-agent`,headers:{}});
 const {createNativeMcpTransport}=await loadFixedC(f.directory),secret='SYNTHETIC-PHASE-LOCAL-SECRET-1234567890',transport=createNativeMcpTransport({routePath:'/native-mcp/phasesconcurrent',secret,identity:f.identity,adapter:f.adapter}),local=http.createServer((req,res)=>void transport.handle(req,res)),lp=await listen(local);let sending;
 try{const response=new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:lp,path:'/native-mcp/phasesconcurrent',method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'synthetic'}}));});await arrived.promise;sending=f.adapter.createCliSender(f.runtime).send(['send','target','message']);sending.catch(()=>{});await until(()=>fs.existsSync(f.entered));release.resolve();assert.equal(await response,200);await until(()=>nativeRunStatus(f.context).some(r=>r.channel==='mcp'&&r.phase==='complete'));await pause(200);assert.equal(fs.existsSync(f.release),false);fs.writeFileSync(f.release,'go');assert.equal((await sending).receipt.result,'admitted');assert.ok(nativeRunStatus(f.context).every(r=>r.phase==='complete'));evidence.push({kind:'real-C-settlement',status:200,rows:nativeRunStatus(f.context)});
 }finally{release.resolve();await ownCleanup(f);if(sending)await sending.catch(()=>{});await transport.close();local.closeAllConnections();upstream.closeAllConnections();await Promise.all([new Promise(r=>local.close(r)),new Promise(r=>upstream.close(r))]);}
});

for(const mode of ['cancel','timeout'])test(`standalone OS parent returns nonzero on ready-before-request ${mode} and closes only its child`,async()=>{
 const f=await fixture(),cfg={...f.runtime,...f.context,identity:f.identity,command:{...f.runtime.command,userArgs:['send','target','message']},signal:undefined,stdio:['ignore','ignore','ignore'],timeoutMs:mode==='timeout'?800:5000},config=f.file('config.json'),parentFile=f.file('parent.mjs'),exitFile=f.file('parent-exit.json');fs.writeFileSync(config,JSON.stringify(cfg));
 const url=new URL('../stage/terminal-chat/native-cli-admission.mjs',import.meta.url).href;fs.writeFileSync(parentFile,`import fs from 'node:fs';import {runObservedNativeCli} from ${JSON.stringify(url)};const c=JSON.parse(fs.readFileSync(process.argv[2],'utf8')),abort=new AbortController();process.on('exit',code=>fs.writeFileSync(${JSON.stringify(exitFile)},JSON.stringify({code,at:Date.now()})));${mode==='cancel'?`const poll=setInterval(()=>{if(fs.existsSync(${JSON.stringify(f.entered)})){clearInterval(poll);abort.abort();}},10);`:''}async function run(){try{const r=await runObservedNativeCli({...c,assertCurrent:()=>{},signal:abort.signal});if(r.error)console.error(r.error.code);process.exitCode=r.code;}catch(e){console.error(e.code);process.exitCode=1;}}run();`);
 const child=spawn(process.execPath,[parentFile,config],{stdio:['ignore','pipe','pipe']});let stderr='';child.stderr.on('data',d=>stderr+=d);const end=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve(code));});
 try{const code=await Promise.race([end,pause(6000).then(()=>{throw Error('standalone parent stalled');})]);assert.equal(code,1,stderr);assert.match(stderr,mode==='cancel'?/NATIVE_CLI_CANCELLED/:/NATIVE_CLI_ADMISSION_TIMEOUT/);const row=nativeRunStatus(f.context)[0];assert.equal(row.result,'not-started');assert.equal(alive(row.childPid),false);assert.equal(fs.existsSync(f.wire),false);evidence.push({kind:'standalone-'+mode,parent:JSON.parse(fs.readFileSync(exitFile,'utf8')),childAlive:false,receipt:row});}finally{if(child.exitCode===null)child.kill('SIGKILL');await ownCleanup(f);}
});

test('actual generated runner returns timeout failure without zero exit or unsettled TLA',{timeout:42000},async()=>{
 const f=await fixture(),job={registry:f.directory,state:'running',agentId:f.identity.agentId,acpSessionId:f.identity.sessionId,runId:f.identity.runId,epoch:f.identity.epoch,workspaceId:'project',terminalWorkspaceId:'hidden',cwd:f.directory,url:'ws://127.0.0.1:9/ws',paseoCli:f.cli,env:{NATIVE_PHASE_BLOCK:''}};job.nativeIdentity=nativeIdentity({binding:job,daemonEnv:{PASEO_AGENT_ID:job.agentId,PASEO_WORKSPACE_ID:job.workspaceId,PASEO_AGENT_CWD:job.cwd},url:job.url});
 fs.mkdirSync(f.file('managed'));fs.writeFileSync(path.join(f.file('managed'),job.acpSessionId+'.json'),JSON.stringify(job));const jobFile=f.file('job.json');fs.writeFileSync(jobFile,JSON.stringify(job));const bin=prepareNativeCli(job,jobFile),d=JSON.parse(fs.readFileSync(path.join(bin,'paseo-command.json'),'utf8')),fd=fs.openSync(f.file('runner.stderr'),'w'),parent=spawn(d.program,[...d.args,'send','target','message'],{env:{...process.env,...d.env},stdio:['ignore',fd,fd]});const started=Date.now();
 try{const code=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{parent.kill('SIGKILL');reject(Error('generated runner did not finish'));},38000);parent.once('error',reject);parent.once('exit',code=>{clearTimeout(timer);resolve(code);});});assert.equal(code,1);assert.match(fs.readFileSync(f.file('runner.stderr'),'utf8'),/NATIVE_CLI_ADMISSION_TIMEOUT/);const row=nativeRunStatus(f.context)[0];assert.equal(row.result,'not-started');await until(()=>!alive(row.childPid));assert.equal(fs.existsSync(f.wire),false);evidence.push({kind:'generated-runner',code,elapsed:Date.now()-started,receipt:row,childAlive:false});}finally{fs.closeSync(fd);if(parent.exitCode===null)parent.kill('SIGKILL');await ownCleanup(f);}
});

test.after(()=>{fs.writeFileSync(path.resolve('artifacts/m6-b/rework2-phases-process-evidence.json'),JSON.stringify(evidence,null,2));});
