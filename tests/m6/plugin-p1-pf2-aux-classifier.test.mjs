import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {classifyAux,deliveryStateStats} from '../../deploy/maintenance/aux-classes.mjs';
import {saveImages} from '../../stage/terminal-chat/attachments.mjs';
import {cleanupAttachments} from '../../stage/terminal-chat/attachment-retention.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {AT,createPf1Harness,put,readJson,snapshotTreeMeta} from './plugin-p1-pf1-fixtures.mjs';

const execFileAsync=promisify(execFile);
const VALID_DISPOSITIONS=new Set(['block','archive-then-retry','verify-then-clear','user','record-only']);
const BODY_MARKER='PF2-UNIQUE-SECRET-BODY-MARKER-9c3e52';
const STAGE_DIR=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const PRELOAD_URL=pathToFileURL(path.join(import.meta.dirname,'coordinator-flow-preload.mjs')).href;
const HISTORICAL_MCP_SNAPSHOT_PATH=path.resolve(
  import.meta.dirname,
  '../../artifacts/m6-https-e2e/DS5-rework1/M3/unavailable/logs/mcp-unavailable.json'
);
const PNG_BLOCK={
  type:'image',
  mimeType:'image/png',
  data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0F0AAAAASUVORK5CYII='
};
const OLD_ARCHIVE_AT='2020-01-01T00:00:00.000Z';

function assertContractShape(result,extraSecrets=[]){
  assert.equal(result.version,1);
  assert.ok(Array.isArray(result.items));
  assert.equal(typeof result.counts,'object');
  assert.equal(typeof result.blocking,'boolean');
  const expectedCounts={};
  for(let i=0;i<result.items.length;i++){
    const item=result.items[i];
    assert.equal(typeof item.class,'string');
    assert.equal(typeof item.path,'string');
    assert.equal(item.path.includes('\\'),false,'path must use forward slashes: '+item.path);
    assert.equal(typeof item.id,'string');
    assert.ok(item.id.length>0);
    assert.ok(VALID_DISPOSITIONS.has(item.disposition),'invalid disposition: '+item.disposition);
    assert.equal(typeof item.evidence,'object');
    assert.notEqual(item.evidence,null);
    if(i>0){
      const prev=result.items[i-1];
      assert.ok(prev.class<item.class||(prev.class===item.class&&prev.path<=item.path),'items must be sorted by class then path');
    }
    expectedCounts[item.class]=(expectedCounts[item.class]??0)+1;
  }
  assert.deepEqual(result.counts,expectedCounts);
  assert.equal(result.blocking,result.items.some(item=>item.disposition!=='record-only'));
  const serialized=JSON.stringify(result);
  assert.equal(serialized.includes(BODY_MARKER),false,'output must not leak body marker');
  for(const secret of extraSecrets){
    assert.equal(serialized.includes(secret),false,'output must not leak secret: '+secret);
  }
}

async function runDeterministicReadOnly(h,extraSecrets=[]){
  const regBefore=snapshotTreeMeta(h.s.registry);
  const agentsBefore=snapshotTreeMeta(h.agentsRoot);
  const first=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  const second=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  assertContractShape(first,extraSecrets);
  assert.equal(JSON.stringify(first),JSON.stringify(second),'two runs must be byte-identical');
  assert.deepEqual(snapshotTreeMeta(h.s.registry),regBefore,'registry must remain untouched');
  assert.deepEqual(snapshotTreeMeta(h.agentsRoot),agentsBefore,'agentsRoot must remain untouched');
  return first;
}

async function runCoordinatorOnce(h,{agents={},terminals=[]}={}){
  const runtimeFile=path.join(h.s.state,'pf2-coordinator-runtime.json');
  const sdkFile=path.join(h.s.state,'pf2-coordinator-sdk.json');
  const callsFile=path.join(h.s.state,'pf2-coordinator-calls.ndjson');
  await atomicJson(runtimeFile,{
    registry:h.s.registry,
    managedEnabled:true,
    hiddenTerminal:true,
    nativeMcpPrivateRoot:h.s.privateRoot
  });
  await atomicJson(sdkFile,{terminals,calls:callsFile,version:'0.16.2',agents});
  const env={
    SystemRoot:process.env.SystemRoot,
    PATH:process.env.PATH,
    TEMP:h.s.state,
    TMP:h.s.state,
    USERPROFILE:h.s.home,
    HOME:h.s.home,
    TERMINAL_CHAT_RUNTIME:runtimeFile,
    M6_COORDINATOR_FLOW_FIXTURE:sdkFile
  };
  await execFileAsync(process.execPath,[
    '--import',PRELOAD_URL,
    path.join(STAGE_DIR,'coordinator.mjs'),
    '--terminal-chat-direct-mcp',
    '--registry',h.s.registry,
    '--url','ws://127.0.0.1:1/ws',
    '--once'
  ],{env,windowsHide:true,timeout:15000});
}

async function seedRealDeliveryEntries(h,session,{entries,replay=false}){
  const {terminalId,runId}=session.binding;
  for(const spec of entries){
    const now=spec.mode==='verifying-expired'?()=>Date.now()-60000:Date.now;
    const verifyMs=spec.mode==='verifying-expired'?1000:60000;
    const q=new DeliveryQueue({
      directory:h.s.registry,
      terminalId,
      runId,
      managed:true,
      retainCount:replay?0:500,
      now,
      verifyMs,
      pause:async()=>{},
      inspect:async()=>({
        ready:spec.mode!=='queued',
        present:true,
        sessionId:session.claudeSessionId,
        transcriptPath:session.transcriptPath,
        awaitingTranscript:true
      }),
      write:async()=>({}),
      emit(){}
    });
    const text=spec.text??(BODY_MARKER+'-'+spec.mode);
    const [entry]=q.enqueue({messageId:spec.id??('msg-'+spec.mode+'-'+randomUUID()),prompt:[{type:'text',text}]},'turn');
    if(['delivered','expired','cancelled','unverified'].includes(spec.mode)){
      q.settle(entry,spec.mode,spec.mode==='cancelled'?'对话已归档':text);
      await q.close();
    }else if(spec.mode==='queued'){
      await q.close();
    }else if(spec.mode==='verifying-active'||spec.mode==='verifying-expired'){
      q.paused=false;
      await q.step().finally(()=>q.close());
    }
  }
}

test('PF2: UNPROVEN_BINDINGS positive and near-miss',async t=>{
  await t.test('positive: coordinator rebuilt bindings.json with unprovenBindings classifies as UNPROVEN_BINDINGS verify-then-clear',async st=>{
    const h=createPf1Harness(st);
    fs.writeFileSync(h.ledgerFile,'{"v":1,"bindings":{"old":"'+BODY_MARKER);
    await runCoordinatorOnce(h);
    const corruptFiles=fs.readdirSync(h.s.registry).filter(name=>name.startsWith('bindings.json.corrupt-'));
    assert.equal(corruptFiles.length,1);
    for(const name of corruptFiles)fs.unlinkSync(h.registry(name));
    const rebuilt=readJson(h.ledgerFile);
    assert.equal(rebuilt.unprovenBindings,true);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.UNPROVEN_BINDINGS,1);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'UNPROVEN_BINDINGS');
    assert.equal(result.items[0].path,'bindings.json');
    assert.equal(result.items[0].id,'bindings');
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].evidence.unprovenBindings,true);
    assert.equal(result.blocking,true);
  });

  await t.test('near-miss: normal bindings.json without unprovenBindings does not classify as UNPROVEN_BINDINGS',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'ub-clean',sid:'terminal-ub-clean'});
    await h.stopRunningSession(s,{archive:true,pid:25001});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.UNPROVEN_BINDINGS,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF2: CORRUPT_BINDINGS_EVIDENCE positive and near-miss',async t=>{
  await t.test('positive: coordinator quarantined bindings.json.corrupt-* emits one item per file',async st=>{
    const h=createPf1Harness(st);
    fs.writeFileSync(h.ledgerFile,'{"v":1,"bindings":{"first":"'+BODY_MARKER);
    await runCoordinatorOnce(h);
    fs.writeFileSync(h.ledgerFile,'{"v":1,"bindings":{"second":"'+BODY_MARKER);
    await runCoordinatorOnce(h);
    const corruptFiles=fs.readdirSync(h.s.registry).filter(name=>/^bindings\.json\.corrupt-[a-f0-9-]+$/.test(name)).sort();
    assert.equal(corruptFiles.length,2);
    const cleanState={v:1,bindings:{}};
    await atomicJson(h.ledgerFile,cleanState);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.CORRUPT_BINDINGS_EVIDENCE,2);
    assert.equal(result.items.length,2);
    for(let i=0;i<corruptFiles.length;i++){
      assert.equal(result.items[i].class,'CORRUPT_BINDINGS_EVIDENCE');
      assert.equal(result.items[i].path,corruptFiles[i]);
      assert.equal(result.items[i].id,corruptFiles[i]);
      assert.equal(result.items[i].disposition,'verify-then-clear');
      assert.equal(typeof result.items[i].evidence.sha256,'string');
      assert.equal(result.items[i].evidence.sha256.length,64);
    }
    assert.equal(result.blocking,true);
  });

  await t.test('near-miss: clean registry without bindings.json.corrupt-* emits no CORRUPT_BINDINGS_EVIDENCE',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'cb-clean',sid:'terminal-cb-clean'});
    await h.stopRunningSession(s,{archive:true,pid:25002});
    put(h.registry('bindings.json.bak'),{v:1,bindings:{}});
    fs.mkdirSync(h.registry('bindings.json.corrupt-abcdef'),{recursive:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.CORRUPT_BINDINGS_EVIDENCE,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF2: ORPHAN_DELIVERY_LEDGER positive and near-miss',async t=>{
  await t.test('positive verify-then-clear: evicted managed record leaves settled delivery and replay ledgers',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'odl-clear',sid:'terminal-odl-clear'});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'delivered'}],replay:true});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'delivered'}],replay:false});
    await h.stopRunningSession(s,{archive:true,pid:25003});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    await atomicJson(managedFile,{...readJson(managedFile),terminalAt:OLD_ARCHIVE_AT});
    await h.owner.cleanup(h.state,h.save,[]);
    assert.equal(fs.existsSync(managedFile),false,'real ManagedOwner.cleanup must evict aged archived managed record');
    const result=await runDeterministicReadOnly(h);
    const orphans=result.items.filter(item=>item.class==='ORPHAN_DELIVERY_LEDGER');
    assert.equal(orphans.length,2);
    assert.deepEqual(orphans.map(item=>item.path),[
      'delivery-replay/'+s.binding.runId+'.json',
      'delivery/'+s.binding.runId+'.json'
    ]);
    for(const item of orphans){
      assert.equal(item.id,s.binding.runId);
      assert.equal(item.disposition,'verify-then-clear');
    }
    assert.equal(result.counts.DELIVERY_UNSETTLED,undefined);
    assert.equal(result.counts.REPLAY_UNVERIFIED,undefined);
    assert.equal(result.blocking,true);
  });

  await t.test('positive user: evicted managed record with archive-confirmed unverified replay entry classifies as user',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'odl-user',sid:'terminal-odl-user'});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'unverified'}],replay:true});
    await h.stopRunningSession(s,{archive:true,pid:25004});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    await atomicJson(managedFile,{...readJson(managedFile),terminalAt:OLD_ARCHIVE_AT});
    await h.owner.cleanup(h.state,h.save,[]);
    assert.equal(fs.existsSync(managedFile),false);
    assert.equal(h.state.bindings[s.binding.terminalId]?.archived,true);
    const result=await runDeterministicReadOnly(h);
    const replayOrphan=result.items.find(item=>item.path==='delivery-replay/'+s.binding.runId+'.json');
    assert.ok(replayOrphan,'expected ORPHAN_DELIVERY_LEDGER for evicted replay with unverified entry');
    assert.equal(replayOrphan.class,'ORPHAN_DELIVERY_LEDGER');
    assert.equal(replayOrphan.id,s.binding.runId);
    assert.equal(replayOrphan.disposition,'user');
    assert.equal(result.counts.REPLAY_UNVERIFIED,undefined);
    assert.equal(result.blocking,true);
  });

  await t.test('near-miss: delivery ledger whose owning managed record still exists is not orphan',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'odl-keep',sid:'terminal-odl-keep'});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'delivered'}],replay:true});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'delivered'}],replay:false});
    await h.stopRunningSession(s,{archive:true,pid:25005});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.ORPHAN_DELIVERY_LEDGER,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF2: ATTACHMENT_RETIRED_UNVERIFIED positive and near-miss',async t=>{
  await t.test('positive: legacy retired attachment index row without verified classifies as ATTACHMENT_RETIRED_UNVERIFIED verify-then-clear',async st=>{
    const h=createPf1Harness(st);
    const root=h.registry('attachments');
    const agentId='att-unverified';
    await saveImages({agentId,messageKey:'msg-1',blocks:[PNG_BLOCK]},{root});
    const indexFile=h.registry('attachment-retention.json');
    await atomicJson(indexFile,{v:1,agents:{[agentId]:{managed:true,retired:true}}});
    await cleanupAttachments(h.s.registry,{records:[],bindings:{},retiredAgentIds:[agentId]});
    assert.deepEqual(readJson(indexFile).agents[agentId],{managed:true,retired:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.ATTACHMENT_RETIRED_UNVERIFIED,1);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'ATTACHMENT_RETIRED_UNVERIFIED');
    assert.equal(result.items[0].path,'attachment-retention.json');
    assert.equal(result.items[0].id,agentId);
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].evidence.managed,true);
    assert.equal(result.items[0].evidence.retired,true);
    assert.equal(result.items[0].evidence.verified,null);
    assert.equal(result.blocking,true);
  });

  await t.test('near-miss: verified retired and active attachment index rows do not classify as ATTACHMENT_RETIRED_UNVERIFIED',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'att-active',sid:'terminal-att-active'});
    await h.stopRunningSession(s,{archive:true,pid:25006});
    const root=h.registry('attachments');
    await saveImages({agentId:'att-active',messageKey:'m-act',blocks:[PNG_BLOCK]},{root});
    const retiredId='att-verified-retired';
    await saveImages({agentId:retiredId,messageKey:'m-ret',blocks:[PNG_BLOCK]},{root});
    const retiredDir=path.join(root,retiredId);
    const manifest=fs.readdirSync(retiredDir).find(name=>name.startsWith('.message-'));
    fs.writeFileSync(path.join(retiredDir,manifest),'{');
    await cleanupAttachments(h.s.registry,{records:[s.binding],bindings:h.state.bindings,retiredAgentIds:[retiredId]});
    const index=readJson(h.registry('attachment-retention.json'));
    assert.deepEqual(index.agents['att-active'],{managed:true,verified:true,retired:false});
    assert.deepEqual(index.agents[retiredId],{managed:true,verified:true,retired:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.ATTACHMENT_RETIRED_UNVERIFIED,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF2: STALE_INTENT_CONFLICT positive and near-miss',async t=>{
  await t.test('positive: intent preserved in place on ownership conflict classifies as STALE_INTENT_CONFLICT verify-then-clear',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'sic-owner',sid:'terminal-sic-owner'});
    await h.stopRunningSession(s,{archive:true,pid:25007});
    const intentFile=h.registry('intents/'+s.sid+'.json');
    const conflictingIntent={agentId:'sic-intruder',acpSessionId:s.sid,note:BODY_MARKER};
    await atomicJson(intentFile,conflictingIntent);
    const logs=[];
    const owner=new ManagedOwner({directory:h.s.registry,runtime:{hiddenTerminal:true},log:(event,data)=>logs.push([event,data])});
    try{
      await owner.tick({fetchAgent:async()=>({agent:null})},[],h.state,h.save);
    }finally{
      await owner.drain();
    }
    assert.equal(logs.some(([event])=>event==='managed-identity-conflict'),true);
    assert.equal(fs.existsSync(intentFile),true,'real ManagedOwner must preserve conflicting intent in place');
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.STALE_INTENT_CONFLICT,1);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'STALE_INTENT_CONFLICT');
    assert.equal(result.items[0].path,'intents/'+s.sid+'.json');
    assert.equal(result.items[0].id,s.sid);
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.blocking,true);
  });

  await t.test('near-miss: matching active intent does not classify as STALE_INTENT_CONFLICT',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'sic-clean',sid:'terminal-sic-clean'});
    assert.equal(fs.existsSync(h.registry('intents/'+s.sid+'.json')),true);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.STALE_INTENT_CONFLICT,undefined);
    assert.equal(result.counts.MANAGED_RUNNING,1);
  });
});

test('PF2: MCP_CONTROL_UNAVAILABLE_NOTICE positive and near-miss',async t=>{
  const historical=readJson(HISTORICAL_MCP_SNAPSHOT_PATH);
  assert.equal(historical.binding?.notice?.kind,'mcp-control-unavailable');

  await t.test('positive: historical mcp-control-unavailable notice on archived managed binding classifies as verify-then-clear',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'mcp-pos',sid:'terminal-mcp-pos'});
    await h.stopRunningSession(s,{archive:true,pid:25008});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    const row={...readJson(managedFile),notice:{...historical.binding.notice,text:historical.binding.notice.text+' '+BODY_MARKER}};
    await atomicJson(managedFile,row);
    const result=await runDeterministicReadOnly(h,[historical.binding.notice.text]);
    assert.equal(result.counts.MCP_CONTROL_UNAVAILABLE_NOTICE,1);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'MCP_CONTROL_UNAVAILABLE_NOTICE');
    assert.equal(result.items[0].path,'managed/'+s.sid+'.json');
    assert.equal(result.items[0].id,s.sid);
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].evidence.noticeKind,'mcp-control-unavailable');
    assert.equal(result.blocking,true);
  });

  await t.test('near-miss: archived managed binding with other notice kind does not classify as MCP_CONTROL_UNAVAILABLE_NOTICE',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'mcp-near',sid:'terminal-mcp-near'});
    await h.stopRunningSession(s,{archive:true,pid:25009});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    const row={...readJson(managedFile),notice:{id:randomUUID(),kind:'empty-session',text:'empty '+BODY_MARKER}};
    await atomicJson(managedFile,row);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MCP_CONTROL_UNAVAILABLE_NOTICE,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF2: DELIVERY_UNSETTLED positive, archive-confirmed near-miss, and settled near-miss',async t=>{
  await t.test('positive: queued, writing, active verifying, and unconfirmed unverified delivery queues classify as DELIVERY_UNSETTLED block',async st=>{
    const h=createPf1Harness(st);
    const sQueued=await h.startSession({agentId:'du-q',sid:'terminal-du-q'});
    await seedRealDeliveryEntries(h,sQueued,{entries:[{mode:'queued'}],replay:false});
    await h.stopRunningSession(sQueued,{archive:false,pid:25010});

    const sVerifying=await h.startSession({agentId:'du-v',sid:'terminal-du-v'});
    await seedRealDeliveryEntries(h,sVerifying,{entries:[{mode:'verifying-active'}],replay:false});
    await h.stopRunningSession(sVerifying,{archive:false,pid:25011});

    const sUnverified=await h.startSession({agentId:'du-u',sid:'terminal-du-u'});
    await seedRealDeliveryEntries(h,sUnverified,{entries:[{mode:'unverified'}],replay:false});
    await h.stopRunningSession(sUnverified,{archive:false,pid:25012});

    const sWriting=await h.startSession({agentId:'du-w',sid:'terminal-du-w'});
    let releaseWrite,writingSaved;
    const writeGate=new Promise(resolve=>{releaseWrite=resolve;});
    const enteredWrite=new Promise(resolve=>{writingSaved=resolve;});
    const qWriting=new DeliveryQueue({
      directory:h.s.registry,
      terminalId:sWriting.binding.terminalId,
      runId:sWriting.binding.runId,
      managed:true,
      retainCount:500,
      verifyMs:60000,
      pause:async()=>{},
      inspect:async()=>({
        ready:true,
        present:true,
        sessionId:sWriting.claudeSessionId,
        transcriptPath:sWriting.transcriptPath,
        awaitingTranscript:true
      }),
      write:async()=>{
        writingSaved();
        await writeGate;
        return {};
      },
      emit(){}
    });
    qWriting.paused=true;
    qWriting.enqueue({messageId:'msg-writing',prompt:[{type:'text',text:BODY_MARKER+'-writing'}]},'turn');
    qWriting.paused=false;
    const stepPromise=qWriting.step();
    await enteredWrite;
    try{
      const result=await runDeterministicReadOnly(h);
      const unsettled=result.items.filter(item=>item.class==='DELIVERY_UNSETTLED');
      assert.equal(unsettled.length,4);
      const byRun=new Map(unsettled.map(item=>[item.id,item]));
      assert.deepEqual(byRun.get(sQueued.binding.runId)?.evidence.states,['queued']);
      assert.deepEqual(byRun.get(sVerifying.binding.runId)?.evidence.states,['verifying']);
      assert.deepEqual(byRun.get(sUnverified.binding.runId)?.evidence.states,['unverified']);
      assert.deepEqual(byRun.get(sWriting.binding.runId)?.evidence.states,['writing']);
      for(const item of unsettled){
        assert.equal(item.disposition,'block');
        assert.equal(item.path,'delivery/'+item.id+'.json');
      }
      assert.equal(result.blocking,true);
    }finally{
      releaseWrite();
      await stepPromise;
      await qWriting.close();
    }
  });

  await t.test('near-miss archive-confirmed: archive-confirmed unverified and expired verifying in delivery are settled',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'du-arch',sid:'terminal-du-arch'});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'unverified'},{mode:'verifying-expired'}],replay:false});
    await h.stopRunningSession(s,{archive:true,pid:25013});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.DELIVERY_UNSETTLED,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });

  await t.test('near-miss settled: delivered, expired, and cancelled entries in delivery do not classify as DELIVERY_UNSETTLED',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'du-set',sid:'terminal-du-set'});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'delivered'},{mode:'expired'},{mode:'cancelled'}],replay:false});
    await h.stopRunningSession(s,{archive:false,pid:25014});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.DELIVERY_UNSETTLED,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF2: overlap priority resolves stricter disposition (block > user > verify-then-clear)',async t=>{
  await t.test('delivery file matching both DELIVERY_UNSETTLED (block) and ORPHAN_DELIVERY_LEDGER (user) emits only DELIVERY_UNSETTLED block',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'ov-del',sid:'terminal-ov-del'});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'queued'}],replay:false});
    await h.stopRunningSession(s,{archive:true,pid:25015});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    await atomicJson(managedFile,{...readJson(managedFile),terminalAt:OLD_ARCHIVE_AT});
    await h.owner.cleanup(h.state,h.save,[]);
    assert.equal(fs.existsSync(managedFile),false);
    const result=await runDeterministicReadOnly(h);
    const forFile=result.items.filter(item=>item.path==='delivery/'+s.binding.runId+'.json');
    assert.equal(forFile.length,1);
    assert.equal(forFile[0].class,'DELIVERY_UNSETTLED');
    assert.equal(forFile[0].disposition,'block');
    assert.equal(forFile[0].evidence.orphan,true);
  });

  await t.test('delivery-replay file matching both REPLAY_UNVERIFIED (block) and ORPHAN_DELIVERY_LEDGER (user) emits only REPLAY_UNVERIFIED block',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'ov-rep',sid:'terminal-ov-rep'});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'unverified'}],replay:true});
    await h.stopRunningSession(s,{archive:true,pid:25016});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    await atomicJson(managedFile,{...readJson(managedFile),terminalAt:OLD_ARCHIVE_AT});
    h.state.bindings[s.binding.terminalId].archivedAt=OLD_ARCHIVE_AT;
    await h.save();
    await h.owner.cleanup(h.state,h.save,[]);
    assert.equal(fs.existsSync(managedFile),false);
    assert.equal(h.state.bindings[s.binding.terminalId],undefined);
    const result=await runDeterministicReadOnly(h);
    const forFile=result.items.filter(item=>item.path==='delivery-replay/'+s.binding.runId+'.json');
    assert.equal(forFile.length,1);
    assert.equal(forFile[0].class,'REPLAY_UNVERIFIED');
    assert.equal(forFile[0].disposition,'block');
  });

  await t.test('managed file matching both MANAGED_RUNNING (block) and MCP_CONTROL_UNAVAILABLE_NOTICE (verify-then-clear) emits only MANAGED_RUNNING block',async st=>{
    const historical=readJson(HISTORICAL_MCP_SNAPSHOT_PATH);
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'ov-mcp',sid:'terminal-ov-mcp'});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    await atomicJson(managedFile,{...readJson(managedFile),notice:historical.binding.notice});
    const result=await runDeterministicReadOnly(h,[historical.binding.notice.text]);
    const forFile=result.items.filter(item=>item.path==='managed/'+s.sid+'.json');
    assert.equal(forFile.length,1);
    assert.equal(forFile[0].class,'MANAGED_RUNNING');
    assert.equal(forFile[0].disposition,'block');
  });
});

test('PF2: classifyMaintenance merges PF1 and PF2 with deterministic ordering, read-only, and no leakage',async t=>{
  const h=createPf1Harness(t);
  const e1=await h.startSession({agentId:'merge-u1',sid:'terminal-merge-u1'});
  await h.stopRunningSession(e1,{archive:false,pid:25017,sendSessionEnd:false});
  const e2=await h.startSession({agentId:'merge-u1',sid:'terminal-merge-u1',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
  await h.stopRunningSession(e2,{archive:true,pid:25018,sendSessionEnd:true});

  const beforeMerge=await runDeterministicReadOnly(h);
  assert.equal(beforeMerge.blocking,false);
  assert.deepEqual(beforeMerge.counts,{OLD_EPOCH_NOT_ENDED:1});

  const root=h.registry('attachments');
  await saveImages({agentId:'merge-att',messageKey:'m1',blocks:[PNG_BLOCK]},{root});
  await atomicJson(h.registry('attachment-retention.json'),{v:1,agents:{'merge-att':{managed:true,retired:true}}});

  const auxOnly=await classifyAux({registry:h.s.registry,agentsRoot:h.agentsRoot});
  assert.equal(auxOnly.length,1);
  assert.equal(auxOnly[0].class,'ATTACHMENT_RETIRED_UNVERIFIED');

  const merged=await runDeterministicReadOnly(h);
  assert.equal(merged.blocking,true);
  assert.deepEqual(merged.counts,{ATTACHMENT_RETIRED_UNVERIFIED:1,OLD_EPOCH_NOT_ENDED:1});
  assert.deepEqual(merged.items.map(item=>item.class),['ATTACHMENT_RETIRED_UNVERIFIED','OLD_EPOCH_NOT_ENDED']);
});

test('PF2: deliveryStateStats counts all real DeliveryQueue states, handles empty and corrupt files, stays read-only and leak-free',async t=>{
  await t.test('counts all seven real DeliveryQueue states across delivery and delivery-replay without leaking body',async st=>{
    const h=createPf1Harness(st);
    const s1=await h.startSession({agentId:'st-1',sid:'terminal-st-1'});
    await seedRealDeliveryEntries(h,s1,{
      entries:[
        {mode:'delivered'},
        {mode:'expired'},
        {mode:'cancelled'},
        {mode:'unverified'},
        {mode:'queued'}
      ],
      replay:false
    });
    const s2=await h.startSession({agentId:'st-2',sid:'terminal-st-2'});
    await seedRealDeliveryEntries(h,s2,{
      entries:[
        {mode:'delivered'},
        {mode:'delivered'},
        {mode:'unverified'}
      ],
      replay:true
    });
    const s3=await h.startSession({agentId:'st-3',sid:'terminal-st-3'});
    await seedRealDeliveryEntries(h,s3,{
      entries:[{mode:'verifying-active'}],
      replay:false
    });

    const s4=await h.startSession({agentId:'st-4',sid:'terminal-st-4'});
    let releaseWrite,writingSaved;
    const writeGate=new Promise(resolve=>{releaseWrite=resolve;});
    const enteredWrite=new Promise(resolve=>{writingSaved=resolve;});
    const qWriting=new DeliveryQueue({
      directory:h.s.registry,
      terminalId:s4.binding.terminalId,
      runId:s4.binding.runId,
      managed:true,
      retainCount:500,
      verifyMs:60000,
      pause:async()=>{},
      inspect:async()=>({
        ready:true,
        present:true,
        sessionId:s4.claudeSessionId,
        transcriptPath:s4.transcriptPath,
        awaitingTranscript:true
      }),
      write:async()=>{
        writingSaved();
        await writeGate;
        return {};
      },
      emit(){}
    });
    qWriting.paused=true;
    qWriting.enqueue({messageId:'msg-stat-writing',prompt:[{type:'text',text:BODY_MARKER+'-stat-writing'}]},'turn');
    qWriting.paused=false;
    const stepPromise=qWriting.step();
    await enteredWrite;

    try{
      const before=snapshotTreeMeta(h.s.registry);
      const stats=await deliveryStateStats({registry:h.s.registry});
      const stats2=await deliveryStateStats({registry:h.s.registry});
      assert.equal(JSON.stringify(stats),JSON.stringify(stats2));
      assert.deepEqual(snapshotTreeMeta(h.s.registry),before);
      assert.equal(JSON.stringify(stats).includes(BODY_MARKER),false);
      assert.deepEqual(stats,{
        version:1,
        delivery:{cancelled:1,delivered:1,expired:1,queued:1,unverified:1,verifying:1,writing:1},
        replay:{delivered:2,unverified:1},
        files:5
      });
    }finally{
      releaseWrite();
      await stepPromise;
      await qWriting.close();
    }
  });

  await t.test('returns empty zeroed stats for missing or empty directories',async st=>{
    const h=createPf1Harness(st);
    const missing=await deliveryStateStats({registry:h.s.registry});
    assert.deepEqual(missing,{version:1,delivery:{},replay:{},files:0});
    fs.mkdirSync(h.registry('delivery'),{recursive:true});
    fs.mkdirSync(h.registry('delivery-replay'),{recursive:true});
    const empty=await deliveryStateStats({registry:h.s.registry});
    assert.deepEqual(empty,{version:1,delivery:{},replay:{},files:0});
  });

  await t.test('counts corrupt JSON, BOM, duplicate key, hardlink, and invalid shape under corrupt without throwing',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'st-cor',sid:'terminal-st-cor'});
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'delivered'}],replay:false});
    put(h.registry('delivery/bad-json.json'),'{broken '+BODY_MARKER);
    const validRaw=fs.readFileSync(h.registry('delivery/'+s.binding.runId+'.json'));
    put(h.registry('delivery/bom.json'),Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),validRaw]));
    put(h.registry('delivery/dup-key.json'),'{"v":1,"v":1,"entries":[]}');
    const linkTarget=h.registry('delivery/link-file.json');
    put(linkTarget,'{"v":1,"entries":[]}');
    fs.linkSync(linkTarget,path.join(h.s.state,'delivery-hardlink-alias.json'));
    put(h.registry('delivery-replay/bad-shape.json'),{v:1,entries:'not-an-array',note:BODY_MARKER});

    const deliveryNames=fs.readdirSync(h.registry('delivery')).sort();
    const deliveryMeta=deliveryNames.map(name=>{
      const stat=fs.lstatSync(path.join(h.registry('delivery'),name));
      return [name,stat.size,stat.mtimeMs,stat.nlink];
    });
    const stats=await deliveryStateStats({registry:h.s.registry});
    const deliveryMetaAfter=fs.readdirSync(h.registry('delivery')).sort().map(name=>{
      const stat=fs.lstatSync(path.join(h.registry('delivery'),name));
      return [name,stat.size,stat.mtimeMs,stat.nlink];
    });
    assert.deepEqual(deliveryMetaAfter,deliveryMeta);
    assert.equal(JSON.stringify(stats).includes(BODY_MARKER),false);
    assert.deepEqual(stats,{
      version:1,
      delivery:{corrupt:4,delivered:1},
      replay:{corrupt:1},
      files:6
    });
  });
});
