import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
import {hookSettings} from './hook-settings.mjs';
import {nativeEnvironment,prepareNativeCli,assertLaunchBinding,assertCurrentBinding,commandFor} from './native-identity.mjs';
import {verifiedNativeMcpLaunchConfig,assertNativeMcpLaunchContext} from './native-mcp-private-config.mjs';
import {completeDirectLaunch,directLaunchArgs,directProgram,recordDirectLaunch,withDirectLaunchLease} from './direct-mcp.mjs';
import {archived} from './terminal-lease.mjs';
import {verifyLaunchProgram,assertLaunchCaCurrent,applyNodeExtraCa,launchFileIdentity,sameLaunchFileIdentity} from './native-mcp-launch-trust.mjs';
import {LAUNCH_STARTUP_BUDGET_MS,LAUNCH_TERMINATION_WAIT_MS} from './launch-budgets.mjs';
const job=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
if(!path.isAbsolute(job.registry??'')||!/^[a-zA-Z0-9_-]{1,128}$/.test(job.runId??''))throw Error('Invalid launch receipt location');
const deadline=Date.now()+LAUNCH_STARTUP_BUDGET_MS,spawnRetry={attempts:5,delayMs:200};
let child=null,finished=false,programProof=null,terminating=false,spawnPending=false,verifying=false,earlyExit,spawnFailed=false,directError;
const launchError=(code,cause)=>{const error=Error(code);error.code=code;if(cause!==undefined)error.cause=cause;return error;};
function finish(code,error,extra={}){if(finished)return;finished=true;const target=path.join(job.registry,'launch',job.runId+'.exit.json'),temp=target+'.tmp';fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(temp,JSON.stringify({runId:job.runId,agentId:job.agentId,code,error:error?.message,pid:child?.pid,...extra,...(programProof?{program:programProof}:{})}));fs.renameSync(temp,target);if(error)console.error('Claude launch failed:',error.message);process.exitCode=code??1;}
function waitForSpawn(target,timeoutMs){
 return new Promise(resolve=>{let done=false;const settle=value=>{if(done)return;done=true;clearTimeout(timer);resolve(value);};const timer=setTimeout(()=>settle({ok:false,error:launchError('MCP_LAUNCH_PROGRAM_UNAVAILABLE',{reason:'SPAWN_TIMEOUT'})}),timeoutMs);target.once('spawn',()=>settle({ok:true}));target.once('error',error=>settle({ok:false,spawnFailed:true,error}));});
}
function waitForExit(target,timeoutMs){
 return new Promise(resolve=>{if(target.exitCode!==null&&target.exitCode!==undefined)return resolve(true);let done=false;const timer=setTimeout(()=>{if(!done){done=true;resolve(false);}},timeoutMs);target.once('exit',()=>{if(!done){done=true;clearTimeout(timer);resolve(true);}});});
}
try{
 if(!path.isAbsolute(job.program)||!Array.isArray(job.args)||!job.args.every(a=>typeof a==='string'))throw Error('Invalid launch job');
 assertLaunchBinding(job);let env=nativeEnvironment(job,process.env);if(!job.terminalVisible)for(const key of Object.keys(env))if(/^PASEO_(?:ACTIVITY_TOKEN|TERMINAL_ACTIVITY_URL)$/i.test(key))delete env[key];const bin=prepareNativeCli(job,path.resolve(process.argv[2]));
 if(!job.terminalVisible)env.PASEO_HOOK_CLI=path.join(bin,'paseo-hidden-hook.cmd').replaceAll('\\','/');
 const pathKey=Object.keys(env).find(k=>k.toLowerCase()==='path')??'PATH';env[pathKey]=bin+path.delimiter+(env[pathKey]??'');
 env.TERMINAL_CHAT_PASEO_COMMAND_FILE=path.join(bin,'paseo-command.json');
 let directStop,directRoot;
 if(job.directMcp){
  const runtime=JSON.parse(fs.readFileSync(job.runtimeFile,'utf8'));
  const binding=assertCurrentBinding(job);
  if(binding.directMcp?.path!==job.directMcp.path||binding.directMcp.sha256!==job.directMcp.sha256)throw launchError('DIRECT_MCP_JOB_STALE');
  directProgram(job.program);
  directRoot=runtime.nativeMcpPrivateRoot;
  directStop=()=>archived(job.registry,env.PASEO_TERMINAL_ID,job.runId);
 }
 const mcp=job.directMcp?null:await verifiedNativeMcpLaunchConfig(job,()=>assertLaunchBinding(job),{deadline});
 if(mcp?.transport==='https'){const launchMode=assertLaunchBinding(job);assertNativeMcpLaunchContext(job,launchMode);}
 if(mcp)job.args.push('--mcp-config',mcp.path);
 if(job.hookPort){const settingsFile=path.join(job.registry,'launch',job.runId+'.settings.json');fs.writeFileSync(settingsFile,JSON.stringify(hookSettings({port:job.hookPort,runtimeFile:job.runtimeFile})));job.args.push('--settings',settingsFile);}
 const policy=mcp?.transport==='https'?{claudeSha256:mcp.claudeSha256,claudeMinVersion:mcp.claudeMinVersion}:null;
 if(policy){
  programProof=verifyLaunchProgram(job.program,mcp.claudePath,policy,{deadline});
  assertLaunchCaCurrent(mcp.caPath,mcp.caSha256,mcp.tlsIdentity,mcp.tlsVerification,job.registry);
  env=applyNodeExtraCa(env,mcp.caPath,mcp.caSha256);
 }
 const launch=async()=>{
 if(directStop)job.args=directLaunchArgs(directRoot,job.acpSessionId,job.directMcp,job.args);
 for(let attempt=1;;attempt++){
  if(directStop?.()){finish(0,undefined,{neverStarted:true,exitedAt:new Date().toISOString()});break;}
  if(Date.now()>=deadline)throw launchError('MCP_LAUNCH_PROGRAM_UNAVAILABLE',{reason:'DEADLINE',phase:'spawn',attempts:attempt-1});
  const command=commandFor(programProof?.path??job.program,job.args);
  spawnPending=true;verifying=true;earlyExit=undefined;
  let candidate;
  try{
   candidate=spawn(command.program,command.args,{cwd:job.cwd,stdio:'inherit',windowsHide:true,shell:false,windowsVerbatimArguments:command.windowsVerbatimArguments,env:{...env,TERMINAL_CHAT_TERMINAL_VISIBLE:job.terminalVisible?'1':'',TERMINAL_CHAT_MANAGED_AGENT:job.agentId,TERMINAL_CHAT_MANAGED_SESSION:job.acpSessionId,TERMINAL_CHAT_MANAGED_RUN:job.runId,TERMINAL_CHAT_LAUNCH_CWD:job.cwd,TERMINAL_CHAT_MANAGED_FRESH:job.freshSession?'1':'',TERMINAL_MIRROR_REGISTRY:job.registry,TERMINAL_CHAT_DAEMON_URL:job.url}});
  }catch(error){spawnFailed=true;throw error;}
  child=candidate;
  candidate.once('exit',(code,signal)=>{
   if(directStop){finish(code,directError,{exitedAt:new Date().toISOString(),...(signal?{signal}:{})});return;}
   earlyExit=code;if(spawnPending||terminating||verifying)return;
   finish(code,undefined,{exitedAt:new Date().toISOString()});
  });
  const spawned=await waitForSpawn(candidate,Math.max(1,Math.min(2000,deadline-Date.now())));
  spawnPending=false;
  spawnFailed=spawned.spawnFailed===true&&!candidate.pid;
  if(!spawned.ok){
   const code=spawned.error?.code;
   if(code!=='ENOENT'&&code!=='EBUSY')throw spawned.error;
   if(attempt>=spawnRetry.attempts||Date.now()>=deadline)throw launchError('MCP_LAUNCH_PROGRAM_UNAVAILABLE',{phase:'spawn',attempts:attempt,last:code});
   await new Promise(resolve=>setTimeout(resolve,Math.max(1,Math.min(spawnRetry.delayMs,deadline-Date.now()))));
   if(policy)programProof=verifyLaunchProgram(job.program,mcp.claudePath,policy,{deadline});
   continue;
  }
  if(directStop){
   if(finished)break;
   const stop=()=>{if(directStop())candidate.kill();};
   const controller=new AbortController();
   const timer=setInterval(stop,100);timer.unref();
   candidate.once('exit',()=>{clearInterval(timer);controller.abort();});
   const started=await recordDirectLaunch(job.registry,job,candidate.pid,env.PASEO_TERMINAL_ID);
   void completeDirectLaunch(job.registry,started,controller.signal).catch(()=>{
    if(!controller.signal.aborted)directError=launchError('DIRECT_MCP_LAUNCH_RECEIPT_FAILED');
   });
   stop();
   break;
  }
  let current=null;try{current=launchFileIdentity(programProof.path);}catch{}
  if(programProof&&!sameLaunchFileIdentity(programProof.identity,current)){
   terminating=true;const detectedAt=new Date().toISOString();let killResult=false,killError=null;
   try{killResult=candidate.kill();}catch(error){killError=error?.message??String(error);}
   const confirmed=earlyExit!==undefined||await waitForExit(candidate,LAUNCH_TERMINATION_WAIT_MS);
   const termination={requested:true,killResult,confirmed,...(killError?{error:killError}:{})};
   verifying=false;
   if(confirmed)finish(null,launchError('MCP_LAUNCH_PROGRAM_CHANGED',{termination}),{exitedAt:new Date().toISOString(),termination});
   else{finish(null,launchError('MCP_LAUNCH_PROGRAM_TERMINATION_UNCONFIRMED',{termination}),{detectedAt,termination});process.exit(1);}
   break;
  }
  verifying=false;
  if(earlyExit!==undefined)finish(earlyExit,undefined,{exitedAt:new Date().toISOString()});
  break;
 }
 };
 if(directStop)await withDirectLaunchLease(job.registry,launch);else await launch();
}catch(e){
 if(job.directMcp&&child?.pid)directError=launchError('DIRECT_MCP_LAUNCH_MONITOR_FAILED');
 else finish(null,e,job.directMcp&&spawnFailed?{neverStarted:true,exitedAt:new Date().toISOString()}:{});
}
