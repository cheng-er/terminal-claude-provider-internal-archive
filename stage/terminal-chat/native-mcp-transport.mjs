// Stateless MCP transport only. Admission, durable receipts and lifecycle locks are injected.
import http from 'node:http';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {finished} from 'node:stream/promises';
import {MCP_STOP_WAIT_LIMIT_MS,MCP_UPSTREAM_TIMEOUT,validMcpToolName} from './native-mcp-observation.mjs';

const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const own=(v,k)=>Object.hasOwn(v,k);
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);
const rpcId=v=>typeof v==='string'||typeof v==='number'&&Number.isSafeInteger(v);
const generation=v=>Number.isSafeInteger(v)&&v>=0||typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(v);
const loopback=address=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address);
const deny=(res,status)=>{if(!res.headersSent&&!res.destroyed)res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'MCP_TRANSPORT_REJECTED'}));else if(!res.writableFinished)res.destroy();};
const failure=code=>Object.assign(Error(code),{code});
function requestMetadata(body){
 let v;try{v=JSON.parse(body);}catch{throw failure('INVALID_REQUEST');}
 if(!object(v)||v.jsonrpc!=='2.0'||typeof v.method!=='string'||!v.method||own(v,'result')||own(v,'error')||own(v,'id')&&!rpcId(v.id))throw failure('INVALID_REQUEST');
 if(own(v,'params')&&!object(v.params)&&!Array.isArray(v.params))throw failure('INVALID_REQUEST');
 const name=v.method==='tools/call'?v.params?.name:undefined;
 const toolName=validMcpToolName(name)?name:undefined;
 return {rpcMethod:v.method,hasId:own(v,'id'),rpcId:v.id,toolName};
}
function responseEvidence(metadata,type,status,maxJson,maxEvent){
 const decoder=new TextDecoder('utf-8',{fatal:true}),chunks=[];let bytes=0,invalid=false,terminals=0,kind=null,handshake=false,text='',data=[],eventBytes=0,eventType='';
 const message=v=>{
  if(!object(v)||v.jsonrpc!=='2.0'){invalid=true;return;}
  if(own(v,'method')){if(typeof v.method==='string'&&v.method&&!own(v,'result')&&!own(v,'error')&&(!own(v,'id')||rpcId(v.id)))return;invalid=true;return;}
  if(!metadata.hasId||!own(v,'id')||v.id!==metadata.rpcId||own(v,'result')===own(v,'error')||own(v,'error')&&(!object(v.error)||!Number.isInteger(v.error.code)||typeof v.error.message!=='string')){invalid=true;return;}
  terminals++;kind=own(v,'error')?'rpc-error':'rpc-result';
  if(kind==='rpc-result'&&object(v.result)){
   if(metadata.rpcMethod==='initialize')handshake=typeof v.result.protocolVersion==='string'&&object(v.result.capabilities)&&object(v.result.serverInfo);
   if(metadata.rpcMethod==='tools/list')handshake=Array.isArray(v.result.tools)&&v.result.tools.every(tool=>object(tool)&&typeof tool.name==='string'&&object(tool.inputSchema));
  }
 };
 const frame=()=>{if(!data.length){eventType='';eventBytes=0;return;}if(eventType&&eventType!=='message')invalid=true;try{message(JSON.parse(data.join('\n')));}catch{invalid=true;}data=[];eventType='';eventBytes=0;};
 const line=l=>{if(l===''){frame();return;}if(l.startsWith(':'))return;const i=l.indexOf(':'),key=i<0?l:l.slice(0,i),value=i<0?'':l.slice(i+1).replace(/^ /,'');if(key==='data'){data.push(value);eventBytes+=Buffer.byteLength(value);if(eventBytes>maxEvent)invalid=true;}if(key==='event')eventType=value;};
 const consume=final=>{let i;while((i=text.search(/[\r\n]/))>=0){if(!final&&text[i]==='\r'&&i===text.length-1)break;const l=text.slice(0,i),n=text[i]==='\r'&&text[i+1]==='\n'?2:1;text=text.slice(i+n);line(l);}if(Buffer.byteLength(text)>maxEvent){invalid=true;text='';data=[];}};
 return {
  feed(chunk){bytes+=chunk.length;
   if(!metadata.hasId)return;
   if(type==='application/json'){if(bytes<=maxJson)chunks.push(chunk);else{invalid=true;chunks.length=0;}}
   else if(type==='text/event-stream'&&!invalid){try{text+=decoder.decode(chunk,{stream:true});consume(false);}catch{invalid=true;}}
   else invalid=true;
  },
  finish(){
   if(!metadata.hasId)return status===202&&bytes===0?{kind:'notification-accepted',httpStatus:status,responseBytes:bytes}:null;
   if(type==='application/json'&&!invalid)try{message(JSON.parse(decoder.decode(Buffer.concat(chunks))));}catch{invalid=true;}
   if(type==='text/event-stream'&&!invalid)try{text+=decoder.decode();consume(true);if(text||data.length)invalid=true;}catch{invalid=true;}
   return status>=200&&status<300&&!invalid&&terminals===1?{kind,httpStatus:status,rpcId:metadata.rpcId,responseBytes:bytes,...(handshake?{paseoHandshake:true}:{})}:null;
  },
 };
}
function upstreamSnapshot(value,identity){
 if(!object(value)||typeof value.url!=='string'||!object(value.headers??{}))throw failure('INVALID_UPSTREAM');
 const url=new URL(value.url);
 if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.hash||url.pathname!=='/mcp/agents'||url.searchParams.getAll('callerAgentId').length!==1||url.searchParams.get('callerAgentId')!==identity.agentId)throw failure('INVALID_UPSTREAM');
 const headers={};for(const [k,v]of Object.entries(value.headers??{})){if(typeof v!=='string'||/[\r\n]/.test(k+v)||['host','connection','content-length','transfer-encoding','upgrade','trailer','proxy-authorization','proxy-authenticate'].includes(k.toLowerCase()))throw failure('INVALID_UPSTREAM');headers[k.toLowerCase()]=v;}
 return {url,headers};
}

export function createNativeMcpTransport({routePath,secret,identity,adapter,recordObservation,log=()=>{},allowedOrigins=[],maxRequestBytes=16777216,maxJsonEvidenceBytes=16777216,maxSseEventBytes=16777216,settleTimeoutMs=MCP_STOP_WAIT_LIMIT_MS}){
 if(typeof routePath!=='string'||!/^\/native-mcp\/[a-zA-Z0-9_-]{8,128}$/.test(routePath)||typeof secret!=='string'||secret.length<32||/[^\x21-\x7e]/.test(secret)||!object(identity)||!['agentId','sessionId','runId'].every(k=>id(identity[k]))||!Number.isSafeInteger(identity.epoch)||identity.epoch<0||!['begin','complete','unknown'].every(k=>typeof adapter?.[k]==='function'))throw failure('INVALID_TRANSPORT_CONFIG');
 if(!Array.isArray(allowedOrigins)||!allowedOrigins.every(v=>typeof v==='string')||![maxRequestBytes,maxJsonEvidenceBytes,maxSseEventBytes,settleTimeoutMs].every(v=>Number.isSafeInteger(v)&&v>0))throw failure('INVALID_TRANSPORT_CONFIG');
 const bound=Object.freeze(Object.fromEntries(['agentId','sessionId','runId','epoch'].map(k=>[k,identity[k]]))),active=new Set(),expectedAuth=Buffer.from('Bearer '+secret);let closed=false,settlementFailures=0;
 const emit=(code,a,status)=>{try{log(code,{requestRef:a?.requestRef,identity:bound,...(Number.isInteger(status)?{httpStatus:status}:{})});}catch{/* Logging cannot change admission or settlement. */}};
 async function handle(req,res){
  const pathname=typeof req.url==='string'?req.url.split('?')[0]:'';
  if(pathname!==routePath)return false;
  const a={requestRef:randomUUID(),receipts:[],controller:new AbortController(),discard:false};
  let finish,stopObservation,timer,inspector;
  a.done=new Promise(r=>finish=r);active.add(a);
  const observe=value=>{if(!value||value.receipt===undefined||value.receipt===null)return;const found=a.receipts.find(r=>Object.is(r.receipt,value.receipt));if(found){if(found.generation!==value.generation)a.contractInvalid=true;}else{a.receipts.push({receipt:value.receipt,generation:value.generation});if(a.receipts.length>1)a.contractInvalid=true;}};
  const detach=()=>a.controller.abort();
  const onClose=()=>{if(!res.writableFinished)detach();};
  const abandon=reason=>{a.discard=true;inspector=null;detach();stopObservation?.({reason});};
  a.stop=()=>{abandon('TRANSPORT_CLOSED');res.destroy();req.destroy();};
  res.on('close',onClose);res.on('error',detach);req.on('aborted',detach);
  async function unknown(reason){for(const r of a.receipts){try{await adapter.unknown({...r,identity:bound,requestRef:a.requestRef,reason});emit('UNKNOWN_RECORDED',a);}catch{settlementFailures++;emit('SETTLEMENT_FAILED',a);} }a.settled=true;}
  async function complete(evidence){
   if(a.receipts.length!==1||a.contractInvalid){await unknown('ADAPTER_CONTRACT_INVALID');return;}
   try{await adapter.complete({...a.receipts[0],identity:bound,requestRef:a.requestRef,evidence});a.settled=true;emit('COMPLETE',a,evidence.httpStatus);}
   catch{a.settled=true;settlementFailures++;emit('SETTLEMENT_FAILED',a);}
  }
  try{
   if(closed){deny(res,503);return true;}
   const raw=req.rawHeaders??[],duplicates=name=>raw.filter((v,i)=>i%2===0&&v.toLowerCase()===name).length>1;
   const authorities=[`127.0.0.1:${req.socket.localPort}`,`localhost:${req.socket.localPort}`];
   if(!loopback(req.socket.remoteAddress)||!loopback(req.socket.localAddress)||!authorities.includes(req.headers.host)||duplicates('host')||duplicates('origin')||req.headers.origin!==undefined&&!allowedOrigins.includes(req.headers.origin)){deny(res,403);return true;}
   const auth=Buffer.from(typeof req.headers.authorization==='string'?req.headers.authorization:'');
   if(duplicates('authorization')||auth.length!==expectedAuth.length||!timingSafeEqual(auth,expectedAuth)){deny(res,401);return true;}
   if(req.url!==routePath||['mcp-session-id','last-event-id','x-caller-agent-id','calleragentid','x-paseo-agent-id','x-upstream-url','x-mcp-upstream-url','x-upstream-authorization'].some(k=>req.headers[k]!==undefined)){deny(res,400);return true;}
   let metadata={rpcMethod:null,hasId:false},body=Buffer.alloc(0);
   if(req.method==='POST'){
    if(String(req.headers['content-type']??'').split(';')[0].trim().toLowerCase()!=='application/json'){deny(res,415);return true;}
    let size=0;const chunks=[];for await(const chunk of req.iterator({destroyOnReturn:false})){size+=chunk.length;if(size>maxRequestBytes){req.resume();deny(res,413);return true;}chunks.push(chunk);}body=Buffer.concat(chunks);let decoded;try{decoded=new TextDecoder('utf-8',{fatal:true}).decode(body);}catch{throw failure('INVALID_REQUEST');}metadata=requestMetadata(decoded);
   }
   let lease;
   try{lease=await adapter.begin({identity:bound,requestRef:a.requestRef,httpMethod:req.method,rpcMethod:metadata.rpcMethod,signal:a.controller.signal,onReceipt:observe});observe(lease);}
   catch(error){observe(error);if(a.receipts.length)await unknown('BEGIN_FAILED_AFTER_RECEIPT');deny(res,error?.code==='MCP_RUN_REJECTED'?403:503);emit('BEGIN_REJECTED',a);return true;}
   if(a.controller.signal.aborted||closed||res.destroyed||res.socket?.destroyed){await unknown('DOWNSTREAM_GONE_DURING_BEGIN');deny(res,503);return true;}
   if(!lease||a.receipts.length!==1||a.contractInvalid||!generation(lease.generation))throw failure('ADAPTER_CONTRACT_INVALID');
   const snapshot=upstreamSnapshot(lease.upstream,bound);
   if(req.method!=='POST'){await complete({kind:'not-forwarded',httpStatus:405});if(!res.destroyed)res.writeHead(405,{'Allow':'POST'}).end();return true;}
   const headers={...snapshot.headers,'content-type':'application/json',accept:'application/json, text/event-stream','accept-encoding':'identity','content-length':body.length};
   if(req.headers['mcp-protocol-version']!==undefined&&metadata.rpcMethod!=='server/discover')headers['mcp-protocol-version']=req.headers['mcp-protocol-version'];
   res.setTimeout(0);
   const record=fields=>recordObservation?.({...bound,requestRef:a.requestRef,rpcMethod:metadata.rpcMethod,...fields});
   if(metadata.toolName)record({toolName:metadata.toolName});
   // A closed client only detaches the response sink. The original request is
   // observed until it returns or the settlement deadline wins the race.
   const downstream=()=>!a.discard&&!a.controller.signal.aborted&&!res.destroyed;
   async function forward(){
    const response=await new Promise((resolve,reject)=>{
     const request=http.request(snapshot.url,{method:'POST',headers,agent:false},resolve);
     request.on('error',()=>reject(failure('UPSTREAM_NETWORK_ERROR')));request.end(body);body=null;
    });
    const status=response.statusCode,type=String(response.headers['content-type']??'').split(';')[0].trim().toLowerCase();
    if(a.discard){response.on('error',()=>{}).resume();return {};}
    if(response.headers['mcp-session-id']!==undefined||response.headers['content-encoding']&&response.headers['content-encoding']!=='identity'||status>=300&&status<400){
     response.on('error',()=>{}).resume();deny(res,502);return {reason:'UNSUPPORTED_UPSTREAM_PROTOCOL'};
    }
    const outHeaders={};for(const k of ['content-type','content-length','cache-control','retry-after','mcp-protocol-version'])if(response.headers[k]!==undefined)outHeaders[k]=response.headers[k];
    inspector=responseEvidence(metadata,type,status,maxJsonEvidenceBytes,maxSseEventBytes);
    if(downstream())res.writeHead(status,outHeaders);
    for await(const chunk of response){
     if(a.discard)continue;
     inspector.feed(chunk);
     if(downstream()&&!res.write(chunk)){
      try{await once(res,'drain',{signal:a.controller.signal});}catch{detach();}
     }
    }
    if(a.discard)return {};
    const evidence=inspector.finish();
    let delivered=false;
    if(downstream()){
     const flushed=finished(res,{cleanup:true});res.end();
     try{await flushed;delivered=true;}catch{detach();}
    }
    if(evidence?.paseoHandshake){
     delete evidence.paseoHandshake;
     if(delivered)try{record({handshake:true});}catch{emit('MCP_HANDSHAKE_OBSERVATION_WRITE_FAILED',a);}
    }
    return evidence?{evidence}:{reason:'UNVERIFIED_RPC_TERMINAL'};
   }
   const limit=new Promise(resolve=>{stopObservation=resolve;timer=setTimeout(()=>abandon(MCP_UPSTREAM_TIMEOUT),settleTimeoutMs);});
   const {evidence,reason}=await Promise.race([forward(),limit]);
   clearTimeout(timer);stopObservation=null;
   if(evidence)await complete(evidence);else await unknown(reason);
   if(reason===MCP_UPSTREAM_TIMEOUT)res.destroy();
  }catch(error){
   if(a.receipts.length&&!a.settled)await unknown(a.controller.signal.aborted?'TRANSPORT_ABORTED':'TRANSPORT_FAILED');
   const status=error?.code==='REQUEST_TOO_LARGE'?413:error?.code==='INVALID_REQUEST'?400:503;deny(res,status);emit('TRANSPORT_FAILED',a,status);
  }finally{
   clearTimeout(timer);req.off('aborted',detach);res.off('close',onClose);res.off('error',detach);active.delete(a);finish();
  }
  return true;
 }
 async function close(){closed=true;const pending=[...active];for(const a of pending)a.stop();await Promise.all(pending.map(a=>a.done));if(settlementFailures)throw failure('MCP_SETTLEMENT_FAILED');}
 return Object.freeze({handle,close});
}
