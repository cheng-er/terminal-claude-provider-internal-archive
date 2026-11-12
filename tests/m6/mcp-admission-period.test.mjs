import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {createNativeMcpRunAdapter,nativeRunStatus,withNativeRunLease} from '../../stage/terminal-chat/native-run-guard.mjs';
import {createNativeMcpTransport} from '../../stage/terminal-chat/native-mcp-transport.mjs';
import {createMcpAdmissionAdapter} from '../../stage/terminal-chat/native-mcp-admission.mjs';
const identity=Object.freeze({agentId:'actor',sessionId:'terminal-period',runId:'run',epoch:1});
async function fixture(waitMs=0){
 const directory=path.resolve('artifacts/m6/mcp-period-'+randomUUID());await fs.mkdir(directory,{recursive:true});let period={signal:new AbortController().signal};
 const adapter=createNativeMcpRunAdapter({directory,waitMs,getRunSnapshot:()=>({identity,state:'committed',generation:'formal'}),getUpstreamSnapshot:()=>({generation:'formal',upstream:{url:'http://127.0.0.1:1/mcp/agents?callerAgentId=actor',headers:{}}})});
 const args={identity,requestRef:randomUUID(),httpMethod:'POST',rpcMethod:'tools/list',signal:new AbortController().signal,onReceipt(){}};
 return {directory,adapter,args,get:()=>period,replace:()=>{period={signal:new AbortController().signal};},revoke:()=>{period=null;}};
}
test('a current period admits and settles through the real guard',async()=>{
 const f=await fixture(),adapter=createMcpAdmissionAdapter({adapter:f.adapter,getAuthority:f.get}),receipt=await adapter.begin(f.args);
 await adapter.complete({...f.args,...receipt,evidence:{kind:'rpc-result',httpStatus:200,rpcId:1}});assert.equal(nativeRunStatus({directory:f.directory,sessionId:identity.sessionId})[0].phase,'complete');
});
test('an aborted period before begin cannot leave a receipt',async()=>{
 const f=await fixture(),controller=new AbortController();controller.abort();const adapter=createMcpAdmissionAdapter({adapter:f.adapter,getAuthority:()=>({signal:controller.signal})});
 await assert.rejects(adapter.begin(f.args),e=>e.code==='MCP_UPSTREAM_UNAVAILABLE');assert.equal(nativeRunStatus({directory:f.directory,sessionId:identity.sessionId}).length,0);
});
test('revocation while waiting for the real lease cannot write a new receipt',async()=>{
 const f=await fixture(1000),controller=new AbortController(),period={signal:controller.signal};let release,entered;
 const held=new Promise(resolve=>entered=resolve),locked=withNativeRunLease({directory:f.directory,sessionId:identity.sessionId},async()=>{entered();await new Promise(resolve=>release=resolve);});await held;
 const adapter=createMcpAdmissionAdapter({adapter:f.adapter,getAuthority:()=>period}),pending=adapter.begin(f.args);controller.abort();release();
 await assert.rejects(pending);await locked;assert.equal(nativeRunStatus({directory:f.directory,sessionId:identity.sessionId}).length,0);
});
for(const mode of ['revoke','replace'])test('a '+mode+' between durable begin and handoff returns the exact receipt',async()=>{
 const f=await fixture();let original;
 const adapter=createMcpAdmissionAdapter({adapter:{...f.adapter,async begin(a){original=await f.adapter.begin(a);f[mode]();return original;}},getAuthority:f.get});
 await assert.rejects(adapter.begin(f.args),e=>e.code==='MCP_UPSTREAM_UNAVAILABLE'&&e.receipt===original.receipt&&e.generation===original.generation);
 const rows=nativeRunStatus({directory:f.directory,sessionId:identity.sessionId});assert.equal(rows[0].attemptId,original.receipt);assert.equal(rows[0].phase,'in-flight');
 await adapter.unknown({...f.args,...original,reason:'PERIOD_REVOKED'});assert.equal(nativeRunStatus({directory:f.directory,sessionId:identity.sessionId})[0].phase,'unknown');
});
test('a failed final authority read still carries the exact durable receipt to settlement',async()=>{
 const f=await fixture();let reads=0;
 const adapter=createMcpAdmissionAdapter({adapter:f.adapter,getAuthority:()=>{if(++reads>1)throw Error('injected authority read failure');return f.get();}});
 let failed;try{await adapter.begin(f.args);}catch(error){failed=error;}assert.equal(failed?.code,'MCP_UPSTREAM_UNAVAILABLE');
 const [row]=nativeRunStatus({directory:f.directory,sessionId:identity.sessionId});assert.equal(failed.receipt,row.attemptId);assert.equal(failed.generation,row.generation);await adapter.unknown({...f.args,receipt:failed.receipt,generation:failed.generation,reason:'AUTHORITY_READ_FAILED'});
});
test('real transport retains the durable receipt if revocation settlement cannot write',async t=>{
 const f=await fixture();let completeCalls=0,unknownCalls=0;
 const adapter=createMcpAdmissionAdapter({adapter:{...f.adapter,async begin(a){const result=await f.adapter.begin(a);f.revoke();return result;},async complete(a){completeCalls++;return f.adapter.complete(a);},async unknown(){unknownCalls++;throw Error('injected unavailable settlement');}},getAuthority:f.get});
 const routePath='/native-mcp/period-test',secret='synthetic-'+randomUUID(),transport=createNativeMcpTransport({routePath,secret,identity,adapter});
 const server=http.createServer((req,res)=>void transport.handle(req,res));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await assert.rejects(transport.close(),e=>e.code==='MCP_SETTLEMENT_FAILED');await new Promise(resolve=>server.close(resolve));});
 const response=await fetch('http://127.0.0.1:'+server.address().port+routePath,{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});await response.text();
 assert.equal(response.status,503);assert.equal(completeCalls,0);assert.equal(unknownCalls,1);const rows=nativeRunStatus({directory:f.directory,sessionId:identity.sessionId});assert.equal(rows.length,1);assert.equal(rows[0].phase,'in-flight');
});
