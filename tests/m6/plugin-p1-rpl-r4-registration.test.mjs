import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';

const moduleUrl=new URL('../../stage/terminal-chat/registration.mjs',import.meta.url);
const code=(await fs.readFile(moduleUrl,'utf8')).replaceAll('\r\n','\n');
const from=code.indexOf('export async function writeRegistration('),to=code.indexOf('export async function freezeRegistration(',from);
assert.ok(from>=0&&to>from);
const functions=code.slice(from,to).replaceAll(/^export /gm,'');

for(const beforeFirst of [true,false]){
 test(beforeFirst?'observation must not begin writes if retirement happens during preflight reads':'retiring between registration writes must skip the terminal write',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rpl-r4-registration-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const runFile=path.join(dir,'run.json'),terminalFile=path.join(dir,'terminal.json');
  const session={sessionId:'claude',transcriptPath:path.join(dir,'fixture.jsonl'),awaitingTranscript:true};
  const record={v:1,runId:'run',terminalId:'terminal',workspaceId:'workspace',managedAgentId:'agent',managedSessionId:'terminal-a',sessions:[session]};
  const runBytes=JSON.stringify(record);
  await Promise.all([fs.writeFile(runFile,runBytes),fs.writeFile(terminalFile,runBytes)]);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const starts=[];let reads=0,retired=false;
  const observe=vm.runInNewContext(functions+'\nobserveTranscript',{
   validRegistrationId:()=>true,registrationPath:(_dir,_terminal,run)=>run?runFile:terminalFile,
   withRegistrationLock:async(_dir,_terminal,work)=>work(),
   fs:{async readFile(file,encoding){
    if(++reads===2&&beforeFirst){entered.resolve();await release.promise;}
    return fs.readFile(file,encoding);
   }},
   async atomicJson(file,next){
    starts.push(file);
    await atomicJson(file,next);
    if(file===runFile&&!beforeFirst){entered.resolve();await release.promise;}
   }
  });
  const active=observe(dir,record,session,()=>!retired);
  await entered.promise;
  retired=true;release.resolve();
  await active;
  assert.deepEqual(starts,beforeFirst?[]:[runFile]);
  assert.equal(await fs.readFile(terminalFile,'utf8'),runBytes);
  if(beforeFirst)assert.equal(await fs.readFile(runFile,'utf8'),runBytes);
  else assert.equal(JSON.parse(await fs.readFile(runFile,'utf8')).sessions[0].awaitingTranscript,false);
 });
}
