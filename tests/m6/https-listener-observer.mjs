// Test-only observer loaded into the isolated coordinator process. It records
// only request metadata and the SHA-256 of Authorization; it never stores the
// bearer, headers, or bodies.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
const logFile=process.env.M6_HTTPS_OBSERVER_LOG;
const coordinator=path.basename(process.argv[1]??'')==='coordinator.mjs';
const captureBody=process.env.M6_HTTPS_OBSERVER_BODY==='1';
const marker=Symbol.for('m6.https.observer');
const append=value=>{try{fs.appendFileSync(logFile,JSON.stringify({version:1,at:new Date().toISOString(),pid:process.pid,...value})+'\n');}catch{/* Observation cannot affect the server. */}};
if(logFile)append({event:'loaded',coordinator});
if(logFile&&coordinator&&!http.IncomingMessage.prototype[marker]){
 const sha256=value=>createHash('sha256').update(value).digest('hex');
 const originalIterator=http.IncomingMessage.prototype.iterator;
 http.IncomingMessage.prototype.iterator=function(...args){
  const iter=originalIterator.apply(this,args),meta=this[marker];
  if(!meta)return iter;
  return (async function*(){for await(const chunk of iter){if(meta.bodyBytes<65536){meta.chunks.push(chunk);meta.bodyBytes+=chunk.length;}yield chunk;}if(meta.chunks.length)try{const text=Buffer.concat(meta.chunks).toString('utf8'),body=JSON.parse(text);if(body&&typeof body.method==='string')meta.rpcMethod=body.method;if(captureBody)meta.bodyText=text.slice(0,2048);}catch{}})();
 };
 const originalCreateServer=https.createServer;
 https.createServer=function(...args){
  const server=originalCreateServer.apply(this,args);
  server.prependListener('request',(req,res)=>{
   const auth=typeof req.headers.authorization==='string'?req.headers.authorization:'';
   const meta={event:'request',requestId:randomUUID(),method:req.method,url:req.url,host:req.headers.host??null,origin:req.headers.origin??null,rpcMethod:null,authorizationPresent:!!auth,authorizationSha256:auth?sha256(auth):null,authorizationLength:auth.length,bodyBytes:0,chunks:[]};
   req[marker]=meta;
   res.on('close',()=>append({...meta,chunks:undefined,bodyBytes:meta.bodyBytes,responseStatus:res.statusCode,completed:res.writableFinished===true}));
  });
  server.on('tlsClientError',error=>append({event:'tls-client-error',code:error?.code??'TLS_ERROR',message:typeof error?.message==='string'?error.message.slice(0,200):null}));
  server.on('connection',()=>append({event:'tls-connection'}));
  return server;
 };
}
