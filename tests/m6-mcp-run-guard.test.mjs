import {loadFixedC} from './m6-fixed-c-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import http from 'node:http';
import {createNativeMcpRunAdapter,nativeRunStatus,withNativeRunChange,reconcileNativeSend,withNativeRunLease,assertNativeRunLease,withNativeAdmissionRecord} from '../stage/terminal-chat/native-run-guard.mjs';
import {paseoMcpReadiness,recordMcpObservation} from '../stage/terminal-chat/native-mcp-observation.mjs';

const root=path.resolve('artifacts/m6-b/mcp-guard-'+process.pid+'-'+Date.now());
function fixture(extra={}){
 const directory=path.join(root,randomUUID()),identity={agentId:'agent-one',sessionId:'terminal-mcp-test',runId:'run-one',epoch:1};
 let current={identity,generation:'open:1',state:'committed'};
 const options={directory,getRunSnapshot:()=>current,getUpstreamSnapshot:()=>({generation:current.generation,upstream:{url:'http://127.0.0.1:12345/mcp/agents?callerAgentId=agent-one',headers:{Authorization:'Bearer SYNTHETIC-UPSTREAM-SECRET'}}}),...extra};
 return {directory,identity,options,adapter:createNativeMcpRunAdapter(options),context:{directory,sessionId:identity.sessionId},setCurrent:v=>{current=v;}};
}
const begin=(f,extra={})=>f.adapter.begin({identity:f.identity,requestRef:randomUUID(),httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>{},...extra});
const complete=(f,r,extra={})=>f.adapter.complete({...r,identity:f.identity,requestRef:r.requestRef,evidence:{kind:'rpc-result',httpStatus:200,rpcId:1,responseBytes:20},...extra});
async function admitted(f){const requestRef=randomUUID();return {...await begin(f,{requestRef}),requestRef};}
async function holdRecoveryInOtherScope(f){
 let entered,release;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 const held=withNativeRunLease(f.context,async()=>{entered();await gate;});await ready;
 return async()=>{release();await held;};
}

test('MCP begin journals before synchronous receipt callback, unlocks while unresolved, and returns only trusted upstream',async()=>{
 const f=fixture();let notified=false;
 const r=await begin(f,{onReceipt:v=>{notified=true;const row=nativeRunStatus(f.context)[0];assert.equal(row.attemptId,v.receipt);assert.equal(row.phase,'in-flight');assert.equal(row.channel,'mcp');assert.ok(fs.existsSync(path.join(f.directory,'terminal-writes','recovery-'+f.identity.sessionId+'.lock')));}});
 assert.equal(notified,true);assert.equal(r.generation,'open:1');assert.match(r.upstream.headers.authorization,/SYNTHETIC/);
 assert.ok(!fs.existsSync(path.join(f.directory,'terminal-writes','recovery-'+f.identity.sessionId+'.lock')));
 assert.ok(!JSON.stringify(nativeRunStatus(f.context)).includes('SYNTHETIC'));
 await assert.rejects(()=>withNativeRunChange(f.context,()=>{}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
});
test('same adapter admits parallel requests only for complete current identity and exact generation',async()=>{
 const f=fixture(),a=await admitted(f),b=await admitted(f);assert.notEqual(a.receipt,b.receipt);
 for(const key of ['agentId','sessionId','runId','epoch'])await assert.rejects(()=>begin(f,{identity:{...f.identity,[key]:key==='epoch'?2:'wrong'}}),{code:'MCP_RUN_REJECTED'});
 f.setCurrent({identity:f.identity,generation:'open:2',state:'committed'});
 await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
 f.setCurrent({identity:f.identity,generation:'open:1',state:'committed'});
 await complete(f,a);await complete(f,b);await withNativeRunChange(f.context,()=>{});
});
test('recreated adapter cannot infer active ownership from live PID; orphan receipt survives restart',async()=>{
 const f=fixture();await admitted(f);const other=createNativeMcpRunAdapter(f.options);
 await assert.rejects(()=>other.begin({identity:f.identity,requestRef:randomUUID(),httpMethod:'POST',rpcMethod:'initialize',onReceipt:()=>{}}),{code:'MCP_RUN_UNRESOLVED'});
 assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');
});
test('unknown is durable, idempotent, blocks new requests and cannot pass CLI reconciliation',async()=>{
 const f=fixture(),r=await admitted(f),arg={...r,identity:f.identity,reason:'UPSTREAM_DISCONNECTED'};
 await f.adapter.unknown(arg);await f.adapter.unknown(arg);
 assert.equal(nativeRunStatus(f.context)[0].phase,'unknown');
 await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
 await assert.rejects(()=>reconcileNativeSend(f.context,{attemptId:r.receipt,evidence:{kind:'admission-result',result:'admitted',reference:'wrong-channel'},verify:()=>true}),{code:'NATIVE_SEND_PROOF_REQUIRED'});
 await assert.rejects(()=>reconcileNativeSend(f.context,{attemptId:r.receipt,evidence:{kind:'writers-terminated',reference:'not RPC outcome'},verify:()=>true}),{code:'NATIVE_SEND_PROOF_REQUIRED'});
 await assert.rejects(()=>complete(f,r),{code:'MCP_RECEIPT_UNRESOLVED'});
});
test('settlement checks receipt identity request and generation, and is idempotent only for identical evidence',async()=>{
 const f=fixture(),r=await admitted(f);
 for(const extra of [{requestRef:'forged'},{generation:'open:2'},{identity:{...f.identity,epoch:2}}])await assert.rejects(()=>complete(f,r,extra),{code:'MCP_RECEIPT_MISMATCH'});
 await complete(f,r);await complete(f,r);
 await assert.rejects(()=>complete(f,r,{evidence:{kind:'rpc-error',httpStatus:200,rpcId:1}}),{code:'MCP_RECEIPT_MISMATCH'});
 assert.equal(nativeRunStatus(f.context)[0].result,'mcp-complete');
});
test('Paseo readiness requires both handshake responses from the bound run and generation',async()=>{
 const f=fixture(),binding={...f.identity,acpSessionId:f.identity.sessionId,nativeMcpLaunchContext:{runConfig:{id:'run-config'},openGeneration:'open:1'}};
 const handshake={kind:'rpc-result',httpStatus:200,rpcId:1,responseBytes:40};
 const record=async(rpcMethod,evidence,observed=false)=>{
  const requestRef=randomUUID(),lease=await begin(f,{rpcMethod,requestRef});
  if(observed)recordMcpObservation(f.directory,{...f.identity,requestRef,rpcMethod,handshake:true});
  await complete(f,{...lease,requestRef},{evidence});
 };
 assert.equal(paseoMcpReadiness(f.directory,binding),'pending');
 await record('initialize',handshake,true);assert.equal(paseoMcpReadiness(f.directory,binding),'pending');
 await record('tools/list',{kind:'rpc-error',httpStatus:200,rpcId:1,responseBytes:20});
 assert.equal(paseoMcpReadiness(f.directory,binding),'failed');
 await record('tools/list',handshake,true);assert.equal(paseoMcpReadiness(f.directory,binding),'ready');
 for(const change of [{runId:'next'},{epoch:2},{nativeMcpLaunchContext:{...binding.nativeMcpLaunchContext,openGeneration:'open:2'}}]){
  assert.equal(paseoMcpReadiness(f.directory,{...binding,...change}),'pending');
 }
 assert.equal(paseoMcpReadiness(f.directory,{...binding,nativeMcpLaunchContext:undefined}),'ready');
});
test('begin fails closed before disk for pending old generation and invalid upstream snapshots',async()=>{
 for(const state of ['pending','revoked']){const f=fixture();f.setCurrent({identity:f.identity,generation:1,state});await assert.rejects(()=>begin(f),{code:'MCP_RUN_REJECTED'});assert.deepEqual(nativeRunStatus(f.context),[]);}
 for(const generation of ['bad generation','',-1,NaN]){const f=fixture();f.setCurrent({identity:f.identity,generation,state:'committed'});await assert.rejects(()=>begin(f),{code:'MCP_RUN_REJECTED'});}
 for(const upstream of [{url:'https://example.com/mcp/agents',headers:{}},{url:'http://127.0.0.1/mcp/agents?callerAgentId=wrong',headers:{}},{url:'http://127.0.0.1/mcp/agents?callerAgentId=agent-one',headers:{Authorization:'a',authorization:'b'}}]){const g=fixture();g.options.getUpstreamSnapshot=()=>({generation:'open:1',upstream});g.adapter=createNativeMcpRunAdapter(g.options);await assert.rejects(()=>begin(g),{code:'MCP_UPSTREAM_UNAVAILABLE'});assert.deepEqual(nativeRunStatus(g.context),[]);}
});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const syntheticUpstream=()=>({url:'http://127.0.0.1:12345/mcp/agents?callerAgentId=agent-one',headers:{Authorization:'Bearer SYNTHETIC-UPSTREAM-SECRET'}});
test('async getters receive the same scoped lease and can read the real Windows private store under that lease',{skip:process.platform!=='win32'},async()=>{
 const f=fixture();fs.mkdirSync(f.directory,{recursive:true});const {createNativeMcpPrivateStore}=await import('../stage/terminal-chat/native-mcp-private-config.mjs');
 const store=await createNativeMcpPrivateStore({directory:f.directory,privateRoot:path.join(f.directory,'private')}),owner={agentId:f.identity.agentId,sessionId:f.identity.sessionId,generation:'open:1'},ref=await store.createUpstreamSnapshot({owner,upstream:syntheticUpstream()}),currentFile=path.join(f.directory,'current-open.json');
 fs.writeFileSync(currentFile,JSON.stringify({identity:f.identity,generation:'open:1',state:'committed'}));let savedLease,runReads=0,upstreamReads=0,notified=false;
 f.adapter=createNativeMcpRunAdapter({directory:f.directory,getRunSnapshot:(identity,{lease})=>{assertNativeRunLease(f.context,lease);if(savedLease)assert.equal(lease,savedLease);savedLease=lease;runReads++;return fs.promises.readFile(currentFile,'utf8').then(JSON.parse);},getUpstreamSnapshot:({identity,generation,lease})=>{assert.equal(lease,savedLease);assertNativeRunLease(f.context,lease);upstreamReads++;return store.locked.readUpstreamSnapshot(ref,{expectedOpen:owner,lease}).then(v=>({generation:v.owner.generation,upstream:v.upstream}));}});
 const requestRef=randomUUID(),r=await begin(f,{requestRef,onReceipt:()=>{notified=true;assertNativeRunLease(f.context,savedLease);assert.equal(nativeRunStatus(f.context).length,1);}});
 assert.equal(runReads,2);assert.equal(upstreamReads,1);assert.equal(notified,true);assert.equal(r.generation,'open:1');
 await assert.rejects(()=>store.locked.readUpstreamSnapshot(ref,{expectedOpen:owner,lease:savedLease}),{code:'NATIVE_RUN_LOCK_REQUIRED'});
 await complete(f,{...r,requestRef});await withNativeRunChange(f.context,()=>{});
});
test('synchronous getter compatibility includes the scoped lease and a final same-generation run read',async()=>{
 let f,lease,runReads=0;
 f=fixture({getRunSnapshot:(identity,context)=>{assertNativeRunLease(f.context,context.lease);if(lease)assert.equal(context.lease,lease);lease=context.lease;runReads++;return {identity,generation:'open:1',state:'committed'};},getUpstreamSnapshot:arg=>{assert.equal(arg.lease,lease);return {generation:arg.generation,upstream:syntheticUpstream()};}});
 const r=await admitted(f);assert.equal(runReads,2);await complete(f,r);
});
test('async snapshot errors missing values and changed generations create no new receipt and release the lease',async()=>{
 for(const mode of ['run-error','upstream-error','final-run-error','missing-run','missing-upstream','upstream-generation','final-generation','revoked','wrong-identity','final-identity']){
  let f,runReads=0,notified=0;
  f=fixture({getRunSnapshot:async identity=>{runReads++;await Promise.resolve();if(mode==='run-error'||mode==='final-run-error'&&runReads===2)throw Object.assign(Error('synthetic local read failure'),{code:'LOCAL_READ_FAILED'});if(mode==='missing-run')return null;return {identity:mode==='wrong-identity'||mode==='final-identity'&&runReads===2?{...identity,epoch:2}:identity,generation:mode==='final-generation'&&runReads===2?'open:2':'open:1',state:mode==='revoked'&&runReads===2?'revoked':'committed'};},getUpstreamSnapshot:async arg=>{await Promise.resolve();if(mode==='upstream-error')throw Object.assign(Error('synthetic local read failure'),{code:'LOCAL_READ_FAILED'});return mode==='missing-upstream'?null:{generation:mode==='upstream-generation'?'open:2':arg.generation,upstream:syntheticUpstream()};}});
  await assert.rejects(()=>begin(f,{onReceipt:()=>{notified++;}}),mode);assert.equal(notified,0);assert.deepEqual(nativeRunStatus(f.context),[]);await withNativeRunChange(f.context,()=>{});
 }
});
test('async upstream getter rejects a foreign opaque lease without persisting an admission',async()=>{
 let f;f=fixture({getUpstreamSnapshot:async arg=>{await Promise.resolve();assertNativeRunLease(f.context,Object.freeze({}));return {generation:arg.generation,upstream:syntheticUpstream()};}});
 await assert.rejects(()=>begin(f),{code:'NATIVE_RUN_LOCK_REQUIRED'});assert.deepEqual(nativeRunStatus(f.context),[]);await withNativeRunChange(f.context,()=>{});
});
test('abort during local async IO does not release the lease early or create an admission',async()=>{
 const entered=deferred(),release=deferred(),controller=new AbortController();let f,upstreamReads=0,notified=0,finished=false;
 f=fixture({getRunSnapshot:async(identity,{lease})=>{entered.resolve();await release.promise;assertNativeRunLease(f.context,lease);return {identity,generation:'open:1',state:'committed'};},getUpstreamSnapshot:arg=>{upstreamReads++;return {generation:arg.generation,upstream:syntheticUpstream()};}});
 const outcome=begin(f,{signal:controller.signal,onReceipt:()=>{notified++;}}).then(value=>({value}),error=>({error})).finally(()=>{finished=true;});
 try{await Promise.race([entered.promise,outcome.then(v=>{throw v.error??Error('begin returned before local read');})]);controller.abort();await assert.rejects(()=>withNativeRunChange(f.context,()=>{}, {waitMs:30}),/Terminal write lease busy/);assert.equal(finished,false);}finally{release.resolve();}
 const result=await outcome;assert.equal(result.error?.code,'MCP_RUN_REJECTED');assert.equal(upstreamReads,0);assert.equal(notified,0);assert.deepEqual(nativeRunStatus(f.context),[]);await withNativeRunChange(f.context,()=>{});
});
for(const phase of ['upstream','final-run'])test(`abort during ${phase} async read prevents persistence after that read completes`,async()=>{
 const entered=deferred(),release=deferred(),controller=new AbortController();let f,reads=0,notified=0;
 const pause=async lease=>{entered.resolve();await release.promise;assertNativeRunLease(f.context,lease);};
 f=fixture({getRunSnapshot:async(identity,{lease})=>{if(++reads===2&&phase==='final-run')await pause(lease);return {identity,generation:'open:1',state:'committed'};},getUpstreamSnapshot:async({generation,lease})=>{if(phase==='upstream')await pause(lease);return {generation,upstream:syntheticUpstream()};}});
 const outcome=begin(f,{signal:controller.signal,onReceipt:()=>{notified++;}}).then(value=>({value}),error=>({error}));
 try{await Promise.race([entered.promise,outcome.then(v=>{throw v.error??Error('begin returned before local read');})]);controller.abort();}finally{release.resolve();}
 const result=await outcome;assert.equal(result.error?.code,'MCP_RUN_REJECTED');assert.equal(notified,0);assert.deepEqual(nativeRunStatus(f.context),[]);await withNativeRunChange(f.context,()=>{});
});
test('begin owns the recovery lease throughout async reads and observes revocation before persistence',async()=>{
 const entered=deferred(),release=deferred();let f,state='committed',reads=0;
 f=fixture({getRunSnapshot:identity=>({identity,generation:'open:1',state}),getUpstreamSnapshot:async({generation,lease})=>{reads++;entered.resolve();await release.promise;assertNativeRunLease(f.context,lease);return {generation,upstream:syntheticUpstream()};}});
 const outcome=begin(f).then(value=>({value}),error=>({error}));
 try{await entered.promise;await assert.rejects(()=>withNativeRunChange(f.context,()=>{}, {waitMs:30}),/Terminal write lease busy/);state='revoked';}finally{release.resolve();}
 const result=await outcome;assert.equal(result.error?.code,'MCP_RUN_REJECTED');assert.equal(reads,1);assert.deepEqual(nativeRunStatus(f.context),[]);await withNativeRunChange(f.context,()=>{});
});
test('mutable run snapshot generation is copied before awaiting upstream IO and cannot silently renew authority',async()=>{
 let current;const f=fixture({getRunSnapshot:()=>current,getUpstreamSnapshot:async()=>{await Promise.resolve();current.generation='open:2';return {generation:'open:2',upstream:syntheticUpstream()};}});current={identity:{...f.identity},generation:'open:1',state:'committed'};
 await assert.rejects(()=>begin(f),{code:'MCP_UPSTREAM_UNAVAILABLE'});assert.deepEqual(nativeRunStatus(f.context),[]);
});
test('request and upstream snapshots are copied so mutation during final async read cannot change the admitted tuple or target',async()=>{
 let f,arg,reads=0;const snapshot={generation:'open:1',upstream:syntheticUpstream()},requestRef=randomUUID();
 f=fixture({getRunSnapshot:async identity=>{reads++;if(reads===2){await Promise.resolve();snapshot.upstream.url='http://example.invalid/mcp/agents';snapshot.upstream.headers.Authorization='CHANGED';arg.identity.runId='changed-run';arg.requestRef='changed-request';}return {identity,generation:'open:1',state:'committed'};},getUpstreamSnapshot:async()=>snapshot});
 arg={identity:{...f.identity},requestRef,httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>{}};
 const r={...await f.adapter.begin(arg),requestRef};assert.match(r.upstream.url,/127\.0\.0\.1/);assert.equal(r.upstream.headers.authorization,'Bearer SYNTHETIC-UPSTREAM-SECRET');assert.equal(nativeRunStatus(f.context)[0].runId,f.identity.runId);assert.equal(nativeRunStatus(f.context)[0].requestRef,requestRef);await complete(f,r);
});
for(const phase of ['upstream','final-run'])test(`activity revoked by settlement timeout during ${phase} await is rechecked immediately before new admission`,async()=>{
 const entered=deferred(),release=deferred();let f,block=false,runReads=0,notified=0;
 f=fixture({waitMs:30,getRunSnapshot:identity=>{if(block&&++runReads===2&&phase==='final-run'){entered.resolve();return release.promise.then(()=>({identity,generation:'open:1',state:'committed'}));}return {identity,generation:'open:1',state:'committed'};},getUpstreamSnapshot:arg=>{if(block&&phase==='upstream'){entered.resolve();return release.promise.then(()=>({generation:arg.generation,upstream:syntheticUpstream()}));}return {generation:arg.generation,upstream:syntheticUpstream()};}});
 const first=await admitted(f);block=true;const outcome=begin(f,{onReceipt:()=>{notified++;}}).then(value=>({value}),error=>({error}));
 try{await Promise.race([entered.promise,outcome.then(v=>{throw v.error??Error('begin returned before local read');})]);await assert.rejects(()=>complete(f,first),/Terminal write lease busy/);}finally{release.resolve();}
 const result=await outcome;assert.equal(result.error?.code,'MCP_RUN_UNRESOLVED');assert.equal(notified,0);assert.equal(nativeRunStatus(f.context).length,1);assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');await assert.rejects(()=>withNativeRunChange(f.context,()=>{}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
});
test('onReceipt throw or cancellation after durable begin leaves accessible unknown receipt',async()=>{
 const f=fixture();let seen;
 await assert.rejects(()=>begin(f,{onReceipt:r=>{seen=r;throw Error('callback failed');}}),e=>e.receipt===seen.receipt&&e.generation===seen.generation);
 assert.equal(nativeRunStatus(f.context)[0].phase,'unknown');await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
 const g=fixture(),controller=new AbortController();controller.abort();await assert.rejects(()=>begin(g,{signal:controller.signal}));assert.deepEqual(nativeRunStatus(g.context),[]);
 const h=fixture(),afterSave=new AbortController();let receipt;
 await assert.rejects(()=>begin(h,{signal:afterSave.signal,onReceipt:v=>{receipt=v;afterSave.abort();}}),e=>e.receipt===receipt.receipt&&e.generation===receipt.generation);assert.equal(nativeRunStatus(h.context)[0].phase,'unknown');
});
test('completion failure retains in-flight record, removes active proof and preserves a later unknown',async()=>{
 const f=fixture(),r=await admitted(f),rename=fs.renameSync;
 fs.renameSync=()=>{throw Object.assign(Error('synthetic write failure'),{code:'EIO'});};
 try{await assert.rejects(()=>complete(f,r),{code:'EIO'});}finally{fs.renameSync=rename;}
 assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
 await f.adapter.unknown({...r,identity:f.identity,reason:'COMPLETE_SETTLEMENT_FAILED'});assert.equal(nativeRunStatus(f.context)[0].phase,'unknown');
});
for(const methods of [['complete','unknown'],['complete'],['unknown']])test(`settlement lock timeout revokes activity after ${methods.join(' then ')} without clearing the durable request`,async()=>{
 const f=fixture({waitMs:30}),r=await admitted(f),release=await holdRecoveryInOtherScope(f),before=nativeRunStatus(f.context);
 try{for(const method of methods)await assert.rejects(()=>method==='complete'?complete(f,r):f.adapter.unknown({...r,identity:f.identity,reason:'TRANSPORT_SETTLEMENT_FAILED'}),/Terminal write lease busy/);}finally{await release();}
 assert.deepEqual(nativeRunStatus(f.context),before);assert.equal(before[0].phase,'in-flight');
 await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});assert.equal(nativeRunStatus(f.context).length,1);
 await assert.rejects(()=>withNativeRunChange(f.context,()=>{}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
});
test('a matching settlement that fails scoped lock acquisition also revokes activity before row matching',async()=>{
 const f=fixture(),r=await admitted(f);
 await withNativeRunLease(f.context,()=>assert.rejects(()=>complete(f,r),{code:'NATIVE_RUN_LOCK_REENTRY'}));
 assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
});
test('receipt read failure revokes matching activity even when the durable row cannot be inspected',async()=>{
 const f=fixture(),r=await admitted(f),file=path.join(f.directory,'native-send-receipts',f.identity.sessionId,r.receipt+'.json'),before=fs.readFileSync(file);
 fs.writeFileSync(file,'{');try{await assert.rejects(()=>complete(f,r),{code:'NATIVE_RUN_RECEIPT_CORRUPT'});}finally{fs.writeFileSync(file,before);}
 assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
});
test('failed settlement with any incorrect tuple cannot revoke either original active request',async()=>{
 const f=fixture({waitMs:30}),a=await admitted(f),b=await admitted(f),release=await holdRecoveryInOtherScope(f);
 const wrong=[{receipt:b.receipt},{receipt:randomUUID()},{requestRef:b.requestRef},{generation:'open:2'},{generation:0},{generation:'bad generation'},{requestRef:''},{identity:null},...['agentId','sessionId','runId','epoch'].map(key=>({identity:{...f.identity,[key]:key==='epoch'?2:key==='sessionId'?'terminal-other':'other'}}))];
 try{for(const extra of wrong){await assert.rejects(()=>complete(f,a,extra));await assert.rejects(()=>f.adapter.unknown({...a,identity:f.identity,reason:'WRONG_TUPLE',...extra}));}}finally{await release();}
 const c=await admitted(f);assert.equal(nativeRunStatus(f.context).length,3);
 await complete(f,a);await complete(f,b);await complete(f,c);await withNativeRunChange(f.context,()=>{});
});
test('receipt result metadata rejects invalid shapes and evidence never stores request body or upstream capability',async()=>{
 const f=fixture(),r=await admitted(f);
 for(const evidence of [{kind:'rpc-result',httpStatus:500},{kind:'notification-accepted',httpStatus:200},{kind:'not-forwarded',httpStatus:200},{kind:'rpc-result',httpStatus:200,prompt:'SECRET'}, {kind:'rpc-result',httpStatus:200,rpcId:{secret:true}}])await assert.rejects(()=>complete(f,r,{evidence}),{code:'MCP_EVIDENCE_INVALID'});
 await complete(f,r);assert.ok(!JSON.stringify(nativeRunStatus(f.context)).includes('SYNTHETIC'));
});
test('malformed persisted MCP completion cannot impersonate a settled CLI or erase the run-change fence',async()=>{
 const f=fixture(),r=await admitted(f),file=path.join(f.directory,'native-send-receipts',f.identity.sessionId,r.receipt+'.json'),row=JSON.parse(fs.readFileSync(file,'utf8'));
 for(const corrupt of [{...row,phase:'complete',result:'mcp-complete'},{...row,channel:undefined,phase:'complete',result:'mcp-complete'},{...row,generation:'invalid space'}]){fs.writeFileSync(file,JSON.stringify(corrupt));assert.throws(()=>nativeRunStatus(f.context),{code:'NATIVE_RUN_RECEIPT_CORRUPT'});}
});
test('locked operations require this async call context, not another task in the same live process',async()=>{
 const f=fixture();let lease,release,entered;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 const held=withNativeRunLease(f.context,async current=>{lease=current;assert.doesNotThrow(()=>assertNativeRunLease(f.context,current));entered();await gate;assert.doesNotThrow(()=>assertNativeRunLease(f.context,current));});
 await ready;assert.throws(()=>assertNativeRunLease(f.context,lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});release();await held;
 assert.throws(()=>assertNativeRunLease(f.context,lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});
 await withNativeRunChange(f.context,current=>assert.doesNotThrow(()=>assertNativeRunLease(f.context,current)));
});
test('opaque lease cannot be reactivated by escaped async descendants or used for another session or changed token',async()=>{
 const f=fixture();let escaped,release;const after=new Promise(r=>release=r);
 await withNativeRunLease(f.context,async lease=>{
  assert.ok(Object.isFrozen(lease));assert.deepEqual(Object.keys(lease),[]);
  assert.throws(()=>{lease.active=true;},TypeError);
  assert.throws(()=>assertNativeRunLease({...f.context,sessionId:'terminal-other'},lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});
  const file=path.join(f.directory,'terminal-writes','recovery-'+f.identity.sessionId+'.lock'),before=fs.readFileSync(file,'utf8');
  fs.writeFileSync(file,JSON.stringify({pid:process.pid,token:'forged'}));
  try{assert.throws(()=>assertNativeRunLease(f.context,lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});}finally{fs.writeFileSync(file,before);}
  escaped=new Promise((resolve,reject)=>setImmediate(async()=>{try{await after;assert.throws(()=>{lease.active=true;},TypeError);assert.throws(()=>assertNativeRunLease(f.context,lease),{code:'NATIVE_RUN_LOCK_REQUIRED'});resolve();}catch(e){reject(e);}}));
 });release();await escaped;
});
test('CLI overlap fails immediately with explicit unresolved code and never starts another official writer',async()=>{
 const f=fixture();await admitted(f);let started=false;const before=Date.now();
 await assert.rejects(()=>withNativeAdmissionRecord({...f.context,identity:f.identity,assertCurrent:()=>{}},()=>{started=true;return {kind:'admitted'};}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 assert.equal(started,false);assert.ok(Date.now()-before<1000);assert.equal(nativeRunStatus(f.context).length,1);
});

let transportModule;
async function realC(){
 if(!transportModule){fs.mkdirSync(root,{recursive:true});transportModule=loadFixedC(root);}
 return transportModule;
}
const listen=server=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port));});
function post(port,secret,id){
 const req=http.request({hostname:'127.0.0.1',port,path:'/native-mcp/abcdefghijk',method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'}});
 const result=new Promise((resolve,reject)=>{req.on('error',reject);req.on('response',res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString()}));});});result.catch(()=>{});
 req.end(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'synthetic'}}));return {req,result};
}
async function transportFixture(t,options={}){
 const f=fixture(options);let release,started,received=0;const entered=new Promise(r=>started=r),barrier=new Promise(r=>release=r);
 const upstream=http.createServer(async(req,res)=>{const chunks=[];for await(const c of req)chunks.push(c);const rpc=JSON.parse(Buffer.concat(chunks));received++;if(rpc.id===1){started();await barrier;}if(!res.destroyed)res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:rpc.id,result:{ok:true}}));});
 const upstreamPort=await listen(upstream);f.options.getUpstreamSnapshot=()=>({generation:'open:1',upstream:{url:`http://127.0.0.1:${upstreamPort}/mcp/agents?callerAgentId=agent-one`,headers:{Authorization:'Bearer SYNTHETIC-UPSTREAM-SECRET'}}});f.adapter=createNativeMcpRunAdapter(f.options);
 const {createNativeMcpTransport}=await realC(),secret='SYNTHETIC-LOCAL-RUN-SECRET-1234567890',transport=createNativeMcpTransport({routePath:'/native-mcp/abcdefghijk',secret,identity:f.identity,adapter:f.adapter}),local=http.createServer((req,res)=>{transport.handle(req,res).then(handled=>{if(!handled)res.writeHead(404).end();});}),port=await listen(local);
 let closeFailureExpected=false;
 t.after(async()=>{release();try{if(closeFailureExpected)await assert.rejects(()=>transport.close(),{code:'MCP_SETTLEMENT_FAILED'});else await transport.close();}finally{local.closeAllConnections();upstream.closeAllConnections();await Promise.all([new Promise(r=>local.close(r)),new Promise(r=>upstream.close(r))]);}});
 return {...f,port,secret,transport,entered,release,received:()=>received,expectCloseFailure:()=>{closeFailureExpected=true;}};
}
test('C actual transport + durable adapter allows same-run child report during long RPC while blocking takeover',async t=>{
 const f=await transportFixture(t),long=post(f.port,f.secret,1);await f.entered;
 await assert.rejects(()=>withNativeRunChange(f.context,()=>{}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
 const fast=await post(f.port,f.secret,2).result;assert.equal(fast.status,200);assert.equal(JSON.parse(fast.body).id,2);assert.equal(f.received(),2);
 f.release();assert.equal((await long.result).status,200);
 // HTTP end can precede the asynchronous durable settlement by one microtask.
 for(let i=0;i<100&&nativeRunStatus(f.context).some(r=>r.phase!=='complete');i++)await new Promise(r=>setTimeout(r,5));
 assert.equal(nativeRunStatus(f.context).length,2);assert.ok(nativeRunStatus(f.context).every(r=>r.phase==='complete'));await withNativeRunChange(f.context,()=>{});
});
test('C actual transport close persists unknown and restart cannot erase or replay the live HTTP outcome',async t=>{
 const f=await transportFixture(t),long=post(f.port,f.secret,1);await f.entered;await f.transport.close();await assert.rejects(()=>long.result);
 assert.equal(nativeRunStatus(f.context)[0].phase,'unknown');assert.equal(f.received(),1);
 await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});await assert.rejects(()=>withNativeRunChange(f.context,()=>{}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
});
test('C close settlement failure reports MCP_SETTLEMENT_FAILED and retains the durable receipt',async t=>{
 const f=await transportFixture(t),long=post(f.port,f.secret,1);await f.entered;const rename=fs.renameSync;
 fs.renameSync=()=>{throw Object.assign(Error('synthetic unavailable receipt storage'),{code:'EIO'});};
 try{await assert.rejects(()=>f.transport.close(),{code:'MCP_SETTLEMENT_FAILED'});f.expectCloseFailure();}finally{fs.renameSync=rename;}
 await assert.rejects(()=>long.result);assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');
 await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});
 // close remembers its failed settlement; the independent server cleanup in
 // this fixture still needs to run, without claiming that it was reconciled.
 await f.adapter.unknown({...nativeRunStatus(f.context)[0],receipt:nativeRunStatus(f.context)[0].attemptId,identity:f.identity,reason:'EXPLICIT_TEST_STORAGE_RESTORED'});
});
test('C close settlement lock timeout retains receipt and prevents subsequent admission after the unrelated lock releases',async t=>{
 const f=await transportFixture(t,{waitMs:30}),long=post(f.port,f.secret,1);await f.entered;
 const release=await holdRecoveryInOtherScope(f),before=nativeRunStatus(f.context);
 try{await assert.rejects(()=>f.transport.close(),{code:'MCP_SETTLEMENT_FAILED'});f.expectCloseFailure();}finally{await release();}
 await assert.rejects(()=>long.result);assert.deepEqual(nativeRunStatus(f.context),before);assert.equal(before[0].phase,'in-flight');
 await assert.rejects(()=>begin(f),{code:'MCP_RUN_UNRESOLVED'});assert.equal(nativeRunStatus(f.context).length,1);assert.equal(f.received(),1);
});
