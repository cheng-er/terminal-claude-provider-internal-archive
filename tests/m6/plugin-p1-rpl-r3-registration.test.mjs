import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {registrationPath,withRegistrationLock,writeRegistration} from '../../stage/terminal-chat/registration.mjs';

test('RPL R3 observation waiting for the terminal lock cannot write after context switch',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'rpl-r3-registration-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const session={sessionId:'claude-a',transcriptPath:path.join(directory,'transcript.jsonl'),awaitingTranscript:true};
 const record={v:1,terminalId:'terminal-a',runId:'run-a',workspaceId:'fixture',terminalVisible:true,managedAgentId:'agent',managedSessionId:'terminal-a',...session,sessions:[session]};
 await writeRegistration(directory,record);
 const runFile=registrationPath(directory,record.terminalId,record.runId);
 const terminalFile=registrationPath(directory,record.terminalId);
 const before=await Promise.all([fs.readFile(runFile),fs.readFile(terminalFile)]);
 const locked=Promise.withResolvers(),waiting=Promise.withResolvers(),unlock=Promise.withResolvers();
 const source=(await fs.readFile(new URL('../../stage/terminal-chat/registration.mjs',import.meta.url),'utf8')).replaceAll('\r\n','\n');
 const start=source.indexOf('async function observeTranscript('),end=source.indexOf('export async function freezeRegistration(',start);
 assert.ok(start>=0&&end>start);
 let observationReads=0;
 const observe=vm.runInNewContext(source.slice(start,end)+'\nobserveTranscript',{
  fs:{readFile(...args){observationReads++;return fs.readFile(...args);}},registrationPath,writeRegistration,
  async withRegistrationLock(dir,id,work){waiting.resolve();await unlock.promise;return withRegistrationLock(dir,id,work);}
 });
 const bridge=(await fs.readFile(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8')).replaceAll('\r\n','\n');
 function slice(from,to){
  const a=bridge.indexOf(from),b=bridge.indexOf(to,a);
  assert.ok(a>=0&&b>a,from);
  return bridge.slice(a,b);
 }
 const read=slice('async function refresh(','function registrationSessions(');
 const sessions=slice('function makeSession(','function selectRun(');
 const {old,refresh,switchSession,makeSession}=vm.runInNewContext(read+sessions+'\n({old:currentSession,refresh,switchSession,makeSession})',{
  fs:{promises:fs},path,directory,observeTranscript:observe,pendingInteraction:()=>false,
  makeManaged:()=>({sid:record.managedSessionId,intent:{agentId:record.managedAgentId}}),
  transcriptReader:()=>({async poll(){return {records:[],warnings:[]};},async close(){}}),
  SubagentReader:class{},Normalizer:class{},log(){},closePermissionRun(){},clearTimeout
 });
 Object.assign(old,{sessionId:record.managedSessionId,terminalId:record.terminalId,runId:record.runId,regFile:runFile});
 const held=withRegistrationLock(directory,record.terminalId,async()=>{locked.resolve();await unlock.promise;});
 await locked.promise;
 const pending=refresh(old);
 await waiting.promise;
 switchSession(old,makeSession('terminal-b'));
 unlock.resolve();
 await Promise.all([held,pending]);
 assert.equal(observationReads,0,'retired observation must not read after taking the lock');
 assert.deepEqual(await Promise.all([fs.readFile(runFile),fs.readFile(terminalFile)]),before);
 await observe(directory,record,session);
 const updated=JSON.parse(await fs.readFile(terminalFile,'utf8'));
 assert.equal(updated.sessions[0].awaitingTranscript,false);
});
