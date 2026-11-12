import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {withTerminalLease} from './terminal-lease.mjs';

function error(code,message){return Object.assign(new Error(message),{code});}
const runLeaseScope=new AsyncLocalStorage(),leases=new WeakMap();
const cliAdmissions=new WeakMap();
// Mechanical recovery lease only. Mutating callers must ALSO enforce the
// unresolved-receipt gate. The opaque context cannot be reconstructed from PID.
export async function withNativeRunLease(context,work,options={}){
 session(context.directory,context.sessionId);
 const inherited=leases.get(runLeaseScope.getStore());
 if(inherited?.active&&inherited.directory===context.directory&&inherited.sessionId===context.sessionId)throw error('NATIVE_RUN_LOCK_REENTRY','Use the scoped locked operation instead of acquiring the recovery lease twice');
 return withTerminalLease(context.directory,'recovery-'+context.sessionId,async()=>{
  const file=path.join(context.directory,'terminal-writes','recovery-'+context.sessionId+'.lock');
  const lease=Object.freeze({}),metadata={directory:context.directory,sessionId:context.sessionId,token:JSON.parse(fs.readFileSync(file,'utf8')).token,active:true};leases.set(lease,metadata);
  try{return await runLeaseScope.run(lease,()=>work(lease));}finally{metadata.active=false;}
 },options);
}
export function assertNativeRunLease(context,lease){
 const metadata=leases.get(lease);
 if(!metadata||runLeaseScope.getStore()!==lease||!metadata.active||metadata.directory!==context.directory||metadata.sessionId!==context.sessionId)throw error('NATIVE_RUN_LOCK_REQUIRED','This call requires its own active recovery lease context');
 const held=JSON.parse(fs.readFileSync(path.join(context.directory,'terminal-writes','recovery-'+context.sessionId+'.lock'),'utf8'));
 if(held.pid!==process.pid||held.token!==metadata.token)throw error('NATIVE_RUN_LOCK_REQUIRED','Recovery lease context changed');
}
function session(directory,sessionId){
 if(!path.isAbsolute(directory)||!/^terminal-[a-zA-Z0-9-]+$/.test(sessionId??''))throw error('NATIVE_RUN_INVALID','Absolute registry and managed session identity required');
 return path.join(directory,'native-send-receipts',sessionId);
}
function save(file,value){
 fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';
 const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(temp,file);
}
export function nativeRunStatus({directory,sessionId}){
 const dir=session(directory,sessionId);let names;try{names=fs.readdirSync(dir);}catch(e){if(e.code==='ENOENT')return [];throw e;}
 return names.filter(n=>n.endsWith('.json')).sort().map(name=>{
  let row;try{row=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));}catch{throw error('NATIVE_RUN_RECEIPT_CORRUPT','Unreadable native send receipt blocks this session');}
  if(!row||typeof row!=='object'||Array.isArray(row)||row.version!==1||row.sessionId!==sessionId||!/^[a-f0-9-]{36}$/.test(row.attemptId??'')||name!==row.attemptId+'.json'||typeof row.agentId!=='string'||!row.agentId||typeof row.runId!=='string'||!row.runId||!Number.isSafeInteger(row.ownerPid)||row.ownerPid<=0||!['in-flight','unknown','complete'].includes(row.phase)||row.phase==='complete'&&!['admitted','command-exit','not-started','rejected','writers-terminated-outcome-unknown','mcp-complete'].includes(row.result))throw error('NATIVE_RUN_RECEIPT_CORRUPT','Invalid native send receipt blocks this session');
  if(row.channel==='mcp'&&(!validIdentity(row)||!validGeneration(row.generation)||!validRequestRef(row.requestRef)||row.phase==='complete'&&row.result!=='mcp-complete')||row.channel!==undefined&&row.channel!=='mcp')throw error('NATIVE_RUN_RECEIPT_CORRUPT','Invalid MCP receipt blocks this session');
  if(row.result==='mcp-complete'&&row.channel!=='mcp')throw error('NATIVE_RUN_RECEIPT_CORRUPT','MCP completion has no channel identity');
  if(row.channel==='mcp'&&row.phase==='complete')try{evidenceCopy(row.evidence);}catch{throw error('NATIVE_RUN_RECEIPT_CORRUPT','MCP completion has no valid transport evidence');}
  return row;
 });
}
// PRECONDITION: caller holds recovery-<sessionId> for its entire mutation.
// A uses this inside its existing recoveryLease; it must not acquire it again.
export function assertNativeRunChangeAllowed(context){
 const pending=nativeRunStatus(context).filter(r=>r.phase!=='complete');
 if(pending.length)throw error('NATIVE_RUN_SEND_UNRESOLVED',`Native send ${pending[0].attemptId} has an unresolved result; reconcile evidence before changing run or sending again`);
}
export async function withNativeRunChange(context,work,{waitMs=12000,signal}={}){
 session(context.directory,context.sessionId);
 // Same key as recoveryLease, including its dead-parent lock recovery. Durable
 // receipts below remain blocking even when that mechanical lock is recovered.
 return withNativeRunLease(context,async lease=>{
  assertNativeRunChangeAllowed(context);return work(lease);
 },{waitMs,signal});
}
// The observer reports a real original-method receipt; process exit is never
// an admission result. Its CLI completion promise is awaited OUTSIDE this lock.
export async function withNativeAdmissionRecord({directory,sessionId,identity,assertCurrent,waitMs=12000},observe){
 return withNativeRunChange({directory,sessionId},async()=>{
  await assertCurrent();return recordNativeAdmission({directory,sessionId,identity},observe);
 },{waitMs});
}
// Internal module bridge: only createCliSender can mint this one-use capability.
// No pending-policy boolean, lease, or active evidence crosses a process boundary.
export function withNativeCliAdmission(capability,observe){
 const run=cliAdmissions.get(capability);if(!run)throw error('NATIVE_CLI_ADMISSION_REQUIRED','A private same-adapter CLI sender is required');
 cliAdmissions.delete(capability);return run(observe);
}
function nativeAdmissionJournal({directory,sessionId,identity,generation}){
  const attemptId=randomUUID(),file=path.join(session(directory,sessionId),attemptId+'.json');
  let row={version:1,attemptId,sessionId,agentId:identity.agentId,runId:identity.runId,epoch:identity.epoch??null,...(generation===undefined?{}:{generation}),ownerPid:process.pid,childPid:null,phase:'in-flight',startedAt:new Date().toISOString()};save(file,row);
  const persist=fields=>{const next={...row,...fields};save(file,next);row=next;};
  const update=fields=>{
   if(!fields||Object.keys(fields).some(k=>!['childPid','requestId','clientMessageId'].includes(k)))throw error('NATIVE_SEND_METADATA_INVALID','Observer may update only writer PID and original request/message IDs');
   if(Object.hasOwn(fields,'childPid')&&fields.childPid!==null&&(!Number.isSafeInteger(fields.childPid)||fields.childPid<1))throw error('NATIVE_SEND_METADATA_INVALID','Invalid writer PID');
   for(const key of ['requestId','clientMessageId'])if(Object.hasOwn(fields,key)&&(typeof fields[key]!=='string'||!fields[key]||fields[key].length>512))throw error('NATIVE_SEND_METADATA_INVALID','Invalid original request/message ID');
   persist(fields);
  };
  const finish=evidence=>{
   if(!['admitted','rejected','not-started'].includes(evidence?.kind))throw error('NATIVE_SEND_RESULT_UNKNOWN','No verified CLI admission result');
   if(evidence.kind!=='not-started'&&(typeof row.requestId!=='string'||typeof row.clientMessageId!=='string'||evidence.requestId!==row.requestId||evidence.messageId!==row.clientMessageId))throw error('NATIVE_CLI_RECEIPT_MISMATCH','Admission result differs from the original request/message IDs');
   persist({phase:'complete',result:evidence.kind,deliveryStatus:evidence.status??null,...(typeof evidence.errorCode==='string'&&/^[a-zA-Z0-9_:-]{1,128}$/.test(evidence.errorCode)?{errorCode:evidence.errorCode}:{}),finishedAt:new Date().toISOString()});return {receipt:row,evidence};
  };
  const assertExact=()=>{if(!nativeRunStatus({directory,sessionId}).some(r=>JSON.stringify(r)===JSON.stringify(row)))throw error('NATIVE_CLI_RECEIPT_MISMATCH','CLI receipt changed between admission phases');};
  return {attemptId,update,finish,assertExact,get row(){return row;},unknown:e=>persist({phase:'unknown',result:'unknown',errorCode:e.code??'NATIVE_CLI_OBSERVER_FAILED',finishedAt:new Date().toISOString()})};
}
async function recordNativeAdmission(context,observe){
  const journal=nativeAdmissionJournal(context);let evidence;
  try{
   evidence=await observe({attemptId:journal.attemptId,update:journal.update});return journal.finish(evidence);
  }catch(e){
   try{journal.unknown(e);}
   catch{throw Object.assign(error('NATIVE_RUN_RECEIPT_WRITE_FAILED','Admission receipt write failed; pending/unknown evidence remains blocking'),{receipt:journal.row,admissionEvidence:evidence});}
   throw Object.assign(e,{receipt:journal.row,admissionEvidence:evidence});
  }
}
function nativeCliCommand(args,agentNamespace=true){
 if(!Array.isArray(args)||!args.every(a=>typeof a==='string'))throw error('NATIVE_CLI_ARGUMENT_INVALID','CLI arguments must be strings');
 // Routing only; the original CLI remains the option/argument parser.
 const values=new Set(['--host','--home','--format','-o']);let i=0;
 const skip=()=>{while(i<args.length&&args[i].startsWith('-')){const a=args[i++];if(a==='--')break;if(values.has(a))i++;}};
 skip();if(agentNamespace&&args[i]==='agent'){i++;skip();}
 return args[i];
}
export function nativeCliMode(args){return nativeCliCommand(args)==='send'?'observed':'passthrough';}
// Deliberate recovery only. No PID/age heuristic and no automatic retry. The
// verifier belongs to the trusted coordinator/operator and must prove this
// exact attempt's admission or that ALL its writers have stopped.
export async function reconcileNativeSend(context,{attemptId,evidence,verify},{waitMs=12000}={}){
 if(!/^[a-f0-9-]{36}$/.test(attemptId??'')||!evidence||!['admission-result','writers-terminated'].includes(evidence.kind)||typeof evidence.reference!=='string'||!evidence.reference.trim()||typeof verify!=='function')throw error('NATIVE_SEND_PROOF_REQUIRED','Verified admission result or complete writer termination evidence required');
 if(evidence.kind==='admission-result'&&!['admitted','rejected'].includes(evidence.result))throw error('NATIVE_SEND_PROOF_REQUIRED','Admission evidence needs admitted/rejected result');
 session(context.directory,context.sessionId);
 return withTerminalLease(context.directory,'recovery-'+context.sessionId,async()=>{
  const row=nativeRunStatus(context).find(r=>r.attemptId===attemptId);if(!row)throw error('NATIVE_SEND_RECEIPT_MISSING','Native send receipt missing');
  if(row.channel==='mcp')throw error('NATIVE_SEND_PROOF_REQUIRED','MCP requests require their own request/generation settlement evidence');
  if(row.phase==='complete')throw error('NATIVE_SEND_ALREADY_RESOLVED','Receipt is already resolved');
  if(await verify({...row},{...evidence})!==true)throw error('NATIVE_SEND_PROOF_REJECTED','Evidence did not establish a safe resolution');
  const resolved={...row,phase:'complete',result:evidence.kind==='admission-result'?evidence.result:'writers-terminated-outcome-unknown',resolution:{kind:evidence.kind,reference:evidence.reference},resolvedAt:new Date().toISOString()};
  save(path.join(session(context.directory,context.sessionId),attemptId+'.json'),resolved);return resolved;
 },{waitMs});
}

const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export const validGeneration=v=>Number.isSafeInteger(v)&&v>=0||typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(v);
const validRequestRef=v=>typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(v);
function validIdentity(v){return object(v)&&['agentId','sessionId','runId'].every(k=>typeof v[k]==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v[k]))&&/^terminal-[a-zA-Z0-9-]+$/.test(v.sessionId)&&Number.isSafeInteger(v.epoch)&&v.epoch>=0;}
const sameIdentity=(a,b)=>validIdentity(a)&&validIdentity(b)&&['agentId','sessionId','runId','epoch'].every(k=>a[k]===b[k]);
export function nativeMcpUpstream(value,agentId){
 if(!object(value)||typeof value.url!=='string'||!object(value.headers))throw error('MCP_UPSTREAM_UNAVAILABLE','Trusted upstream snapshot required');
 let url;try{url=new URL(value.url);}catch{throw error('MCP_UPSTREAM_UNAVAILABLE','Invalid upstream snapshot');}
 if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.hash||url.pathname!=='/mcp/agents'||url.searchParams.getAll('callerAgentId').length!==1||url.searchParams.get('callerAgentId')!==agentId)throw error('MCP_UPSTREAM_UNAVAILABLE','Upstream target does not match formal caller');
 const headers={},seen=new Set();
 for(const [key,header]of Object.entries(value.headers)){
  const lower=key.toLowerCase();if(!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(lower)||seen.has(lower)||typeof header!=='string'||/[\r\n\0]/.test(header)||['host','connection','content-length','transfer-encoding','upgrade','trailer','proxy-authorization','proxy-authenticate'].includes(lower))throw error('MCP_UPSTREAM_UNAVAILABLE','Invalid trusted upstream headers');
  seen.add(lower);headers[lower]=header;
 }
 return Object.freeze({url:url.href,headers:Object.freeze(headers)});
}
function evidenceCopy(e){
 if(!object(e)||Object.keys(e).some(k=>!['kind','httpStatus','rpcId','responseBytes'].includes(k))||!['rpc-result','rpc-error','notification-accepted','not-forwarded'].includes(e.kind)||!Number.isInteger(e.httpStatus)||e.httpStatus<100||e.httpStatus>599||(['rpc-result','rpc-error'].includes(e.kind)&&!(e.httpStatus>=200&&e.httpStatus<300))||e.kind==='notification-accepted'&&e.httpStatus!==202||e.kind==='not-forwarded'&&e.httpStatus!==405||Object.hasOwn(e,'rpcId')&&!(typeof e.rpcId==='string'||Number.isSafeInteger(e.rpcId))||Object.hasOwn(e,'responseBytes')&&(!Number.isSafeInteger(e.responseBytes)||e.responseBytes<0))throw error('MCP_EVIDENCE_INVALID','Verified bounded transport evidence required');
 return Object.fromEntries(['kind','httpStatus','rpcId','responseBytes'].filter(k=>Object.hasOwn(e,k)).map(k=>[k,e[k]]));
}
export function createNativeMcpRunAdapter({directory,getRunSnapshot,getUpstreamSnapshot,waitMs=12000}){
 if(!path.isAbsolute(directory??'')||typeof getRunSnapshot!=='function'||typeof getUpstreamSnapshot!=='function')throw error('MCP_RUN_REJECTED','Trusted run and upstream readers required');
 const active=new Map();
 const activeMatches=(receipt,identity,requestRef,generation)=>{
  const proof=active.get(receipt);return proof?.channel==='mcp'&&sameIdentity(proof.identity,identity)&&proof.requestRef===requestRef&&proof.generation===generation;
 };
 const cliStage=row=>row.requestId===undefined&&row.clientMessageId===undefined?(row.childPid===null?'reserved':Number.isSafeInteger(row.childPid)&&row.childPid>0?'writer':null):typeof row.requestId==='string'&&typeof row.clientMessageId==='string'&&Number.isSafeInteger(row.childPid)&&row.childPid>0?'request':null;
 const cliMatches=(row,identity,generation)=>{
  const proof=active.get(row.attemptId);return proof?.channel==='cli'&&proof.attemptId===row.attemptId&&sameIdentity(proof.identity,identity)&&proof.generation===generation&&!proof.signal.aborted&&proof.stage!==null&&proof.stage===cliStage(row)&&proof.row===JSON.stringify(row);
 };
 const context=identity=>({directory,sessionId:identity.sessionId});
 function validateArg(a){if(!object(a)||!validIdentity(a.identity)||!validRequestRef(a.requestRef))throw error('MCP_RUN_REJECTED','Complete run identity and request reference required');}
 function runCopy(value,identity){
  if(!object(value))throw error('MCP_RUN_REJECTED','Current formal run snapshot required');
  const source=value.identity,snapshot={identity:object(source)?Object.freeze(Object.fromEntries(['agentId','sessionId','runId','epoch'].map(k=>[k,source[k]]))):null,generation:value.generation,state:value.state};
  if(snapshot.state!=='committed'||!sameIdentity(snapshot.identity,identity)||!validGeneration(snapshot.generation))throw error('MCP_RUN_REJECTED','Run is not the committed formal identity');
  return Object.freeze(snapshot);
 }
 function checkPending(identity,generation,requestRef,own){
  const rows=nativeRunStatus(context(identity)),pending=rows.filter(r=>r.phase!=='complete');
  if(own&&(!sameIdentity(own,identity)||own.channel!==undefined||own.generation!==generation||own.phase!=='in-flight'||own.ownerPid!==process.pid||!rows.some(r=>JSON.stringify(r)===JSON.stringify(own))))throw error('NATIVE_CLI_RECEIPT_MISMATCH','Own in-flight receipt changed before write authorization');
  // A validated MCP requestRef identifies the symmetric MCP-begin path. CLI
  // send never exempts another CLI, even one owned by this adapter.
  if(pending.some(r=>r.attemptId!==own?.attemptId&&(r.phase!=='in-flight'||!sameIdentity(r,identity)||r.generation!==generation||!(r.channel==='mcp'?activeMatches(r.attemptId,r,r.requestRef,r.generation):requestRef!==undefined&&cliMatches(r,identity,generation)))))throw error('MCP_RUN_UNRESOLVED','Unknown or orphan request blocks admission');
  if(requestRef!==undefined&&rows.some(r=>r.channel==='mcp'&&r.requestRef===requestRef))throw error('MCP_RUN_UNRESOLVED','Request reference already exists; requests are never automatically replayed');
 }
 async function begin(a){
  validateArg(a);if(typeof a.onReceipt!=='function'||!['POST','GET','DELETE'].includes(a.httpMethod)||a.rpcMethod!==null&&(typeof a.rpcMethod!=='string'||!a.rpcMethod||a.rpcMethod.length>256))throw error('MCP_RUN_REJECTED','Invalid MCP request metadata');
  const identity=Object.freeze(Object.fromEntries(['agentId','sessionId','runId','epoch'].map(k=>[k,a.identity[k]]))),request=Object.freeze({identity,requestRef:a.requestRef,httpMethod:a.httpMethod,rpcMethod:a.rpcMethod,onReceipt:a.onReceipt,signal:a.signal});
  const checkAbort=()=>{if(request.signal?.aborted)throw error('MCP_RUN_REJECTED','Request aborted before durable begin');};
  return withNativeRunLease(context(identity),async lease=>{
   const current=runCopy(await getRunSnapshot(identity,{lease}),identity),generation=current.generation;checkAbort();
   checkPending(identity,generation,request.requestRef);
   const snapshot=await getUpstreamSnapshot({identity,generation,lease});checkAbort();
   if(!object(snapshot)||snapshot.generation!==generation)throw error('MCP_UPSTREAM_UNAVAILABLE','Current formal upstream unavailable');
   const upstream=nativeMcpUpstream(snapshot.upstream,identity.agentId);
   const latest=runCopy(await getRunSnapshot(identity,{lease}),identity);
   if(latest.generation!==generation)throw error('MCP_RUN_REJECTED','Formal generation changed during local snapshot reads');
   assertNativeRunLease(context(identity),lease);checkAbort();
   // Settlement can time out and revoke private activity while our local IO
   // awaits under this same lease. Recheck AFTER the last await; keep the rest
   // of persistence/onReceipt synchronous so that proof cannot change midway.
   checkPending(identity,generation,request.requestRef);
   const attemptId=randomUUID(),file=path.join(session(directory,identity.sessionId),attemptId+'.json');
   const row={version:1,channel:'mcp',attemptId,...identity,generation,requestRef:request.requestRef,httpMethod:request.httpMethod,rpcMethod:request.rpcMethod,ownerPid:process.pid,phase:'in-flight',startedAt:new Date().toISOString()};
   save(file,row);
   try{
    const notified=request.onReceipt({receipt:attemptId,generation});if(notified?.then)throw error('MCP_RUN_REJECTED','Receipt callback must be synchronous');
    if(request.signal?.aborted)throw error('MCP_RUN_REJECTED','Request aborted after durable begin');
    active.set(attemptId,Object.freeze({channel:'mcp',identity,requestRef:request.requestRef,generation}));return Object.freeze({receipt:attemptId,generation,upstream});
   }catch(e){
    try{save(file,{...row,phase:'unknown',errorCode:'MCP_BEGIN_FAILED_AFTER_RECEIPT'});}catch{throw Object.assign(error('MCP_SETTLEMENT_FAILED','Pending begin receipt could not be marked unknown'),{receipt:attemptId,generation});}
    throw Object.assign(e,{receipt:attemptId,generation});
   }
  },{waitMs,signal:request.signal});
 }
 async function settle(a,unknown){
  // Capture ownership from immutable private evidence BEFORE lock acquisition
  // or disk reads. Either may fail, yet this exact request is no longer proven
  // active. A mismatched tuple must never revoke another legitimate request.
  const activeReceipt=activeMatches(a?.receipt,a?.identity,a?.requestRef,a?.generation)?a.receipt:null;
  try{
   validateArg(a);if(!/^[a-f0-9-]{36}$/.test(a.receipt??'')||!validGeneration(a.generation))throw error('MCP_RECEIPT_MISMATCH','Exact receipt and generation required');
   return await withNativeRunLease(context(a.identity),()=>{
   const row=nativeRunStatus(context(a.identity)).find(r=>r.attemptId===a.receipt);
   if(!row||row.channel!=='mcp'||!sameIdentity(row,a.identity)||row.requestRef!==a.requestRef||row.generation!==a.generation)throw error('MCP_RECEIPT_MISMATCH','Receipt does not match original request');
   const evidence=unknown?null:evidenceCopy(a.evidence);
   if(unknown&&(typeof a.reason!=='string'||!/^[a-zA-Z0-9_.:-]{1,128}$/.test(a.reason)))throw error('MCP_EVIDENCE_INVALID','Bounded unknown reason code required');
   if(row.phase==='complete'){
    if(!unknown&&JSON.stringify(row.evidence)===JSON.stringify(evidence))return;
    throw error('MCP_RECEIPT_MISMATCH','Receipt already settled with different evidence');
   }
   if(!unknown&&row.phase==='unknown')throw error('MCP_RECEIPT_UNRESOLVED','Unknown request requires explicit reconciliation, not late completion');
   if(unknown&&row.phase==='unknown')return;
   save(path.join(session(directory,a.identity.sessionId),a.receipt+'.json'),{...row,phase:unknown?'unknown':'complete',...(unknown?{errorCode:a.reason}:{result:'mcp-complete',evidence}),finishedAt:new Date().toISOString()});
   },{waitMs});
  }finally{if(activeReceipt!==null)active.delete(activeReceipt);}
 }
 function createCliSender(config){
  if(!validIdentity(config?.identity)||!validGeneration(config.generation)||!path.isAbsolute(config.command?.program??'')||!Array.isArray(config.command?.prefixArgs)||!config.command.prefixArgs.every(v=>typeof v==='string')||!path.isAbsolute(config.cwd??'')||!object(config.env)||config.env.PASEO_AGENT_ID!==config.identity.agentId||!(config.signal instanceof AbortSignal))throw error('NATIVE_CLI_RUNTIME_INVALID','Trusted fixed run, generation, CLI runtime and period signal required');
  const identity=Object.freeze(Object.fromEntries(['agentId','sessionId','runId','epoch'].map(k=>[k,config.identity[k]]))),generation=config.generation;
  const freeze=value=>{if(object(value)||Array.isArray(value)){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
  const pin=freeze(JSON.parse(JSON.stringify(config.pin))),command=Object.freeze({program:config.command.program,prefixArgs:Object.freeze([...config.command.prefixArgs])}),env=Object.freeze({...config.env}),cwd=config.cwd,period=config.signal,timeoutMs=config.timeoutMs??30000,stdio=Array.isArray(config.stdio)?[...config.stdio]:config.stdio;
  return Object.freeze({async send(argv,{signal}={}){
   if(nativeCliCommand(argv,false)!=='send')throw error('NATIVE_CLI_COMMAND_REJECTED','This internal sender accepts canonical send only');
   const userArgs=[...argv],cancel=signal?AbortSignal.any([period,signal]):period,capability=Object.freeze({});
   const assertCurrent=async lease=>{const snapshot=runCopy(await getRunSnapshot(identity,{lease}),identity);if(snapshot.generation!==generation)throw error('MCP_RUN_REJECTED','CLI sender belongs to another formal generation');};
   const assertReady=(lease,own)=>{assertNativeRunLease(context(identity),lease);if(cancel.aborted)throw error('MCP_RUN_REJECTED','CLI admission period was revoked');checkPending(identity,generation,undefined,own);};
   cliAdmissions.set(capability,async observe=>{
    // External startup/connection/response waits never own the recovery lease.
    // Only these local journal/authority phases acquire the original lock.
    let journal,initialized=false;
    const revoke=()=>{if(journal){const proof=active.get(journal.attemptId);if(proof?.channel==='cli'&&proof.attemptId===journal.attemptId&&sameIdentity(proof.identity,identity)&&proof.generation===generation)active.delete(journal.attemptId);}cancel.removeEventListener('abort',revoke);};
    const assertActive=()=>{if(!cliMatches(journal.row,identity,generation))throw error('NATIVE_CLI_INACTIVE','This exact CLI attempt no longer has an active proof');};
    const publish=()=>{const row=journal.row,stage=cliStage(row);
     if(stage===null)throw error('NATIVE_CLI_RECEIPT_MISMATCH','CLI phase requires its exact writer and original ID pair');
     active.set(journal.attemptId,Object.freeze({channel:'cli',attemptId:journal.attemptId,identity,generation,stage,row:JSON.stringify(row),signal:cancel}));
    };
    const update=fields=>{assertActive();const proof=active.get(journal.attemptId);journal.update(fields);if(active.get(journal.attemptId)!==proof||cancel.aborted)throw error('NATIVE_CLI_INACTIVE','CLI proof was revoked during journal update');publish();};
    const authorize=async work=>{try{return await withNativeRunLease(context(identity),async lease=>{
     try{assertActive();journal.assertExact();await assertCurrent(lease);assertReady(lease,journal.row);assertActive();return work();}catch(e){revoke();throw e;}
    },{waitMs,signal:cancel});}catch(e){revoke();throw e;}};
    const settle=work=>withNativeRunLease(context(identity),lease=>{try{assertNativeRunLease(context(identity),lease);journal.assertExact();return work();}catch(e){revoke();throw e;}},{waitMs});
    let evidence;
    try{
     await withNativeRunLease(context(identity),async lease=>{await assertCurrent(lease);assertReady(lease);journal=nativeAdmissionJournal({directory,sessionId:identity.sessionId,identity,generation});if(!cancel.aborted){publish();cancel.addEventListener('abort',revoke,{once:true});}},{waitMs,signal:cancel});
     initialized=true;
     // Cancellation after reservation is certain not-started only while no
     // child exists. The observer owns all classifications after spawn.
     if(cancel.aborted){revoke();evidence={kind:'not-started',errorCode:'NATIVE_CLI_CANCELLED'};}
     else evidence=await observe({attemptId:journal.attemptId,update,invalidate:revoke,registerWriter:(pid,live)=>authorize(()=>{if(!live())throw error('NATIVE_CLI_CANCELLED','CLI startup already ended');update({childPid:pid});}),authorizeRequest:commit=>authorize(commit)});
     return await settle(()=>{const result=journal.finish(evidence);revoke();return result;});
    }catch(e){
     revoke();if(!journal)throw e;if(!initialized)throw Object.assign(e,{receipt:journal.row});
     // finish() updates the private row only AFTER durable save. A subsequent
     // lease-release error must not rewrite that terminal result as unknown.
     if(journal.row.phase==='complete')throw Object.assign(e,{receipt:journal.row,admissionEvidence:evidence});
     try{await settle(()=>journal.unknown(e));}
     catch{throw Object.assign(error('NATIVE_RUN_RECEIPT_WRITE_FAILED','CLI phase could not persist a result; original pending evidence remains blocking'),{receipt:journal.row,admissionEvidence:evidence,cause:e});}
     throw Object.assign(e,{receipt:journal.row,admissionEvidence:evidence});
    }finally{revoke();cancel.removeEventListener('abort',revoke);}
   });
   try{
    const {runObservedNativeCli}=await import('./native-cli-admission.mjs');
    return await runObservedNativeCli({directory,sessionId:identity.sessionId,identity,command:{...command,userArgs},pin,env,cwd,stdio,timeoutMs,waitMs,signal:cancel,admission:capability});
   }finally{cliAdmissions.delete(capability);}
  }});
 }
 return Object.freeze({begin,complete:a=>settle(a,false),unknown:a=>settle(a,true),createCliSender});
}
