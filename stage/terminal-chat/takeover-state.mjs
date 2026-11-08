import fs from 'node:fs';import path from 'node:path';
import {JsonTakeoverStore} from './takeover-json-store.mjs';
import {blocksDelivery} from './takeover.mjs';
export const validTakeoverKey=key=>typeof key==='string'&&/^terminal-[a-zA-Z0-9-]+$/.test(key);
export function readTakeover(directory,key){if(!validTakeoverKey(key))return null;const dir=path.join(directory,'takeover');if(!fs.existsSync(dir))return null;const row=new JsonTakeoverStore(dir).read(key);if(row&&(row.v!==1||row.key!==key||!row.source))throw Error('接管记录损坏，投递保持冻结');return row;}
export function runGatePath(directory,run){if(!/^[a-zA-Z0-9_-]{1,128}$/.test(run))throw Error('Invalid takeover run');return path.join(directory,'takeover-run-gates',run+'.json');}
export const readOptional=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
// Candidate selection belongs only to the worker-owned visible takeover run.
export function activeVisibleManagedRun(directory,reg){
 if(!reg.managedSessionId||!reg.managedAgentId||!reg.runId)return false;
 const row=readTakeover(directory,reg.managedSessionId),b=readOptional(path.join(directory,'managed',reg.managedSessionId+'.json'));
 return row?.state==='done'&&!row.visibleExited&&!row.recovery?.hiddenRestartCompleted&&!row.recovery?.inPlaceRestored&&row.target?.runId===reg.runId&&row.target?.terminalId===reg.terminalId&&row.source.agentId===reg.managedAgentId&&b?.runId===reg.runId&&b.terminalId===reg.terminalId&&b.agentId===reg.managedAgentId&&b.terminalVisible===true&&b.ownerSuppressed===true;
}
export function takeoverGate(directory,terminalId,runId){
 const moved=readOptional(path.join(directory,'delivery-transfers',String(runId)+'.json'));if(moved)return '消息队列已迁移到新的终端';
 const reg=readOptional(path.join(directory,terminalId+'.json'));if(!reg?.managedSessionId)return null;
 const row=readTakeover(directory,reg.managedSessionId);if(!row)return null;
 if(blocksDelivery(row))return row.visibleExited?'终端里的 Claude 已退出，请用 /restart-terminal 切回隐藏终端':'正在接管终端，消息没有送出，请完成后重新发送';
 if(row.state==='done'&&!row.recovery?.hiddenRestartCompleted&&!row.recovery?.inPlaceRestored&&runId!==row.target?.runId)return '原终端已退休，消息不会写入';
 return null;
}
export function cardsFrozen(directory,reg){return !!reg.runId&&(!!readOptional(runGatePath(directory,reg.runId))||!!takeoverGate(directory,reg.terminalId,reg.runId));}
export function currentManagedRun(directory,reg){
 if(!reg.managedSessionId)return true;
 const row=readTakeover(directory,reg.managedSessionId);if(!row)return true;
 const b=readOptional(path.join(directory,'managed',reg.managedSessionId+'.json'));
 if(!b||b.agentId!==reg.managedAgentId)return false;
 if(b.runId===reg.runId)return (!reg.terminalId||!b.terminalId||b.terminalId===reg.terminalId)&&(!reg.workspaceId||reg.workspaceId===(b.terminalWorkspaceId??b.workspaceId));
 return row?.source.agentId===reg.managedAgentId&&row.launch?.runId===reg.runId&&['launching','registered'].includes(row.state);
}
