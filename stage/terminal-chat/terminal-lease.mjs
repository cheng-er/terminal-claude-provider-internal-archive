import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
const file=(dir,id,suffix)=>{if(!/^[a-zA-Z0-9_-]+$/.test(id))throw Error('Invalid terminal identity');return path.join(dir,'terminal-writes',id+suffix);};
export function archived(dir,id,run){try{return JSON.parse(fs.readFileSync(file(dir,id,'.archive'),'utf8')).runId===run;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
export function beginArchive(dir,id,run){const target=file(dir,id,'.archive');fs.mkdirSync(path.dirname(target),{recursive:true});const temp=target+'.'+randomUUID();fs.writeFileSync(temp,JSON.stringify({runId:run}));fs.renameSync(temp,target);}
export async function withTerminalLease(dir,id,work,{waitMs=12000,signal}={}){
 const target=file(dir,id,'.lock'),token=randomUUID(),end=Date.now()+waitMs;fs.mkdirSync(path.dirname(target),{recursive:true});let handle;
 while(!handle){if(signal?.aborted)throw signal.reason;try{handle=fs.openSync(target,'wx');fs.writeFileSync(handle,JSON.stringify({pid:process.pid,token}));}catch(e){if(e.code!=='EEXIST')throw e;
  let owner;try{owner=JSON.parse(fs.readFileSync(target,'utf8'));}catch{} // A just-created lock may not yet contain its owner.
  if(!owner?.pid){try{const before=fs.statSync(target);if(Date.now()-before.mtimeMs>15000){const latest=fs.statSync(target);if(latest.mtimeMs===before.mtimeMs&&latest.size===before.size)fs.unlinkSync(target);continue;}}catch(e){if(e.code==='ENOENT')continue;throw e;}}
  if(owner?.pid){let alive=true;try{process.kill(owner.pid,0);}catch(err){if(err.code==='ESRCH')alive=false;}
   if(!alive){try{if(JSON.parse(fs.readFileSync(target,'utf8')).token===owner.token)fs.unlinkSync(target);}catch{}continue;}}
  if(Date.now()>=end)throw Error('Terminal write lease busy');await new Promise(r=>setTimeout(r,10));
 }}
 try{if(signal?.aborted)throw signal.reason;return await work();}finally{fs.closeSync(handle);if(JSON.parse(fs.readFileSync(target,'utf8')).token!==token)throw Error('Terminal lease changed');fs.unlinkSync(target);}
}
