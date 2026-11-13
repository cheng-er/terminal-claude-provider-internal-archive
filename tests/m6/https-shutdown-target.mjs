import fs from 'node:fs';
import path from 'node:path';

const banned=new Set([16868,18468,19660,19468,19662]);
const rejection=reason=>({ok:false,reason:'SHUTDOWN_TARGET_REJECTED:'+reason});
const inside=(root,target)=>{
 const relative=path.relative(root,target);
 return !!relative&&relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);
};
const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8'));

export function evaluateShutdownTarget({root}){
 if(typeof root!=='string'||!root)return rejection('ROOT_MISSING');
 const resolvedRoot=path.resolve(root);
 const startFile=path.join(resolvedRoot,'start.json'),runFile=path.join(resolvedRoot,'run.json');
 let start,run;
 try{start=readJson(startFile);}catch{return rejection('START_MANIFEST_INVALID');}
 try{run=readJson(runFile);}catch{return rejection('RUN_MANIFEST_INVALID');}
 if(!start||typeof start!=='object')return rejection('START_MANIFEST_INVALID');
 if(!run||typeof run!=='object')return rejection('RUN_MANIFEST_INVALID');
 if(typeof start.root!=='string'||path.resolve(start.root)!==resolvedRoot)return rejection('START_ROOT_MISMATCH');
 if(typeof run.root!=='string'||path.resolve(run.root)!==resolvedRoot)return rejection('RUN_ROOT_MISMATCH');
 if(typeof start.daemonUrl!=='string'||typeof run.daemonUrl!=='string'||run.daemonUrl!==start.daemonUrl)return rejection('DAEMON_URL_MISMATCH');
 let url;
 try{url=new URL(start.daemonUrl);}catch{return rejection('DAEMON_URL_INVALID');}
 if(url.protocol!=='ws:')return rejection('PROTOCOL_NOT_WS');
 if(url.hostname!=='127.0.0.1')return rejection('HOST_NOT_LOOPBACK');
 const port=Number(url.port||'80');
 if(!Number.isSafeInteger(port)||port<1||port>65535)return rejection('PORT_INVALID');
 if(banned.has(port))return rejection('BANNED_PORT');
 const allocated=Number(start.ports?.daemon);
 if(!Number.isSafeInteger(allocated)||port!==allocated)return rejection('PORT_NOT_ALLOCATED');
 const daemonPid=Number(start.daemonPid);
 const creation=typeof start.daemonCreationDate==='string'?start.daemonCreationDate:'';
 const command=typeof start.daemonCommandLine==='string'?start.daemonCommandLine:'';
 if(!Number.isSafeInteger(daemonPid)||daemonPid<=0||!creation||!command.trim())return rejection('ROOT_IDENTITY_MISSING');
 const startHome=typeof start.home==='string'?start.home:'';
 const runHome=typeof run.home==='string'?run.home:'';
 if(!startHome||!runHome)return rejection('HOME_MISSING');
 const resolvedStartHome=path.resolve(resolvedRoot,startHome);
 const resolvedRunHome=path.resolve(resolvedRoot,runHome);
 if(resolvedStartHome!==resolvedRunHome)return rejection('HOME_MISMATCH');
 if(!inside(resolvedRoot,resolvedStartHome))return rejection('HOME_OUTSIDE_ROOT');
 return {ok:true,target:{url:start.daemonUrl,hostname:url.hostname,port,daemonPid,creation,command,home:resolvedStartHome}};
}

const allowedNames=new Set(['Paseo.exe','node.exe','conhost.exe','esbuild.exe','cmd.exe']);

export function checkListener(target,listener){
 if(!listener||!Number.isSafeInteger(listener.listenerCount)||listener.listenerCount<1)return rejection('LISTENER_MISSING');
 const pids=Array.isArray(listener.pids)?listener.pids.map(Number):[];
 if(pids.length===0)return rejection('LISTENER_MISSING');
 if(pids.length!==1)return rejection('LISTENER_PID_MISMATCH');
 const ancestors=Array.isArray(listener.ancestors)?listener.ancestors:[];
 if(ancestors.length===0)return rejection('LISTENER_IDENTITY_MISSING');
 if(Number(ancestors[0].ProcessId)!==pids[0])return rejection('LISTENER_IDENTITY_MISMATCH');
 const rootIndex=ancestors.findIndex(item=>Number(item.ProcessId)===target.daemonPid);
 if(rootIndex<0)return rejection('LISTENER_NOT_DAEMON');
 const chain=ancestors.slice(0,rootIndex+1);
 const root=chain[chain.length-1];
 if(!allowedNames.has(String(chain[0].Name??'')))return rejection('LISTENER_NOT_DAEMON');
 if(String(root.CreationDate??'')!==target.creation)return rejection('LISTENER_IDENTITY_MISMATCH');
 if(String(root.CommandLine??'')!==target.command)return rejection('LISTENER_IDENTITY_MISMATCH');
 for(let index=1;index<chain.length;index++){
  const child=chain[index-1],parent=chain[index];
  if(Number(child.ParentProcessId)!==Number(parent.ProcessId))return rejection('LISTENER_CHAIN_BROKEN');
  const childTime=Date.parse(String(child.CreationDate??'')),parentTime=Date.parse(String(parent.CreationDate??''));
  if(!Number.isFinite(childTime)||!Number.isFinite(parentTime)||childTime<parentTime)return rejection('LISTENER_CHAIN_TIME_INVALID');
  if(!allowedNames.has(String(child.Name??'')))return rejection('LISTENER_NOT_DAEMON');
 }
 return {ok:true};
}
