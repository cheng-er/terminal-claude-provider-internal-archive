import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const load=name=>import(pathToFileURL(path.resolve(name)));
const {hiddenRun}=await load('tests/m6/hidden-retention-fixture.mjs');
const {DeliveryQueue}=await load('stage/terminal-chat/delivery.mjs');
const {inspectRegistry}=await load('stage/terminal-chat/tools/rollback-preflight.mjs');
const hash=data=>createHash('sha256').update(data).digest('hex');

test('maintenance preflight blocks an archived hidden managed run with an outstanding queued delivery',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'t51r-preflight-queued-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 let q;
 const f=await hiddenRun(root,{onRunning:bytes=>{
  const {terminalId,runId}=JSON.parse(bytes);
  q=new DeliveryQueue({directory:root,terminalId,runId,managed:true,emit(){}});
  q.enqueue({messageId:'queued-example',prompt:[{type:'text',text:'synthetic'}]},'turn');
  void q.close();
 }});
 const before=await fs.readFile(q.file);
 assert.equal(JSON.parse(before).entries[0].state,'queued');
 assert.equal(f.binding.state,'archived');
 assert.equal(f.state.bindings[f.binding.terminalId].archived,true);
 assert.equal(f.state.bindings[f.binding.terminalId].workspaceId,'project');
 assert.equal(f.binding.terminalWorkspaceId,'background');
 const result=inspectRegistry(root);
 assert.deepEqual(await fs.readFile(q.file),before);
 console.log({result,queueDigest:hash(before),bindingState:f.binding.state});
 assert.equal(result.safe,false,'archived managed queued delivery must block maintenance');
});

test('maintenance preflight matches pre-change output when an archived hidden managed run has no unsettled delivery',async t=>{
 for(const mode of ['no-queue','settled-queue']){
  await t.test(mode,async st=>{
   const root=await fs.mkdtemp(path.join(os.tmpdir(),'t51r-preflight-clean-'));
   st.after(()=>fs.rm(root,{recursive:true,force:true}));
   let q;
   const f=await hiddenRun(root,{onRunning:bytes=>{
    if(mode!=='settled-queue')return;
    const {terminalId,runId}=JSON.parse(bytes);
    q=new DeliveryQueue({directory:root,terminalId,runId,managed:true,emit(){}});
    const [entry]=q.enqueue({messageId:'settled-example',prompt:[{type:'text',text:'synthetic'}]},'turn');
    q.settle(entry,'cancelled','对话已归档');
    void q.close();
   }});
   assert.equal(f.binding.state,'archived');
   assert.equal(f.state.bindings[f.binding.terminalId].archived,true);
   assert.equal(f.state.bindings[f.binding.terminalId].workspaceId,'project');
   assert.equal(f.binding.terminalWorkspaceId,'background');
   const expected={
    registry:path.resolve(root),
    closeTimeout:[],
    unfinishedTakeover:[],
    badJson:[],
    quarantinedEvidence:[],
    counts:{closeTimeout:0,unfinishedTakeover:0,badJson:0,quarantinedEvidence:0},
    safe:true
   };
   const beforeQueue=q?await fs.readFile(q.file):null;
   const result=inspectRegistry(root);
   if(beforeQueue)assert.deepEqual(await fs.readFile(q.file),beforeQueue);
   assert.deepEqual(result,expected);
  });
 }
});

test('maintenance preflight blocks an unsettled delivery-replay ledger for an archived hidden managed run',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'t51r-preflight-replay-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const f=await hiddenRun(root);
 const replay=path.join(root,'delivery-replay',f.binding.runId+'.json');
 await fs.mkdir(path.dirname(replay),{recursive:true});
 const bytes=Buffer.from(JSON.stringify({v:1,entries:[{id:'m1',state:'verifying'}]}));
 await fs.writeFile(replay,bytes);
 const result=inspectRegistry(root);
 assert.deepEqual(await fs.readFile(replay),bytes);
 assert.equal(result.safe,false);
});
