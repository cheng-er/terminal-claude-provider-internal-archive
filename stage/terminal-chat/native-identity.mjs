import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {spawn} from 'node:child_process';
import {nativeCliMode} from './native-run-guard.mjs';
import {runObservedNativeCli} from './native-cli-admission.mjs';

const terminalKeys=new Set(['PASEO_HOOK_CLI','PASEO_TERMINAL_ID','PASEO_WORKSPACE_ID','PASEO_ACTIVITY_TOKEN','PASEO_TERMINAL_ACTIVITY_URL']);
function fail(code,message){throw Object.assign(new Error(message),{code});}
function text(value,name){if(typeof value!=='string'||!value.trim()||value!==value.trim()||/[\0\r\n]/.test(value))fail('IDENTITY_INVALID',`Invalid ${name}`);return value;}
function same(a,b,name){if(a!==b)fail('IDENTITY_CONFLICT',`Conflicting ${name}`);}
export function nativeIdentity({binding,daemonEnv,url,runId=binding.runId}){
 if(!daemonEnv)fail('IDENTITY_MISSING','Trusted session.open.config.env is required');
 const agentId=text(daemonEnv.PASEO_AGENT_ID,'daemon agentId');same(agentId,text(binding.agentId,'binding agentId'),'agentId');
 const workspaceId=text(binding.workspaceId,'project workspaceId'),cwd=text(binding.cwd,'agent cwd');
 if(!path.isAbsolute(cwd))fail('IDENTITY_INVALID','Agent cwd must be absolute');
 same(text(daemonEnv.PASEO_WORKSPACE_ID,'daemon workspaceId'),workspaceId,'workspaceId');
 same(text(daemonEnv.PASEO_AGENT_CWD,'daemon cwd'),cwd,'cwd');
 const env={};for(const [key,value] of Object.entries(daemonEnv))if(key.startsWith('PASEO_')&&!terminalKeys.has(key)){if(typeof value!=='string')fail('IDENTITY_INVALID','Daemon environment must contain strings');env[key]=value;}
 if(env.PASEO_HOME&&env.PASEO_HOST)fail('IDENTITY_CONFLICT','Ambiguous daemon connection target');
 if(env.PASEO_HOME&&!path.isAbsolute(env.PASEO_HOME))fail('IDENTITY_INVALID','PASEO_HOME must be absolute');
 if(!env.PASEO_HOME&&!env.PASEO_HOST)env.PASEO_HOST=text(url,'daemon URL');
 if(env.PASEO_HOST){const host=new URL(env.PASEO_HOST);if(!['ws:','wss:','http:','https:'].includes(host.protocol))fail('IDENTITY_INVALID','Invalid daemon URL');if(url)same(host.href,new URL(url).href,'daemon URL');}
 return {version:1,agentId,workspaceId,cwd,runId:text(runId,'runId'),acpSessionId:text(binding.acpSessionId,'provider sessionId'),env};
}
export function validateCli(cli){
 if(!cli||typeof cli.program!=='string'||!path.isAbsolute(cli.program)||!Array.isArray(cli.args??[])||!(cli.args??[]).every(x=>typeof x==='string'&&!/[\0\r\n]/.test(x)))fail('CLI_PATH_INVALID','runtime.paseoCli requires an absolute program and string args');
 try{if(!fs.statSync(cli.program).isFile())throw Error();}catch{fail('CLI_PATH_MISSING','Paseo CLI program is missing');}
 return {program:cli.program,args:cli.args??[],...(cli.admissionPin?{admissionPin:cli.admissionPin}:{})};
}
export function nativeEnvironment(job,ambient,{cli=false}={}){
 const id=job.nativeIdentity;if(!id||id.version!==1)fail('IDENTITY_MISSING','Launch job needs a fresh trusted nativeIdentity');
 for(const key of ['agentId','runId','acpSessionId','workspaceId','cwd'])same(id[key],job[key],key);
 same(id.env.PASEO_AGENT_ID,id.agentId,'environment agentId');same(id.env.PASEO_AGENT_CWD,id.cwd,'environment cwd');
 const env={...ambient};for(const key of Object.keys(env))if(/^PASEO_/i.test(key)&&!terminalKeys.has(key.toUpperCase()))delete env[key];
 for(const [key,value] of Object.entries(job.env??{})){if(/^PASEO_/i.test(key)){if(!Object.hasOwn(id.env,key)||id.env[key]!==value)fail('IDENTITY_CONFLICT',`Conflicting launcher variable ${key}`);}else env[key]=value;}
 Object.assign(env,id.env);
 if(cli)env.PASEO_WORKSPACE_ID=id.workspaceId;
 else if(!ambient.PASEO_TERMINAL_ID||ambient.PASEO_WORKSPACE_ID!==(job.terminalWorkspaceId??job.workspaceId))fail('TERMINAL_IDENTITY_CONFLICT','Terminal workspace identity mismatch');
 return env;
}
// cmd.exe cannot safely round-trip these characters through a second parse. Fail visibly.
function cmdToken(s){if(/["%!\r\n\0]/.test(s))fail('CLI_ARGUMENT_UNSUPPORTED','Use an executable CLI descriptor for quotes, percent or exclamation in arguments');return '"'+s+'"';}
export function commandFor(program,args,platform=process.platform){
 if(platform==='win32'&&/\.(cmd|bat)$/i.test(program))return {program:path.join(process.env.SystemRoot??'C:\\Windows','System32','cmd.exe'),args:['/d','/s','/c','"'+[program,...args].map(cmdToken).join(' ')+'"'],windowsVerbatimArguments:true};
 return {program,args};
}
export function prepareNativeCli(job,jobFile){
 validateCli(job.paseoCli);
 const dir=path.join(job.registry,'launch',job.runId+'.bin');fs.mkdirSync(dir,{recursive:true});
 const runner=path.join(dir,'paseo-runner.mjs');
 fs.writeFileSync(runner,`import {runNativeCli} from ${JSON.stringify(pathToFileURL(fileURLToPath(import.meta.url)).href)};process.exitCode=1;await runNativeCli(${JSON.stringify(jobFile)},process.argv.slice(2));\n`);
 // A structured caller can bypass shell parsing entirely. Identity still comes
 // from the job and is revalidated by runNativeCli, never from this descriptor.
 fs.writeFileSync(path.join(dir,'paseo-command.json'),JSON.stringify({program:process.execPath,args:[runner],env:{ELECTRON_RUN_AS_NODE:'1'}}));
 if(process.platform==='win32')fs.writeFileSync(path.join(dir,'paseo.cmd'),'@echo off\r\n@set "ELECTRON_RUN_AS_NODE=1"\r\n@'+cmdToken(process.execPath)+' '+cmdToken(runner)+' %*\r\n@exit /b %errorlevel%\r\n');
 else fs.writeFileSync(path.join(dir,'paseo'),'#!/bin/sh\nexec '+[process.execPath,runner].map(s=>"'"+s.replaceAll("'","'\\''")+"'").join(' ')+' "$@"\n',{mode:0o700});
 // Hidden terminals retain PTY identity but must not emit Paseo activity hooks.
 fs.writeFileSync(path.join(dir,'paseo-hidden-hook.cmd'),':; exit 0\n@exit /b 0\n',{mode:0o700});
 return dir;
}
function currentBinding(job){
 if(!/^terminal-[a-zA-Z0-9-]+$/.test(job.acpSessionId))fail('IDENTITY_INVALID','Invalid provider binding session');
 return JSON.parse(fs.readFileSync(path.join(job.registry,'managed',job.acpSessionId+'.json'),'utf8'));
}
export function assertCurrentBinding(job){
 const b=currentBinding(job);
 for(const key of ['agentId','runId','acpSessionId','workspaceId','cwd','terminalWorkspaceId','epoch'])same(b[key],job[key],`current binding ${key}`);
 if(!['starting','running'].includes(b.state))fail('IDENTITY_CONFLICT','Current binding is not an active run');
 return b;
}
const sourceKeys=['agentId','acpSessionId','runId','epoch','terminalId','claudeSessionId','cwd','workspaceId','terminalWorkspaceId'];
export function nativeLaunchPermit(binding,{operation,epoch}){
 text(operation,'takeover operation');if(!Number.isSafeInteger(epoch)||epoch<1)fail('NATIVE_LAUNCH_NOT_AUTHORIZED','Invalid takeover epoch');
 return {version:1,operation,epoch,source:Object.fromEntries(sourceKeys.map(k=>[k,k==='terminalWorkspaceId'?binding[k]??binding.workspaceId:binding[k]]))};
}
// Launch authority is deliberately separate from send authority. A persists
// this permit ONLY in the target launch job, never as a current managed binding.
export function assertLaunchBinding(job,ambient=process.env){
 if(!job.nativeLaunchPermit){assertCurrentBinding(job);return 'current';}
 const permit=job.nativeLaunchPermit,b=currentBinding(job),reject=()=>fail('NATIVE_LAUNCH_NOT_AUTHORIZED','Pending target does not match a dispatched live takeover operation');
 const equal=(a,c)=>{if(!isDeepStrictEqual(a,c))reject();};
 equal(permit.version,1);if(!Number.isSafeInteger(permit.epoch)||permit.epoch<1||typeof permit.operation!=='string'||!permit.operation)reject();
 if(!Number.isSafeInteger(b.epoch)||b.epoch<0)reject();
 for(const key of ['agentId','acpSessionId','runId','terminalId','claudeSessionId','cwd','workspaceId'])if(typeof b[key]!=='string'||!b[key])reject();
 for(const key of sourceKeys)equal(permit.source?.[key],key==='terminalWorkspaceId'?b[key]??b.workspaceId:b[key]);
 let row;try{row=JSON.parse(fs.readFileSync(path.join(job.registry,'takeover',job.acpSessionId+'.json'),'utf8'));}catch{reject();}
 if(!row||typeof row!=='object')reject();
 equal(row.v,1);equal(row.key,job.acpSessionId);equal(row.operation,permit.operation);equal(row.epoch,permit.epoch);equal(row.state,'launching');if(row.failure)reject();
 for(const key of ['agentId','acpSessionId','runId','terminalId','cwd','workspaceId'])equal(row.source?.[key],b[key]);
 equal(row.source?.sessionId,b.claudeSessionId);equal(row.source?.terminalWorkspaceId,b.terminalWorkspaceId??b.workspaceId);
 for(const key of ['agentId','acpSessionId','cwd','workspaceId'])equal(job[key],b[key]);
 equal(job.epoch,b.epoch);equal(job.claudeSessionId,b.claudeSessionId);equal(job.freshSession,false);equal(job.terminalVisible,true);equal(job.terminalWorkspaceId,job.workspaceId);
 if(!job.claudeSessionId||job.runId===b.runId)reject();
 for(const key of ['runId','agentId','acpSessionId','cwd','workspaceId','program','args','effectiveOptions'])equal(job[key],row.launch?.[key]);
 equal(row.launch?.visible,true);equal(row.launch?.terminalVisible,true);
 const resume=job.args?.indexOf('--resume');if(resume<0||job.args[resume+1]!==job.claudeSessionId)reject();
 const effect=row.effects?.launch,operationId=permit.operation+':launch';
 equal(effect?.operationId,operationId);if(!['pending','done'].includes(effect?.status))reject();
 let receipt;try{receipt=JSON.parse(fs.readFileSync(path.join(job.registry,'takeover-effects',createHash('sha256').update(operationId).digest('hex')+'.json'),'utf8'));}catch{reject();}
 if(!receipt||typeof receipt!=='object')reject();
 equal(receipt.v,1);equal(receipt.key,row.key);equal(receipt.operationId,operationId);equal(receipt.kind,'launch');equal(receipt.arg,row.launch);
 if(receipt.status!=='applied'&&!(receipt.status==='pending'&&receipt.dispatched===true))reject();
 if(effect.status==='done'&&receipt.status!=='applied'||receipt.status==='applied'&&!receipt.value?.terminalId)reject();
 for(const target of [row.target,receipt.status==='applied'?receipt.value:null])if(target){for(const key of ['runId','cwd','workspaceId'])equal(target[key],job[key]);equal(target.terminalId,ambient.PASEO_TERMINAL_ID);}
 return 'pending-target';
}
export async function runNativeCli(jobFile,args){
 try{const job=JSON.parse(fs.readFileSync(jobFile,'utf8'));const resultKind=nativeCliMode(args),cli=validateCli(job.paseoCli),env=nativeEnvironment(job,process.env,{cli:true});
  if(resultKind==='passthrough'){assertCurrentBinding(job);const command=commandFor(cli.program,[...cli.args,...args]);await new Promise((resolve,reject)=>{const child=spawn(command.program,command.args,{cwd:job.cwd,env,stdio:'inherit',shell:false,windowsHide:true,windowsVerbatimArguments:command.windowsVerbatimArguments});child.once('error',reject);child.once('close',code=>{process.exitCode=code??1;resolve();});});return;}
  const result=await runObservedNativeCli({directory:job.registry,sessionId:job.acpSessionId,identity:job,assertCurrent:()=>assertCurrentBinding(job),command:{program:cli.program,prefixArgs:cli.args,userArgs:args},pin:cli.admissionPin,env,cwd:job.cwd});if(result.error)console.error(`${result.error.code??'CLI_FAILED'}: ${result.error.message}`);process.exitCode=result.code;}
 catch(e){console.error(`${e.code??'CLI_FAILED'}: ${e.message}`);process.exitCode=Number.isInteger(e.receipt?.exitCode)&&e.receipt.exitCode!==0?e.receipt.exitCode:1;}
}
