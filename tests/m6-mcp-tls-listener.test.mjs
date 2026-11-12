import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {startNativeMcpTlsListener} from '../stage/terminal-chat/native-mcp-tls-listener.mjs';
import {createNativeMcpTransport} from '../stage/terminal-chat/native-mcp-transport.mjs';
import {FIXED_C_SHA256} from './m6-fixed-c-fixture.mjs';
import {
 WAIT_MS,closeListener,closeServer,cleanupTestMaterials,createTestMaterials,deferred,httpRequest,listenServer,openTls,pause,plainHttpRequest,rawHttp,rawRequest,reservePort,responseStatuses,sha256File,unhandledTracker,until,waitFor,
} from './m6-mcp-tls-listener-fixture.mjs';

let materials;
before(async()=>{materials=await createTestMaterials();});
after(async()=>{if(materials)await cleanupTestMaterials(materials);});

const secret='LOCAL-SYNTHETIC-SECRET-01234567890123456789';
const upperSecret='UPSTREAM-SYNTHETIC-SECRET';
const identity={agentId:'agent-1',sessionId:'terminal-session-1',runId:'run-1',epoch:1};
const routePath='/native-mcp/integration123';
const rpc=id=>JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'synthetic',arguments:{}}});

function simpleHandler(state,options={}){
 return async(req,res)=>{
  state.calls++;
  let body='';
  for await(const chunk of req)body+=chunk;
  state.last={method:req.method,url:req.url,headers:req.headers,body};
  if(options.throwAfterHeaders){
   res.writeHead(200,{'Content-Type':'text/plain'});
   res.write('synthetic-partial');
   throw Error('synthetic private '+secret);
  }
  if(options.throwBeforeHeaders)throw Error('synthetic private '+secret);
  if(options.false)return false;
  res.writeHead(options.status??200,{'Content-Type':'text/plain'}).end(options.body??'handled');
  return true;
 };
}

async function startSimple(t,{handler,onUnavailable,port,tlsMaterial=materials.server,registerCleanup=true}={}){
 const state={calls:0,last:null,unavailable:[]};
 const listener=await startNativeMcpTlsListener({
  port:port??await reservePort(),
  tls:tlsMaterial,
  handleRequest:handler??simpleHandler(state),
  onUnavailable:reason=>{state.unavailable.push(reason);return onUnavailable?.(reason);},
 });
 if(registerCleanup)t.after(async()=>{await closeListener(listener);});
 return {listener,state,port:Number(new URL(listener.origin).port)};
}

test('L1 real HTTPS host forwards through the fixed C transport to a real loopback upstream',async t=>{
 const upstreamRequests=[];
 const upstream=http.createServer(async(req,res)=>{
  let body='';
  for await(const chunk of req)body+=chunk;
  const message=JSON.parse(body);
  upstreamRequests.push({url:req.url,headers:req.headers,message});
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({jsonrpc:'2.0',id:message.id,result:{ok:true}}));
 });
 await listenServer(upstream,0);
 t.after(()=>closeServer(upstream));
 const upstreamPort=upstream.address().port;
 const port=await reservePort();
 const events=[];
 const adapter={
  async begin(){events.push('begin');return {receipt:'receipt-1',generation:1,upstream:{url:`http://127.0.0.1:${upstreamPort}/mcp/agents?callerAgentId=agent-1`,headers:{Authorization:'Bearer '+upperSecret}}};},
  async complete(){events.push('complete');},
  async unknown(){events.push('unknown');},
 };
 const transport=createNativeMcpTransport({routePath,secret,identity,adapter});
 const facts=[];
 let handlerCalls=0;
 const listener=await startNativeMcpTlsListener({
  port,
  tls:materials.server,
  handleRequest:(req,res)=>{
   handlerCalls++;
   facts.push({encrypted:req.socket.encrypted,protocol:req.socket.getProtocol(),localAddress:req.socket.localAddress,remoteAddress:req.socket.remoteAddress,localPort:req.socket.localPort});
   return transport.handle(req,res);
  },
  onUnavailable:reason=>{assert.equal(reason,'close');return transport.close();},
 });
 t.after(async()=>{await closeListener(listener);});
 const response=await httpRequest({
  port,path:routePath,method:'POST',ca:materials.ca,
  headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
  body:rpc('string-id'),
 });
 assert.equal(response.status,200);
 assert.deepEqual(JSON.parse(response.body.toString()),{jsonrpc:'2.0',id:'string-id',result:{ok:true}});
 assert.equal(handlerCalls,1);
 await until(()=>events.includes('complete'),'C completion');
 assert.deepEqual(events,['begin','complete']);
 assert.equal(upstreamRequests.length,1);
 assert.equal(upstreamRequests[0].headers.authorization,'Bearer '+upperSecret);
 assert.equal(facts[0].encrypted,true);
 assert.ok(['TLSv1.2','TLSv1.3'].includes(facts[0].protocol));
 assert.equal(facts[0].localAddress,'127.0.0.1');
 assert.equal(facts[0].remoteAddress,'127.0.0.1');
 assert.equal(facts[0].localPort,port);
 assert.equal(listener.origin,`https://127.0.0.1:${port}`);
 assert.ok(Object.isFrozen(listener));
 assert.equal(sha256File(fileURLToPath(new URL('../stage/terminal-chat/native-mcp-transport.mjs',import.meta.url))),FIXED_C_SHA256);
 await listener.close();
 await closeServer(upstream);
});

test('L1 minimum TLS1.2 is negotiated and TLS1.1 is rejected',async t=>{
 const {listener,state,port}=await startSimple(t);
 const response=await httpRequest({port,path:'/native-mcp/abcdefgh',ca:materials.ca,maxVersion:'TLSv1.2'});
 assert.equal(response.status,200);
 assert.equal(response.protocol,'TLSv1.2');
 assert.equal(state.calls,1);
 await assert.rejects(new Promise((resolve,reject)=>{
  const socket=tls.connect({host:'127.0.0.1',port,ca:materials.ca,maxVersion:'TLSv1.1'});
  socket.once('secureConnect',()=>{socket.destroy();resolve();});
  socket.once('error',reject);
 }),error=>error instanceof Error);
 assert.equal(state.calls,1);
 assert.equal(listener.origin,`https://127.0.0.1:${port}`);
});

test('L2 plain HTTP, wrong CA, wrong IP SAN and a same-port impostor never reach the handler',async t=>{
 const {listener,state,port}=await startSimple(t);
 await assert.rejects(plainHttpRequest({port,path:'/native-mcp/abcdefgh'}),error=>error instanceof Error);
 assert.equal(state.calls,0);
 await assert.rejects(httpRequest({port,path:'/native-mcp/abcdefgh',ca:materials.wrongCa}),error=>Boolean(error.code));
 assert.equal(state.calls,0);
 await listener.close();

 const wrongSan=await startSimple(t,{tlsMaterial:materials.wrongIp});
 await assert.rejects(httpRequest({port:wrongSan.port,path:'/native-mcp/abcdefgh',ca:materials.ca}),error=>error.code==='ERR_TLS_CERT_ALTNAME_INVALID');
 assert.equal(wrongSan.state.calls,0);
 await wrongSan.listener.close();

 const roguePort=await reservePort();
 let rogueCalls=0;
 const rogue=https.createServer({key:materials.wrongCaServer.keyPem,cert:materials.wrongCaServer.certPem,minVersion:'TLSv1.2'},(req,res)=>{rogueCalls++;res.end('rogue');});
 await listenServer(rogue,roguePort);
 t.after(()=>closeServer(rogue));
 await assert.rejects(httpRequest({port:roguePort,path:'/native-mcp/abcdefgh',ca:materials.ca}),error=>Boolean(error.code));
 assert.equal(rogueCalls,0);
 await closeServer(rogue);

 const real=await startSimple(t,{port:roguePort});
 const response=await httpRequest({port:roguePort,path:'/native-mcp/abcdefgh',ca:materials.ca});
 assert.equal(response.status,200);
 assert.equal(real.state.calls,1);
});

test('L3 host, origin, forwarded headers and path checks run before the handler; MCP methods and body pass intact',async t=>{
 const state={calls:0,last:null};
 const {port}=await startSimple(t,{handler:simpleHandler(state)});
 const send=async({target='/native-mcp/abcdefgh',headers=[],method='GET',body=''})=>{
  const text=await rawRequest({port,ca:materials.ca,request:rawHttp({port,target,headers,method,body})});
  const statuses=responseStatuses(text);
  return {status:statuses[0],text};
 };
 const rejected=async(options,status)=>{
  const calls=state.calls;
  const response=await send(options);
  assert.equal(response.status,status);
  assert.equal(state.calls,calls);
  assert.equal(response.text.split('\r\n\r\n')[1]??'','');
 };
 const origin=`https://127.0.0.1:${port}`;

 await rejected({headers:[['Host','evil.example']]},403);
 await rejected({headers:[['Host','127.0.0.1:1']]},403);
 await rejected({headers:[['Host',`127.0.0.1:${port}`],['Host','evil.example']]},403);
 await rejected({headers:[['Origin','https://evil.example']]},403);
 await rejected({headers:[['Origin',origin],['Origin','https://evil.example']]},403);
 await rejected({headers:[['Host','evil.example'],['Forwarded',`host=127.0.0.1:${port}`],['X-Forwarded-For','127.0.0.1']]},403);

 let response=await send({});
 assert.equal(response.status,200);
 assert.equal(state.calls,1);
 response=await send({headers:[['Origin',origin]]});
 assert.equal(response.status,200);
 assert.equal(state.calls,2);
 response=await send({headers:[['Forwarded','host=evil.example'],['X-Forwarded-For','8.8.8.8']]});
 assert.equal(response.status,200);
 assert.equal(state.calls,3);

 for(const target of ['/','/native-cli/abcdefgh','/terminal-chat/hooks','/Native-MCP/abcdefgh'])await rejected({target},404);
 for(const target of [
  '/native-mcp','/native-mcp/','/native-mcp/abc','/native-mcp/abcdefgh/',
  '/native-mcp/abcdefgh?x=1','/native-mcp/abcdefgh#x','/native-mcp/abc%64efgh',
  '/native-mcp/abc.defgh','/native-mcp/abcdefgh\\x',`/native-mcp/${'a'.repeat(129)}`,
  `http://127.0.0.1:${port}/native-mcp/abcdefgh`,
 ])await rejected({target},400);

 response=await send({target:'/native-mcp/ABCDEFGH_-x'});
 assert.equal(response.status,200);
 assert.equal(state.calls,4);

 for(const method of ['GET','POST','DELETE']){
  const body=method==='POST'?JSON.stringify({jsonrpc:'2.0',id:1,method:'ping',params:{text:'你好'}}):'';
  const headers=method==='POST'?[['Content-Type','application/json']]:[];
  const before=state.calls;
  response=await send({method,body,headers});
  assert.equal(response.status,200);
  assert.equal(state.calls,before+1);
  assert.equal(state.last.method,method);
  if(method==='POST')assert.equal(state.last.body,body);
 }
});

test('L4 EADDRINUSE preserves the original error, calls no callback and does not fall back',async t=>{
 const port=await reservePort();
 const blocker=net.createServer();
 await listenServer(blocker,port);
 t.after(()=>closeServer(blocker));
 let callbacks=0;
 await assert.rejects(startNativeMcpTlsListener({
  port,tls:materials.server,handleRequest:()=>true,onUnavailable:()=>{callbacks++;},
 }),error=>error.code==='EADDRINUSE'&&error.port===port);
 assert.equal(callbacks,0);
 assert.equal(blocker.listening,true);
 await closeServer(blocker);
 const real=await startSimple(t,{port});
 assert.equal(real.port,port);
 assert.equal(real.listener.origin,`https://127.0.0.1:${port}`);
});

test('L4 rejects invalid config and TLS material without listening',async t=>{
 const base={port:await reservePort(),tls:materials.server,handleRequest:()=>true,onUnavailable:()=>{}};
 for(const value of [
  {...base,port:0},{...base,port:65536},{...base,port:1.5},{...base,port:'1234'},
  {...base,handleRequest:null},{...base,onUnavailable:null},{...base,tls:null},
  {...base,tls:{keyPem:'',certPem:materials.server.certPem}},
  {...base,tls:{keyPem:materials.server.keyPem}},
  {...base,tls:{keyPem:'not-a-key',certPem:'not-a-cert'}},
  {...base,tls:{keyPem:materials.encryptedKeyPem,certPem:materials.server.certPem}},
 ])await assert.rejects(startNativeMcpTlsListener(value),error=>error.code==='MCP_TLS_LISTENER_INVALID_CONFIG'||error.code==='MCP_TLS_LISTENER_INVALID_TLS');
 const listener=await startNativeMcpTlsListener({...base,tls:{...materials.server,ignored:'extra'}});
 t.after(async()=>{await closeListener(listener);});
 assert.equal(Number(new URL(listener.origin).port),base.port);
});

test('L5 close gate rejects a new request on an active keepalive connection and waits for onUnavailable settlement',async t=>{
 const responseGate=deferred();
 const unavailableGate=deferred();
 const opened=deferred();
 let calls=0;
 const port=await reservePort();
 const listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:async(req,res)=>{
   calls++;
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   res.write(': open\n\n');
   opened.resolve();
   await responseGate.promise;
   res.end();
   return true;
  },
  onUnavailable:()=>unavailableGate.promise,
 });
 t.after(async()=>{responseGate.resolve();unavailableGate.resolve();await closeListener(listener);});
 const client=await openTls({port,ca:materials.ca});
 const body=rpc(1);
 client.write(`POST /native-mcp/keepalive1 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
 await waitFor(opened.promise,'long response opened');
 const closePromise=listener.close();
 let settled=false;
 closePromise.then(()=>{settled=true;},()=>{settled=true;});
 await pause(30);
 assert.equal(settled,false);
 await assert.rejects(httpRequest({port,path:'/native-mcp/abcdefgh',ca:materials.ca}),error=>error instanceof Error);
 client.write(`GET /native-mcp/abcdefgh HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
 assert.equal(calls,1);
 responseGate.resolve();
 await client.waitForText('503 Service Unavailable','gate 503');
 assert.equal(calls,1);
 unavailableGate.resolve();
 await waitFor(closePromise,'close after onUnavailable');
 assert.equal(settled,true);
 assert.ok(client.data().includes('200 OK'));
 await client.waitClose();
});

test('L5 stopAccepting leaves an idle keepalive connection able to receive only a 503',async t=>{
 const gate=deferred();
 let calls=0;
 const port=await reservePort();
 const listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:async(req,res)=>{calls++;res.writeHead(200,{'Content-Type':'text/plain'}).end('handled');return true;},
  onUnavailable:()=>gate.promise,
 });
 t.after(async()=>{gate.resolve();await closeListener(listener);});
 const client=await openTls({port,ca:materials.ca});
 client.write(`GET /native-mcp/abcdefgh HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
 await client.waitForText('handled','first response');
 await pause(30);
 assert.equal(calls,1);
 const closePromise=listener.close();
 let settled=false;
 closePromise.then(()=>{settled=true;},()=>{settled=true;});
 await pause(30);
 assert.equal(settled,false);
 client.write(`GET /native-mcp/abcdefgh HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
 await client.waitForText('503 Service Unavailable','idle keepalive 503');
 assert.equal(calls,1);
 gate.resolve();
 await waitFor(closePromise,'close after idle keepalive');
 await client.waitClose();
});

test('L5 real C close remains pending until the original settlement is released',async t=>{
 const opened=deferred();
 const upstream=http.createServer((req,res)=>{
  res.on('error',()=>{});
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  res.write(': open\n\n');
  opened.resolve();
 });
 await listenServer(upstream,0);
 t.after(()=>closeServer(upstream));
 const upstreamPort=upstream.address().port;
 const port=await reservePort();
 const settlement=deferred();
 const unknownStarted=deferred();
 let unknownCount=0,completeCount=0;
 const adapter={
  async begin(){return {receipt:'receipt-1',generation:1,upstream:{url:`http://127.0.0.1:${upstreamPort}/mcp/agents?callerAgentId=agent-1`,headers:{}}};},
  async complete(){completeCount++;},
  async unknown(){unknownCount++;unknownStarted.resolve();await settlement.promise;},
 };
 const transport=createNativeMcpTransport({routePath,secret,identity,adapter});
 let reasons=[];
 const listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:(req,res)=>transport.handle(req,res),
  onUnavailable:reason=>{reasons.push(reason);return transport.close();},
 });
 t.after(async()=>{settlement.resolve();await closeListener(listener);});
 const client=await openTls({port,ca:materials.ca});
 const body=rpc(2);
 client.write(`POST ${routePath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${secret}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
 await waitFor(opened.promise,'upstream SSE opened');
 const closePromise=listener.close();
 await waitFor(unknownStarted.promise,'C settlement started');
 let settled=false;
 closePromise.then(()=>{settled=true;},()=>{settled=true;});
 await pause(30);
 assert.equal(settled,false);
 assert.equal(unknownCount,1);
 assert.equal(completeCount,0);
 assert.deepEqual(reasons,['close']);
 settlement.resolve();
 await waitFor(closePromise,'close after C settlement');
 assert.equal(settled,true);
 await client.waitClose();
});

test('L6 startup failure preserves the main error when cleanup also fails',async t=>{
 const port=await reservePort();
 const blocker=net.createServer();
 await listenServer(blocker,port);
 t.after(()=>closeServer(blocker));
 const originalClose=net.Server.prototype.close;
 try{
  net.Server.prototype.close=function(callback){
   if(!this.listening&&typeof callback==='function'){
    process.nextTick(()=>callback(Object.assign(Error('synthetic cleanup failure'),{code:'EIO'})));
    return this;
   }
   return originalClose.call(this,callback);
  };
  await assert.rejects(startNativeMcpTlsListener({
   port,tls:materials.server,handleRequest:()=>true,onUnavailable:()=>{},
  }),error=>error.code==='EADDRINUSE'&&error.port===port);
 }finally{
  net.Server.prototype.close=originalClose;
 }
 await closeServer(blocker);
});

test('L6 synchronous EIO still closes sockets/listener and rejects with the original error',async t=>{
 const port=await reservePort();
 const listener=await startNativeMcpTlsListener({
  port,tls:materials.server,handleRequest:simpleHandler({calls:0}),onUnavailable:()=>{throw Object.assign(Error('synthetic EIO'),{code:'EIO'});},
 });
 t.after(async()=>{await closeListener(listener);});
 const client=await openTls({port,ca:materials.ca});
 await assert.rejects(listener.close(),error=>error.code==='EIO');
 await client.waitClose();
 const probe=net.createServer();
 await listenServer(probe,port);
 await closeServer(probe);
});

test('L6 string and undefined onUnavailable failures are preserved',async t=>{
 for(const reason of ['synthetic-close-reason',undefined]){
  const listener=await startNativeMcpTlsListener({
   port:await reservePort(),tls:materials.server,handleRequest:simpleHandler({calls:0}),onUnavailable:()=>Promise.reject(reason),
  });
  const outcome=await listener.close().then(()=>({resolved:true}),error=>({resolved:false,error}));
  assert.equal(outcome.resolved,false);
  assert.equal(outcome.error,reason);
 }
});

test('L6 real C settlement failure is not swallowed and the listener still closes',async t=>{
 const upstream=http.createServer(async(req,res)=>{
  let body='';
  for await(const chunk of req)body+=chunk;
  const message=JSON.parse(body);
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({jsonrpc:'2.0',id:message.id+1,result:{}}));
 });
 await listenServer(upstream,0);
 t.after(()=>closeServer(upstream));
 const port=await reservePort();
 const failed=deferred();
 const adapter={
  async begin(){return {receipt:'receipt-1',generation:1,upstream:{url:`http://127.0.0.1:${upstream.address().port}/mcp/agents?callerAgentId=agent-1`,headers:{}}};},
  async complete(){},
  async unknown(){failed.resolve();throw Error('synthetic settlement failure');},
 };
 const transport=createNativeMcpTransport({routePath,secret,identity,adapter});
 const listener=await startNativeMcpTlsListener({port,tls:materials.server,handleRequest:(req,res)=>transport.handle(req,res),onUnavailable:()=>transport.close()});
 t.after(async()=>{await closeListener(listener);});
 const response=await httpRequest({port,path:routePath,method:'POST',ca:materials.ca,headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:rpc(3)});
 assert.equal(response.status,200);
 await waitFor(failed.promise,'unknown failure');
 await assert.rejects(listener.close(),error=>error.code==='MCP_SETTLEMENT_FAILED');
 const probe=net.createServer();
 await listenServer(probe,port);
 await closeServer(probe);
});

test('L6 repeated close and stopAccepting share one callback; a concurrent server error is observable',async t=>{
 let callbacks=0,reasons=[];
 let captured;
 const port=await reservePort();
 const listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:(req,res)=>{captured=req.socket.server;res.writeHead(200).end('ok');return true;},
  onUnavailable:reason=>{callbacks++;reasons.push(reason);return pause(20);},
 });
 t.after(async()=>{await closeListener(listener);});
 await httpRequest({port,path:'/native-mcp/abcdefgh',ca:materials.ca});
 listener.stopAccepting();
 listener.stopAccepting();
 const first=listener.close();
 const second=listener.close();
 assert.strictEqual(first,second);
 const runtime=Error('synthetic runtime failure');
 captured.emit('error',runtime);
 await assert.rejects(first,error=>error.message==='synthetic runtime failure'||error.errors?.[0]?.message==='synthetic runtime failure');
 assert.equal(callbacks,1);
 assert.equal(reasons.filter(reason=>reason==='close').length,1);
});

test('L6 a server runtime error without an earlier close still calls onUnavailable once',async t=>{
 let callbacks=0,reasons=[],captured;
 const port=await reservePort();
 const listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:(req,res)=>{captured=req.socket.server;res.writeHead(200).end('ok');return true;},
  onUnavailable:reason=>{callbacks++;reasons.push(reason);},
 });
 t.after(async()=>{await closeListener(listener);});
 await httpRequest({port,path:'/native-mcp/abcdefgh',ca:materials.ca});
 const runtime=Error('synthetic runtime failure');
 captured.emit('error',runtime);
 await until(()=>callbacks===1,'runtime callback');
 assert.deepEqual(reasons,['server-error']);
 await assert.rejects(listener.close(),error=>error.message==='synthetic runtime failure');
 assert.equal(callbacks,1);
});

test('L7 handler false, throw and throw-after-headers produce finite sanitized responses',async t=>{
 const unhandled=unhandledTracker(t);
 const falseState={calls:0};
 const falseListener=await startSimple(t,{handler:()=>false});
 let response=await httpRequest({port:falseListener.port,path:'/native-mcp/abcdefgh',ca:materials.ca});
 assert.equal(response.status,404);
 assert.equal(response.body.length,0);
 await falseListener.listener.close();

 const throwListener=await startSimple(t,{handler:()=>{throw Error('synthetic private '+secret);}});
 response=await httpRequest({port:throwListener.port,path:'/native-mcp/abcdefgh',ca:materials.ca});
 assert.equal(response.status,500);
 assert.equal(response.body.length,0);
 assert.ok(!response.body.toString().includes(secret));
 await throwListener.listener.close();

 const headersListener=await startSimple(t,{handler:async(req,res)=>{res.writeHead(200,{'Content-Type':'text/plain'});res.write('synthetic-partial');throw Error('synthetic private '+secret);}});
 const headersOutcome=await httpRequest({port:headersListener.port,path:'/native-mcp/abcdefgh',ca:materials.ca}).then(value=>({value}),error=>({error}));
 if(headersOutcome.value)assert.ok(!headersOutcome.value.body.toString().includes(secret));
 await pause(50);
 assert.deepEqual(unhandled,[]);
 await headersListener.listener.close();
});

test('L7 a client disconnect leaves no unhandled rejection and the listener stays usable',async t=>{
 const unhandled=unhandledTracker(t);
 const {listener,state,port}=await startSimple(t,{handler:async(req,res)=>{state.calls++;await pause(80);if(!res.destroyed)res.end('late');return true;}});
 const req=https.request({host:'127.0.0.1',port,path:'/native-mcp/abcdefgh',method:'POST',ca:materials.ca,agent:false,headers:{'Content-Type':'application/json'}});
 req.on('error',()=>{});
 req.end(rpc(4));
 await pause(20);
 req.destroy();
 await pause(150);
 assert.deepEqual(unhandled,[]);
 const response=await httpRequest({port,path:'/native-mcp/abcdefgh',ca:materials.ca});
 assert.equal(response.status,200);
 assert.equal(state.calls,2);
 await listener.close();
});

test('F1 runtime server error auto-closes owned idle socket after settlement without caller close',async t=>{
 const unhandled=unhandledTracker(t);
 const gate=deferred();
 let callbacks=0,captured,client;
 const port=await reservePort();
 const listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:(req,res)=>{captured=req.socket.server;res.writeHead(200).end('ok');return true;},
  onUnavailable:reason=>{callbacks++;assert.equal(reason,'server-error');return gate.promise;},
 });
 t.after(async()=>{gate.resolve();await closeListener(listener);});
 client=await openTls({port,ca:materials.ca});
 client.write(`GET /native-mcp/abcdefgh HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
 await client.waitForText('ok','initial response');
 await pause(30);
 let closed=false;
 captured.once('close',()=>{closed=true;});
 const runtime=Error('owned-runtime');
 captured.emit('error',runtime);
 await until(()=>callbacks===1,'runtime error callback');
 assert.equal(closed,false);
 assert.equal(client.socket.destroyed,false);
 gate.resolve();
 await until(()=>closed&&!captured.listening,'runtime auto close');
 await client.waitClose();
 await pause(30);
 assert.deepEqual(unhandled,[]);
 const outcome=await listener.close().then(()=>({ok:true}),error=>({ok:false,error}));
 assert.equal(outcome.ok,false);
 assert.equal(outcome.error,runtime);
 assert.equal(callbacks,1);
});

test('F1 runtime error with failed settlement still auto-closes and preserves both failures',async t=>{
 const unhandled=unhandledTracker(t);
 const settlement='owned-settlement';
 let captured,client;
 const port=await reservePort();
 const listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:(req,res)=>{captured=req.socket.server;res.writeHead(200).end('ok');return true;},
  onUnavailable:()=>{throw settlement;},
 });
 t.after(async()=>{await closeListener(listener);});
 client=await openTls({port,ca:materials.ca});
 client.write(`GET /native-mcp/abcdefgh HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
 await client.waitForText('ok','initial response');
 await pause(30);
 let closed=false;
 captured.once('close',()=>{closed=true;});
 const runtime=Error('owned-runtime');
 captured.emit('error',runtime);
 await until(()=>closed&&!captured.listening,'runtime auto close with failed settlement');
 await client.waitClose();
 await pause(30);
 assert.deepEqual(unhandled,[]);
 const outcome=await listener.close().then(()=>({ok:true}),error=>({ok:false,error}));
 assert.equal(outcome.ok,false);
 assert.ok(outcome.error instanceof AggregateError);
 assert.ok(outcome.error.errors.includes(runtime));
 assert.ok(outcome.error.errors.includes(settlement));
});

test('F2 synchronous reentrant close receives the same pending Promise and waits for settlement',async t=>{
 const gate=deferred();
 let listener,inner,calls=0,client;
 const port=await reservePort();
 listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:(req,res)=>{res.writeHead(200).end('ok');return true;},
  onUnavailable:()=>{calls++;inner=listener.close();return gate.promise;},
 });
 t.after(async()=>{gate.resolve();await closeListener(listener);});
 client=await openTls({port,ca:materials.ca});
 client.write(`GET /native-mcp/abcdefgh HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
 await client.waitForText('ok','initial reentry');
 await pause(30);
 const outer=listener.close();
 assert.strictEqual(inner,outer);
 let settled=false;
 outer.then(()=>{settled=true;},()=>{settled=true;});
 await pause(50);
 assert.equal(settled,false);
 assert.equal(client.socket.destroyed,false);
 gate.resolve();
 await outer;
 await client.waitClose();
 assert.equal(calls,1);
});

test('F2 reentrant close preserves EIO, non-Error and undefined reasons with one callback',async t=>{
 for(const reason of [Object.assign(Error('owned EIO'),{code:'EIO'}),'owned-reentry-string',undefined]){
  let listener,inner,calls=0,client;
  const port=await reservePort();
  listener=await startNativeMcpTlsListener({
   port,tls:materials.server,
   handleRequest:(req,res)=>{res.writeHead(200).end('ok');return true;},
   onUnavailable:()=>{calls++;inner=listener.close();throw reason;},
  });
  try{
   client=await openTls({port,ca:materials.ca});
   client.write(`GET /native-mcp/abcdefgh HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
   await client.waitForText('ok','initial reentry failure');
   const outer=listener.close();
   assert.strictEqual(inner,outer);
   const outcome=await outer.then(()=>({ok:true}),error=>({ok:false,error}));
   assert.equal(outcome.ok,false);
   assert.equal(outcome.error,reason);
   assert.equal(calls,1);
   await client.waitClose();
  }finally{
   await closeListener(listener);
   client?.destroy();
  }
 }
});

test('F2 onUnavailable returning its own close Promise is rejected as a cycle, not completed',async t=>{
 let listener;
 const port=await reservePort();
 listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:()=>true,
  onUnavailable:()=>listener.close(),
 });
 t.after(async()=>{await closeListener(listener);});
 const outcome=await listener.close().then(()=>({ok:true}),error=>({ok:false,error}));
 assert.equal(outcome.ok,false);
 assert.equal(outcome.error.code,'MCP_TLS_LISTENER_UNAVAILABLE_CYCLE');
});

for(const mode of ['throw','callback'])test('F3 server.close '+mode+' fault still physically closes and preserves the original error',async t=>{
 let captured,client;
 const port=await reservePort();
 const listener=await startNativeMcpTlsListener({
  port,tls:materials.server,
  handleRequest:(req,res)=>{captured=req.socket.server;res.writeHead(200).end('ok');return true;},
  onUnavailable:()=>{},
 });
 t.after(async()=>{await closeListener(listener);client?.destroy();});
 client=await openTls({port,ca:materials.ca});
 client.write(`GET /native-mcp/abcdefgh HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
 await client.waitForText('ok','initial fault injection');
 await pause(30);
 const original=captured.close;
 let actualClose=false;
 captured.once('close',()=>{actualClose=true;});
 const injected=Error('owned-close-'+mode);
 captured.close=function(callback){if(mode==='throw')throw injected;queueMicrotask(()=>callback(injected));return this;};
 try{
  const outcome=await listener.close().then(()=>({ok:true}),error=>({ok:false,error}));
  assert.equal(outcome.ok,false);
  assert.equal(outcome.error,injected);
  assert.equal(actualClose,true);
  assert.equal(captured.listening,false);
  const probe=net.createServer();
  await listenServer(probe,port);
  await closeServer(probe);
 }finally{
  captured.close=original;
 }
});

test('F3 startup address mismatch with cleanup fault releases the real listener and preserves diagnostics',async t=>{
 const originalCreate=https.createServer;
 let captured,realClose,realAddress;
 const cleanupError=Error('owned-startup-cleanup');
 https.createServer=function(...args){
  captured=originalCreate.apply(this,args);
  realClose=captured.close;
  realAddress=captured.address;
  captured.address=function(){const address=realAddress.call(this);return address?{...address,port:address.port===65535?65534:address.port+1}:address;};
  captured.close=()=>{throw cleanupError;};
  return captured;
 };
 const port=await reservePort();
 let unavailable=0;
 try{
  const error=await startNativeMcpTlsListener({port,tls:materials.server,handleRequest:()=>true,onUnavailable:()=>{unavailable++;}}).then(()=>null,value=>value);
  assert.equal(error.code,'MCP_TLS_LISTENER_ADDRESS_MISMATCH');
  assert.equal(error.cleanupError,cleanupError);
  assert.equal(unavailable,0);
  assert.equal(captured.listening,false);
  const probe=net.createServer();
  await listenServer(probe,port);
  await closeServer(probe);
 }finally{
  https.createServer=originalCreate;
  if(captured){
   captured.close=realClose;
   captured.address=realAddress;
   if(captured.listening)await closeServer(captured);
  }
 }
});

test('F4 actual certificate generation directory is protected under the current owner',()=>{
 assert.equal(materials.acl.protected,true);
 assert.equal(materials.acl.ownerSid,materials.acl.currentSid);
 assert.match(materials.acl.sddl,/D:P/);
});

test('L8 import has no listener side effect and the fixed C bytes are unchanged',async t=>{
 const moduleFile=fileURLToPath(new URL('../stage/terminal-chat/native-mcp-tls-listener.mjs',import.meta.url));
 const moduleUrl=pathToFileURL(moduleFile).href;
 const child=spawnSync(process.execPath,['--input-type=module','-e',`import(${JSON.stringify(moduleUrl)}).then(module=>{if(typeof module.startNativeMcpTlsListener!=='function')process.exit(2);process.stdout.write('ok')})`],{encoding:'utf8',timeout:10000,windowsHide:true});
 assert.equal(child.status,0,child.stderr);
 assert.equal(child.stdout,'ok');
 const source=fs.readFileSync(moduleFile,'utf8');
 assert.ok(!/native-mcp-private-config|native-mcp-coordinator|native-run-guard|createNativeMcpPrivateStore/.test(source));
 assert.equal(sha256File(fileURLToPath(new URL('../stage/terminal-chat/native-mcp-transport.mjs',import.meta.url))),FIXED_C_SHA256);
 const listener=await startNativeMcpTlsListener({port:await reservePort(),tls:materials.server,handleRequest:()=>true,onUnavailable:()=>{}});
 t.after(async()=>{await closeListener(listener);});
 assert.equal(Object.keys(listener).sort().join(','),'close,origin,stopAccepting');
});
