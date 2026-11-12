import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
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
export function nativeCliMode(args){
 if(!Array.isArray(args)||!args.every(a=>typeof a==='string'))throw error('NATIVE_CLI_ARGUMENT_INVALID','CLI arguments must be strings');
 if(args[0]?.startsWith('-')&&!['--help','--version','-h','-V'].includes(args[0]))throw error('NATIVE_CLI_ARGUMENT_UNSUPPORTED','Put the CLI command before its options in the guarded entry');
 if(args[0]==='agent'&&args[1]?.startsWith('-')&&!['--help','-h'].includes(args[1]))throw error('NATIVE_CLI_ARGUMENT_UNSUPPORTED','Put the agent subcommand before its options in the guarded entry');
 const start=args[0]==='send'?1:args[0]==='agent'&&args[1]==='send'?2:null;
 if(start===null)return 'passthrough';
 let noWait=false;
 const values=new Set(['--prompt','--prompt-file','--image','--behavior','--host','--home']);
 for(let i=start;i<args.length;i++){
  const arg=args[i];if(arg==='--')break;
  if(arg==='--no-wait'){noWait=true;continue;}
  if(values.has(arg)){i++;continue;}
  if(arg.startsWith('-')&&arg!=='--json'&&!/^(--prompt|--prompt-file|--image|--behavior|--host|--home)=/.test(arg))throw error('NATIVE_CLI_ARGUMENT_UNSUPPORTED','Unsupported send option in guarded entry');
 }
 if(!noWait)throw error('NATIVE_SEND_REQUIRES_NO_WAIT','Use send --no-wait explicitly for admission, then query completion separately; no arguments were changed');
 return 'admitted';
}
export async function runGuardedNativeCli({directory,sessionId,identity,assertCurrent,command,cwd,env,resultKind='admitted',timeoutMs=30000,waitMs=12000,stdio='inherit'}){
 if(!Number.isFinite(timeoutMs)||timeoutMs<=0||!['admitted','command-exit'].includes(resultKind))throw error('NATIVE_RUN_INVALID','Invalid CLI deadline or result kind');
 if(typeof assertCurrent!=='function')throw error('NATIVE_RUN_INVALID','A current-binding assertion is required');
 if(/\.(cmd|bat)$/i.test(command.program))throw error('NATIVE_CLI_DIRECT_REQUIRED','Guarded CLI requires the direct executable descriptor');
 const context={directory,sessionId};
 return withNativeRunChange(context,async()=>{
  await assertCurrent();
  const attemptId=randomUUID(),file=path.join(session(directory,sessionId),attemptId+'.json');
  let row={version:1,attemptId,sessionId,agentId:identity.agentId,runId:identity.runId,epoch:identity.epoch??null,ownerPid:process.pid,childPid:null,phase:'in-flight',startedAt:new Date().toISOString()};
  save(file,row); // Must finish before spawn. No prompt, argv or secrets persisted.
  return new Promise((resolve,reject)=>{
   let child,timer,finished=false,spawned=false;
   const finish=(code,cause,{notStarted=false,timedOut=false}={})=>{
    if(finished)return;finished=true;clearTimeout(timer);
    const ok=!cause&&code===0;
    row={...row,phase:ok||notStarted?'complete':'unknown',result:ok?resultKind:notStarted?'not-started':'unknown',exitCode:code??null,errorCode:cause?.code??null,finishedAt:new Date().toISOString()};
    try{save(file,row);}catch(e){child?.unref();reject(error('NATIVE_RUN_RECEIPT_WRITE_FAILED','Receipt update failed; original pending receipt remains blocking'));return;}
    if(timedOut)child?.unref();
    if(ok)resolve({code:0,receipt:row});
    else if(notStarted)reject(Object.assign(cause,{receipt:row}));
    else reject(Object.assign(error('NATIVE_SEND_RESULT_UNKNOWN',`Native CLI outcome unknown (${cause?.code??'exit '+code}); receipt ${attemptId} blocks this run; do not retry automatically`),{receipt:row}));
   };
   try{
    child=spawn(command.program,command.args,{cwd,env,stdio,shell:false,windowsHide:true,detached:true,windowsVerbatimArguments:command.windowsVerbatimArguments});
    child.once('spawn',()=>{
     spawned=true;row={...row,childPid:child.pid};
     try{save(file,row);}catch(e){finish(null,error('NATIVE_RUN_RECEIPT_WRITE_FAILED','Child started but receipt update failed'));child.unref();}
    });
    child.once('error',e=>finish(null,e,{notStarted:!spawned&&!child.pid}));
    child.once('close',code=>finish(code));
    timer=setTimeout(()=>finish(null,error('NATIVE_CLI_TIMEOUT','CLI admission deadline exceeded'),{timedOut:true}),timeoutMs);
   }catch(e){finish(null,e,{notStarted:!spawned&&!child?.pid});}
  });
 },{waitMs});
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
