import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {makeHttpsCoordinator} from './m6-mcp-https-coordinator-fixture.mjs';
import {recoveryLease} from '../stage/terminal-chat/recovery-access.mjs';

async function ready(t,options={}){
 const h=await makeHttpsCoordinator(t,options),first=await h.formal();
 let binding=await h.accept({agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0},first.intent);
 binding={...binding,runId:'ds5-'+randomUUID(),epoch:1,state:'starting'};
 binding.nativeMcpLaunchContext=await h.prepare(binding);await h.commit(binding);
 const ref=binding.nativeMcpLaunchContext.runConfig,owner={agentId:'actor',sessionId:h.sid,runId:binding.runId,epoch:binding.epoch,generation:ref.generation},auth=await h.authFor(ref,binding);
 return {h,binding,ref,owner,auth,intent:first.intent};
}
const tools=(id=1,headers={})=>({body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/list'}),headers});

test('T2a a cached run is rejected immediately after the run config is revoked',async t=>{
 const {h,ref,owner,auth}=await ready(t);const body=tools().body;
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,200);
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,200);
 await recoveryLease(h.directory,h.sid,lease=>h.mcp.store.locked.revoke(ref,{expectedOwner:owner,lease}));
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,503);
});

test('T2b a cached route is rejected immediately after the coordinator lock token is replaced',async t=>{
 const {h,ref,owner,auth}=await ready(t);const body=tools().body;
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,200);
 const before=h.upstreamHits();await fs.writeFile(h.lock,JSON.stringify({pid:process.pid,token:randomUUID()}));
 const start=process.hrtime.bigint();await h.mcp.store.verifyRunConfig(ref,{expectedOwner:owner,https:{origin:h.tlsState.origin,tlsRef:h.tlsRef}});const fullVerifyMs=Number(process.hrtime.bigint()-start)/1e6;
 assert(fullVerifyMs>=300,`lock change should force full ACL verification, got ${fullVerifyMs.toFixed(2)}ms`);
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,503);assert.equal(h.upstreamHits(),before);
 t.diagnostic(JSON.stringify({fullVerifyMs}));
});

test('T2c a cached run is revalidated after the config file identity changes',async t=>{
 const {h,ref,auth}=await ready(t);const body=tools().body,config=path.join(h.f.privateRoot,ref.id,'config.json'),original=await fs.readFile(config,'utf8');
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,200);
 await fs.writeFile(config,original.replace('"type":"http"','"type":"corrupt"'));
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,503);
 await fs.writeFile(config,original);
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,200);
});

test('T2d ACL-only change either changes identity and is revalidated or is documented as same-SID boundary',async t=>{
 const {h,ref,auth}=await ready(t);const body=tools().body,config=path.join(h.f.privateRoot,ref.id,'config.json');
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,200);
 const before=fsSync.statSync(config,{bigint:true});
 execFileSync('icacls',[config,'/grant','*S-1-1-0:(R)'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 const after=fsSync.statSync(config,{bigint:true}),changed=before.ctimeMs!==after.ctimeMs||before.mtimeMs!==after.mtimeMs||before.size!==after.size;
 const status=(await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status;
 t.diagnostic(JSON.stringify({ctimeBefore:String(before.ctimeMs),ctimeAfter:String(after.ctimeMs),mtimeBefore:String(before.mtimeMs),mtimeAfter:String(after.mtimeMs),sizeBefore:String(before.size),sizeAfter:String(after.size),identityChanged:changed,status}));
 if(changed)assert.equal(status,503);else assert.equal(status,200);
});

test('T2e cache-hit race: ACL change after key sampling but before content read rejects',async t=>{
 const {h,ref,owner}=await ready(t);const file=path.join(h.f.privateRoot,ref.id,'config.json'),opts={expectedOwner:owner,https:{origin:h.tlsState.origin,tlsRef:h.tlsRef}};
 await h.mcp.store.verifyRunConfig(ref,opts);
 const original=fsSync.readFileSync;let reads=0,triggered=false;
 fsSync.readFileSync=function(p,...args){if(String(p)===path.join(h.f.privateRoot,ref.id,'record.json')&&++reads===3){execFileSync('icacls',[file,'/grant','*S-1-1-0:(R)'],{windowsHide:true,stdio:'pipe'});triggered=true;}return original.call(this,p,...args);};
 let accepted=false,error;try{await h.mcp.store.verifyRunConfig(ref,opts);accepted=true;}catch(e){error=e.code;}finally{fsSync.readFileSync=original;}
 let nextRejected=false;try{await h.mcp.store.verifyRunConfig(ref,opts);}catch{nextRejected=true;}
 t.diagnostic(JSON.stringify({triggered,accepted,error,nextRejected}));assert(triggered);assert(nextRejected);assert.equal(accepted,false,'cached ACL proof authorized content sampled from a different file identity');
});

test('T2f cache-fill race: ACL change after full ACL verification before the after-identity sample rejects',async t=>{
 const {h,ref,owner}=await ready(t);const file=path.join(h.f.privateRoot,ref.id,'config.json'),opts={expectedOwner:owner,https:{origin:h.tlsState.origin,tlsRef:h.tlsRef}};
 fsSync.utimesSync(file,new Date(Date.now()-5000),new Date(Date.now()-5000));
 const original=fsSync.statSync;let stats=0,triggered=false;
 fsSync.statSync=function(p,...args){if(String(p)===file&&++stats===3){execFileSync('icacls',[file,'/grant','*S-1-1-0:(R)'],{windowsHide:true,stdio:'pipe'});triggered=true;}return original.call(this,p,...args);};
 let accepted=false,error;try{await h.mcp.store.verifyRunConfig(ref,opts);accepted=true;}catch(e){error=e.code;}finally{fsSync.statSync=original;}
 t.diagnostic(JSON.stringify({triggered,accepted,error}));assert(triggered);assert.equal(accepted,false,'full ACL verification accepted a file identity that changed before cache fill');
});

test('T3 warm admission p95 is at most 300ms',{timeout:120000},async t=>{
 const {h,auth,ref,owner,intent}=await ready(t);const body=tools().body;
 assert.equal((await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body})).status,200);
 const verifyStart=process.hrtime.bigint();await h.mcp.store.verifyRunConfig(ref,{expectedOwner:owner,https:{origin:h.tlsState.origin,tlsRef:h.tlsRef}});const verifyMs=Number(process.hrtime.bigint()-verifyStart)/1e6;
 const upstreamStart=process.hrtime.bigint();await h.mcp.store.readUpstreamSnapshot(intent.nativeMcpOpen.ref,{expectedOpen:{agentId:'actor',sessionId:h.sid,generation:intent.nativeMcpOpen.generation}});const upstreamMs=Number(process.hrtime.bigint()-upstreamStart)/1e6;
 const samples=[];
 for(let i=0;i<20;i++){const start=process.hrtime.bigint();const response=await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,body:JSON.stringify({jsonrpc:'2.0',id:i+10,method:'tools/list'})});const ms=Number(process.hrtime.bigint()-start)/1e6;assert.equal(response.status,200,response.body);samples.push(ms);}
 const sorted=[...samples].sort((a,b)=>a-b),p95=sorted[Math.ceil(sorted.length*0.95)-1],p50=sorted[Math.floor(sorted.length/2)];
 t.diagnostic(JSON.stringify({samples,p50,p95,verifyMs,upstreamMs}));console.log(JSON.stringify({t3:'warm HTTPS route admission',samples,p50,p95,verifyMs,upstreamMs}));
 assert(p95<=300,`p95 ${p95.toFixed(2)}ms > 300ms: ${JSON.stringify(samples)}`);
});
