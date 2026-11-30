import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {fileLockSnapshot,publishExclusiveLock,reclaimFileLock,releaseFileLock} from './registration.mjs';
import {processCreated} from './process-created.mjs';
const file=(dir,id,suffix)=>{if(!/^[a-zA-Z0-9_-]+$/.test(id))throw Error('Invalid terminal identity');return path.join(dir,'terminal-writes',id+suffix);};
export function archived(dir,id,run){try{return JSON.parse(fs.readFileSync(file(dir,id,'.archive'),'utf8')).runId===run;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
export function beginArchive(dir,id,run){const target=file(dir,id,'.archive');fs.mkdirSync(path.dirname(target),{recursive:true});const temp=target+'.'+randomUUID();fs.writeFileSync(temp,JSON.stringify({runId:run}));fs.renameSync(temp,target);}
export async function withTerminalLease(dir,id,work,{waitMs=12000,signal}={}){
 const target=file(dir,id,'.lock'),end=Date.now()+waitMs;
 fs.mkdirSync(path.dirname(target),{recursive:true});
 const owner={pid:process.pid,token:randomUUID(),processCreated:await processCreated(process.pid)};
 for(;;){
  signal?.throwIfAborted();
  try{publishExclusiveLock(target,JSON.stringify(owner));break;}
  catch(error){if(error.code!=='EEXIST')throw error;}
  if(await reclaimFileLock(target,fileLockSnapshot(target)))continue;
  if(Date.now()>=end)throw Error('Terminal write lease busy');
  await new Promise(resolve=>setTimeout(resolve,10));
 }
 let workError=false;
 try{signal?.throwIfAborted();return await work();}
 catch(error){workError=true;throw error;}
 finally{
  try{releaseFileLock(target,owner);}catch(error){if(!workError)throw error;}
 }
}
