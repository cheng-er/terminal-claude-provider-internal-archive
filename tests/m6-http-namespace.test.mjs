import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import {HookInteractions} from '../stage/terminal-chat/hook-interactions.mjs';
import {createHookHandler} from '../stage/terminal-chat/hook-server.mjs';

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const listen=server=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port));});
async function closeServer(server,ms=3000){
 server.closeAllConnections?.();
 if(!server.listening)return;
 await Promise.race([
  new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())),
  sleep(ms).then(()=>{throw Error('server close exceeded '+ms+'ms');}),
 ]);
}
async function fixture(t,{handleRequest,interactions}={}){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'m6-http-namespace-'));
 const hooks=interactions??new HookInteractions({directory,recover:false});
 const server=http.createServer(createHookHandler({directory,interactions:hooks,handleRequest}));
 const port=await listen(server);
 t.after(async()=>{
  try{hooks.close?.();}finally{await closeServer(server);await fs.rm(directory,{recursive:true,force:true});}
 });
 return {directory,server,port,hooks};
}
// Raw byte exchange keeps the request-target exactly as written; fetch/URL would normalize it.
function rawExchange(port,target,{method='GET',headers={},body=null}={}){
 return new Promise((resolve,reject)=>{
  const socket=net.connect(port,'127.0.0.1'),chunks=[];
  const timer=setTimeout(()=>{socket.destroy();reject(Error('raw exchange timeout for '+JSON.stringify(target)));},3000);timer.unref();
  socket.on('connect',()=>{
   const lines=[method+' '+target+' HTTP/1.1','Host: 127.0.0.1','Connection: close',...Object.entries(headers).map(([key,value])=>key+': '+value)];
   if(body!==null)lines.push('Content-Length: '+Buffer.byteLength(body));
   socket.write(lines.join('\r\n')+'\r\n\r\n'+(body??''));
  });
  socket.on('data',chunk=>chunks.push(chunk));
  socket.on('error',error=>{clearTimeout(timer);reject(error);});
  socket.on('close',()=>{
   clearTimeout(timer);
   const raw=Buffer.concat(chunks).toString('latin1'),split=raw.indexOf('\r\n\r\n');
   const head=split<0?raw:raw.slice(0,split),payload=split<0?'':raw.slice(split+4);
   resolve({status:Number((head.split('\r\n')[0]||'').split(' ')[1]),raw,body:payload});
  });
 });
}
// Deliberately never ends the request body: rejection must not wait for (or read) it.
function slowBody(port,target){
 return new Promise((resolve,reject)=>{
  const request=http.request({host:'127.0.0.1',port,path:target,method:'POST',headers:{authorization:'Bearer must-not-be-read'}});
  const timer=setTimeout(()=>{request.destroy();reject(Error('rejection waited for the request body'));},2000);timer.unref();
  request.on('response',response=>{let body='';response.on('data',chunk=>body+=chunk);response.on('end',()=>{clearTimeout(timer);request.destroy();resolve({status:response.statusCode,body});});});
  request.on('error',error=>{clearTimeout(timer);reject(error);});
  request.write('unfinished-body-chunk');
 });
}
function postJson(port,target,event,headers={}){
 return new Promise((resolve,reject)=>{
  const body=JSON.stringify(event);
  const request=http.request({host:'127.0.0.1',port,path:target,method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),...headers}},response=>{let data='';response.on('data',chunk=>data+=chunk);response.on('end',()=>resolve({status:response.statusCode,body:data,headers:response.headers}));});
  request.on('error',reject);request.end(body);
 });
}
function fakeResponse(){
 return {headersSent:false,status:null,headers:null,body:'',ended:false,destroyed:false,
  writeHead(status,headers){this.headersSent=true;this.status=status;this.headers=headers;return this;},
  end(chunk){this.body+=chunk??'';this.ended=true;return this;},
  destroy(){this.destroyed=true;}};
}
async function fakeCall(handler,target){
 let authorizationReads=0,bodyReads=0;
 const headers={};
 Object.defineProperty(headers,'authorization',{get(){authorizationReads++;throw Error('authorization must not be read');}});
 const req={url:target,method:'POST',headers,resume(){},[Symbol.asyncIterator](){bodyReads++;throw Error('body must not be read');}};
 const res=fakeResponse();
 await handler(req,res);
 return {res,authorizationReads,bodyReads};
}

test('H1 reserved MCP/CLI roots, subpaths and queries return empty 404 for every method without touching extension or state',async t=>{
 let calls=0;
 const {directory,port}=await fixture(t,{handleRequest:(req,res)=>{calls++;res.writeHead(200).end('extension');return true;}});
 const before=await fs.readdir(directory,{recursive:true});
 const targets=['/native-mcp','/native-mcp/','/native-mcp/route','/native-mcp/route?x=1','/native-cli','/native-cli/','/native-cli/run','/native-cli/run?next=/native-mcp/x'];
 for(const target of targets)for(const method of ['GET','POST','DELETE']){
  const result=await rawExchange(port,target,{method,body:method==='GET'?null:''});
  assert.equal(result.status,404,target+' '+method);
  assert.equal(result.body,'',target+' '+method+' must have an empty body');
  assert.equal(/^location:/im.test(result.raw),false,target+' must not redirect');
  assert.equal(/native-(?:mcp|cli)/.test(result.raw),false,target+' must not echo the requested path');
 }
 assert.equal(calls,0,'extension callback count');
 assert.deepEqual(await fs.readdir(directory,{recursive:true}),before,'no receipt, stream, registry or interaction state may change');
});

test('H2 a slow never-ending body still receives the reserved rejection without invoking extension',async t=>{
 let calls=0,marker=false;
 const {port}=await fixture(t,{handleRequest:(req,res)=>{calls++;marker=true;throw Error('extension must not run');}});
 for(const target of ['/native-mcp/slow','/native-cli/slow']){
  const result=await slowBody(port,target);
  assert.equal(result.status,404,target);
  assert.equal(result.body,'');
 }
 assert.equal(calls,0);
 assert.equal(marker,false);
});

test('H2 fake request proves Authorization getter and body iterator are untouched and callbacks cannot opt out',async()=>{
 let marker=false,calls=0;
 const callbacks=[
  ()=>{calls++;marker=true;return true;},
  ()=>{calls++;marker=true;throw Error('extension must not run');},
  ()=>{calls++;marker=true;return false;},
 ];
 for(const handleRequest of callbacks)for(const target of ['/native-mcp/x','/native-cli/x']){
  const handler=createHookHandler({directory:'unused',interactions:{},handleRequest});
  const result=await fakeCall(handler,target);
  assert.equal(result.res.status,404,target);
  assert.equal(result.res.body,'');
  assert.equal(result.authorizationReads,0,'Authorization getter');
  assert.equal(result.bodyReads,0,'body iterator');
 }
 assert.equal(calls,0);
 assert.equal(marker,false);
});

test('H3 direct handler rejects ambiguous and non-canonical targets with 400 before extension',async()=>{
 const targets=[
  '/native-mcp%2froute','/%6eative-mcp','/native%252fmcp/x','/native-mcp%zz',
  '/native-mcp\\route','/terminal-chat\\Stop',
  'http://127.0.0.1/native-mcp','https://example.test/native-mcp',
  '//127.0.0.1/native-mcp','///native-mcp',
  '/terminal-chat/../native-mcp/x','/./native-mcp','/native-mcp/.','/native-mcp/..',
  '/native-mcp#fragment','/terminal-chat//Stop','/terminal-chat///Stop',
  '/Native-MCP','/Native-MCP/x','/NATIVE-CLI/run','/Native-Mcp',
  '*','terminal-chat/Stop','','/a b','/native-mcp\u0001x',
 ];
 for(const target of targets){
  let calls=0;
  const handler=createHookHandler({directory:'unused',interactions:{},handleRequest(){calls++;return true;}});
  const result=await fakeCall(handler,target);
  assert.equal(result.res.status,400,JSON.stringify(target));
  assert.equal(result.res.body,'',JSON.stringify(target)+' body');
  assert.equal(result.authorizationReads,0,JSON.stringify(target)+' Authorization');
  assert.equal(result.bodyReads,0,JSON.stringify(target)+' body iterator');
  assert.equal(calls,0,JSON.stringify(target)+' extension');
 }
});

test('H3 raw HTTP ambiguous targets are refused without reaching extension',async t=>{
 let calls=0;
 const {port}=await fixture(t,{handleRequest:(req,res)=>{calls++;res.writeHead(200).end('bad');return true;}});
 const targets=['/native-mcp%2froute','/%6eative-mcp','/native%252fmcp/x','/native-mcp%zz','/native-mcp\\route','http://127.0.0.1/native-mcp','//127.0.0.1/native-mcp','/terminal-chat/../native-mcp/x','/native-mcp#fragment','/Native-MCP','/NATIVE-CLI/run','/terminal-chat//Stop'];
 for(const target of targets){
  const result=await rawExchange(port,target,{headers:{Authorization:'Bearer must-not-be-read'}});
  assert.equal(result.status,400,JSON.stringify(target));
  assert.equal(result.body,'');
  assert.equal(/must-not-be-read/.test(result.raw),false,JSON.stringify(target)+' must not echo Authorization');
  assert.equal(/^location:/im.test(result.raw),false,JSON.stringify(target)+' must not redirect');
 }
 assert.equal(calls,0);
 const control=await rawExchange(port,'/native-mcp\u0001x');
 assert.equal(control.status,400);
 assert.equal(calls,0);
 t.diagnostic('Node llhttp rejects raw control characters before the product handler; the H3 direct-handler test is the product coverage for that case.');
});

test('H4 lookalike namespaces and query-only references pass through to the original extension',async t=>{
 const seen=[];
 const {port}=await fixture(t,{handleRequest:(req,res)=>{seen.push(req.url);res.writeHead(200,{'Content-Type':'text/plain','Content-Length':'9'}).end('extension');return true;}});
 for(const target of ['/native-mcp-other','/native-cli-other','/native-mcp-other/x','/native-cli-other/run?a=/native-cli/b','/safe?next=/native-mcp/x','/safe?next=/native-cli','/native-mcpish']){
  const result=await rawExchange(port,target);
  assert.equal(result.status,200,target);
  assert.equal(result.body,'extension',target);
 }
 assert.deepEqual(seen,['/native-mcp-other','/native-cli-other','/native-mcp-other/x','/native-cli-other/run?a=/native-cli/b','/safe?next=/native-mcp/x','/safe?next=/native-cli','/native-mcpish']);
});

test('H5 original hook routing, validation and unmanaged empty 200 are unchanged',async t=>{
 const reg={v:1,terminalId:'t',sessionId:'claude',runId:'run',acpSessionId:'acp'};
 const interactions={handled:0,handle(req,res){this.handled++;res.writeHead(200,{'Content-Type':'application/json'}).end('{"ok":true}');return Promise.resolve();}};
 const {directory,port}=await fixture(t,{interactions});
 await fs.writeFile(path.join(directory,'t.json'),JSON.stringify(reg));
 const body={session_id:'claude',message_id:'m1',turn_id:'turn1',index:0,delta:'hi',final:false};
 for(const event of [{...body,hook_event_name:'MessageDisplay'},{hook_event_name:'Stop',session_id:'claude'},{hook_event_name:'StopFailure',session_id:'claude'}]){
  const response=await postJson(port,'/terminal-chat/'+event.hook_event_name,event,{'X-Paseo-Terminal-Id':'t'});
  assert.equal(response.status,200,event.hook_event_name);
 }
 const rows=(await fs.readFile(path.join(directory,'streams','t.run.ndjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(rows.map(row=>row.hook_event_name),['MessageDisplay','Stop','StopFailure']);
 assert.equal(rows[0].delta,'hi');
 const permission=await postJson(port,'/terminal-chat/PermissionRequest',{hook_event_name:'PermissionRequest',tool_name:'Bash',session_id:'claude'},{'X-Paseo-Terminal-Id':'t'});
 assert.equal(permission.status,200);
 assert.equal(interactions.handled,1);
 const question=await postJson(port,'/terminal-chat/PreToolUse',{hook_event_name:'PreToolUse',tool_name:'AskUserQuestion',session_id:'claude'},{'X-Paseo-Terminal-Id':'t'});
 assert.equal(question.status,200);
 assert.equal(interactions.handled,2);
 const bash=await postJson(port,'/terminal-chat/PreToolUse',{hook_event_name:'PreToolUse',tool_name:'Bash',session_id:'claude'},{'X-Paseo-Terminal-Id':'t'});
 assert.equal(bash.status,200);
 assert.equal(bash.body,'');
 assert.equal(interactions.handled,2);
 assert.equal((await rawExchange(port,'/terminal-chat/Stop')).status,404);
 assert.equal((await rawExchange(port,'/terminal-chat/Stop?x=1')).status,404);
 const bad=await postJson(port,'/terminal-chat/Stop',{hook_event_name:'MessageDisplay',session_id:'claude'},{'X-Paseo-Terminal-Id':'t'});
 assert.equal(bad.status,400);
 const before=await fs.readdir(directory,{recursive:true});
 const missing=await postJson(port,'/terminal-chat/Stop',{hook_event_name:'Stop',session_id:'claude'});
 assert.equal(missing.status,200);
 assert.equal(missing.body,'');
 assert.deepEqual(await fs.readdir(directory,{recursive:true}),before,'missing terminal header must not scan or write registry state');
});

test('H6 repeated rejected requests and client aborts leave no unhandled error or leaked connection',async t=>{
 let calls=0;
 const {port,server}=await fixture(t,{handleRequest:(req,res)=>{calls++;res.writeHead(200).end('ok');return true;}});
 const failures=[];
 const onFailure=error=>failures.push(error);
 process.on('unhandledRejection',onFailure);
 process.on('uncaughtException',onFailure);
 try{
  for(let i=0;i<10;i++)assert.equal((await rawExchange(port,'/native-mcp/leak-'+i,{method:'POST',body:'x'})).status,404);
  for(let i=0;i<10;i++)await new Promise(resolve=>{
   const socket=net.connect(port,'127.0.0.1',()=>{socket.write('POST /native-cli/abort HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 1000\r\n\r\npartial');setImmediate(()=>{socket.destroy();resolve();});});
   socket.on('error',resolve);
  });
  await sleep(50);
  assert.deepEqual(failures,[]);
  assert.equal((await rawExchange(port,'/safe?ok=1')).status,200);
  assert.equal(calls,1);
  const connections=await new Promise((resolve,reject)=>server.getConnections((error,count)=>error?reject(error):resolve(count)));
  assert.equal(connections,0);
 }finally{
  process.off('unhandledRejection',onFailure);
  process.off('uncaughtException',onFailure);
 }
});
