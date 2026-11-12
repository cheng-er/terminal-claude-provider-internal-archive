import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {getEventListeners,once} from 'node:events';
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {AsyncResource} from 'node:async_hooks';
import {fixture,begin,settle,barrier,until,ownCleanup,pause} from './m6-cli-phases-fixture.mjs';
import {loadFixedC,fixedCSource,FIXED_C_SHA256} from './m6-fixed-c-fixture.mjs';
import {createNativeMcpRunAdapter,nativeRunStatus,withNativeRunChange} from '../stage/terminal-chat/native-run-guard.mjs';

const evidence=[],cp=createRequire(import.meta.url)('node:child_process');
const start=f=>{let ended=false;const outcome=f.adapter.createCliSender(f.runtime).send(['send','target','message']).then(value=>({value}),error=>({error})).finally(()=>{ended=true;});return {outcome,ended:()=>ended};};
const row=f=>nativeRunStatus(f.context).find(r=>r.channel===undefined);
const rowFile=(f,r)=>path.join(f.directory,'native-send-receipts',f.identity.sessionId,r.attemptId+'.json');
const resetReader=f=>f.setReader(id=>({identity:id,generation:f.generation,state:'committed'}));
function tapSpawn(f,callback){const original=cp.spawn;let restored=false;const restore=()=>{if(!restored){cp.spawn=original;syncBuiltinESMExports();restored=true;}};cp.spawn=function(program,args,options){const child=Reflect.apply(original,this,[program,args,options]);if(args.includes(f.entry)){restore();callback(child);}return child;};syncBuiltinESMExports();return restore;}

for(const stage of ['pre-ready','response'])test(`MCP begins before same-adapter CLI completes at ${stage}, while takeover and second CLI stay blocked`,async()=>{
 const f=await fixture(stage),s=start(f);
 try{await until(()=>fs.existsSync(f.entered));const m=await begin(f);assert.equal(s.ended(),false);assert.equal(row(f).phase,'in-flight');await assert.rejects(()=>withNativeRunChange(f.context,()=>{}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});await assert.rejects(()=>f.adapter.createCliSender(f.runtime).send(['send','target','second']),{code:'MCP_RUN_UNRESOLVED'});await settle(f,m);fs.writeFileSync(f.release,'go');const r=await s.outcome;assert.equal(r.value?.receipt.result,'admitted',r.error?.stack);const next=await begin(f);await settle(f,next);assert.equal(nativeRunStatus(f.context).length,3);assert.equal(getEventListeners(f.period.signal,'abort').length,0);evidence.push({kind:'bidirectional-'+stage,rows:nativeRunStatus(f.context)});}finally{await ownCleanup(f);await s.outcome;}
});

for(const mode of ['clone','agentId','runId','epoch','generation','pid','phase','attempt','ids'])test(`CLI proof rejects ${mode} mismatch without granting a new MCP receipt`,async()=>{
 const f=await fixture('response'),s=start(f);let saved,file,moved;
 try{await until(()=>fs.existsSync(f.entered));saved=row(f);file=rowFile(f,saved);let adapter=f.adapter,identity=f.identity;
  if(mode==='clone')adapter=createNativeMcpRunAdapter({directory:f.directory,getRunSnapshot:id=>({identity:id,generation:f.generation,state:'committed'}),getUpstreamSnapshot:()=>{throw Error('must not read upstream');}});
  else if(['agentId','runId','epoch'].includes(mode)){identity={...identity,[mode]:mode==='epoch'?2:'other'};resetReader(f);}
  else if(mode==='generation')f.setReader(id=>({identity:id,generation:'formal:other',state:'committed'}));
  else if(mode==='attempt'){moved=rowFile(f,{attemptId:randomUUID()});fs.renameSync(file,moved);fs.writeFileSync(moved,JSON.stringify({...saved,attemptId:path.basename(moved,'.json')}));}
  else fs.writeFileSync(file,JSON.stringify({...saved,...(mode==='pid'?{childPid:1}:mode==='phase'?{phase:'unknown',result:'unknown'}:{requestId:'forged-original-request'})}));
  await assert.rejects(()=>adapter.begin({identity,requestRef:randomUUID(),httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>{throw Error('no grant expected');}}),{code:'MCP_RUN_UNRESOLVED'});assert.equal(nativeRunStatus(f.context).length,1);
 }finally{if(moved)fs.unlinkSync(moved);if(saved)fs.writeFileSync(file,JSON.stringify(saved));resetReader(f);fs.writeFileSync(f.release,'go');await s.outcome;await ownCleanup(f);}
});

test('MCP settlement cannot revoke CLI proof and CLI cancellation cannot revoke a different active MCP',async()=>{
 const f=await fixture('request'),s=start(f);
 try{await until(()=>fs.existsSync(f.entered));const cli=row(f);for(const method of ['complete','unknown'])await assert.rejects(()=>f.adapter[method]({identity:f.identity,generation:f.generation,receipt:cli.attemptId,requestRef:'synthetic-ref',reason:'SYNTHETIC',evidence:{kind:'rpc-result',httpStatus:200,rpcId:1}}),{code:'MCP_RECEIPT_MISMATCH'});
  const m=await begin(f);f.period.abort();const result=await s.outcome;assert.equal(result.value?.receipt.result,'not-started',result.error?.stack);const next=await begin(f);await settle(f,next);await settle(f,m);assert.equal(getEventListeners(f.period.signal,'abort').length,0);
 }finally{await ownCleanup(f);await s.outcome;}
});

for(const window of ['initial','upstream','final'])test(`MCP final check rejects CLI cancellation during its ${window} async read`,async()=>{
 const f=await fixture('request'),s=start(f),entered=barrier(),release=barrier();let reads=0,notified=0;
 try{await until(()=>fs.existsSync(f.entered));f.setReader(async(id,{lease})=>{if(++reads===(window==='final'?2:1)&&window!=='upstream'){entered.resolve();await release.promise;}return {identity:id,generation:f.generation,state:'committed'};});if(window==='upstream')f.setUpstreamReader(async()=>{entered.resolve();await release.promise;return {generation:f.generation,upstream:{url:'http://127.0.0.1:9/mcp/agents?callerAgentId=phase-agent',headers:{}}};});
  const pending=f.adapter.begin({identity:f.identity,requestRef:randomUUID(),httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>notified++});pending.catch(()=>{});await entered.promise;f.period.abort();release.resolve();await assert.rejects(()=>pending,{code:'MCP_RUN_UNRESOLVED'});assert.equal(notified,0);await s.outcome;assert.equal(nativeRunStatus(f.context).filter(r=>r.channel==='mcp').length,0);assert.equal(fs.existsSync(f.wire),false);
 }finally{release.resolve();await ownCleanup(f);await s.outcome;}
});

test('reserved CLI proof is synchronously revoked on timeout while MCP awaits IO and writer registration cannot drain',async()=>{
 const f=await fixture('request',{waitMs:4000});f.runtime.timeoutMs=1200;const entered=barrier(),release=barrier(),ready=barrier(),aborted=barrier();let pending,notified=0;
 f.setUpstreamReader(async()=>{entered.resolve();await release.promise;return {generation:f.generation,upstream:{url:'http://127.0.0.1:9/mcp/agents?callerAgentId=phase-agent',headers:{}}};});
 const restore=tapSpawn(f,child=>{const send=child.send;child.send=function(m,...rest){if(m.type==='abort')aborted.resolve();return Reflect.apply(send,this,[m,...rest]);};child.on('message',m=>{if(m.type==='ready')ready.resolve();});pending=f.adapter.begin({identity:f.identity,requestRef:randomUUID(),httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>notified++});pending.catch(()=>{});});const s=start(f);
 try{await entered.promise;await ready.promise;assert.equal(row(f).childPid,null);await aborted.promise;assert.equal(s.ended(),false);release.resolve();await assert.rejects(()=>pending,{code:'MCP_RUN_UNRESOLVED'});assert.equal(notified,0);const r=await s.outcome;assert.equal(r.value?.receipt.result,'not-started',r.error?.stack);assert.equal(r.value.error.code,'NATIVE_CLI_ADMISSION_TIMEOUT');assert.equal(row(f).childPid,null);assert.equal(fs.existsSync(f.wire),false);assert.equal(getEventListeners(f.period.signal,'abort').length,0);evidence.push({kind:'reserved-timeout-during-MCP-IO',notified,receipt:row(f)});}finally{restore();release.resolve();await ownCleanup(f);await s.outcome;}
});

test('IPC loss after request ack withdraws CLI proof before MCP final IO check',async()=>{
 const f=await fixture('response'),entered=barrier(),release=barrier();let child;const restore=tapSpawn(f,c=>child=c),s=start(f);
 try{await until(()=>fs.existsSync(f.entered));f.setUpstreamReader(async()=>{entered.resolve();await release.promise;return {generation:f.generation,upstream:{url:'http://127.0.0.1:9/mcp/agents?callerAgentId=phase-agent',headers:{}}};});const pending=begin(f);pending.catch(()=>{});await entered.promise;const disconnected=once(child,'disconnect');child.disconnect();await disconnected;release.resolve();await assert.rejects(()=>pending,{code:'MCP_RUN_UNRESOLVED'});const r=await s.outcome;assert.equal(r.error?.receipt.phase,'unknown');assert.equal(nativeRunStatus(f.context).filter(r=>r.channel==='mcp').length,0);}finally{restore();release.resolve();await ownCleanup(f);await s.outcome;}
});

test('result settlement lock timeout revokes CLI before a blocked MCP getter resumes',async()=>{
 const f=await fixture('response'),entered=barrier(),release=barrier(),s=start(f);
 try{await until(()=>fs.existsSync(f.entered));f.setUpstreamReader(async()=>{entered.resolve();await release.promise;return {generation:f.generation,upstream:{url:'http://127.0.0.1:9/mcp/agents?callerAgentId=phase-agent',headers:{}}};});const pending=begin(f);pending.catch(()=>{});await entered.promise;fs.writeFileSync(f.release,'go');const r=await s.outcome;assert.equal(r.error.code,'NATIVE_RUN_RECEIPT_WRITE_FAILED');assert.equal(r.error.admissionEvidence.kind,'admitted');assert.equal(row(f).phase,'in-flight');release.resolve();await assert.rejects(()=>pending,{code:'MCP_RUN_UNRESOLVED'});assert.equal(nativeRunStatus(f.context).filter(r=>r.channel==='mcp').length,0);}finally{release.resolve();await ownCleanup(f);await s.outcome;}
});

test('result write failure revokes CLI before the next recovery-lock holder can borrow its proof',async()=>{
 const f=await fixture('response'),outside=new AsyncResource('mcp-after-CLI-write-failure'),rename=fs.renameSync,unlink=fs.unlinkSync,lock=path.join(f.directory,'terminal-writes','recovery-'+f.identity.sessionId+'.lock');let failed=false,pending,upstreamReads=0;
 f.setUpstreamReader(()=>{upstreamReads++;return {generation:f.generation,upstream:{url:'http://127.0.0.1:9/mcp/agents?callerAgentId=phase-agent',headers:{}}};});
 fs.renameSync=(from,to)=>{if(String(to).includes('native-send-receipts')){const r=JSON.parse(fs.readFileSync(from,'utf8'));if(r.channel===undefined&&r.phase==='complete'){failed=true;throw Object.assign(Error('SYNTHETIC_RESULT_WRITE_FAILED'),{code:'EIO'});}}return rename(from,to);};
 fs.unlinkSync=file=>{const r=unlink(file);if(String(file)===lock&&failed&&!pending){pending=outside.runInAsyncScope(()=>begin(f));pending.catch(()=>{});}return r;};const s=start(f);
 try{await until(()=>fs.existsSync(f.entered));fs.writeFileSync(f.release,'go');const result=await s.outcome;assert.ok(result.error);assert.ok(pending);await assert.rejects(()=>pending,{code:'MCP_RUN_UNRESOLVED'});assert.equal(upstreamReads,0);}finally{fs.renameSync=rename;fs.unlinkSync=unlink;if(pending)await pending.then(m=>settle(f,m)).catch(()=>{});outside.emitDestroy();await ownCleanup(f);await s.outcome;}
});

for(const stage of ['writer','request','result'])test(`failed ${stage} stage cannot authorize MCP by replaying its last exact in-flight row`,async()=>{
 const f=await fixture(stage==='result'?'response':'request'),rename=fs.renameSync;let saved;
 fs.renameSync=(from,to)=>{if(String(to).includes('native-send-receipts')){const next=JSON.parse(fs.readFileSync(from,'utf8'));if(next.channel===undefined&&((stage==='writer'&&next.phase==='in-flight'&&next.childPid)||(stage==='request'&&next.phase==='in-flight'&&next.requestId)||(stage==='result'&&next.phase==='complete'))){saved=JSON.parse(fs.readFileSync(to,'utf8'));throw Object.assign(Error('SYNTHETIC_PHASE_WRITE_FAILED'),{code:'EIO'});}}return rename(from,to);};
 const s=start(f);try{if(stage!=='writer'){await until(()=>fs.existsSync(f.entered));fs.writeFileSync(f.release,'go');}await s.outcome;assert.ok(saved);fs.writeFileSync(rowFile(f,saved),JSON.stringify(saved));await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});assert.equal(getEventListeners(f.period.signal,'abort').length,0);}finally{fs.renameSync=rename;await ownCleanup(f);await s.outcome;}
});

test('reservation save followed by lease release failure leaves in-flight but no active proof or listener',async()=>{
 const f=await fixture(),rename=fs.renameSync,close=fs.closeSync;let trap=false;
 fs.renameSync=(from,to)=>{const r=rename(from,to);if(String(to).includes('native-send-receipts')){const v=JSON.parse(fs.readFileSync(to,'utf8'));if(v.phase==='in-flight'&&!v.childPid)trap=true;}return r;};fs.closeSync=fd=>{close(fd);if(trap){trap=false;fs.unlinkSync(path.join(f.directory,'terminal-writes','recovery-'+f.identity.sessionId+'.lock'));throw Object.assign(Error('SYNTHETIC_RESERVATION_UNLOCK_FAILED'),{code:'EIO'});}};
 try{await assert.rejects(()=>f.adapter.createCliSender(f.runtime).send(['send','target','message']),{code:'EIO'});}finally{fs.renameSync=rename;fs.closeSync=close;}assert.equal(row(f).phase,'in-flight');assert.equal(row(f).childPid,null);assert.equal(fs.existsSync(f.entered),false);assert.equal(getEventListeners(f.period.signal,'abort').length,0);await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
});

test('durable CLI removes listeners and late callbacks cannot revoke MCP or kill the original wait',async()=>{
 const f=await fixture('response'),waited=f.file('wait.entered'),go=f.file('wait.go'),script=f.file('wait.mjs');fs.writeFileSync(script,`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(waited)},'wait');while(!fs.existsSync(${JSON.stringify(go)}))await new Promise(r=>setTimeout(r,10));process.exitCode=23;`);f.runtime.env={...f.runtime.env,NATIVE_TEST_WAIT_SCRIPT:script};let child;const restore=tapSpawn(f,c=>child=c),s=start(f);
 try{await until(()=>fs.existsSync(f.entered));fs.writeFileSync(f.release,'go');await until(()=>fs.existsSync(waited));assert.equal(row(f).result,'admitted');assert.equal(getEventListeners(f.period.signal,'abort').length,0);const m=await begin(f);child.emit('disconnect');f.period.abort();const next=await begin(f);await settle(f,next);await settle(f,m);assert.equal(s.ended(),false);assert.equal(row(f).result,'admitted');fs.writeFileSync(go,'go');assert.equal((await s.outcome).value.code,23);assert.equal(row(f).result,'admitted');}finally{restore();fs.writeFileSync(go,'go');await s.outcome;await ownCleanup(f);}
});

for(const stage of ['pre-ready','response'])test(`real C loopback admits new MCP while original CLI stays in flight at ${stage}`,async t=>{
 const f=await fixture(stage),s=start(f);let forwarded=0;const listen=server=>new Promise(r=>server.listen(0,'127.0.0.1',()=>r(server.address().port))),upstream=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;forwarded++;res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:JSON.parse(body).id,result:{ok:true}}));}),port=await listen(upstream);t.after(async()=>{if(upstream.listening){upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}});f.setUpstream({url:`http://127.0.0.1:${port}/mcp/agents?callerAgentId=phase-agent`,headers:{}});const {createNativeMcpTransport}=await loadFixedC(f.directory),secret='SYNTHETIC-BIDIRECTIONAL-SECRET-1234567890',transport=createNativeMcpTransport({routePath:'/native-mcp/bidirectional',secret,identity:f.identity,adapter:f.adapter}),local=http.createServer((req,res)=>void transport.handle(req,res)),lp=await listen(local);
 try{await until(()=>fs.existsSync(f.entered));const status=await new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:lp,path:'/native-mcp/bidirectional',method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'synthetic'}}));});assert.equal(status,200);assert.equal(forwarded,1);assert.equal(s.ended(),false);await until(()=>nativeRunStatus(f.context).some(r=>r.channel==='mcp'&&r.phase==='complete'));fs.writeFileSync(f.release,'go');assert.equal((await s.outcome).value.receipt.result,'admitted');evidence.push({kind:'real-C-'+stage,status,forwarded});}finally{await ownCleanup(f);await s.outcome;await transport.close();local.closeAllConnections();await new Promise(r=>local.close(r));}
});

test('fixed C snapshot override validates reviewed bytes rather than accepting another transport',async()=>{
 const f=await fixture(),old=process.env.M6_FIXED_C_MODULE,source=fixedCSource(),file=f.file('fixed-C.mjs');fs.writeFileSync(file,source);try{process.env.M6_FIXED_C_MODULE=file;assert.deepEqual(fixedCSource(),source);fs.appendFileSync(file,'\n// altered');assert.throws(()=>fixedCSource(),/FIXED_C_HASH_MISMATCH/);process.env.M6_FIXED_C_MODULE='relative.mjs';assert.throws(()=>fixedCSource(),/FIXED_C_PATH_INVALID/);evidence.push({kind:'fixed-C',sha256:FIXED_C_SHA256});}finally{if(old===undefined)delete process.env.M6_FIXED_C_MODULE;else process.env.M6_FIXED_C_MODULE=old;}
});

test.after(()=>fs.writeFileSync(path.resolve('artifacts/m6-b/rework2-bidirectional-evidence.json'),JSON.stringify(evidence,null,2)));
