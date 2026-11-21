import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {projectRun} from './project-run-fixture.mjs';
import {legacyCases} from './legacy-takeover-fixture.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {createHookHandler} from '../../stage/terminal-chat/hook-server.mjs';
import {HookInteractions} from '../../stage/terminal-chat/hook-interactions.mjs';
import {interactionDir} from '../../stage/terminal-chat/interactions.mjs';

const read=async f=>JSON.parse(await fs.readFile(f));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture(t,hiddenTerminal,identity={}){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'managed-review-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const run=await projectRun(directory,{hiddenTerminal,...identity});
 t.after(()=>run.owner.drain());
 const binding=await read(run.file),pty=binding.terminalId;
 return {...run,directory,binding,canonical:path.join(directory,pty+'.json'),runFile:path.join(directory,'runs',binding.runId+'.json')};
}
for(const hidden of [false,true]){
 const mode=hidden?'hidden':'visible';
 test(mode+' clear follows its new UUID through chat delivery',async t=>{
  const f=await fixture(t,hidden);
  const event=fields=>register(JSON.stringify({...f.event,...fields}),f.env);
  assert.equal((await event({hook_event_name:'SessionEnd',reason:'clear'})).written,true);
  const sessionId=randomUUID(),transcriptPath=path.join(f.directory,sessionId+'.jsonl');
  await fs.writeFile(transcriptPath,'');
  assert.equal((await event({source:'clear',session_id:sessionId,transcript_path:transcriptPath})).written,true);
  await f.tick();
  const reg=await read(f.canonical);
  assert.equal(reg.ended,false);assert.equal(reg.sessionId,sessionId);
  assert.equal((await read(f.file)).claudeSessionId,sessionId);
  const writes=[],queue=new DeliveryQueue({directory:f.directory,terminalId:f.binding.terminalId,runId:f.binding.runId,
   inspect:async()=>{const r=await read(f.canonical);return {ready:!r.ended,sessionId:r.sessionId,transcriptPath:r.transcriptPath};},
   write:async(pty,data)=>{assert.equal(pty,f.binding.terminalId);writes.push(data);},pause:async()=>{},emit(){}});
  queue.kick=()=>{};t.after(()=>queue.close());
  const [entry]=queue.enqueue({messageId:'after-clear',prompt:[{type:'text',text:'after clear'}]});
  await queue.step();
  assert.equal(entry.sessionId,sessionId);assert.equal(entry.state,'verifying');assert.deepEqual(writes,['\x1b[200~after clear\x1b[201~','\r']);
 });
 for(const legacy of [false,true])test(mode+' refuses foreign resume with a diagnostic and intact registration'+(legacy?' without terminalWorkspaceId':''),async t=>{
  const f=await fixture(t,hidden),other=randomUUID(),transcript=path.join(f.directory,other+'.jsonl');
  await fs.writeFile(transcript,JSON.stringify({type:'user',sessionId:other,uuid:randomUUID()})+'\n');
  assert.equal((await register(JSON.stringify({...f.event,hook_event_name:'SessionEnd',reason:'resume'}),f.env)).written,true);
  if(legacy){delete f.binding.terminalWorkspaceId;await atomicJson(f.file,f.binding);}
  const before=await Promise.all([fs.readFile(f.canonical),fs.readFile(f.runFile)]);
  const child=spawnSync(process.execPath,[path.resolve('stage/terminal-chat/hook/register.mjs')],{env:{...process.env,...f.env},
   input:JSON.stringify({...f.event,source:'resume',session_id:other,transcript_path:transcript}),encoding:'utf8',windowsHide:true});
  assert.equal(child.status,0);
  if(legacy&&hidden)assert.match(child.stderr,/REGISTER_IDENTITY_MISMATCH/);
  else{assert.match(child.stderr,/REGISTER_SESSION_MISMATCH/);assert.match(child.stderr,/Paseo.*历史/);}
  assert.deepEqual(await Promise.all([fs.readFile(f.canonical),fs.readFile(f.runFile)]),before);
 });
}

test('close-timeout still accepts a hook and keeps its card until answered',async t=>{
 const f=await fixture(t,true),b={...f.binding,state:'close-timeout'};
 await atomicJson(f.file,b);
 const interactions=new HookInteractions({directory:f.directory,pollMs:15,recover:false});
 const server=http.createServer(createHookHandler({directory:f.directory,interactions}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{interactions.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const post=(name,fields={})=>fetch('http://127.0.0.1:'+server.address().port+'/terminal-chat/'+name,{method:'POST',
  headers:{'x-paseo-terminal-id':b.terminalId},body:JSON.stringify({hook_event_name:name,session_id:f.event.session_id,...fields})});
 assert.equal((await post('Stop')).status,200);
 const response=post('PermissionRequest',{tool_name:'Read',tool_input:{file_path:'fixture'}}),dir=interactionDir(f.directory,b.runId);
 let file;
 for(let i=0;i<150&&!file;i++){
  const names=await fs.readdir(dir).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  file=names.find(name=>name.endsWith('.json'));if(!file)await wait(10);
 }
 assert.ok(file);
 await wait(90);
 const card=await read(path.join(dir,file));assert.equal(card.state,'pending');
 await atomicJson(path.join(dir,card.id+'.answer'),{id:card.id,context:card.context,response:{outcome:{outcome:'selected',optionId:'allow_once'}}});
 assert.equal((await (await response).json()).hookSpecificOutput.decision.behavior,'allow');
});

for(const action of ['deleted','archived'])test(action+' agent closes its hidden PTY despite an unfinished legacy operation',async t=>{
 const row=legacyCases[0][2],f=await fixture(t,true,{sid:row.key,agentId:row.source.agentId}),file=path.join(f.directory,'takeover',row.key+'.json');
 await atomicJson(file,row);const before=await fs.readFile(file);
 const agent=(await f.client.fetchAgent()).agent;
 let live=true,input='',offset=0;
 Object.assign(f.client,{isConnected:true,fetchAgent:async()=>({agent:action==='deleted'?null:{...agent,archivedAt:new Date().toISOString()}}),
  listTerminals:async()=>({terminals:live?f.terminals:[]}),captureTerminal:async()=>({lines:['────────────','❯ ','────────────']}),
  sendTerminalInput:async(id,{data})=>{assert.equal(id,f.binding.terminalId);input+=data;if(input.includes('/exit')&&data.includes('\r'))live=false;return {};},
  killTerminal:async()=>assert.fail('normal exit expected')});
 f.owner.now=()=>Date.now()+offset;
 await f.tick();
 if(action==='deleted'){offset=11000;await f.tick();}
 await Promise.all([...f.owner.stops.values()]);
 assert.equal(live,false);assert.match(input,/\/exit/);
 assert.equal((await read(f.file)).state,'archived');assert.deepEqual(await fs.readFile(file),before);
});
test('an already open managed session rejects a prompt when its legacy operation is unfinished',async t=>{
 const row=legacyCases[0][2],f=await fixture(t,true,{sid:row.key,agentId:row.source.agentId});
 const {ManagedBridge}=await import('../../stage/terminal-chat/managed-bridge.mjs');
 const runtimeFile=path.join(f.directory,'runtime.json');await atomicJson(runtimeFile,f.runtime);
 const bridge=new ManagedBridge({directory:f.directory,runtimeFile,log(){}});
 const original=process.env.PASEO_AGENT_ID;process.env.PASEO_AGENT_ID=f.binding.agentId;
 try{await bridge.open(row.key,f.directory,true,{});}finally{
  if(original===undefined)delete process.env.PASEO_AGENT_ID;else process.env.PASEO_AGENT_ID=original;
 }
 await atomicJson(path.join(f.directory,'coordinator.lock'),{pid:process.pid,token:'already-open'});
 bridge.booted=true;
 const file=path.join(f.directory,'takeover',row.key+'.json');await atomicJson(file,row);
 const before=await fs.readFile(file);
 await assert.rejects(()=>bridge.binding({forPrompt:true}),{code:'TYPE'});
 assert.deepEqual(await fs.readFile(file),before);
});
