import fs from 'node:fs/promises';import path from 'node:path';
// Exclusive creation publishes an empty file before the owner writes its JSON.
// Readers wait for that publication; they never rewrite or remove the lease.
export async function readCoordinatorLease(directory,{timeoutMs=1000,pollMs=10}={}){
 const file=path.join(directory,'coordinator.lock'),deadline=Date.now()+timeoutMs;
 for(;;){
  try{
   const lease=JSON.parse(await fs.readFile(file,'utf8'));
   if(!Number.isSafeInteger(lease?.pid)||lease.pid<=0||typeof lease.token!=='string'||!lease.token)throw new SyntaxError('Incomplete owner');
   return lease;
  }catch(error){
   if(error.code==='ENOENT')return null;
   if(!(error instanceof SyntaxError)&&!(process.platform==='win32'&&['EPERM','EACCES','EBUSY'].includes(error.code)))throw error;
   if(Date.now()>=deadline)throw Error('Coordinator lease incomplete or unreadable after bounded wait',{cause:error});
   await new Promise(resolve=>setTimeout(resolve,Math.min(pollMs,Math.max(1,deadline-Date.now()))));
  }
 }
}
