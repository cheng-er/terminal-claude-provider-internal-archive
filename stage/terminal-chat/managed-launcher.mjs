import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
import {hookSettings} from './hook-settings.mjs';
import {nativeEnvironment,prepareNativeCli,assertLaunchBinding,commandFor} from './native-identity.mjs';
import {verifiedNativeMcpLaunchConfig,assertNativeMcpLaunchContext} from './native-mcp-private-config.mjs';
import {verifyLaunchProgram,assertLaunchCaCurrent,applyNodeExtraCa,launchFileIdentity,sameLaunchFileIdentity} from './native-mcp-launch-trust.mjs';
const job=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
if(!path.isAbsolute(job.registry??'')||!/^[a-zA-Z0-9_-]{1,128}$/.test(job.runId??''))throw Error('Invalid launch receipt location');
let child,finished=false,programProof=null;
function finish(code,error){if(finished)return;finished=true;const target=path.join(job.registry,'launch',job.runId+'.exit.json'),temp=target+'.tmp';fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(temp,JSON.stringify({runId:job.runId,agentId:job.agentId,code,error:error?.message,pid:child?.pid,exitedAt:new Date().toISOString(),...(programProof?{program:programProof}:{})}));fs.renameSync(temp,target);if(error)console.error('Claude launch failed:',error.message);process.exitCode=code??1;}
try{
 if(!path.isAbsolute(job.program)||!Array.isArray(job.args)||!job.args.every(a=>typeof a==='string'))throw Error('Invalid launch job');
 assertLaunchBinding(job);let env=nativeEnvironment(job,process.env),bin=prepareNativeCli(job,path.resolve(process.argv[2]));
 const pathKey=Object.keys(env).find(k=>k.toLowerCase()==='path')??'PATH';env[pathKey]=bin+path.delimiter+(env[pathKey]??'');
 env.TERMINAL_CHAT_PASEO_COMMAND_FILE=path.join(bin,'paseo-command.json');
 const mcp=await verifiedNativeMcpLaunchConfig(job,()=>assertLaunchBinding(job));
 if(mcp?.transport==='https'){const launchMode=assertLaunchBinding(job);assertNativeMcpLaunchContext(job,launchMode);}
 if(mcp)job.args.push('--mcp-config',mcp.path);
 if(job.hookPort){const settingsFile=path.join(job.registry,'launch',job.runId+'.settings.json');fs.writeFileSync(settingsFile,JSON.stringify(hookSettings({port:job.hookPort,runtimeFile:job.runtimeFile})));job.args.push('--settings',settingsFile);}
 if(mcp?.transport==='https'){
  programProof=verifyLaunchProgram(job.program,mcp.claudePath,{claudeSha256:mcp.claudeSha256,claudeMinVersion:mcp.claudeMinVersion});
  assertLaunchCaCurrent(mcp.caPath,mcp.caSha256,mcp.tlsIdentity,mcp.tlsVerification,job.registry);
  env=applyNodeExtraCa(env,mcp.caPath,mcp.caSha256);
 }
 const command=commandFor(programProof?.path??job.program,job.args);
 child=spawn(command.program,command.args,{cwd:job.cwd,stdio:'inherit',windowsHide:true,shell:false,windowsVerbatimArguments:command.windowsVerbatimArguments,env:{...env,TERMINAL_CHAT_TERMINAL_VISIBLE:job.terminalVisible?'1':'',TERMINAL_CHAT_MANAGED_AGENT:job.agentId,TERMINAL_CHAT_MANAGED_SESSION:job.acpSessionId,TERMINAL_CHAT_MANAGED_RUN:job.runId,TERMINAL_CHAT_LAUNCH_CWD:job.cwd,TERMINAL_CHAT_MANAGED_FRESH:job.freshSession?'1':'',TERMINAL_MIRROR_REGISTRY:job.registry,TERMINAL_CHAT_DAEMON_URL:job.url}});child.once('error',e=>finish(null,e));child.once('exit',code=>finish(code));
 if(programProof){let current=null;try{current=launchFileIdentity(programProof.path);}catch{}if(!sameLaunchFileIdentity(programProof.identity,current)){try{child.kill();}catch{}const error=Error('MCP_LAUNCH_PROGRAM_CHANGED');error.code='MCP_LAUNCH_PROGRAM_CHANGED';finish(null,error);}}
}catch(e){finish(null,e);}
