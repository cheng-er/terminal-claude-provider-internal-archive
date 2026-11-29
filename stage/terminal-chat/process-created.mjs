import fs from 'node:fs/promises';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
const run=promisify(execFile);
async function queryCreated(pid){
 if(process.platform==='win32'){
  const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`[Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().Ticks.ToString()`],{encoding:'utf8',windowsHide:true,timeout:5000});
  const value=stdout.trim();if(!/^\d+$/.test(value))throw Error('Owner process creation time unavailable');return value;
 }
 const stat=await fs.readFile('/proc/'+pid+'/stat','utf8');return stat.slice(stat.lastIndexOf(')')+2).split(' ')[19];
}
export function createProcessIdentity({query=queryCreated,kill=pid=>process.kill(pid,0),log=(event,detail)=>console.error(JSON.stringify({event,...detail}))}={}){
 const cache=new Map(),killErrors=new Set();
 const entry=(pid,logger=log)=>{
  if(!Number.isInteger(pid)||pid<1)throw Error('Invalid owner PID');
  if(cache.has(pid))return cache.get(pid);
  const row={value:undefined};cache.set(pid,row);
  row.ready=Promise.resolve().then(()=>query(pid)).then(value=>{
   if(typeof value!=='string'||!value)throw Error('Owner process creation time unavailable');
   return row.value=value;
  }).catch(e=>{
   if(cache.get(pid)===row)cache.delete(pid);
   logger('interaction-owner-identity-unavailable',{pid,code:e.code??'QUERY_FAILED'});
   return null;
  });return row;
 };
 return {
  read:(pid,logger)=>entry(pid,logger).ready,
  alive(owner,logger=log){
   try{kill(owner.pid);}catch(e){if(e.code==='ESRCH'){cache.delete(owner.pid);killErrors.delete(owner.pid);return false;}if(!killErrors.has(owner.pid)){killErrors.add(owner.pid);logger('interaction-owner-liveness-unavailable',{pid:owner.pid,code:e.code??'QUERY_FAILED'});}return true;}
   if(!owner.processCreated)return true;
   const row=entry(owner.pid,logger);return row.value==null||row.value===owner.processCreated;
  }
 };
}
const identities=createProcessIdentity();
export const processCreated=(pid,log)=>identities.read(pid,log);
export const ownerProcessAlive=(owner,log)=>identities.alive(owner,log);

export async function confirmOwnerProcessAlive(owner,log){
 const probe={pid:owner.pid};
 if(!ownerProcessAlive(probe,log))return false;
 if(!owner.processCreated)return true;
 try{return await queryCreated(owner.pid)===owner.processCreated;}
 catch{return ownerProcessAlive(probe,log);}
}

export async function foregroundWorkAlive(row,mtimeMs,log){
 if(row?.v!==1||row.state!=='foreground'||!Number.isSafeInteger(row.pid)||row.pid<=0)return null;
 if(row.processCreated===undefined)return Date.now()-mtimeMs<15000&&ownerProcessAlive({pid:row.pid},log);
 if(typeof row.processCreated!=='string'||!/^\d+$/.test(row.processCreated))return null;
 return confirmOwnerProcessAlive(row,log);
}
