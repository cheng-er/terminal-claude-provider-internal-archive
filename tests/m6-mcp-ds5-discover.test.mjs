import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {makeHttpsCoordinator} from './m6-mcp-https-coordinator-fixture.mjs';
import {nativeRunStatus} from '../stage/terminal-chat/native-run-guard.mjs';

async function ready(t){
 const h=await makeHttpsCoordinator(t,{discoverMode:'real-daemon'}),first=await h.formal();
 let binding=await h.accept({agentId:'actor',acpSessionId:h.sid,state:'new',epoch:0},first.intent);
 binding={...binding,runId:'ds5-discover-'+randomUUID(),epoch:1,state:'starting'};
 binding.nativeMcpLaunchContext=await h.prepare(binding);await h.commit(binding);
 const ref=binding.nativeMcpLaunchContext.runConfig,owner={agentId:'actor',sessionId:h.sid,runId:binding.runId,epoch:binding.epoch,generation:ref.generation},auth=await h.authFor(ref,binding);
 return {h,ref,owner,auth};
}

test('T1 discover is forwarded without the unsupported client protocol header, then initialize/tools succeed',async t=>{
 const {h,ref,owner,auth}=await ready(t);
 const discover=await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,method:'POST',headers:{'mcp-protocol-version':'2026-07-28'},body:JSON.stringify({jsonrpc:'2.0',id:'discover-1',method:'server/discover',params:{_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}})});
 assert.equal(discover.status,200,discover.body);assert.match(discover.body,/"code":-32601/);
 const rows=nativeRunStatus({directory:h.directory,sessionId:h.sid});
 assert(rows.some(row=>row.rpcMethod==='server/discover'&&row.phase==='complete'&&row.result==='mcp-complete'),JSON.stringify(rows));
 assert(!rows.some(row=>row.phase==='unknown'),JSON.stringify(rows));
 const initialize=await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,method:'POST',headers:{'mcp-protocol-version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'ds5',version:'1'}}})});
 assert.equal(initialize.status,200,initialize.body);
 const listed=await h.httpsRequest({routePath:auth.routePath,secret:auth.secret,method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})});
 assert.equal(listed.status,200,listed.body);
 const requests=h.upstreamRequests();assert(requests.some(row=>row.rpcMethod==='server/discover'&&row.protocolVersion===null),JSON.stringify(requests));assert(requests.some(row=>row.rpcMethod==='initialize'&&row.protocolVersion==='2025-11-25'),JSON.stringify(requests));
 assert.equal(ref.generation,owner.generation);
});
