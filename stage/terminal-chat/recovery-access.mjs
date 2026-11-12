import path from 'node:path';
import fs from 'node:fs/promises';
import {atomicJson} from './registration.mjs';
import {withNativeRunChange,assertNativeRunLease,assertNativeRunChangeAllowed,validGeneration} from './native-run-guard.mjs';
import {openGeneration} from './native-mcp-context.mjs';
// Shared by open/save and cleanup: deletion cannot cross an active bridge access.
export const recoveryLease=(directory,sid,work)=>withNativeRunChange({directory,sessionId:sid},work);
export const accessPath=(directory,sid)=>path.join(directory,'recovery-access',sid+'.json');
const failure=code=>Object.assign(Error(code),{code});
export function sameIssuedOpen(a,b){return a===null&&b===null||a&&b&&['version','agentId','ordinal','generation'].every(key=>a[key]===b[key]);}
export async function readRecoveryAccess(directory,sid){
 let value;try{value=JSON.parse(await fs.readFile(accessPath(directory,sid),'utf8'));}catch(error){if(error.code==='ENOENT')return {};throw failure('MCP_OPEN_RECORD_CORRUPT');}
 const issued=value?.issuedOpen;
 if(!value||typeof value!=='object'||Array.isArray(value)||value.accessedAt!==undefined&&(!Number.isFinite(value.accessedAt)||value.accessedAt<0))throw failure('MCP_OPEN_RECORD_CORRUPT');
 if(issued!==undefined&&(!issued||typeof issued!=='object'||Object.keys(issued).length!==4||issued.version!==1||typeof issued.agentId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(issued.agentId)||!Number.isSafeInteger(issued.ordinal)||issued.ordinal<1||!validGeneration(issued.generation)||typeof issued.generation!=='string'||!new RegExp('^'+issued.ordinal+'_[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+$').test(issued.generation)))throw failure('MCP_OPEN_RECORD_CORRUPT');
 return value;
}
export const readIssuedOpen=async(directory,sid)=>(await readRecoveryAccess(directory,sid)).issuedOpen??null;
export const touchRecovery=async(directory,sid)=>atomicJson(accessPath(directory,sid),{...await readRecoveryAccess(directory,sid),accessedAt:Date.now()});
export async function issueMcpOpen(directory,sid,{agentId,lifecycleGeneration,context,lease}){
 const lock={directory,sessionId:sid};assertNativeRunLease(lock,lease);assertNativeRunChangeAllowed(lock);
 const previous=await readRecoveryAccess(directory,sid),old=previous.issuedOpen;
 if(old&&old.agentId!==agentId)throw failure('MANAGED_IDENTITY_CONFLICT');
 const ordinal=(old?.ordinal??0)+1;if(!Number.isSafeInteger(ordinal))throw failure('MCP_OPEN_ORDINAL_EXHAUSTED');
 const generation=openGeneration(ordinal+'_'+lifecycleGeneration,context),issuedOpen={version:1,agentId,ordinal,generation};
 if(typeof agentId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(agentId)||!validGeneration(generation))throw failure('MCP_OPEN_RECORD_CORRUPT');
 await atomicJson(accessPath(directory,sid),{...previous,accessedAt:Date.now(),issuedOpen});return Object.freeze(issuedOpen);
}
export async function assertIssuedOpen(directory,sid,expected){if(!sameIssuedOpen(await readIssuedOpen(directory,sid),expected??null))throw failure('MCP_OPEN_SUPERSEDED');}
export const missingRecoveryNotice='找不到这个对话原来的 Claude 会话记录，没有启动终端。输入 /restart-terminal 可以新开一个，但不带之前的上下文。';
