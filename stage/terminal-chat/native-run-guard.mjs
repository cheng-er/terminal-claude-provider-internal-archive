import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {withTerminalLease} from './terminal-lease.mjs';

function error(code,message){return Object.assign(new Error(message),{code});}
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
  if(!row||typeof row!=='object'||Array.isArray(row)||row.version!==1||row.sessionId!==sessionId||!/^[a-f0-9-]{36}$/.test(row.attemptId??'')||name!==row.attemptId+'.json'||typeof row.agentId!=='string'||!row.agentId||typeof row.runId!=='string'||!row.runId||!Number.isSafeInteger(row.ownerPid)||row.ownerPid<=0||!['in-flight','unknown','complete'].includes(row.phase)||row.phase==='complete'&&!['admitted','command-exit','not-started','rejected','writers-terminated-outcome-unknown'].includes(row.result))throw error('NATIVE_RUN_RECEIPT_CORRUPT','Invalid native send receipt blocks this session');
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
 return withTerminalLease(context.directory,'recovery-'+context.sessionId,async()=>{
  assertNativeRunChangeAllowed(context);return work();
 },{waitMs,signal});
}
// The observer reports a real original-method receipt; process exit is never
// an admission result. Its CLI completion promise is awaited OUTSIDE this lock.
export async function withNativeAdmissionRecord({directory,sessionId,identity,assertCurrent,waitMs=12000},observe){
 return withNativeRunChange({directory,sessionId},async()=>{
  await assertCurrent();const attemptId=randomUUID(),file=path.join(session(directory,sessionId),attemptId+'.json');
  let row={version:1,attemptId,sessionId,agentId:identity.agentId,runId:identity.runId,epoch:identity.epoch??null,ownerPid:process.pid,childPid:null,phase:'in-flight',startedAt:new Date().toISOString()};save(file,row);
  const persist=fields=>{row={...row,...fields};save(file,row);};
  const update=fields=>{
   if(!fields||Object.keys(fields).some(k=>!['childPid','requestId','clientMessageId'].includes(k)))throw error('NATIVE_SEND_METADATA_INVALID','Observer may update only writer PID and original request/message IDs');
   if(Object.hasOwn(fields,'childPid')&&fields.childPid!==null&&(!Number.isSafeInteger(fields.childPid)||fields.childPid<1))throw error('NATIVE_SEND_METADATA_INVALID','Invalid writer PID');
   for(const key of ['requestId','clientMessageId'])if(Object.hasOwn(fields,key)&&(typeof fields[key]!=='string'||!fields[key]||fields[key].length>512))throw error('NATIVE_SEND_METADATA_INVALID','Invalid original request/message ID');
   persist(fields);
  };
  try{
   const evidence=await observe({attemptId,update});
   if(!['admitted','rejected','not-started'].includes(evidence?.kind))throw error('NATIVE_SEND_RESULT_UNKNOWN','No verified CLI admission result');
   persist({phase:'complete',result:evidence.kind,deliveryStatus:evidence.status??null,finishedAt:new Date().toISOString()});return {receipt:row,evidence};
  }catch(e){
   try{persist({phase:'unknown',result:'unknown',errorCode:e.code??'NATIVE_CLI_OBSERVER_FAILED',finishedAt:new Date().toISOString()});}
   catch{throw Object.assign(error('NATIVE_RUN_RECEIPT_WRITE_FAILED','Admission receipt write failed; pending/unknown evidence remains blocking'),{receipt:row});}
   throw Object.assign(e,{receipt:row});
  }
 },{waitMs});
}
export function nativeCliMode(args){
 if(!Array.isArray(args)||!args.every(a=>typeof a==='string'))throw error('NATIVE_CLI_ARGUMENT_INVALID','CLI arguments must be strings');
 // Routing only; the original CLI remains the option/argument parser.
 const values=new Set(['--host','--home','--format','-o']);let i=0;
 const skip=()=>{while(i<args.length&&args[i].startsWith('-')){const a=args[i++];if(a==='--')break;if(values.has(a))i++;}};
 skip();if(args[i]==='agent'){i++;skip();}
 return args[i]==='send'?'observed':'passthrough';
}
// Deliberate recovery only. No PID/age heuristic and no automatic retry. The
// verifier belongs to the trusted coordinator/operator and must prove this
// exact attempt's admission or that ALL its writers have stopped.
export async function reconcileNativeSend(context,{attemptId,evidence,verify},{waitMs=12000}={}){
 if(!/^[a-f0-9-]{36}$/.test(attemptId??'')||!evidence||!['admission-result','writers-terminated'].includes(evidence.kind)||typeof evidence.reference!=='string'||!evidence.reference.trim()||typeof verify!=='function')throw error('NATIVE_SEND_PROOF_REQUIRED','Verified admission result or complete writer termination evidence required');
 if(evidence.kind==='admission-result'&&!['admitted','rejected'].includes(evidence.result))throw error('NATIVE_SEND_PROOF_REQUIRED','Admission evidence needs admitted/rejected result');
 session(context.directory,context.sessionId);
 return withTerminalLease(context.directory,'recovery-'+context.sessionId,async()=>{
  const row=nativeRunStatus(context).find(r=>r.attemptId===attemptId);if(!row)throw error('NATIVE_SEND_RECEIPT_MISSING','Native send receipt missing');
  if(row.phase==='complete')throw error('NATIVE_SEND_ALREADY_RESOLVED','Receipt is already resolved');
  if(await verify({...row},{...evidence})!==true)throw error('NATIVE_SEND_PROOF_REJECTED','Evidence did not establish a safe resolution');
  const resolved={...row,phase:'complete',result:evidence.kind==='admission-result'?evidence.result:'writers-terminated-outcome-unknown',resolution:{kind:evidence.kind,reference:evidence.reference},resolvedAt:new Date().toISOString()};
  save(path.join(session(context.directory,context.sessionId),attemptId+'.json'),resolved);return resolved;
 },{waitMs});
}
