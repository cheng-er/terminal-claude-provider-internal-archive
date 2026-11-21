import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
import {projectRun} from '../m6/project-run-fixture.mjs';
import {routeCommand,RESUME_NOTICE} from '../../stage/terminal-chat/commands.mjs';
import {saveImages,sweep} from '../../stage/terminal-chat/attachments.mjs';
import {imageBlock} from './m5-3e-image-fixtures.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
const temporary=async t=>{const d=await fs.mkdtemp(path.join(import.meta.dirname,'.test-3f-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d;};
test('M5-3f corrupt manifest preserves its agent but cleanup proceeds for the next protected agent orphan',async t=>{
 const d=await temporary(t),logs=[];for(const agentId of ['aaa','zzz','zold'])await saveImages({agentId,messageKey:'one',blocks:[imageBlock()]},{root:d});
 const a=path.join(d,'aaa'),z=path.join(d,'zzz');for(const dir of [a,z]){await fs.writeFile(path.join(dir,'orphan.png'),'old');await fs.utimes(path.join(dir,'orphan.png'),new Date(0),new Date(0));}
 const manifest=(await fs.readdir(a)).find(n=>n.endsWith('.json'));await fs.writeFile(path.join(a,manifest),'{');const r=await sweep({root:d,keepAgentIds:['aaa','zzz'],olderThanMs:0,log:(...args)=>logs.push(args)});assert.deepEqual(r.skipped,['aaa']);assert.deepEqual(r.removed,['zold']);assert.equal(r.errors[0].code,'ATTACHMENT_MANIFEST_INVALID');await fs.access(path.join(a,'orphan.png'));await assert.rejects(fs.access(path.join(z,'orphan.png')));assert.equal(logs.length,1);assert.equal(logs[0][1].agentId,'aaa');
});
test('M5-3f parameterized resume only blocks hidden managed path, bare review always forwards',()=>{
 assert.equal(routeCommand('/resume some-id',{managed:true}).destination,'resume');assert.equal(RESUME_NOTICE,'请从 Paseo 历史对话里打开要继续的对话，发一条消息就会接着聊。');assert.equal(routeCommand('/resume some-id',{managed:false}),null);assert.equal(routeCommand('/review',{managed:true}),null);
});

test('current project PTY registers its run and rejects a stale run or another Claude UUID',async t=>{
 const d=await temporary(t),f=await projectRun(d);
 t.after(()=>f.owner.drain());
 const binding=JSON.parse(await fs.readFile(f.file)),before=await fs.readFile(path.join(d,binding.terminalId+'.json'));
 assert.equal(binding.claudeSessionId,f.event.session_id);
 for(const file of [binding.terminalId+'.json','runs/'+binding.runId+'.json']){
  const r=JSON.parse(await fs.readFile(path.join(d,file)));
  assert.deepEqual([r.terminalId,r.workspaceId,r.runId,r.managedSessionId],[binding.terminalId,'project',binding.runId,binding.acpSessionId]);
 }
 assert.equal((await register(JSON.stringify(f.event),{...f.env,TERMINAL_CHAT_MANAGED_RUN:'old-run'})).written,false);
 assert.equal((await register(JSON.stringify({...f.event,source:'resume',session_id:'other'}),f.env)).written,false);
 assert.deepEqual(await fs.readFile(path.join(d,binding.terminalId+'.json')),before);
});

test('UI load reselects the same SID and original project PTY',async t=>{
 const d=await temporary(t),f=await projectRun(d);
 t.after(()=>f.owner.drain());
 const {ManagedBridge}=await import('../../stage/terminal-chat/managed-bridge.mjs');
 const before=JSON.parse(await fs.readFile(f.file)),runtimeFile=path.join(d,'runtime.json');
 await fs.writeFile(runtimeFile,JSON.stringify(f.runtime));
 const previous=process.env.PASEO_AGENT_ID;process.env.PASEO_AGENT_ID=before.agentId;
 try{
  const bridge=new ManagedBridge({directory:d,runtimeFile,log(){}});
  await bridge.open(before.acpSessionId,d,true,{});
  await bridge.save();
  await f.tick();
  const after=JSON.parse(await fs.readFile(f.file));
  assert.equal(bridge.sid,before.acpSessionId);
  assert.deepEqual([after.state,after.terminalWorkspaceId,after.terminalId,after.claudeSessionId,after.runId,f.creates()],
   ['running','project',before.terminalId,f.event.session_id,before.runId,1]);
 }finally{if(previous===undefined)delete process.env.PASEO_AGENT_ID;else process.env.PASEO_AGENT_ID=previous;}
});
