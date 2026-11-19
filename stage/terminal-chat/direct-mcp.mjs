import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {windowsAcl} from './native-mcp-private-config.mjs';
import {atomicJson} from './registration.mjs';
import {beginArchive,withTerminalLease} from './terminal-lease.mjs';

export const directFlag='--terminal-chat-direct-mcp';
const failure=code=>Object.assign(Error(code),{code});
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=/^[a-f0-9]{64}$/;
const uuid='[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const keyName=new RegExp('^([a-f0-9]{64}-'+uuid+'[.]json)(?:[.]pending)?$');
const keyPrefix=sessionId=>hash(sessionId)+'-';
function params(root){
 if(!path.isAbsolute(root??'')||path.resolve(root)!==root||!fs.existsSync(path.dirname(root)))throw failure('MCP_PRIVATE_PATH_INVALID');
 return {root,id:'mcp'};
}
function refParams(root,sessionId,ref){
 const options=params(root),name=path.basename(ref?.path??'');
 if(!digest.test(ref?.sha256??'')||!name.startsWith(keyPrefix(sessionId))||keyName.exec(name)?.[1]!==name||ref.path!==path.join(root,options.id,name))throw failure('DIRECT_MCP_KEY_INVALID');
 return {...options,name};
}
function verify(root,sessionId,ref){
 const options=refParams(root,sessionId,ref);
 if(windowsAcl({...options,operation:'direct-check'}).sha256!==ref.sha256||fs.lstatSync(ref.path).nlink!==1)throw failure('DIRECT_MCP_KEY_INVALID');
}
export function prepareDirectOpen(root,sessionId,upstream,previous){
 if(!upstream)return previous??null;
 const options=params(root);
 const headers=Object.fromEntries(Object.entries(upstream.headers).map(([name,value])=>[name.toLowerCase(),value]).sort(([left],[right])=>left<right?-1:left>right?1:0));
 const content=JSON.stringify({mcpServers:{paseo:{type:'http',url:upstream.url,headers}}}),sha256=hash(content);
 if(previous?.sha256===sha256){verify(root,sessionId,previous);return previous;}
 windowsAcl({root,operation:'init'});
 const name=keyPrefix(sessionId)+randomUUID()+'.json',ref={path:path.join(root,options.id,name),sha256};
 if(windowsAcl({...options,operation:'direct-write',name,temp:name+'.pending',content}).sha256!==sha256)throw failure('DIRECT_MCP_KEY_INVALID');
 return ref;
}
export function directLaunchArgs(root,sessionId,ref,args){
 verify(root,sessionId,ref);
 return [...args,'--mcp-config',ref.path];
}
export function directProgram(program){
 if(process.platform==='win32'&&path.extname(program).toLowerCase()!=='.exe')throw failure('DIRECT_MCP_EXECUTABLE_REQUIRED');
 return program;
}
export function removeDirectKey(root,sessionId,ref){
 windowsAcl({...refParams(root,sessionId,ref),operation:'direct-remove'});
}
export function sweepDirectKeys(root,sessionId,keep){
 const options=params(root);
 if(!fs.existsSync(path.join(root,options.id)))return;
 const {names}=windowsAcl({...options,operation:'direct-list'});
 for(const name of names){
  const match=keyName.exec(name);
  if(!match||!name.startsWith(keyPrefix(sessionId))||keep.some(ref=>ref?.path===path.join(root,options.id,match[1])))continue;
  windowsAcl({...options,operation:'direct-remove',name});
 }
}
export const withDirectLaunchLease=(directory,work)=>withTerminalLease(directory,'direct-mcp-startup',work);
export function sweepDirectKeysOnStartup(root,directory){
 const options=params(root),folder=path.join(root,options.id);
 return withDirectLaunchLease(directory,async()=>{
  if(!fs.existsSync(folder))return;
  const {names}=windowsAcl({...options,operation:'direct-list'});
  const launch=path.join(directory,'launch'),live=new Set();
  const entries=await fs.promises.readdir(launch).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
  for(const entry of entries){
   const match=/^([a-zA-Z0-9_-]{1,128})[.]started[.]json$/.exec(entry);
   if(!match)continue;
   const [,runId]=match,started=await read(path.join(launch,entry));
   if(started?.runId!==runId||!Number.isSafeInteger(started.pid)||started.pid<=0)continue;
   const job=await read(runFile(directory,runId,''));
   if(job?.runId!==runId||job.agentId!==started.agentId||!job.directMcp)continue;
   const {name}=refParams(root,job.acpSessionId,job.directMcp);
   const exit=await read(runFile(directory,runId,'.exit'));
   if(directExitMatches(job,exit))continue;
   try{process.kill(started.pid,0);}catch(error){if(error.code==='ESRCH')continue;throw error;}
   live.add(name);
  }
  const obsolete=names.filter(name=>keyName.test(name)&&!live.has(name));
  if(obsolete.length)windowsAcl({...options,operation:'direct-sweep',names:obsolete});
 });
}
export function directExitMatches(run,receipt){
 return receipt?.runId===run.runId&&receipt?.agentId===run.agentId&&Number.isFinite(Date.parse(receipt.exitedAt))&&(Number.isSafeInteger(receipt.pid)&&receipt.pid>0||receipt.neverStarted===true);
}
export async function settleDirectRun(run,{requestStop,readExit,wait=()=>setTimeout(100),attempts=100}){
 if(directExitMatches(run,await readExit()))return;
 await requestStop();
 for(let attempt=0;attempt<attempts;attempt++){
  if(directExitMatches(run,await readExit()))return;
  await wait();
 }
 throw failure('DIRECT_MCP_EXIT_UNCONFIRMED');
}
const runFile=(directory,runId,suffix)=>{
 if(!/^[a-zA-Z0-9_-]{1,128}$/.test(runId??''))throw failure('DIRECT_MCP_RUN_INVALID');
 return path.join(directory,'launch',runId+suffix+'.json');
};
const read=async filename=>{
 try{return JSON.parse(await fs.promises.readFile(filename,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}
};
export async function requestDirectExit(directory,run){
 const receipt=runFile(directory,run.runId,'.exit'),started=runFile(directory,run.runId,'.started');
 let stopping=false,requested=false;
 const stop=terminalId=>{if(terminalId&&!requested){beginArchive(directory,terminalId,run.runId);requested=true;}};
 await settleDirectRun(run,{
  requestStop:()=>{stopping=true;stop(run.terminalId);},
  async readExit(){
   const exit=await read(receipt);
   if(directExitMatches(run,exit))return exit;
   const launch=await read(started);
   if(launch?.runId!==run.runId||launch?.agentId!==run.agentId||!Number.isSafeInteger(launch.pid)||launch.pid<=0)return null;
   try{process.kill(launch.pid,0);}catch(error){if(error.code!=='ESRCH')throw error;return {...launch,exitedAt:new Date().toISOString()};}
   if(stopping)stop(launch.terminalId);
   return null;
  },
 });
}
export function recordDirectLaunch(directory,run,pid,terminalId){
 return atomicJson(runFile(directory,run.runId,'.started'),{runId:run.runId,agentId:run.agentId,pid,terminalId});
}
