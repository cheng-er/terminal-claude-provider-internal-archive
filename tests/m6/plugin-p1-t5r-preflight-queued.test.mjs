import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const load=name=>import(pathToFileURL(path.resolve(name)));
const {hiddenRun}=await load('tests/m6/hidden-retention-fixture.mjs');
const {DeliveryQueue,deliveryDeletionEligible}=await load('stage/terminal-chat/delivery.mjs');
const {inspectRegistry}=await load('stage/terminal-chat/tools/rollback-preflight.mjs');
const hash=data=>createHash('sha256').update(data).digest('hex');

const cleanExpected=root=>({
 registry:path.resolve(root),
 closeTimeout:[],
 unfinishedTakeover:[],
 badJson:[],
 quarantinedEvidence:[],
 counts:{closeTimeout:0,unfinishedTakeover:0,badJson:0,quarantinedEvidence:0},
 safe:true
});

async function seedDeliveryState(root,{ended=true,mode,replay=false}){
 const transcript=path.join(root,'transcript.jsonl');
 let q, pendingStep;
 const f=await hiddenRun(root,{ended,onRunning:bytes=>{
  const {terminalId,runId}=JSON.parse(bytes);
  const now=mode==='verifying-expired'?()=>Date.now()-60000:Date.now;
  const verifyMs=mode==='verifying-expired'?1000:60000;
  q=new DeliveryQueue({
   directory:root,terminalId,runId,managed:true,
   retainCount:replay?0:500,now,verifyMs,
   pause:async()=>{},
   inspect:async()=>({ready:true,present:true,sessionId:'claude-'+runId,transcriptPath:transcript,awaitingTranscript:true}),
   write:async()=>({}),
   emit(){}
  });
  const [entry]=q.enqueue({messageId:'msg-'+mode,prompt:[{type:'text',text:'synthetic'}]},'turn');
  if(['delivered','expired','cancelled','unverified'].includes(mode)){
   q.settle(entry,mode,mode==='cancelled'?'对话已归档':'synthetic');
   void q.close();
  }else if(mode==='queued'){
   void q.close();
  }else if(mode==='verifying-active'||mode==='verifying-expired'){
   q.paused=false;
   pendingStep=q.step().finally(()=>q.close());
  }
 }});
 if(pendingStep)await pendingStep;
 return {f,q};
}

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
   const beforeQueue=q?await fs.readFile(q.file):null;
   const result=inspectRegistry(root);
   if(beforeQueue)assert.deepEqual(await fs.readFile(q.file),beforeQueue);
   assert.deepEqual(result,cleanExpected(root));
  });
 }
});

test('maintenance preflight accepts unverified entry in real DeliveryQueue replay for an archive-confirmed hidden run',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'t51r-preflight-replay-unverified-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const {f,q}=await seedDeliveryState(root,{ended:true,mode:'unverified',replay:true});
 const replayBytes=await fs.readFile(q.archiveFile);
 assert.equal(JSON.parse(replayBytes).entries[0].state,'unverified');
 assert.equal(JSON.parse(await fs.readFile(q.file,'utf8')).entries.length,0);
 assert.equal(deliveryDeletionEligible(root,f.binding.runId),true);
 const result=inspectRegistry(root);
 assert.deepEqual(await fs.readFile(q.archiveFile),replayBytes);
 assert.deepEqual(result,cleanExpected(root));
});

test('maintenance preflight matches delivery.mjs settlement rules across real DeliveryQueue states',async t=>{
 for(const [mode,replay] of [
  ['delivered',false],['delivered',true],
  ['expired',false],['expired',true],
  ['cancelled',false],['cancelled',true],
  ['unverified',false],['unverified',true],
  ['queued',false],
  ['verifying-active',false],
  ['verifying-expired',false]
 ]){
  await t.test('archive-confirmed '+mode+(replay?' (replay)':''),async st=>{
   const root=await fs.mkdtemp(path.join(os.tmpdir(),'t51r-preflight-parity-'));
   st.after(()=>fs.rm(root,{recursive:true,force:true}));
   const {f,q}=await seedDeliveryState(root,{ended:true,mode,replay});
   const ledgerFile=replay?q.archiveFile:q.file;
   const row=JSON.parse(await fs.readFile(ledgerFile,'utf8'));
   assert.equal(row.entries.length,1);
   const expectedSafe=deliveryDeletionEligible(root,f.binding.runId);
   const result=inspectRegistry(root);
   assert.equal(result.safe,expectedSafe);
   if(expectedSafe)assert.deepEqual(result,cleanExpected(root));
   else assert.ok(result.unsettledDelivery.length>=1);
  });
 }

 for(const [mode,replay,expectedSafe] of [
  ['delivered',false,true],
  ['expired',false,true],
  ['cancelled',false,true],
  ['unverified',false,false],
  ['unverified',true,false],
  ['queued',false,false],
  ['verifying-active',false,false],
  ['verifying-expired',false,false]
 ]){
  await t.test('not archive-confirmed '+mode+(replay?' (replay)':''),async st=>{
   const root=await fs.mkdtemp(path.join(os.tmpdir(),'t51r-preflight-unconfirmed-'));
   st.after(()=>fs.rm(root,{recursive:true,force:true}));
   const {f,q}=await seedDeliveryState(root,{ended:false,mode,replay});
   const ledgerFile=replay?q.archiveFile:q.file;
   assert.equal(JSON.parse(await fs.readFile(ledgerFile,'utf8')).entries.length,1);
   assert.equal(deliveryDeletionEligible(root,f.binding.runId),false);
   const result=inspectRegistry(root);
   assert.equal(result.safe,expectedSafe);
  });
 }
});
