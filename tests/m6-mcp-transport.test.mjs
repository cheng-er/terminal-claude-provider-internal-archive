import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomInt} from 'node:crypto';
import {createNativeMcpTransport} from '../stage/terminal-chat/native-mcp-transport.mjs';

const localSecret='SYNTHETIC-LOCAL-SECRET-01234567890123456789',upperSecret='SYNTHETIC-UPSTREAM-SECRET';
const identity={agentId:'agent-1',sessionId:'terminal-session-1',runId:'run-1',epoch:1};
const routePath='/native-mcp/synthetic-run-1';
const rpc=(id=1)=>JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'synthetic',arguments:{text:'synthetic'}}});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const testWaitMs=15000;
async function waitFor(promise,label,onTimeout=()=>{}){
 let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>{try{onTimeout();}catch(error){reject(error);return;}reject(Error('Synthetic test deadline: '+label));},testWaitMs);})]);}finally{clearTimeout(timer);}
}
function waitEvent(emitter,event,label){
 return new Promise((resolve,reject)=>{
  const cleanup=()=>{clearTimeout(timer);emitter.off(event,ready);emitter.off('error',error);emitter.off('close',closed);};
  const ready=()=>{cleanup();resolve();},error=e=>{cleanup();reject(e);},closed=()=>error(Error('Synthetic stream closed before '+label));
  const timer=setTimeout(()=>{error(Error('Synthetic test deadline: '+label));emitter.destroy();},testWaitMs);
  emitter.once(event,ready);emitter.once('error',error);emitter.once('close',closed);
 });
}
function closeServer(server){return new Promise((resolve,reject)=>server.close(error=>{if(error&&error.code!=='ERR_SERVER_NOT_RUNNING')reject(error);else resolve();}));}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function listenRandom(server,label){
 for(let i=0;i<30;i++)try{await new Promise((resolve,reject)=>{
  const cleanup=()=>{clearTimeout(timer);server.off('error',error);server.off('listening',ready);};
  const error=e=>{cleanup();reject(e);},ready=()=>{cleanup();resolve();};
  const timer=setTimeout(()=>error(Error('Synthetic test deadline: '+label)),testWaitMs);
  server.once('error',error);server.once('listening',ready);
  try{server.listen(randomInt(49152,65536),'127.0.0.1');}catch(e){error(e);}
 });return;}catch(e){if(e.code!=='EADDRINUSE')throw e;}
 throw Error('Synthetic loopback port unavailable');
}
async function fixture(t,{upstream,adapter:hooks={},options={}}={}){
 const calls=[],events=[],receipts=new Map(),logs=[],state={current:true,pending:false,generation:1,lock:false};
 const servers=[],sockets=new Set(),clients=new Set();let transport;
 const ownServer=server=>{servers.push(server);server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});return server;};
 // Registered before any listener or transport construction can fail.
 t.after(async()=>{
  for(const client of clients)client.destroy();for(const socket of sockets)socket.destroy();
  const closing=servers.map(server=>{server.closeAllConnections();return closeServer(server);});
  if(transport)closing.push(transport.close().catch(e=>{if(!hooks.expectedCloseFailure)throw e;assert.equal(e.code,'MCP_SETTLEMENT_FAILED');}));
  const results=await waitFor(Promise.allSettled(closing),'fixture cleanup',()=>{for(const socket of sockets)socket.destroy();for(const server of servers)server.closeAllConnections();});
  const failures=results.filter(r=>r.status==='rejected').map(r=>r.reason);if(failures.length)throw new AggregateError(failures,'Synthetic fixture cleanup failed');
 });
 const upper=ownServer(http.createServer(async(req,res)=>{calls.push({url:req.url,headers:req.headers,lock:state.lock});let body='';for await(const c of req)body+=c;const message=body?JSON.parse(body):null;
  if(upstream)await upstream(req,res,message,state);else{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:message.id,result:{ok:true}}));}
 }));await listenRandom(upper,'upper listener');
 const upstreamUrl=`http://127.0.0.1:${upper.address().port}/mcp/agents?callerAgentId=agent-1`;
 const adapter={async begin(context){events.push('begin');state.lock=true;try{
  assert.equal(context.httpMethod==='POST'?typeof context.rpcMethod==='string':context.rpcMethod===null,true);
  if(!state.current||state.pending)throw Object.assign(Error('private rejection '+upstreamUrl),{code:'MCP_RUN_REJECTED'});
  if([...receipts.values()].some(r=>r.phase==='unknown'))throw Object.assign(Error('unresolved'),{code:'MCP_RUN_UNRESOLVED'});
  const receipt={ref:context.requestRef},generation=state.generation;receipts.set(receipt,{phase:'in-flight',generation});if(!hooks.skipReceiptNotification)context.onReceipt({receipt,generation});
  if(hooks.begin)await hooks.begin(context,{receipt,generation,upstreamUrl,state});
  return {receipt,generation,upstream:{url:hooks.url??upstreamUrl,headers:{Authorization:'Bearer '+upperSecret,...hooks.headers}}};
 }finally{state.lock=false;}},
 async complete(context){events.push('complete');if(hooks.complete)await hooks.complete(context);receipts.get(context.receipt).phase='complete';receipts.get(context.receipt).evidence=context.evidence;},
 async unknown(context){events.push('unknown');if(hooks.unknown)await hooks.unknown(context);receipts.get(context.receipt).phase='unknown';receipts.get(context.receipt).reason=context.reason;}};
 transport=createNativeMcpTransport({routePath,secret:localSecret,identity,adapter,log:(...data)=>logs.push(data),...options});
 const lower=ownServer(http.createServer((req,res)=>{void transport.handle(req,res).then(handled=>{if(!handled&&!res.destroyed)res.writeHead(404).end();});}));await listenRandom(lower,'lower listener');
 const request=({method='POST',body=rpc(),headers={},path=routePath,pauseResponse=0}={})=>{
  let req,resume;const pending=new Promise((resolve,reject)=>{
   req=http.request({host:'127.0.0.1',port:lower.address().port,path,method,headers:{Authorization:'Bearer '+localSecret,'Content-Type':'application/json',...headers}},res=>{const chunks=[];if(pauseResponse){res.pause();resume=setTimeout(()=>res.resume(),pauseResponse);}res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}));res.on('error',reject);res.on('close',()=>{if(!res.complete)reject(Error('Synthetic response closed before end'));});});clients.add(req);req.once('close',()=>clients.delete(req));req.on('error',reject);req.end(body);
  });return waitFor(pending,'HTTP '+method,()=>req.destroy()).finally(()=>clearTimeout(resume));
 };
 const settled=async()=>{const deadline=Date.now()+testWaitMs;while([...receipts.values()].some(r=>r.phase==='in-flight')){if(Date.now()>=deadline)throw Error('Synthetic test deadline: receipt settlement');await pause(5);}};
 const changeGeneration=next=>{if([...receipts.values()].some(r=>r.phase!=='complete'))throw Error('MCP_RUN_UNRESOLVED');state.generation=next;};
 return {transport,upper,lower,request,settled,state,calls,events,receipts,logs,upstreamUrl,changeGeneration};
}
test('real HTTP preserves RPC id/status and uses only trusted credentials after lock release',async t=>{
 const f=await fixture(t),r=await f.request({body:rpc('string-id')});await f.settled();assert.equal(r.status,200);assert.equal(JSON.parse(r.body).id,'string-id');assert.equal(f.calls[0].headers.authorization,'Bearer '+upperSecret);assert.equal(f.calls[0].lock,false);assert.deepEqual(f.events,['begin','complete']);assert.equal([...f.receipts.values()][0].evidence.kind,'rpc-result');
});
for(const [name,opts,status] of [
 ['host',{headers:{Host:'evil.example'}},403],['origin',{headers:{Origin:'https://evil.example'}},403],['secret',{headers:{Authorization:'Bearer wrong'}},401],
 ['caller query',{path:routePath+'?callerAgentId=other'},400],['upstream query',{path:routePath+'?upstream=http://example.com'},400],
 ['caller header',{headers:{'X-Caller-Agent-Id':'other'}},400],['address header',{headers:{'X-Upstream-Url':'http://example.com'}},400],['authorization override',{headers:{'X-Upstream-Authorization':'Bearer other'}},400],
 ['session id',{headers:{'Mcp-Session-Id':'old'}},400],['resume id',{headers:{'Last-Event-ID':'old'}},400],
])test(name+' is rejected without upstream traffic',async t=>{const f=await fixture(t);assert.equal((await f.request(opts)).status,status);assert.equal(f.calls.length,0);});
for(const mode of ['old','pending'])test(mode+' run remains rejected on each request',async t=>{const f=await fixture(t);if(mode==='old')f.state.current=false;else f.state.pending=true;assert.equal((await f.request()).status,403);assert.equal(f.calls.length,0);});
for(const method of ['GET','DELETE'])test(method+' returns stateless 405 with no upstream session',async t=>{const f=await fixture(t);const r=await f.request({method,body:''});await f.settled();assert.equal(r.status,405);assert.equal(f.calls.length,0);assert.equal([...f.receipts.values()][0].evidence.kind,'not-forwarded');});
test('trusted upstream caller mismatch is rejected without a network request',async t=>{const f=await fixture(t,{adapter:{url:'http://127.0.0.1:1/mcp/agents?callerAgentId=other'}});assert.equal((await f.request()).status,503);await f.settled();assert.equal(f.calls.length,0);assert.equal([...f.receipts.values()][0].phase,'unknown');});
test('SSE frames survive chunk splits, notification order and UTF8 boundaries',async t=>{
 const bytes=Buffer.from('event: message\ndata: '+JSON.stringify({jsonrpc:'2.0',method:'notifications/progress',params:{text:'你好'}})+'\n\ndata: '+JSON.stringify({jsonrpc:'2.0',id:1,result:{ok:true}})+'\n\n');
 const f=await fixture(t,{upstream:async(req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});for(let i=0;i<bytes.length;i+=7){res.write(bytes.subarray(i,i+7));await pause(1);}res.end();}}),r=await f.request();await f.settled();assert.equal(r.body,bytes.toString());assert.equal([...f.receipts.values()][0].phase,'complete');
});
test('large SSE uses real backpressure and does not retain a run lock for its lifetime',async t=>{
 let drained=0;const size=2*1024*1024,expected='data: '+JSON.stringify({jsonrpc:'2.0',id:1,result:{padding:'x'.repeat(size)}})+'\n\n';
 const f=await fixture(t,{upstream:async(req,res,msg,state)=>{assert.equal(state.lock,false);res.writeHead(200,{'content-type':'text/event-stream'});if(!res.write(expected)){await waitEvent(res,'drain','upstream drain');drained++;}res.end();}});const r=await f.request({pauseResponse:60});await f.settled();assert.equal(r.body,expected);assert.ok(drained>0);assert.equal([...f.receipts.values()][0].phase,'complete');
});
for(const [name,body,type,status] of [
 ['mismatched id',JSON.stringify({jsonrpc:'2.0',id:2,result:{}}),'application/json',200],
 ['SSE truncated frame','data: '+JSON.stringify({jsonrpc:'2.0',id:1,result:{}}),'text/event-stream',200],
 ['SSE wrong id','data: '+JSON.stringify({jsonrpc:'2.0',id:3,result:{}})+'\n\n','text/event-stream',200],
 ['401',JSON.stringify({error:'Unauthorized'}),'application/json',401],['503',JSON.stringify({error:'unavailable'}),'application/json',503],
])test(name+' retains unknown rather than pretending terminal completion',async t=>{const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(status,{'content-type':type}).end(body)});const r=await f.request();await f.settled();assert.equal(r.status,status);assert.equal([...f.receipts.values()][0].phase,'unknown');assert.equal(f.calls.length,1);});
test('notification 202 is transport acceptance, not a fabricated RPC/tool result',async t=>{const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(202).end()});assert.equal((await f.request({body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})})).status,202);await f.settled();assert.equal([...f.receipts.values()][0].evidence.kind,'notification-accepted');});
test('matched JSON-RPC error is a terminal error, never a retry instruction',async t=>{const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:1,error:{code:-32602,message:'synthetic'}}))});await f.request();await f.settled();assert.equal([...f.receipts.values()][0].evidence.kind,'rpc-error');assert.equal(f.calls.length,1);});
test('redirect is not followed and does not disclose Location',async t=>{const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(307,{Location:'http://127.0.0.1:1/private'}).end()});const r=await f.request();await f.settled();assert.equal(r.status,502);assert.equal(r.headers.location,undefined);assert.equal(f.calls.length,1);assert.equal([...f.receipts.values()][0].phase,'unknown');});
test('upstream session id is rejected rather than carried into another generation',async t=>{const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(200,{'content-type':'application/json','Mcp-Session-Id':'unsupported'}).end('{}')});assert.equal((await f.request()).status,502);await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');});
test('begin receipt survives an exception and logs never contain network errors/secrets',async t=>{const f=await fixture(t,{adapter:{begin:async()=>{throw Error('private '+upperSecret+' http://private.invalid');}}});assert.equal((await f.request()).status,503);await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');assert.equal(f.calls.length,0);assert.ok(!JSON.stringify(f.logs).includes(upperSecret));assert.ok(!JSON.stringify(f.logs).includes('private.invalid'));});
test('a failed unknown write preserves the original in-flight receipt',async t=>{const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(200,{'content-type':'application/json'}).end('{}'),adapter:{expectedCloseFailure:true,unknown:async()=>{throw Error(localSecret);}}});await f.request();await assert.rejects(waitFor(f.transport.close(),'close failed settlement'),{code:'MCP_SETTLEMENT_FAILED'});assert.equal([...f.receipts.values()][0].phase,'in-flight');assert.deepEqual(f.events,['begin','unknown']);assert.ok(f.logs.some(row=>JSON.stringify(row).includes('SETTLEMENT_FAILED')));assert.ok(!JSON.stringify(f.logs).includes(localSecret));});
test('downstream abort before begin returns still settles every persisted receipt unknown',async t=>{
 const gate=deferred(),started=deferred();const f=await fixture(t,{adapter:{begin:async()=>{started.resolve();await gate.promise;}}});
 try{const client=http.request({host:'127.0.0.1',port:f.lower.address().port,path:routePath,method:'POST',headers:{Authorization:'Bearer '+localSecret,'Content-Type':'application/json'}});client.on('error',()=>{});client.end(rpc());await waitFor(started.promise,'begin started');client.destroy();await pause(10);gate.resolve();await f.settled();assert.equal(f.calls.length,0);assert.equal([...f.receipts.values()][0].phase,'unknown');}finally{gate.resolve();}
});
test('handler close during begin cannot forget a receipt or start upstream traffic',async t=>{
 const gate=deferred(),started=deferred();const f=await fixture(t,{adapter:{begin:async()=>{started.resolve();await gate.promise;}}});try{const client=f.request().catch(()=>null);await waitFor(started.promise,'begin started');const closed=f.transport.close();gate.resolve();await waitFor(closed,'close during begin');await client;assert.equal(f.calls.length,0);assert.equal([...f.receipts.values()][0].phase,'unknown');}finally{gate.resolve();}
});
test('disconnect after forwarding preserves the original upstream and settles its later response',async t=>{
 const received=deferred(),release=deferred();let disconnected=false;
 const f=await fixture(t,{upstream:async(req,res,msg)=>{
  res.on('close',()=>{disconnected=!res.writableFinished;});received.resolve();await release.promise;
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{ok:true}}));
 }});
 const client=http.request({host:'127.0.0.1',port:f.lower.address().port,path:routePath,method:'POST',headers:{Authorization:'Bearer '+localSecret,'Content-Type':'application/json'}});
 client.on('error',()=>{});client.end(rpc());
 try{
  await waitFor(received.promise,'business request reached upstream');client.destroy();
  await pause(30);const [receipt]=f.receipts.values();assert.equal(receipt.phase,'in-flight');
  release.resolve();await f.settled();
  assert.equal(receipt.phase,'complete');assert.equal(receipt.evidence.kind,'rpc-result');
  assert.equal(disconnected,false);assert.equal(f.calls.length,1);
 }finally{release.resolve();}
});
test('a business deadline settles unknown without disconnecting or repeating the original upstream',async t=>{
 const received=deferred(),release=deferred(),finished=deferred();let disconnected=false;
 const f=await fixture(t,{options:{settleTimeoutMs:50},upstream:async(req,res,msg)=>{
  res.on('close',()=>{disconnected=!res.writableFinished;});received.resolve();await release.promise;
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{ok:true}}),()=>finished.resolve());
 }});
 const client=f.request().catch(error=>error);
 try{
  await waitFor(received.promise,'deadline request reached upstream');await f.settled();const [receipt]=f.receipts.values();
  assert.equal(receipt.phase,'unknown');assert.equal(receipt.reason,'MCP_UPSTREAM_TIMEOUT');
  assert.equal(disconnected,false);assert.equal(f.calls.length,1);
  release.resolve();await waitFor(finished.promise,'late upstream response');
  assert.deepEqual(f.events,['begin','unknown']);assert.equal(receipt.phase,'unknown');
 }finally{release.resolve();await client;}
});
test('downstream disconnect and handler shutdown of a long stream never imply cancellation',async t=>{
 const opened=deferred();const f=await fixture(t,{upstream:async(req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.write(': keepalive\n\n');opened.resolve();}});const client=f.request().catch(()=>null);await waitFor(opened.promise,'SSE opened');assert.equal(f.state.lock,false);assert.equal([...f.receipts.values()][0].phase,'in-flight');await waitFor(f.transport.close(),'close long stream');await client;assert.equal([...f.receipts.values()][0].phase,'unknown');assert.equal(f.calls.length,1);
});
test('concurrent requests keep independent receipts; generation changes only affect later requests',async t=>{
 const gate=deferred(),opened=deferred();let sequence=0;const f=await fixture(t,{upstream:async(req,res,msg)=>{if(++sequence===1){opened.resolve();await gate.promise;}res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{}}));}});
 const a=f.request({body:rpc(10)});try{await waitFor(opened.promise,'first concurrent RPC opened');const b=await f.request({body:rpc(11)});assert.equal(b.status,200);assert.equal(f.state.lock,false);assert.ok([...f.receipts.values()].some(r=>r.phase==='in-flight'));assert.throws(()=>f.changeGeneration(2),/MCP_RUN_UNRESOLVED/);
 gate.resolve();await a;await f.settled();f.changeGeneration(2);await f.request({body:rpc(12)});await f.settled();assert.deepEqual([...f.receipts.values()].map(r=>r.generation),[1,1,2]);assert.equal(f.calls.length,3);}finally{gate.resolve();await a.catch(()=>{});}
});
test('unknown transport outcomes block later sends and generation changes in the injected guard',async t=>{
 const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(200,{'content-type':'application/json'}).end('{}')});await f.request();await f.settled();assert.equal((await f.request()).status,503);assert.equal(f.calls.length,1);assert.throws(()=>f.changeGeneration(2),/MCP_RUN_UNRESOLVED/);
});
test('begin can return a structured receipt on failure even without onReceipt notification',async t=>{
 const f=await fixture(t,{adapter:{skipReceiptNotification:true,begin:async(c,lease)=>{throw Object.assign(Error(upperSecret),{receipt:lease.receipt,generation:lease.generation});}}});assert.equal((await f.request()).status,503);await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');assert.equal(f.calls.length,0);
});
test('a broken adapter reporting two persisted receipts cannot make the handler forget either',async t=>{
 let extra;const f=await fixture(t,{adapter:{begin:async(c,lease)=>{extra={ref:'extra'};f.receipts.set(extra,{phase:'in-flight',generation:lease.generation});c.onReceipt({receipt:extra,generation:lease.generation});}}});assert.equal((await f.request()).status,503);await f.settled();assert.equal(f.receipts.size,2);assert.ok([...f.receipts.values()].every(r=>r.phase==='unknown'));assert.equal(f.calls.length,0);
});
test('a failed complete write preserves the original in-flight receipt',async t=>{
 const f=await fixture(t,{adapter:{expectedCloseFailure:true,complete:async()=>{throw Error(upperSecret);}}});await f.request();await assert.rejects(f.transport.close(),{code:'MCP_SETTLEMENT_FAILED'});assert.equal([...f.receipts.values()][0].phase,'in-flight');assert.deepEqual(f.events,['begin','complete']);assert.ok(!JSON.stringify(f.logs).includes(upperSecret));
});
test('downstream disconnect during SSE still settles the original terminal event',async t=>{
 const disconnected=deferred(),release=deferred();const f=await fixture(t,{upstream:async(req,res,msg)=>{
  res.writeHead(200,{'content-type':'text/event-stream'});res.write(': waiting\n\n');await release.promise;
  res.end('data: '+JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{ok:true}})+'\n\n');
 }});
 const client=http.request({host:'127.0.0.1',port:f.lower.address().port,path:routePath,method:'POST',headers:{Authorization:'Bearer '+localSecret,'Content-Type':'application/json'}},res=>{res.on('data',()=>{res.destroy();disconnected.resolve();});res.on('error',()=>{});});client.on('error',()=>{});client.end(rpc());
 try{await waitFor(disconnected.promise,'client detached from SSE');release.resolve();await f.settled();assert.equal([...f.receipts.values()][0].phase,'complete');assert.equal(f.calls.length,1);}
 finally{release.resolve();}
});
test('a genuinely truncated upstream HTTP stream never completes a receipt',async t=>{
 const f=await fixture(t,{upstream:async(req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"jsonrpc":"2.0",');setImmediate(()=>res.destroy());}});await f.request().catch(()=>null);await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');assert.equal(f.calls.length,1);
});
test('network refusal is sanitized and never retried',async t=>{
 const f=await fixture(t);await waitFor(closeServer(f.upper),'close refused upstream');assert.equal((await f.request()).status,503);await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');assert.ok(!JSON.stringify(f.logs).includes(f.upstreamUrl));assert.ok(!JSON.stringify(f.logs).includes(upperSecret));
});
test('evidence limits do not truncate the forwarded JSON/SSE bodies',async t=>{
 for(const type of ['application/json','text/event-stream']){
  const json=JSON.stringify({jsonrpc:'2.0',id:1,result:{padding:'x'.repeat(300)}}),body=type==='application/json'?json:'data: '+json+'\n\n';const f=await fixture(t,{options:{maxJsonEvidenceBytes:32,maxSseEventBytes:32},upstream:async(req,res)=>res.writeHead(200,{'content-type':type}).end(body)});
  const r=await f.request();await f.settled();assert.equal(r.body,body);assert.equal([...f.receipts.values()][0].phase,'unknown');
 }
});
test('malformed, batch, invalid UTF8 and oversized requests cause no admission or upstream calls',async t=>{
 const f=await fixture(t,{options:{maxRequestBytes:256}});
 for(const body of ['{','[]',JSON.stringify({jsonrpc:'2.0',id:null,method:'tools/list'}),JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:'bad'}),Buffer.from([0xff]),'x'.repeat(300)]){
  const r=await f.request({body});assert.ok([400,413].includes(r.status));
 }assert.equal(f.calls.length,0);assert.equal(f.receipts.size,0);
});
test('SSE CRLF and CR line boundaries are accepted without reframing',async t=>{
 for(const nl of ['\r\n','\r']){const body='data: '+JSON.stringify({jsonrpc:'2.0',id:1,result:{}})+nl+nl;const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(200,{'content-type':'text/event-stream'}).end(body)});assert.equal((await f.request()).body,body);await f.settled();assert.equal([...f.receipts.values()][0].phase,'complete');}
});
test('duplicate SSE terminals and malformed UTF8 retain unknown',async t=>{
 for(const body of ['data: {"jsonrpc":"2.0","id":1,"result":{}}\n\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n',Buffer.from([0xff,0x0a,0x0a])]){const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(200,{'content-type':'text/event-stream'}).end(body)});await f.request();await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');}
});
test('non-allowlisted request and response headers are not used as a side channel',async t=>{
 const f=await fixture(t,{options:{identity:{...identity,privateToken:upperSecret}},upstream:async(req,res,msg)=>{assert.equal(req.headers.cookie,undefined);res.writeHead(200,{'content-type':'application/json','Set-Cookie':'secret','X-Private':'private'}).end(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{}}));}});
 const r=await f.request({headers:{Cookie:'private-cookie','X-Private':'private'}});await f.settled();assert.equal(r.headers['set-cookie'],undefined);assert.equal(r.headers['x-private'],undefined);assert.ok(!JSON.stringify(f.logs).includes(upperSecret));
});
test('compressed upstream data is not stripped of encoding and forwarded as corrupt JSON',async t=>{const f=await fixture(t,{upstream:async(req,res)=>{assert.equal(req.headers['accept-encoding'],'identity');res.writeHead(200,{'content-type':'application/json','content-encoding':'gzip'}).end('unsupported');}});assert.equal((await f.request()).status,502);await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');});
test('notification with an unexpected response body remains unresolved',async t=>{const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(202,{'content-type':'application/json'}).end('{}')});await f.request({body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})});await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');});
test('an HTTP 202 end alone cannot settle a request that has an RPC id',async t=>{const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(202).end()});await f.request();await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');});
test('invalid UTF8 JSON and non-JSON content do not create terminal evidence',async t=>{for(const [body,type]of [[Buffer.from([0xff]),'application/json'],['synthetic','text/plain']]){const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(200,{'content-type':type}).end(body)});await f.request();await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');}});
test('a mixed request/result SSE message is not accepted as a verified response',async t=>{const body='data: '+JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',result:{}})+'\n\n';const f=await fixture(t,{upstream:async(req,res)=>res.writeHead(200,{'content-type':'text/event-stream'}).end(body)});await f.request();await f.settled();assert.equal([...f.receipts.values()][0].phase,'unknown');});
test('unmatched routes fall through without admission or changing another handler response',async t=>{const f=await fixture(t);assert.equal((await f.request({path:'/other-handler'})).status,404);assert.equal(f.receipts.size,0);assert.equal(f.calls.length,0);});
test('closed handler rejects new requests without creating new receipts',async t=>{const f=await fixture(t);await waitFor(f.transport.close(),'close idle handler');assert.equal((await f.request()).status,503);assert.equal(f.receipts.size,0);assert.equal(f.calls.length,0);});
