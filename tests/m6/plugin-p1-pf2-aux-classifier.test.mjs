import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {classifyAux,deliveryStateStats} from '../../deploy/maintenance/aux-classes.mjs';
import {saveImages} from '../../stage/terminal-chat/attachments.mjs';
import {cleanupAttachments} from '../../stage/terminal-chat/attachment-retention.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {atomicJson,writeRegistration} from '../../stage/terminal-chat/registration.mjs';
import {AT,createPf1Harness,payload,put,readJson} from './plugin-p1-pf1-fixtures.mjs';
import {cleanupAttachments as historicalCleanupAttachments9fef8bc} from './fixtures/historical/attachment-retention-9fef8bc.mjs';
import {HistoricalManagedOwnerMcp} from './fixtures/historical/managed-owner-mcp-availability-8961bec-parent.mjs';

const execFileAsync=promisify(execFile);
const VALID_DISPOSITIONS=new Set(['block','archive-then-retry','verify-then-clear','user','record-only']);
const BODY_MARKER='PF2-UNIQUE-SECRET-BODY-MARKER-9c3e52';
const STAGE_DIR=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const PRELOAD_URL=pathToFileURL(path.join(import.meta.dirname,'coordinator-flow-preload.mjs')).href;
const PNG_BLOCK={
  type:'image',
  mimeType:'image/png',
  data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0F0AAAAASUVORK5CYII='
};
const OLD_ARCHIVE_AT='2020-01-01T00:00:00.000Z';

function deepTreeMeta(root){
  const out={};
  function walk(dir){
    if(!fs.existsSync(dir))return;
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      const full=path.join(dir,entry.name);
      const rel=path.relative(root,full).split(path.sep).join('/');
      const stat=fs.lstatSync(full);
      if(entry.isSymbolicLink()){
        out[rel]={link:true,mtimeMs:stat.mtimeMs,target:fs.readlinkSync(full)};
        continue;
      }
      if(entry.isDirectory()){
        out[rel+'/']={dir:true,mtimeMs:stat.mtimeMs};
        walk(full);
        continue;
      }
      out[rel]={
        size:stat.size,
        mtimeMs:stat.mtimeMs,
        nlink:stat.nlink,
        sha256:createHash('sha256').update(fs.readFileSync(full)).digest('hex')
      };
    }
  }
  walk(root);
  return out;
}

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
  const regBefore=deepTreeMeta(h.s.registry);
  const agentsBefore=deepTreeMeta(h.agentsRoot);
  const first=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  const second=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  assertContractShape(first,extraSecrets);
  assert.equal(JSON.stringify(first),JSON.stringify(second),'two runs must be byte-identical');
  assert.deepEqual(deepTreeMeta(h.s.registry),regBefore,'registry must remain untouched');
  assert.deepEqual(deepTreeMeta(h.agentsRoot),agentsBefore,'agentsRoot must remain untouched');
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

async function seedLegacyUnverifiedRetiredAttachment(h,agentId){
  const root=h.registry('attachments');
  await saveImages({agentId,messageKey:'msg-legacy-'+agentId,blocks:[PNG_BLOCK]},{root});
  const junctionTarget=path.join(h.s.state,'junction-target-'+randomUUID());
  fs.mkdirSync(junctionTarget,{recursive:true});
  const junctionPath=path.join(root,'aaa-interrupt-junction');
  fs.symlinkSync(junctionTarget,junctionPath,'junction');
  let threw=false;
  try{
    await historicalCleanupAttachments9fef8bc(h.s.registry,{records:[],bindings:{},retiredAgentIds:[agentId]});
  }catch{
    threw=true;
  }finally{
    if(fs.existsSync(junctionPath))fs.unlinkSync(junctionPath);
  }
  assert.equal(threw,true,'historical sweep must interrupt after persisting legacy unverified row');
  const row=readJson(h.registry('attachment-retention.json')).agents[agentId.toLowerCase()];
  assert.deepEqual(row,{managed:true,retired:true});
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

  await t.test('positive user: unreadable corrupt evidence (hardlink and directory) still emits CORRUPT_BINDINGS_EVIDENCE user with reason code',async st=>{
    const h=createPf1Harness(st);
    const hlName='bindings.json.corrupt-'+randomUUID();
    const dirName='bindings.json.corrupt-'+randomUUID();
    const target=path.join(h.s.state,'corrupt-hl-target');
    put(target,'{"bad":"'+BODY_MARKER);
    fs.linkSync(target,h.registry(hlName));
    fs.mkdirSync(h.registry(dirName),{recursive:true});
    const result=await runDeterministicReadOnly(h);
    const ev=result.items.filter(item=>item.class==='CORRUPT_BINDINGS_EVIDENCE');
    assert.equal(ev.length,2);
    const byPath=new Map(ev.map(item=>[item.path,item]));
    assert.equal(byPath.get(hlName)?.disposition,'user');
    assert.equal(byPath.get(hlName)?.evidence.reason,'LINK_FORBIDDEN');
    assert.equal(byPath.get(dirName)?.disposition,'user');
    assert.equal(byPath.get(dirName)?.evidence.reason,'NON_REGULAR_FILE');
    assert.equal(result.blocking,true);
  });

  await t.test('near-miss: clean registry without matching bindings.json.corrupt-* emits no CORRUPT_BINDINGS_EVIDENCE',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'cb-clean',sid:'terminal-cb-clean'});
    await h.stopRunningSession(s,{archive:true,pid:25002});
    put(h.registry('bindings.json.bak'),{v:1,bindings:{}});
    put(h.registry('bindings.json.corrupt-NOTHEX'),{v:1,bindings:{}});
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
      assert.equal(item.evidence.orphanReason,'MANAGED_RECORD_MISSING');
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
    assert.equal(replayOrphan.evidence.orphanReason,'MANAGED_RECORD_MISSING');
    assert.equal(result.counts.REPLAY_UNVERIFIED,undefined);
    assert.equal(result.blocking,true);
  });

  await t.test('positive user (U-3): ordinary non-managed ledger without owner classifies as OWNER_MISSING user even when settled',async st=>{
    const h=createPf1Harness(st);
    const q=new DeliveryQueue({
      directory:h.s.registry,
      terminalId:'ordinary-term',
      managed:false,
      retainCount:500,
      inspect:async()=>({ready:false}),
      write:async()=>({}),
      emit(){}
    });
    const [entry]=q.enqueue({messageId:'ord-msg-1',prompt:[{type:'text',text:BODY_MARKER+'-ord'}]},'turn');
    q.settle(entry,'delivered');
    await q.close();
    const result=await runDeterministicReadOnly(h);
    const item=result.items.find(row=>row.path==='delivery/ordinary-term.json');
    assert.ok(item);
    assert.equal(item.class,'ORPHAN_DELIVERY_LEDGER');
    assert.equal(item.disposition,'user');
    assert.equal(item.evidence.orphanReason,'OWNER_MISSING');
    assert.equal(item.evidence.unsettledCount,0);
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
  await t.test('positive: historical 9fef8bc writer interrupted sweep leaves legacy unverified row -> ATTACHMENT_RETIRED_UNVERIFIED verify-then-clear',async st=>{
    const h=createPf1Harness(st);
    const agentId='att-unverified';
    await seedLegacyUnverifiedRetiredAttachment(h,agentId);
    await cleanupAttachments(h.s.registry,{records:[],bindings:{},retiredAgentIds:[agentId]});
    assert.deepEqual(readJson(h.registry('attachment-retention.json')).agents[agentId],{managed:true,retired:true});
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

test('PF2: STALE_INTENT_CONFLICT all seven reasons and near-miss',async t=>{
  await t.test('positive INTENT_IDENTITY_INVALID: real bridge-shaped intent under mismatched filename hits only INTENT_IDENTITY_INVALID',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'sic-r1',sid:'terminal-sic-r1'});
    const movedRel='intents/terminal-sic-r1-moved.json';
    fs.renameSync(h.registry('intents/'+s.sid+'.json'),h.registry(movedRel));
    const result=await runDeterministicReadOnly(h);
    const hits=result.items.filter(item=>item.class==='STALE_INTENT_CONFLICT');
    assert.equal(hits.length,1);
    assert.equal(hits[0].path,movedRel);
    assert.equal(hits[0].disposition,'verify-then-clear');
    assert.equal(hits[0].evidence.reason,'INTENT_IDENTITY_INVALID');
  });

  await t.test('positive MANAGED_OWNER_MISMATCH: real bridge-shaped intent against starting managed record of another agent hits only MANAGED_OWNER_MISMATCH',async st=>{
    const h=createPf1Harness(st);
    const ownerSession=await h.startStartingSession({agentId:'sic-r2-owner',sid:'terminal-sic-r2'});
    const intruderSession=await h.startStartingSession({agentId:'sic-r2-intruder',sid:'terminal-sic-r2-tmp'});
    const realIntruderIntent=readJson(h.registry('intents/'+intruderSession.sid+'.json'));
    fs.unlinkSync(h.registry('intents/'+intruderSession.sid+'.json'));
    fs.unlinkSync(h.registry('managed/'+intruderSession.sid+'.json'));
    fs.unlinkSync(h.agentFile(ownerSession.agentId));
    put(h.agentFile(intruderSession.agentId),{
      ...readJson(h.agentFile(intruderSession.agentId)),
      persistence:{
        provider:'terminal-claude',
        sessionId:'plugin:'+JSON.stringify(payload(ownerSession.sid)),
        metadata:{pluginProviderPersistence:payload(ownerSession.sid)}
      }
    });
    await atomicJson(h.registry('intents/'+ownerSession.sid+'.json'),{
      ...realIntruderIntent,
      acpSessionId:ownerSession.sid
    });
    const logs=[];
    const checker=new ManagedOwner({directory:h.s.registry,runtime:{hiddenTerminal:true},log:(event,data)=>logs.push([event,data])});
    try{
      await checker.tick({fetchAgent:async()=>({agent:null})},[],h.state,h.save);
    }finally{
      await checker.drain();
    }
    assert.equal(logs.some(([event])=>event==='managed-identity-conflict'),true);
    const result=await runDeterministicReadOnly(h);
    const hits=result.items.filter(item=>item.class==='STALE_INTENT_CONFLICT');
    assert.equal(hits.length,1);
    assert.equal(hits[0].path,'intents/'+ownerSession.sid+'.json');
    assert.equal(hits[0].id,ownerSession.sid);
    assert.equal(hits[0].disposition,'verify-then-clear');
    assert.equal(hits[0].evidence.reason,'MANAGED_OWNER_MISMATCH');
  });

  await t.test('positive BINDING_PROJECTION_CONFLICT: real managed terminalId colliding with another session projection hits only BINDING_PROJECTION_CONFLICT',async st=>{
    const h=createPf1Harness(st);
    const other=await h.startSession({agentId:'sic-r3-other',sid:'terminal-sic-r3-other'});
    await h.stopRunningSession(other,{archive:true,pid:25021});
    const current=await h.startStartingSession({agentId:'sic-r3-cur',sid:'terminal-sic-r3-cur'});
    const managedFile=h.registry('managed/'+current.sid+'.json');
    await atomicJson(managedFile,{...readJson(managedFile),terminalId:other.binding.terminalId});
    const result=await runDeterministicReadOnly(h);
    const hits=result.items.filter(item=>item.class==='STALE_INTENT_CONFLICT');
    assert.equal(hits.length,1);
    assert.equal(hits[0].path,'intents/'+current.sid+'.json');
    assert.equal(hits[0].id,current.sid);
    assert.equal(hits[0].disposition,'verify-then-clear');
    assert.equal(hits[0].evidence.reason,'BINDING_PROJECTION_CONFLICT');
  });

  await t.test('positive BINDING_OWNER_CONFLICT: real bridge-shaped intent with real ordinary registration sharing agentId hits only BINDING_OWNER_CONFLICT',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'sic-r4',sid:'terminal-sic-r4'});
    await writeRegistration(h.s.registry,{
      v:1,terminalId:'pty-ord-r4',runId:'run-ord-r4',workspaceId:h.projectWs,
      sessionId:randomUUID(),startId:'start-ord-r4',transcriptPath:s.transcriptPath,ended:true,endReason:'exit'
    });
    h.state.bindings['pty-ord-r4']={
      agentId:s.agentId,runId:'run-ord-r4',workspaceId:h.projectWs,archived:true,managed:false
    };
    await h.save();
    const result=await runDeterministicReadOnly(h);
    const hits=result.items.filter(item=>item.class==='STALE_INTENT_CONFLICT');
    assert.equal(hits.length,1);
    assert.equal(hits[0].path,'intents/'+s.sid+'.json');
    assert.equal(hits[0].id,s.sid);
    assert.equal(hits[0].disposition,'verify-then-clear');
    assert.equal(hits[0].evidence.reason,'BINDING_OWNER_CONFLICT');
  });

  await t.test('positive AGENT_OWNER_MISMATCH: real bridge-shaped intent when agent persistence points to another sid hits only AGENT_OWNER_MISMATCH',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startStartingSession({agentId:'sic-r5',sid:'terminal-sic-r5'});
    put(h.agentFile(s.agentId),{
      ...readJson(h.agentFile(s.agentId)),
      persistence:{
        provider:'terminal-claude',
        sessionId:'plugin:'+JSON.stringify(payload('terminal-sic-r5-elsewhere')),
        metadata:{pluginProviderPersistence:payload('terminal-sic-r5-elsewhere')}
      }
    });
    const result=await runDeterministicReadOnly(h);
    const hits=result.items.filter(item=>item.class==='STALE_INTENT_CONFLICT');
    assert.equal(hits.length,1);
    assert.equal(hits[0].path,'intents/'+s.sid+'.json');
    assert.equal(hits[0].id,s.sid);
    assert.equal(hits[0].disposition,'verify-then-clear');
    assert.equal(hits[0].evidence.reason,'AGENT_OWNER_MISMATCH');
  });

  await t.test('positive SESSION_OWNED_BY_OTHER_AGENT: real bridge-shaped intent for session owned by another agent hits only SESSION_OWNED_BY_OTHER_AGENT',async st=>{
    const h=createPf1Harness(st);
    const ownerSession=await h.startStartingSession({agentId:'sic-r6-owner',sid:'terminal-sic-r6'});
    const intruderSession=await h.startStartingSession({agentId:'sic-r6-other',sid:'terminal-sic-r6-tmp'});
    const realIntruderIntent=readJson(h.registry('intents/'+intruderSession.sid+'.json'));
    fs.unlinkSync(h.registry('intents/'+intruderSession.sid+'.json'));
    fs.unlinkSync(h.registry('managed/'+intruderSession.sid+'.json'));
    fs.unlinkSync(h.registry('managed/'+ownerSession.sid+'.json'));
    fs.unlinkSync(h.agentFile(intruderSession.agentId));
    await atomicJson(h.registry('intents/'+ownerSession.sid+'.json'),{
      ...realIntruderIntent,
      acpSessionId:ownerSession.sid
    });
    const result=await runDeterministicReadOnly(h);
    const hits=result.items.filter(item=>item.class==='STALE_INTENT_CONFLICT');
    assert.equal(hits.length,1);
    assert.equal(hits[0].path,'intents/'+ownerSession.sid+'.json');
    assert.equal(hits[0].id,ownerSession.sid);
    assert.equal(hits[0].disposition,'verify-then-clear');
    assert.equal(hits[0].evidence.reason,'SESSION_OWNED_BY_OTHER_AGENT');
  });

  await t.test('positive REBUILT_INTENT_UNPROVEN: rebuilt bindings detects byte trace inside preRebuildFiles and non-array preRebuildFiles',async st=>{
    const h1=createPf1Harness(st);
    const s1=await h1.startStartingSession({agentId:'sic-r7-bytes',sid:'terminal-sic-r7-bytes'});
    const realIntent1=readJson(h1.registry('intents/'+s1.sid+'.json'));
    fs.unlinkSync(h1.registry('managed/'+s1.sid+'.json'));
    fs.unlinkSync(h1.registry('intents/'+s1.sid+'.json'));
    await atomicJson(h1.registry('notifications/past.json'),{owner:s1.agentId,note:BODY_MARKER});
    fs.writeFileSync(h1.ledgerFile,'{"v":1,"bindings":{"old":"'+BODY_MARKER);
    await runCoordinatorOnce(h1);
    const rebuilt1=readJson(h1.ledgerFile);
    assert.equal(rebuilt1.unprovenBindings,true);
    assert.equal(rebuilt1.preRebuildFiles.includes('notifications/past.json'),true);
    await atomicJson(h1.registry('intents/'+s1.sid+'.json'),realIntent1);
    const res1=await runDeterministicReadOnly(h1);
    const hits1=res1.items.filter(item=>item.class==='STALE_INTENT_CONFLICT');
    assert.equal(hits1.length,1);
    assert.equal(hits1[0].path,'intents/'+s1.sid+'.json');
    assert.equal(hits1[0].id,s1.sid);
    assert.equal(hits1[0].disposition,'verify-then-clear');
    assert.equal(hits1[0].evidence.reason,'REBUILT_INTENT_UNPROVEN');

    const h2=createPf1Harness(st);
    const s2=await h2.startStartingSession({agentId:'sic-r7-noarr',sid:'terminal-sic-r7-noarr'});
    const realIntent2=readJson(h2.registry('intents/'+s2.sid+'.json'));
    fs.unlinkSync(h2.registry('managed/'+s2.sid+'.json'));
    fs.unlinkSync(h2.registry('intents/'+s2.sid+'.json'));
    fs.writeFileSync(h2.ledgerFile,'{"v":1,"bindings":{"old":"'+BODY_MARKER);
    await runCoordinatorOnce(h2);
    const rebuilt2=readJson(h2.ledgerFile);
    delete rebuilt2.preRebuildFiles;
    await atomicJson(h2.ledgerFile,rebuilt2);
    await atomicJson(h2.registry('intents/'+s2.sid+'.json'),realIntent2);
    const res2=await runDeterministicReadOnly(h2);
    const hits2=res2.items.filter(item=>item.class==='STALE_INTENT_CONFLICT');
    assert.equal(hits2.length,1);
    assert.equal(hits2[0].evidence.reason,'REBUILT_INTENT_UNPROVEN');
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

test('PF2: MCP_CONTROL_UNAVAILABLE_NOTICE positive shapes (historical writer) and near-miss',async t=>{
  const historicalWriter=new HistoricalManagedOwnerMcp({mcp:null});

  await t.test('positive both fields: historical setMcpAvailability on record without notice writes both notice and mcpAvailability',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'mcp-both',sid:'terminal-mcp-both'});
    await h.stopRunningSession(s,{archive:true,pid:25008});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    const row=readJson(managedFile);
    historicalWriter.setMcpAvailability(row,'EADDRINUSE');
    await atomicJson(managedFile,row);
    const result=await runDeterministicReadOnly(h,[row.notice.text,row.mcpAvailability.message]);
    assert.equal(result.counts.MCP_CONTROL_UNAVAILABLE_NOTICE,1);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'MCP_CONTROL_UNAVAILABLE_NOTICE');
    assert.equal(result.items[0].path,'managed/'+s.sid+'.json');
    assert.equal(result.items[0].id,s.sid);
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].evidence.hasMcpNotice,true);
    assert.equal(result.items[0].evidence.hasMcpAvailability,true);
    assert.equal(result.items[0].evidence.noticeKind,'mcp-control-unavailable');
    assert.equal(result.blocking,true);
  });

  await t.test('positive mcpAvailability only: historical setMcpAvailability with pre-existing forced-restart notice leaves only mcpAvailability',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'mcp-avail',sid:'terminal-mcp-avail'});
    await h.stopRunningSession(s,{archive:true,pid:25028});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    const row=readJson(managedFile);
    row.notice={id:randomUUID(),kind:'forced-restart',text:'终端没有正常退出，已关闭并重开（保留上下文）。 '+BODY_MARKER};
    historicalWriter.setMcpAvailability(row,'EADDRINUSE');
    assert.equal(row.notice.kind,'forced-restart');
    assert.equal(row.mcpAvailability.source,'native-mcp-control');
    await atomicJson(managedFile,row);
    const result=await runDeterministicReadOnly(h,[row.mcpAvailability.message]);
    assert.equal(result.counts.MCP_CONTROL_UNAVAILABLE_NOTICE,1);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'MCP_CONTROL_UNAVAILABLE_NOTICE');
    assert.equal(result.items[0].path,'managed/'+s.sid+'.json');
    assert.equal(result.items[0].id,s.sid);
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].evidence.hasMcpNotice,false);
    assert.equal(result.items[0].evidence.hasMcpAvailability,true);
    assert.equal(result.blocking,true);
  });

  await t.test('positive notice only: legacy record retaining only mcp-control-unavailable notice classifies as verify-then-clear',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'mcp-notonly',sid:'terminal-mcp-notonly'});
    await h.stopRunningSession(s,{archive:true,pid:25029});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    const row=readJson(managedFile);
    historicalWriter.setMcpAvailability(row,'EADDRINUSE');
    delete row.mcpAvailability;
    await atomicJson(managedFile,row);
    const result=await runDeterministicReadOnly(h,[row.notice.text]);
    assert.equal(result.counts.MCP_CONTROL_UNAVAILABLE_NOTICE,1);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'MCP_CONTROL_UNAVAILABLE_NOTICE');
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].evidence.hasMcpNotice,true);
    assert.equal(result.items[0].evidence.hasMcpAvailability,false);
    assert.equal(result.blocking,true);
  });

  await t.test('near-miss: archived managed binding with other notice kind or non-native-mcp-control mcpAvailability source does not classify',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'mcp-near',sid:'terminal-mcp-near'});
    await h.stopRunningSession(s,{archive:true,pid:25009});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    const row=readJson(managedFile);
    historicalWriter.setMcpAvailability(row,'EADDRINUSE');
    row.notice={id:randomUUID(),kind:'empty-session',text:'empty '+BODY_MARKER};
    row.mcpAvailability={...row.mcpAvailability,source:'other-control'};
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
    await seedRealDeliveryEntries(h,s,{entries:[{mode:'verifying-active'}],replay:false});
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
    const historicalWriter=new HistoricalManagedOwnerMcp({mcp:null});
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'ov-mcp',sid:'terminal-ov-mcp'});
    const managedFile=h.registry('managed/'+s.sid+'.json');
    const row=readJson(managedFile);
    historicalWriter.setMcpAvailability(row,'EADDRINUSE');
    await atomicJson(managedFile,row);
    const result=await runDeterministicReadOnly(h,[row.notice.text,row.mcpAvailability.message]);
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

  await seedLegacyUnverifiedRetiredAttachment(h,'merge-att');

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
      const before=deepTreeMeta(h.s.registry);
      const stats=await deliveryStateStats({registry:h.s.registry});
      const stats2=await deliveryStateStats({registry:h.s.registry});
      assert.equal(JSON.stringify(stats),JSON.stringify(stats2));
      assert.deepEqual(deepTreeMeta(h.s.registry),before);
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

    const regBefore=deepTreeMeta(h.s.registry);
    const stats=await deliveryStateStats({registry:h.s.registry});
    assert.deepEqual(deepTreeMeta(h.s.registry),regBefore,'entire registry including delivery and delivery-replay must remain unchanged');
    assert.equal(JSON.stringify(stats).includes(BODY_MARKER),false);
    assert.deepEqual(stats,{
      version:1,
      delivery:{corrupt:4,delivered:1},
      replay:{corrupt:1},
      files:6
    });
  });
});
