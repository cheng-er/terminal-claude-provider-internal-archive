import fs from 'node:fs';
import path from 'node:path';
import {nativeRunStatus} from './native-run-guard.mjs';

export const MCP_STOP_WAIT_LIMIT_MS=10*60*1000;
export const PASEO_MCP_READY_WAIT_MS=20*1000;
export const MCP_UPSTREAM_TIMEOUT='MCP_UPSTREAM_TIMEOUT';

export const validMcpToolName=value=>typeof value==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(value);
const bindingKeys=['agentId','sessionId','runId','epoch'];
function observationPath(directory,sessionId,requestRef){
 if(!/^terminal-[a-zA-Z0-9-]{1,119}$/.test(sessionId)||!(/^[a-f0-9-]{36}$/.test(requestRef)))return null;
 return path.join(directory,'native-mcp-observations',sessionId,requestRef+'.json');
}
// Observations describe the original wire exchange. Only the guarded journal
// decides whether the associated attempt actually settled.
export function recordMcpObservation(directory,observation){
 const file=observationPath(directory,observation.sessionId,observation.requestRef);
 if(!file)throw Error('Invalid MCP observation identity');
 const pending=file+'.tmp';
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const fd=fs.openSync(pending,'wx',0o600);
 try{
  try{fs.writeFileSync(fd,JSON.stringify(observation));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(pending,file);
 }finally{fs.rmSync(pending,{force:true});}
}
export function readMcpObservation(directory,receipt){
 const file=observationPath(directory,receipt.sessionId,receipt.requestRef);
 if(!file)return null;
 let value;
 try{value=JSON.parse(fs.readFileSync(file,'utf8'));}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
 return value&&[...bindingKeys,'requestRef','rpcMethod'].every(key=>value[key]===receipt[key])?value:null;
}
export function paseoMcpReadiness(directory,binding){
 const launch=binding.nativeMcpLaunchContext;
 if(!launch?.runConfig)return 'ready';
 const identity={...binding,sessionId:binding.acpSessionId};
 const rows=nativeRunStatus({directory,sessionId:identity.sessionId}).filter(row=>row.channel==='mcp'&&row.generation===launch.openGeneration&&bindingKeys.every(key=>row[key]===identity[key]));
 function handshake(method){
  const attempts=rows.filter(row=>row.rpcMethod===method&&row.httpMethod==='POST');
  if(attempts.some(row=>row.phase==='complete'&&row.evidence.kind==='rpc-result'&&readMcpObservation(directory,row)?.handshake===true))return 'ready';
  return attempts.some(row=>row.phase!=='in-flight')?'failed':'pending';
 }
 const init=handshake('initialize'),list=handshake('tools/list');
 if(init==='failed'||list==='failed')return 'failed';
 return init==='ready'&&list==='ready'?'ready':'pending';
}
