import fs from 'node:fs';
import path from 'node:path';

export const MCP_STOP_WAIT_LIMIT_MS=10*60*1000;
export const MCP_UPSTREAM_TIMEOUT='MCP_UPSTREAM_TIMEOUT';

export const validMcpToolName=value=>typeof value==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(value);
const bindingKeys=['agentId','sessionId','runId','epoch'];
function observationPath(directory,sessionId,requestRef){
 if(!/^terminal-[a-zA-Z0-9-]{1,119}$/.test(sessionId)||!(/^[a-f0-9-]{36}$/.test(requestRef)))return null;
 return path.join(directory,'native-mcp-observations',sessionId,requestRef+'.json');
}
export function readMcpObservation(directory,receipt){
 const file=observationPath(directory,receipt.sessionId,receipt.requestRef);
 if(!file)return null;
 let value;
 try{value=JSON.parse(fs.readFileSync(file,'utf8'));}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
 return value&&[...bindingKeys,'requestRef','rpcMethod'].every(key=>value[key]===receipt[key])?value:null;
}
