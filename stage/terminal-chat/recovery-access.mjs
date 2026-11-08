import path from 'node:path';
import {atomicJson} from './registration.mjs';
import {withTerminalLease} from './terminal-lease.mjs';
// Shared by open/save and cleanup: deletion cannot cross an active bridge access.
export const recoveryLease=(directory,sid,work)=>withTerminalLease(directory,'recovery-'+sid,work);
export const accessPath=(directory,sid)=>path.join(directory,'recovery-access',sid+'.json');
export const touchRecovery=(directory,sid)=>atomicJson(accessPath(directory,sid),{accessedAt:Date.now()});
export const missingRecoveryNotice='找不到这个对话原来的 Claude 会话记录，没有启动终端。输入 /restart-terminal 可以新开一个，但不带之前的上下文。';
