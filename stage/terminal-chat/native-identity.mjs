import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

const terminalKeys=new Set(['PASEO_TERMINAL_ID','PASEO_WORKSPACE_ID','PASEO_ACTIVITY_TOKEN','PASEO_TERMINAL_ACTIVITY_URL']);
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
 return {program:cli.program,args:cli.args??[]};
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
 fs.writeFileSync(runner,`import {runNativeCli} from ${JSON.stringify(pathToFileURL(fileURLToPath(import.meta.url)).href)};runNativeCli(${JSON.stringify(jobFile)},process.argv.slice(2));\n`);
 // A structured caller can bypass shell parsing entirely. Identity still comes
 // from the job and is revalidated by runNativeCli, never from this descriptor.
 fs.writeFileSync(path.join(dir,'paseo-command.json'),JSON.stringify({program:process.execPath,args:[runner],env:{ELECTRON_RUN_AS_NODE:'1'}}));
 if(process.platform==='win32')fs.writeFileSync(path.join(dir,'paseo.cmd'),'@echo off\r\n@set "ELECTRON_RUN_AS_NODE=1"\r\n@'+cmdToken(process.execPath)+' '+cmdToken(runner)+' %*\r\n@exit /b %errorlevel%\r\n');
 else fs.writeFileSync(path.join(dir,'paseo'),'#!/bin/sh\nexec '+[process.execPath,runner].map(s=>"'"+s.replaceAll("'","'\\''")+"'").join(' ')+' "$@"\n',{mode:0o700});
 return dir;
}
export function assertCurrentBinding(job){
 if(!/^terminal-[a-zA-Z0-9-]+$/.test(job.acpSessionId))fail('IDENTITY_INVALID','Invalid provider binding session');
 const b=JSON.parse(fs.readFileSync(path.join(job.registry,'managed',job.acpSessionId+'.json'),'utf8'));
 for(const key of ['agentId','runId','acpSessionId','workspaceId','cwd','terminalWorkspaceId','epoch'])same(b[key],job[key],`current binding ${key}`);
}
export function runNativeCli(jobFile,args){
 try{const job=JSON.parse(fs.readFileSync(jobFile,'utf8'));assertCurrentBinding(job);const cli=validateCli(job.paseoCli),env=nativeEnvironment(job,process.env,{cli:true}),command=commandFor(cli.program,[...cli.args,...args]);const child=spawn(command.program,command.args,{env,cwd:job.cwd,stdio:'inherit',shell:false,windowsHide:true,windowsVerbatimArguments:command.windowsVerbatimArguments});child.once('error',e=>{console.error(e.message);process.exitCode=1;});child.once('exit',code=>{process.exitCode=code??1;});}catch(e){console.error(`${e.code??'CLI_FAILED'}: ${e.message}`);process.exitCode=1;}
}
