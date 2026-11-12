import path from 'node:path';
import {atomicJson} from './registration.mjs';
import {withNativeRunChange} from './native-run-guard.mjs';
// Shared by open/save and cleanup: deletion cannot cross an active bridge access.
export const recoveryLease=(directory,sid,work)=>withNativeRunChange({directory,sessionId:sid},work);
export const accessPath=(directory,sid)=>path.join(directory,'recovery-access',sid+'.json');
export const touchRecovery=(directory,sid)=>atomicJson(accessPath(directory,sid),{accessedAt:Date.now()});
export const missingRecoveryNotice='找不到这个对话原来的 Claude 会话记录，没有启动终端。输入 /restart-terminal 可以新开一个，但不带之前的上下文。';
