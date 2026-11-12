// Public freshness metadata, never an authentication credential or capability.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {atomicJson} from './registration.mjs';
import {readCoordinatorLease} from './coordinator-lease.mjs';
import {createProcessIdentity} from './process-created.mjs';
const fail=()=>Object.assign(Error('MCP_UPSTREAM_UNAVAILABLE'),{code:'MCP_UPSTREAM_UNAVAILABLE'});
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);
const target=url=>createHash('sha256').update(new URL(url).href).digest('hex');
export const mcpContextFile=directory=>path.join(directory,'native-mcp-context.json');
export function openGeneration(lifecycle,context){
 if(!id(lifecycle)||context?.ready!==true||!id(context.bootToken)||!id(context.connectionNonce))throw fail();
 const value=[lifecycle,context.bootToken,context.connectionNonce].join(':');
 if(value.length>128)throw fail();return value;
}
export function matchesOpenGeneration(generation,context){
 if(typeof generation!=='string'||generation.length>128||context?.ready!==true)return false;
 const parts=generation.split(':');return parts.length===3&&id(parts[0])&&parts[1]===context.bootToken&&parts[2]===context.connectionNonce;
}
export function createMcpContext({directory,url,bootToken,pid=process.pid,processCreated,nonce=randomUUID,write=atomicJson}){
 if(!path.isAbsolute(directory)||!id(bootToken)||!Number.isSafeInteger(pid)||pid<1||typeof processCreated!=='string'||!processCreated)throw fail();
 let state={version:1,directory,pid,processCreated,bootToken,targetHash:target(url),connectionNonce:null,ready:false},revision=0,publication=Promise.resolve();
 const snapshot=()=>Object.freeze({...state});
 const publish=(value,version)=>{
  const pending=publication.catch(()=>{}).then(async()=>{if(version===revision)await write(mcpContextFile(directory),value);});publication=pending;return pending;
 };
 return Object.freeze({snapshot,
  async connecting(){const connectionNonce=nonce();if(!id(connectionNonce))throw fail();state={...state,connectionNonce,ready:false};const version=++revision;await publish(snapshot(),version);if(version!==revision||state.connectionNonce!==connectionNonce)throw fail();return connectionNonce;},
  async connected(connectionNonce){
   if(!id(connectionNonce)||connectionNonce!==state.connectionNonce)throw fail();const version=revision,value={...state,ready:true};
   try{await publish(value,version);}catch(error){state={...state,ready:false};revision++;throw error;}
   if(version!==revision||connectionNonce!==state.connectionNonce)throw fail();state=value;
  },
  invalidate(){state={...state,ready:false,connectionNonce:null};return publish(snapshot(),++revision);},
  matches:generation=>matchesOpenGeneration(generation,state),
  close:()=>publication,
 });
}
export async function readReadyMcpContext(directory,url,{timeoutMs=20000,pollMs=100,log=()=>{}}={}){
 const deadline=Date.now()+timeoutMs;
 do{
  let context,lease;
  try{
   const file=mcpContextFile(directory),stat=await fs.lstat(file);if(stat.isSymbolicLink())throw fail();
   context=JSON.parse(await fs.readFile(file,'utf8'));lease=await readCoordinatorLease(directory);
   if(context.version===1&&context.ready===true&&context.directory===directory&&context.targetHash===target(url)&&context.pid===lease?.pid&&context.bootToken===lease?.token&&id(context.connectionNonce)){
    process.kill(context.pid,0);
    // A new query per open avoids accepting an old cached identity after PID reuse.
    const created=await createProcessIdentity({log}).read(context.pid,log);
    if(created&&created===context.processCreated)return Object.freeze(context);
   }
  }catch(error){if(!['ENOENT','ESRCH','MCP_UPSTREAM_UNAVAILABLE'].includes(error.code)&&!(error instanceof SyntaxError))throw fail();}
  if(Date.now()>=deadline)break;await new Promise(resolve=>setTimeout(resolve,pollMs));
 }while(Date.now()<=deadline);
 throw fail();
}
