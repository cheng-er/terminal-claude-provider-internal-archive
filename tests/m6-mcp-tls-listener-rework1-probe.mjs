import fs from 'node:fs';
import https from 'node:https';
import tls from 'node:tls';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import assert from 'node:assert/strict';
import test,{before,after} from 'node:test';
import {startNativeMcpTlsListener as start} from '../stage/terminal-chat/native-mcp-tls-listener.mjs';
const facts=[];let materials;
const exec=cp.execFileSync;let acl;
cp.execFileSync=function(file,args,opts){
 if(String(file).endsWith('/openssl.exe')&&!acl){
  const script="[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;@($env:REVIEW_ACL_PATH,(Split-Path $env:REVIEW_ACL_PATH -Parent)) | ForEach-Object {$a=Get-Acl -LiteralPath $_;[pscustomobject]@{path=$_;owner=$a.Owner;protected=$a.AreAccessRulesProtected;sddl=$a.Sddl;currentSid=$sid}} | ConvertTo-Json -Depth 4";
  acl=JSON.parse(exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true,env:{...process.env,REVIEW_ACL_PATH:opts.cwd}}));
 }
 return exec(file,args,opts);
};
syncBuiltinESMExports();
const f=await import('./m6-mcp-tls-listener-fixture.mjs');
before(async()=>{console.log('TEST_RUNTIME',process.version,process.versions.electron??'standalone');materials=await f.createTestMaterials();cp.execFileSync=exec;syncBuiltinESMExports();facts.push({acl});});
after(async()=>{await f.cleanupTestMaterials(materials);facts.push({materialsRemoved:!fs.existsSync(materials.base)});fs.writeFileSync(new URL('../artifacts/m6-ds-https-listener/rework1-facts-'+process.version+'.json',import.meta.url),JSON.stringify(facts,null,2));});
async function setup(onUnavailable=()=>{},handler=(req,res)=>{res.end('ok');return true;}){
 let server;const original=https.createServer;
 https.createServer=function(...args){server=original.apply(this,args);return server;};
 try{const port=await f.reservePort();assert.ok(![16868,18468,19660,19468,19662,30336].includes(port));const listener=await start({port,tls:materials.server,onUnavailable,handleRequest:handler});return {listener,server,port};}
 finally{https.createServer=original;}
}
const frame=(port,target='/native-mcp/abcdefgh',extra='')=>`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${extra}\r\n`;
async function dispose(x,client){client?.destroy();try{await x.listener.close();}catch{}if(x.server.listening)await f.closeServer(x.server);}

test('P1 runtime server error automatically finishes owned idle socket after settlement',async()=>{
 const gate=f.deferred();let calls=0;const x=await setup(()=>{calls++;return gate.promise;});let client;
 try{
  client=await f.openTls({port:x.port,ca:materials.ca});
  client.write(frame(x.port));await client.waitForText('ok','initial HTTP');
  let closed=false;x.server.once('close',()=>{closed=true;});
  x.server.emit('error',Error('owned-runtime'));await f.pause(25);assert.equal(calls,1);assert.equal(closed,false);
  gate.resolve();await f.pause(150);
  const observed={case:'P1',callbacks:calls,serverClosed:closed,clientDestroyed:client.socket.destroyed,listening:x.server.listening};facts.push(observed);console.log(JSON.stringify(observed));
  assert.equal(closed,true,'runtime error must clean resources without caller close');
 }finally{gate.resolve();await dispose(x,client);}
});

test('P2 callback reentry receives exactly the same close Promise',async()=>{
 const gate=f.deferred();let x,inner,calls=0;
 x=await setup(()=>{calls++;inner=x.listener.close();return gate.promise;});let client;
 try{
  client=await f.openTls({port:x.port,ca:materials.ca});client.write(frame(x.port));await client.waitForText('ok','initial reentry');
  const outer=x.listener.close();outer.catch(()=>{});inner.catch(()=>{});let innerSettled=false;inner.then(()=>{innerSettled=true;},()=>{innerSettled=true;});await f.pause(50);
  const observed={case:'P2',callbacks:calls,samePromise:outer===inner,innerSettledBeforeGateRelease:innerSettled,clientDestroyed:client.socket.destroyed};facts.push(observed);console.log(JSON.stringify(observed));
  gate.resolve();await Promise.all([inner,outer]);assert.equal(inner,outer,'reentrant close must share Promise');
 }finally{gate.resolve();await dispose(x,client);}
});

for(const mode of ['throw','callback'])test('P3 server.close '+mode+' failure cannot imply physical close',async()=>{
 const x=await setup();const original=x.server.close;let actualClose=false;
 x.server.once('close',()=>{actualClose=true;});
 const injected=Error('owned-close-'+mode);
 x.server.close=function(callback){if(mode==='throw')throw injected;queueMicrotask(()=>callback(injected));return this;};
 try{
  const outcome=await x.listener.close().then(()=>({success:true}),e=>({success:false,sameError:e===injected}));
  const observed={case:'P3-'+mode,...outcome,listening:x.server.listening,actualClose};facts.push(observed);console.log(JSON.stringify(observed));
  assert.equal(actualClose,true,'close must not settle before physical close');
 }finally{x.server.close=original;await dispose(x);}
});

test('P4 fixture generation directory is protected before first OpenSSL',()=>{
 console.log('ACL',JSON.stringify(acl));assert.equal(acl[0].protected,true,'actual certs cwd must be protected');
});

test('P5 raw preflight denies before handler body/auth and forwards methods',async()=>{
 let calls=0,bodyReads=0,auth=0;const x=await setup(()=>{},async(req,res)=>{calls++;auth++;for await(const b of req)bodyReads+=b.length;res.end(req.method);return true;});
 try{
  const bad=[['/native-mcp/abcdefgh?x=1',''],['/native-mcp/abc%64efgh',''],['/native-mcp/abcdefgh#x',''],['/native-mcp/abcdefgh\\x',''],['/native-cli/abcdefgh',''],['/terminal-chat/hooks',''],['http://127.0.0.1:'+x.port+'/native-mcp/abcdefgh',''],['/native-mcp/abcdefgh','Host: evil.example\r\n'],['/native-mcp/abcdefgh','Origin: https://evil.example\r\n'],['/native-mcp/abcdefgh',`Origin: https://127.0.0.1:${x.port}\r\nOrigin: https://127.0.0.1:${x.port}\r\n`]];
  for(const [target,extra]of bad){const data=await f.rawRequest({port:x.port,ca:materials.ca,request:frame(x.port,target,extra+'Content-Length: 6\r\nConnection: close\r\n')+'secret'});assert.match(data,/HTTP\/1.1 (400|403|404)/);}
  assert.deepEqual([calls,bodyReads,auth],[0,0,0]);
  for(const method of ['GET','POST','DELETE']){const res=await f.httpRequest({port:x.port,ca:materials.ca,path:'/native-mcp/abcdefgh',method,body:method==='POST'?'sample':undefined});assert.equal(res.body.toString(),method);}
  facts.push({case:'P5',rejected:bad.length,preflightCounts:[0,0,0],allowedMethods:3});
 }finally{await dispose(x);}
});

test('P6 TLS identity negative controls send zero application credentials',async()=>{
 const x=await setup();try{
  await assert.rejects(f.plainHttpRequest({port:x.port}));await assert.rejects(f.httpRequest({port:x.port,ca:materials.wrongCa,path:'/native-mcp/abcdefgh'}));
 }finally{await dispose(x);}
 for(const [name,pair]of [['SAN',materials.wrongIp],['impostor',materials.wrongCaServer]]){
  const port=await f.reservePort();let bytes=0;const server=https.createServer({key:pair.keyPem,cert:pair.certPem},(req,res)=>{bytes+=Number(req.headers['content-length']||0);bytes+=String(req.headers.authorization||'').length;res.end();});await f.listenServer(server,port);
  try{await assert.rejects(f.httpRequest({port,ca:materials.ca,path:'/native-mcp/abcdefgh',headers:{Authorization:'Bearer SYNTHETIC'},body:'SYNTHETIC'}));assert.equal(bytes,0);facts.push({case:'P6',name,applicationCredentialBytes:bytes});}finally{await f.closeServer(server);}
 }
});

test('P7 idle keepalive stop gate survives standard Node close and waits for settlement',async()=>{
 const baseline=https.createServer({key:materials.server.keyPem,cert:materials.server.certPem},(req,res)=>res.end('baseline'));
 await f.listenServer(baseline,0);let baselineClient;
 try{
  const baselinePort=baseline.address().port;baselineClient=await f.openTls({port:baselinePort,ca:materials.ca});baselineClient.write(frame(baselinePort));await baselineClient.waitForText('baseline','native idle response');await f.pause(20);
  let closed=false;baseline.once('close',()=>{closed=true;});await f.waitFor(new Promise((resolve,reject)=>baseline.close(e=>e?reject(e):resolve())),'native server close');await baselineClient.waitClose();assert.equal(closed,true);facts.push({case:'P7-baseline',nativeCloseEvent:true,idleSocketClosed:true});
 }finally{baselineClient?.destroy();await f.closeServer(baseline);}
 const gate=f.deferred();let calls=0;const x=await setup(()=>gate.promise,(req,res)=>{calls++;res.end('ok');return true;});let client;
 try{
  client=await f.openTls({port:x.port,ca:materials.ca});client.write(frame(x.port));await client.waitForText('ok','initial');await f.pause(20);
  x.listener.stopAccepting();await assert.rejects(f.httpRequest({port:x.port,ca:materials.ca,path:'/native-mcp/abcdefgh'}));client.write(frame(x.port));await client.waitForText('503','stopped idle 503');assert.equal(calls,1);
  const close=x.listener.close();let settled=false;close.finally(()=>{settled=true;});await f.pause(25);assert.equal(settled,false);gate.resolve();await close;
  facts.push({case:'P7',calls,gatePendingBeforeRelease:true,closed:x.server.listening===false});
 }finally{gate.resolve();await dispose(x,client);}
});

test('P8 thrown Error string undefined preserved after physical close',async()=>{
 for(const value of [Error('owned EIO'),'owned-string',undefined]){
  const x=await setup(()=>{throw value;});let closeEvent=false;x.server.once('close',()=>{closeEvent=true;});
  try{const outcome=await x.listener.close().then(()=>({ok:true}),error=>({ok:false,error}));assert.equal(outcome.ok,false);assert.equal(outcome.error,value);assert.equal(closeEvent,true);facts.push({case:'P8',valueType:typeof value,physicalClose:true});}finally{await dispose(x);}
 }
});

test('P9 startup address mismatch plus cleanup throw leaves no listener',async()=>{
 const original=https.createServer;let server,realClose,realAddress;const cleanupError=Error('owned-startup-cleanup');
 https.createServer=function(...args){server=original.apply(this,args);realClose=server.close;realAddress=server.address;server.address=function(){const a=realAddress.call(this);return a?{...a,port:a.port===65535?65534:a.port+1}:a;};server.close=()=>{throw cleanupError;};return server;};
 let unavailable=0;
 try{
  const error=await start({port:await f.reservePort(),tls:materials.server,handleRequest:()=>true,onUnavailable:()=>{unavailable++;}}).then(()=>null,e=>e);
  const observed={case:'P9',mainCode:error?.code,unavailable,listening:server.listening,physicalAddress:realAddress.call(server)};facts.push(observed);console.log(JSON.stringify(observed));assert.equal(error.code,'MCP_TLS_LISTENER_ADDRESS_MISMATCH');assert.equal(server.listening,false,'startup failure must clean real listener');
 }finally{https.createServer=original;if(server){server.close=realClose;server.address=realAddress;await f.closeServer(server);}}
});

test('P10 default TLS1.2 session resumption remains enabled',async()=>{
 const x=await setup();
 async function connect(session){const socket=tls.connect({host:'127.0.0.1',port:x.port,ca:materials.ca,maxVersion:'TLSv1.2',session});await f.waitFor(new Promise((resolve,reject)=>{socket.once('secureConnect',resolve);socket.once('error',reject);}),'session handshake');return socket;}
 let first,second;
 try{first=await connect();const session=first.getSession();first.destroy();second=await connect(session);const reused=second.isSessionReused();facts.push({case:'P10',sessionResumed:reused});console.log('SESSION_RESUMED',reused);assert.equal(reused,true);}finally{first?.destroy();second?.destroy();await dispose(x);}
});
