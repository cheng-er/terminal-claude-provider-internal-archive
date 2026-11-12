import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {makeStore,makeCa,makeLeaf,makeMaterials,tlsVerification} from './m6-mcp-registry-tls-fixtures.mjs';
import {createNativeMcpCoordinator} from '../stage/terminal-chat/native-mcp-coordinator.mjs';
import {startNativeMcpTlsListener} from '../stage/terminal-chat/native-mcp-tls-listener.mjs';
import {recoveryLease,issueMcpOpen} from '../stage/terminal-chat/recovery-access.mjs';
import {atomicJson} from '../stage/terminal-chat/registration.mjs';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function makeHttpsCoordinator(t,{upstreamDelayMs=0,discoverMode='json'}={}){
 const f=await makeStore(),ca=makeCa(f.base),leaf=makeLeaf(ca,f.base),materials=makeMaterials(ca,leaf);
 const tlsRef=await f.store.registryTls.provision({materials,assertRegistryOwner:()=>true});
 const directory=f.registry,sid='terminal-https-coordinator',lock=path.join(directory,'coordinator.lock');let bootToken=randomUUID();
 const owner=async()=>{try{const row=JSON.parse(await fs.readFile(lock,'utf8'));return row.pid===process.pid&&row.token===bootToken;}catch{return false;}};
 await fs.writeFile(lock,JSON.stringify({pid:process.pid,token:bootToken,startedAt:new Date().toISOString()}));
 let upstreamHits=0;const upstreamRequests=[];const upstream=http.createServer((req,res)=>{upstreamHits++;let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>setTimeout(()=>{let rpc={id:null};try{rpc=JSON.parse(body);}catch{}upstreamRequests.push({rpcMethod:typeof rpc.method==='string'?rpc.method:null,rpcId:rpc.id??null,protocolVersion:req.headers['mcp-protocol-version']??null});
  if(discoverMode==='real-daemon'&&rpc.method==='server/discover'){
   if(req.headers['mcp-protocol-version']!==undefined){res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',error:{code:-32000,message:'Bad Request: Unsupported protocol version: '+req.headers['mcp-protocol-version']},id:null}));return;}
   res.writeHead(200,{'content-type':'text/event-stream'}).end('event: message\ndata: '+JSON.stringify({jsonrpc:'2.0',id:rpc.id,error:{code:-32601,message:'Method not found'}})+'\n\n');return;
  }
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:rpc.id,result:{ok:true}}));},upstreamDelayMs));});
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 const httpsPort=await new Promise((resolve,reject)=>{const s=http.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
 let mcp=null,listener=null,tlsState=null,listenerReady=false,closed=false,listenerServer=null;
 async function boot(){
  mcp=await createNativeMcpCoordinator({directory,runtime:{nativeMcpPrivateRoot:f.privateRoot,hookPort:1},url:'ws://127.0.0.1:1/ws',bootToken:JSON.parse(await fs.readFile(lock,'utf8')).token,tlsVerification,https:()=>tlsState,listenerAlive:()=>listenerReady,ownerAlive:owner});
  const server=await mcp.store.registryTls.readServer(tlsRef,{assertRegistryOwner:owner});
  const realCreate=https.createServer.bind(https);https.createServer=(...args)=>{listenerServer=realCreate(...args);return listenerServer;};
  try{listener=await startNativeMcpTlsListener({port:httpsPort,tls:{keyPem:server.keyPem,certPem:server.certPem},handleRequest:(req,res)=>mcp.handle(req,res),onUnavailable:()=>{}});}finally{https.createServer=realCreate;}
  tlsState=Object.freeze({origin:listener.origin,tlsRef:Object.freeze({...tlsRef}),assertRegistryOwner:owner});listenerReady=true;
  await mcp.connected(await mcp.connecting());
 }
 await boot();
 const dispose=async()=>{try{await close();}catch{}};
 t.after(async()=>{try{await dispose();}catch{}try{await new Promise(resolve=>upstream.close(resolve));}catch{}try{await fs.rm(f.base,{recursive:true,force:true});}catch{}});
 const formal=()=>recoveryLease(directory,sid,async lease=>{const issued=await issueMcpOpen(directory,sid,{agentId:'actor',lifecycleGeneration:randomUUID(),context:mcp.context.snapshot(),lease});const ref=await mcp.store.locked.createUpstreamSnapshot({owner:{agentId:'actor',sessionId:sid,generation:issued.generation},upstream:{url:'http://127.0.0.1:'+upstream.address().port+'/mcp/agents?callerAgentId=actor',headers:{}},lease});return {issued,intent:{agentId:'actor',acpSessionId:sid,nativeMcpOpen:{version:1,generation:issued.generation,ref}}};});
 const accept=(binding,proposal)=>recoveryLease(directory,sid,lease=>mcp.acceptOpen(binding,proposal,{lease,file:path.join(directory,'managed',sid+'.json')}));
 const prepare=(binding,options={})=>recoveryLease(directory,sid,lease=>mcp.prepareRun(binding,{lease,...options}));
 const commit=async binding=>{await atomicJson(path.join(directory,'managed',sid+'.json'),binding);mcp.observeBinding(binding);return binding;};
 const authFor=async(ref,runBinding)=>mcp.store.readRunAuth(ref,{expectedOwner:{agentId:'actor',sessionId:sid,runId:runBinding.runId,epoch:runBinding.epoch,generation:ref.generation},https:{origin:tlsState.origin,tlsRef:tlsState.tlsRef}});
 const httpsRequest=({routePath,secret,body,method='POST',headers={}})=>new Promise((resolve,reject)=>{const req=https.request({host:'127.0.0.1',port:httpsPort,path:routePath,method,ca:ca.certPem,rejectUnauthorized:true,agent:false,headers:{authorization:'Bearer '+secret,'content-type':'application/json',...headers}},res=>{let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve({status:res.statusCode,body:text,headers:res.headers}));});req.on('error',reject);req.end(body);});
 const mcpRequest=async(runBinding,{body=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}={})=>{const auth=await authFor(runBinding.nativeMcpLaunchContext.runConfig,runBinding);return {auth,response:await httpsRequest({routePath:auth.routePath,secret:auth.secret,body})};};
 const readJson=async file=>JSON.parse(await fs.readFile(file,'utf8'));
 const close=async()=>{if(closed)return;closed=true;const errors=[];try{await mcp.close();}catch(error){errors.push(error);}try{await listener.close();}catch(error){errors.push(error);}if(errors.length===1)throw errors[0];if(errors.length>1)throw new AggregateError(errors,'HTTPS coordinator close failed');};
 const serverError=()=>{if(!listenerServer)throw Error('listener server not captured');listenerServer.emit('error',Object.assign(Error('fixture listener server error'),{code:'EFIXTURE_SERVER_ERROR'}));};
 const restart=async()=>{await close();const nextToken=randomUUID();await fs.writeFile(lock,JSON.stringify({pid:process.pid,token:nextToken,startedAt:new Date().toISOString()}));bootToken=nextToken;tlsState=null;listenerReady=false;closed=false;await boot();};
 return {f,ca,tlsRef,directory,lock,sid,upstream,port:httpsPort,upstreamHits:()=>upstreamHits,upstreamRequests:()=>upstreamRequests.slice(),get mcp(){return mcp;},get listener(){return listener;},get tlsState(){return tlsState;},formal,accept,prepare,commit,authFor,httpsRequest,mcpRequest,readJson,close,dispose,serverError,restart};
}
