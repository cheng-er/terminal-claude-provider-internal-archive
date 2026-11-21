import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {after,test} from 'node:test';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {inspectRegistry} from '../../stage/terminal-chat/tools/rollback-preflight.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {legacyCases} from './legacy-takeover-fixture.mjs';
import {AT,BODY_MARKER,createPf1Harness,createTemplatePool,put,readJson,snapshotTreeMeta} from './plugin-p1-pf1-fixtures.mjs';

const VALID_DISPOSITIONS=new Set(['block','archive-then-retry','verify-then-clear','user','record-only']);
const pool=createTemplatePool();
after(()=>pool.dispose());

async function archived1(t){
  const tpl=await pool.getTemplate('archived1',async h=>{
    const s=await h.startSession({agentId:'tpl-arch1',sid:'terminal-tpl-arch1'});
    await h.stopRunningSession(s,{archive:true,pid:24001});
    return {agentId:s.agentId,sid:s.sid,binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function stopped1(t){
  const tpl=await pool.getTemplate('stopped1',async h=>{
    const s=await h.startSession({agentId:'tpl-stop1',sid:'terminal-tpl-stop1'});
    await h.stopRunningSession(s,{archive:false,pid:24002});
    return {agentId:s.agentId,sid:s.sid,binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function archivedNotEnded1(t){
  const tpl=await pool.getTemplate('archivedNotEnded1',async h=>{
    const s=await h.startSession({agentId:'tpl-rne1',sid:'terminal-tpl-rne1'});
    await h.stopRunningSession(s,{archive:true,pid:24003,sendSessionEnd:false});
    return {agentId:s.agentId,sid:s.sid,binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function multi2Ended(t){
  const tpl=await pool.getTemplate('multi2Ended',async h=>{
    const e1=await h.startSession({agentId:'tpl-m2',sid:'terminal-tpl-m2'});
    await h.stopRunningSession(e1,{archive:false,pid:24004,sendSessionEnd:true});
    const e2=await h.startSession({agentId:'tpl-m2',sid:'terminal-tpl-m2',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:24005,sendSessionEnd:true});
    return {agentId:e1.agentId,sid:e1.sid,e1:e1.binding,e2:e2.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function multi2OldNotEnded(t){
  const tpl=await pool.getTemplate('multi2OldNotEnded',async h=>{
    const e1=await h.startSession({agentId:'tpl-u1',sid:'terminal-tpl-u1'});
    await h.stopRunningSession(e1,{archive:false,pid:24006,sendSessionEnd:false});
    const e2=await h.startSession({agentId:'tpl-u1',sid:'terminal-tpl-u1',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:24007,sendSessionEnd:true});
    return {agentId:e1.agentId,sid:e1.sid,e1:e1.binding,e2:e2.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function multi2CurNotEnded(t){
  const tpl=await pool.getTemplate('multi2CurNotEnded',async h=>{
    const e1=await h.startSession({agentId:'tpl-cne',sid:'terminal-tpl-cne'});
    await h.stopRunningSession(e1,{archive:false,pid:24008,sendSessionEnd:true});
    const e2=await h.startSession({agentId:'tpl-cne',sid:'terminal-tpl-cne',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:24009,sendSessionEnd:false});
    return {agentId:e1.agentId,sid:e1.sid,e1:e1.binding,e2:e2.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function multi3Archived(t){
  const tpl=await pool.getTemplate('multi3Archived',async h=>{
    const e1=await h.startSession({agentId:'tpl-m3',sid:'terminal-tpl-m3'});
    await h.stopRunningSession(e1,{archive:false,pid:24010});
    const e2=await h.startSession({agentId:'tpl-m3',sid:'terminal-tpl-m3',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:false,pid:24011});
    const e3=await h.startSession({agentId:'tpl-m3',sid:'terminal-tpl-m3',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e3,{archive:true,pid:24012});
    return {agentId:e1.agentId,sid:e1.sid,e1:e1.binding,e2:e2.binding,e3:e3.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function replayUnverifiedArchived(t){
  const tpl=await pool.getTemplate('replayUnverifiedArchived',async h=>{
    const s=await h.startSession({agentId:'tpl-rep-ok',sid:'terminal-tpl-rep-ok'});
    await h.seedDeliveryQueue(s,{mode:'unverified',replay:true,body:BODY_MARKER});
    await h.stopRunningSession(s,{archive:true,pid:24013});
    return {agentId:s.agentId,sid:s.sid,binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function replayUnverifiedStopped(t){
  const tpl=await pool.getTemplate('replayUnverifiedStopped',async h=>{
    const s=await h.startSession({agentId:'tpl-rep-bad',sid:'terminal-tpl-rep-bad'});
    await h.seedDeliveryQueue(s,{mode:'unverified',replay:true,body:BODY_MARKER});
    await h.stopRunningSession(s,{archive:false,pid:24014});
    return {agentId:s.agentId,sid:s.sid,binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function replayDeliveredArchived(t){
  const tpl=await pool.getTemplate('replayDeliveredArchived',async h=>{
    const s=await h.startSession({agentId:'tpl-rep-del',sid:'terminal-tpl-rep-del'});
    await h.seedDeliveryQueue(s,{mode:'delivered',replay:true,body:BODY_MARKER});
    await h.stopRunningSession(s,{archive:true,pid:24015});
    return {agentId:s.agentId,sid:s.sid,binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function liveRunning(t){
  const tpl=await pool.getTemplate('liveRunning',async h=>{
    const s=await h.startSession({agentId:'tpl-run',sid:'terminal-tpl-run'});
    return {agentId:s.agentId,sid:s.sid,binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function startFailedTpl(t){
  const tpl=await pool.getTemplate('startFailed',async h=>{
    const s=await h.seedStartFailed({agentId:'tpl-sf',sid:'terminal-tpl-sf',pid:24016});
    return {agentId:s.agentId,sid:s.sid,binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function closeTimeoutTpl(t){
  const tpl=await pool.getTemplate('closeTimeout',async h=>{
    const s=await h.seedCloseTimeout({agentId:'tpl-ct',sid:'terminal-tpl-ct',pid:24017});
    return {agentId:s.agentId,sid:s.sid,binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function startingWithOldEpoch(t){
  const tpl=await pool.getTemplate('startingWithOldEpoch',async h=>{
    const e1=await h.startSession({agentId:'tpl-aws-s',sid:'terminal-tpl-aws-s'});
    await h.stopRunningSession(e1,{archive:false,pid:24018});
    const e2=await h.startStartingSession({agentId:'tpl-aws-s',sid:'terminal-tpl-aws-s',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    return {agentId:e2.agentId,sid:e2.sid,e1:e1.binding,e2:e2.binding};
  });
  return pool.cloneFrom(t,tpl);
}

async function archivedWhileStartingTpl(t){
  const tpl=await pool.getTemplate('archivedWhileStarting',async h=>{
    const e1=await h.startSession({agentId:'tpl-aws-a',sid:'terminal-tpl-aws-a'});
    await h.stopRunningSession(e1,{archive:false,pid:24019});
    const e2=await h.startStartingSession({agentId:'tpl-aws-a',sid:'terminal-tpl-aws-a',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:24020,sendSessionEnd:false});
    assert.equal(e2.binding.state,'archived');
    return {agentId:e2.agentId,sid:e2.sid,e1:e1.binding,e2:e2.binding};
  });
  return pool.cloneFrom(t,tpl);
}

function assertContractShape(result){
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
  assert.equal(serialized.includes(BODY_MARKER),false,'evidence/output must not leak body marker');
}

async function runDeterministicReadOnly(h){
  const regBefore=snapshotTreeMeta(h.s.registry);
  const agentsBefore=snapshotTreeMeta(h.agentsRoot);
  const first=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  const second=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  assertContractShape(first);
  assert.equal(JSON.stringify(first),JSON.stringify(second),'two runs must be byte-identical');
  assert.deepEqual(snapshotTreeMeta(h.s.registry),regBefore,'registry must remain untouched');
  assert.deepEqual(snapshotTreeMeta(h.agentsRoot),agentsBefore,'agentsRoot must remain untouched');
  return first;
}

function planOutcome(h){
  try{
    h.planDirect();
    return {ok:true};
  }catch(error){
    return {ok:false,code:error?.code};
  }
}

test('PF1 criterion 1: equivalence with rollbackProjectionIO.plan and preflight across real-writer scenarios',async t=>{
  const scenarios=[
    {
      name:'clean archived hidden run (existing binding)',
      expectConflict:false,
      build:t=>archived1(t)
    },
    {
      name:'clean archived hidden run (missing binding synthesis)',
      expectConflict:false,
      build:async t=>{
        const h=await archived1(t);
        delete h.state.bindings[h.meta.binding.terminalId];
        await h.save();
        return h;
      }
    },
    {
      name:'clean restarted multi-epoch agent',
      expectConflict:false,
      build:t=>multi2Ended(t)
    },
    {
      name:'clean stopped agent',
      expectConflict:false,
      build:t=>stopped1(t)
    },
    {
      name:'U-1 old epoch ended false passes plan and only emits record-only OLD_EPOCH_NOT_ENDED',
      expectConflict:false,
      expectRecordOnlyClass:'OLD_EPOCH_NOT_ENDED',
      build:t=>multi2OldNotEnded(t)
    },
    {
      name:'U-2 archive-confirmed replay unverified passes plan and preflight',
      expectConflict:false,
      build:async t=>{
        const h=await replayUnverifiedArchived(t);
        assert.equal(inspectRegistry(h.s.registry).safe,true);
        return h;
      }
    },
    {
      name:'archive-confirmed replay delivered passes plan and preflight',
      expectConflict:false,
      build:async t=>{
        const h=await replayDeliveredArchived(t);
        assert.equal(inspectRegistry(h.s.registry).safe,true);
        return h;
      }
    },
    {
      name:'conflict: MANAGED_RUNNING (live running session)',
      expectConflict:true,
      build:t=>liveRunning(t)
    },
    {
      name:'conflict: MANAGED_START_FAILED (real start-failed)',
      expectConflict:true,
      build:t=>startFailedTpl(t)
    },
    {
      name:'conflict: MANAGED_RECOVERY_MISSING (real recovery-missing)',
      expectConflict:true,
      build:async t=>{
        const h=createPf1Harness(t);
        await h.seedRecoveryMissing({agentId:'eq-rm',sid:'terminal-eq-rm'});
        return h;
      }
    },
    {
      name:'conflict: MANAGED_OTHER_STATE (real close-timeout)',
      expectConflict:true,
      build:t=>closeTimeoutTpl(t)
    },
    {
      name:'conflict: RUN_NOT_ENDED (current epoch ended false)',
      expectConflict:true,
      build:t=>multi2CurNotEnded(t)
    },
    {
      name:'conflict: RUN_REGISTRATION_MISSING',
      expectConflict:true,
      build:async t=>{
        const h=await archived1(t);
        await fsp.unlink(h.registry('runs/'+h.meta.binding.runId+'.json'));
        return h;
      }
    },
    {
      name:'conflict: ORPHAN_AGENT',
      expectConflict:true,
      build:async t=>{
        const h=await archived1(t);
        await fsp.unlink(h.registry('managed/'+h.meta.sid+'.json'));
        delete h.state.bindings[h.meta.binding.terminalId];
        await h.save();
        return h;
      }
    },
    {
      name:'conflict: ARCHIVED_WHILE_STARTING (current missing with two archived old epochs)',
      expectConflict:true,
      build:async t=>{
        const h=await multi3Archived(t);
        delete h.state.bindings[h.meta.e3.terminalId];
        await h.save();
        return h;
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (workspaceId mismatch)',
      expectConflict:true,
      build:async t=>{
        const h=await archived1(t);
        for(const file of ['runs/'+h.meta.binding.runId+'.json',h.meta.binding.terminalId+'.json']){
          put(h.registry(file),{...readJson(h.registry(file)),workspaceId:h.projectWs});
        }
        return h;
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (two unarchived bindings)',
      expectConflict:true,
      build:async t=>{
        const h=await multi2Ended(t);
        h.state.bindings[h.meta.e1.terminalId].archived=false;
        h.state.bindings[h.meta.e2.terminalId].archived=false;
        await h.save();
        return h;
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (two archived none current)',
      expectConflict:true,
      build:async t=>{
        const h=await multi2Ended(t);
        h.state.bindings[h.meta.e2.terminalId].runId='run-unmatched';
        await h.save();
        return h;
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (old epoch unarchived)',
      expectConflict:true,
      build:async t=>{
        const h=await multi2Ended(t);
        h.state.bindings[h.meta.e1.terminalId].archived=false;
        await h.save();
        return h;
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (invalid terminalId format)',
      expectConflict:true,
      build:async t=>{
        const h=await archived1(t);
        put(h.registry('managed/'+h.meta.sid+'.json'),{...h.meta.binding,terminalId:'../bad/id'});
        return h;
      }
    },
    {
      name:'preflight block: REPLAY_UNVERIFIED (stopped run not archive-confirmed)',
      expectConflict:false,
      expectPreflightBlock:true,
      build:async t=>{
        const h=await replayUnverifiedStopped(t);
        assert.equal(inspectRegistry(h.s.registry).safe,false);
        return h;
      }
    },
    {
      name:'preflight block: LEGACY_TAKEOVER_PENDING',
      expectConflict:false,
      expectPreflightBlock:true,
      build:async t=>{
        const h=await archived1(t);
        const pending=legacyCases.find(([name])=>name==='ready hidden restart before completion')[2];
        const row=JSON.parse(JSON.stringify(pending,(_k,v)=>v===pending.key?h.meta.sid:v===pending.source.agentId?h.meta.agentId:v));
        await atomicJson(h.registry('takeover/'+h.meta.sid+'.json'),row);
        assert.equal(inspectRegistry(h.s.registry).safe,false);
        return h;
      }
    }
  ];

  for(const scenario of scenarios){
    await t.test(scenario.name,async st=>{
      const h=await scenario.build(st);
      const outcome=planOutcome(h);
      if(scenario.expectConflict){
        assert.equal(outcome.ok,false);
        assert.equal(outcome.code,'ROLLBACK_PROJECTION_CONFLICT');
      }else{
        assert.equal(outcome.ok,true);
      }
      const result=await runDeterministicReadOnly(h);
      const expectedBlocking=scenario.expectConflict||Boolean(scenario.expectPreflightBlock);
      assert.equal(result.blocking,expectedBlocking,JSON.stringify(result));
      if(expectedBlocking){
        assert.ok(result.items.some(item=>item.disposition!=='record-only'),JSON.stringify(result));
      }else{
        assert.ok(result.items.every(item=>item.disposition==='record-only'),JSON.stringify(result));
      }
      if(scenario.expectRecordOnlyClass){
        assert.ok(result.items.some(item=>item.class===scenario.expectRecordOnlyClass&&item.disposition==='record-only'),JSON.stringify(result));
      }
    });
  }
});

test('PF1 criterion 2: MANAGED_RUNNING positive and near-miss',async t=>{
  await t.test('positive: running and starting states classify as MANAGED_RUNNING block',async st=>{
    const h=createPf1Harness(st);
    await h.startSession({agentId:'mr-live',sid:'terminal-mr-live'});
    await h.startStartingSession({agentId:'mr-start',sid:'terminal-mr-start'});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MANAGED_RUNNING,2);
    assert.equal(result.blocking,true);
    for(const item of result.items){
      assert.equal(item.class,'MANAGED_RUNNING');
      assert.equal(item.disposition,'block');
    }
  });

  await t.test('near-miss: archived managed state does not classify as MANAGED_RUNNING',async st=>{
    const h=await archived1(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MANAGED_RUNNING,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: MANAGED_START_FAILED positive and near-miss',async t=>{
  await t.test('positive: real start-failed classifies as MANAGED_START_FAILED archive-then-retry',async st=>{
    const h=await startFailedTpl(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'MANAGED_START_FAILED');
    assert.equal(result.items[0].disposition,'archive-then-retry');
    assert.equal(result.items[0].path,'managed/'+h.meta.sid+'.json');
    assert.equal(result.items[0].id,h.meta.sid);
  });

  await t.test('near-miss: stopped session with exit receipt does not classify as MANAGED_START_FAILED',async st=>{
    const h=await stopped1(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MANAGED_START_FAILED,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: MANAGED_RECOVERY_MISSING positive and near-miss',async t=>{
  await t.test('positive: recovery-missing state and archived record lacking terminalId/runId',async st=>{
    const h=createPf1Harness(st);
    await h.seedRecoveryMissing({agentId:'rm-pos1',sid:'terminal-rm-pos1'});
    await h.seedDirectClosedWithoutRun({agentId:'rm-pos2',sid:'terminal-rm-pos2'});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MANAGED_RECOVERY_MISSING,2);
    assert.equal(result.items.length,2);
    for(const item of result.items){
      assert.equal(item.class,'MANAGED_RECOVERY_MISSING');
      assert.equal(item.disposition,'user');
    }
  });

  await t.test('near-miss: archived record with valid terminalId and runId does not classify as MANAGED_RECOVERY_MISSING',async st=>{
    const h=await archived1(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MANAGED_RECOVERY_MISSING,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: MANAGED_OTHER_STATE positive and near-miss',async t=>{
  await t.test('positive: real close-timeout classifies as MANAGED_OTHER_STATE user',async st=>{
    const h=await closeTimeoutTpl(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'MANAGED_OTHER_STATE');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.items[0].evidence.state,'close-timeout');
  });

  await t.test('near-miss: closed managed state is accepted and not MANAGED_OTHER_STATE',async st=>{
    const h=await archived1(st);
    put(h.registry('managed/'+h.meta.sid+'.json'),{...h.meta.binding,state:'closed'});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MANAGED_OTHER_STATE,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: RUN_NOT_ENDED positive (block & verify-then-clear) and near-miss',async t=>{
  await t.test('positive verify-then-clear: matching exit receipt confirms process gone via directExitMatches',async st=>{
    const h=await archivedNotEnded1(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'RUN_NOT_ENDED');
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].path,'runs/'+h.meta.binding.runId+'.json');
    assert.equal(result.items[0].id,h.meta.binding.runId);
    assert.equal(result.items[0].evidence.verification.method,'directExitMatches');
    assert.equal(result.items[0].evidence.verification.confirmedGone,true);
  });

  await t.test('positive verify-then-clear: finished child process confirmed gone via directProcessIdentity',async st=>{
    const h=await archivedNotEnded1(st);
    const child=spawn(process.execPath,['-e','process.stdin.resume()'],{windowsHide:true,stdio:['pipe','ignore','ignore']});
    st.after(()=>child.stdin.end());
    const done=once(child,'exit');
    await once(child,'spawn');
    const identity=h.currentProcessIdentity(child.pid);
    child.stdin.end();
    assert.deepEqual(await done,[0,null]);
    await fsp.unlink(h.registry('launch/'+h.meta.binding.runId+'.exit.json'));
    h.writeLaunchExit(h.meta.binding,identity.pid,{createdAt:identity.createdAt,skipExit:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'RUN_NOT_ENDED');
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].evidence.verification.method,'directProcessIdentity');
    assert.equal(result.items[0].evidence.verification.confirmedGone,true);
  });

  await t.test('positive block: live process identity keeps disposition block',async st=>{
    const h=await archivedNotEnded1(st);
    const identity=h.currentProcessIdentity(process.pid);
    await fsp.unlink(h.registry('launch/'+h.meta.binding.runId+'.exit.json'));
    h.writeLaunchExit(h.meta.binding,identity.pid,{createdAt:identity.createdAt,skipExit:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'RUN_NOT_ENDED');
    assert.equal(result.items[0].disposition,'block');
    assert.equal(result.items[0].evidence.verification.method,'directProcessIdentity');
    assert.equal(result.items[0].evidence.verification.reason,'PROCESS_STILL_ALIVE');
  });

  await t.test('near-miss: run with ended true does not classify as RUN_NOT_ENDED',async st=>{
    const h=await archived1(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.RUN_NOT_ENDED,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: RUN_REGISTRATION_MISSING positive and near-miss',async t=>{
  await t.test('positive: deleted current run registration classifies as RUN_REGISTRATION_MISSING user',async st=>{
    const h=await archived1(st);
    await fsp.unlink(h.registry('runs/'+h.meta.binding.runId+'.json'));
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'RUN_REGISTRATION_MISSING');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.items[0].path,'runs/'+h.meta.binding.runId+'.json');
    assert.equal(result.items[0].id,h.meta.binding.runId);
  });

  await t.test('near-miss: missing old epoch run registration does not trigger RUN_REGISTRATION_MISSING',async st=>{
    const h=await multi2Ended(st);
    await fsp.unlink(h.registry('runs/'+h.meta.e1.runId+'.json'));
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.RUN_REGISTRATION_MISSING,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: OLD_EPOCH_NOT_ENDED positive and near-miss',async t=>{
  await t.test('positive: old epoch ended false emits record-only OLD_EPOCH_NOT_ENDED and blocking false',async st=>{
    const h=await multi2OldNotEnded(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'OLD_EPOCH_NOT_ENDED');
    assert.equal(result.items[0].disposition,'record-only');
    assert.equal(result.items[0].path,'runs/'+h.meta.e1.runId+'.json');
    assert.equal(result.items[0].id,h.meta.e1.runId);
    assert.equal(result.blocking,false);
  });

  await t.test('near-miss: old epoch ended true emits nothing',async st=>{
    const h=await multi2Ended(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.OLD_EPOCH_NOT_ENDED,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: ORPHAN_AGENT positive and near-miss',async t=>{
  await t.test('positive: terminal-claude agent with no managed record and no binding classifies as ORPHAN_AGENT user',async st=>{
    const h=await archived1(st);
    await fsp.unlink(h.registry('managed/'+h.meta.sid+'.json'));
    delete h.state.bindings[h.meta.binding.terminalId];
    await h.save();
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'ORPHAN_AGENT');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.items[0].path,'project/'+h.meta.agentId+'.json');
    assert.equal(result.items[0].id,h.meta.agentId);
  });

  await t.test('near-miss: non-terminal-claude agent without managed record or binding is ignored',async st=>{
    const h=await archived1(st);
    await fsp.unlink(h.registry('managed/'+h.meta.sid+'.json'));
    delete h.state.bindings[h.meta.binding.terminalId];
    await h.save();
    put(h.agentFile(h.meta.agentId),{...readJson(h.agentFile(h.meta.agentId)),provider:'codex'});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.ORPHAN_AGENT,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: ARCHIVED_WHILE_STARTING positive and near-miss',async t=>{
  await t.test('positive: new epoch archived while starting leaves only old binding row',async st=>{
    const h=await archivedWhileStartingTpl(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'ARCHIVED_WHILE_STARTING');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.items[0].path,'managed/'+h.meta.sid+'.json');
    assert.equal(result.items[0].id,h.meta.sid);
  });

  await t.test('positive: starting new epoch with agent archivedAt set and only old binding row',async st=>{
    const h=await startingWithOldEpoch(st);
    put(h.agentFile(h.meta.agentId),{...readJson(h.agentFile(h.meta.agentId)),archivedAt:AT});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'ARCHIVED_WHILE_STARTING');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.counts.MANAGED_RUNNING,undefined);
  });

  await t.test('near-miss: starting new epoch without archivedAt does not classify as ARCHIVED_WHILE_STARTING',async st=>{
    const h=await startingWithOldEpoch(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.ARCHIVED_WHILE_STARTING,undefined);
  });
});

test('PF1 criterion 2: REPLAY_UNVERIFIED positive and near-miss',async t=>{
  await t.test('positive: unverified replay entry on non-archive-confirmed run classifies as REPLAY_UNVERIFIED block',async st=>{
    const h=await replayUnverifiedStopped(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'REPLAY_UNVERIFIED');
    assert.equal(result.items[0].disposition,'block');
    assert.equal(result.items[0].path,'delivery-replay/'+h.meta.binding.runId+'.json');
    assert.equal(result.items[0].id,h.meta.binding.runId);
    assert.deepEqual(result.items[0].evidence.states,['unverified']);
  });

  await t.test('near-miss: unverified replay entry on archive-confirmed run is settled and not REPLAY_UNVERIFIED',async st=>{
    const h=await replayUnverifiedArchived(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.REPLAY_UNVERIFIED,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: LEGACY_TAKEOVER_PENDING positive and near-miss (existing repo snapshots)',async t=>{
  await t.test('positive: unfinished legacy takeover snapshot classifies as LEGACY_TAKEOVER_PENDING block',async st=>{
    const h=await archived1(st);
    const pending=legacyCases.find(([name])=>name==='ready hidden restart before completion')[2];
    const row=JSON.parse(JSON.stringify(pending,(_k,v)=>v===pending.key?h.meta.sid:v===pending.source.agentId?h.meta.agentId:v));
    await atomicJson(h.registry('takeover/'+h.meta.sid+'.json'),row);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'LEGACY_TAKEOVER_PENDING');
    assert.equal(result.items[0].disposition,'block');
    assert.equal(result.items[0].path,'takeover/'+h.meta.sid+'.json');
    assert.equal(result.items[0].id,h.meta.sid);
  });

  await t.test('near-miss: completed legacy takeover snapshot does not classify as LEGACY_TAKEOVER_PENDING',async st=>{
    const h=await archived1(st);
    const completed=legacyCases.find(([name])=>name==='completed hidden restart')[2];
    const row=JSON.parse(JSON.stringify(completed,(_k,v)=>v===completed.key?h.meta.sid:v===completed.source.agentId?h.meta.agentId:v));
    await atomicJson(h.registry('takeover/'+h.meta.sid+'.json'),row);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.LEGACY_TAKEOVER_PENDING,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2 & 5: PROJECTION_OTHER and corrupt inputs never throw',async t=>{
  await t.test('positive: workspace mismatch classifies as PROJECTION_OTHER user',async st=>{
    const h=await archived1(st);
    for(const file of ['runs/'+h.meta.binding.runId+'.json',h.meta.binding.terminalId+'.json']){
      put(h.registry(file),{...readJson(h.registry(file)),workspaceId:h.projectWs});
    }
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.PROJECTION_OTHER>=1,true);
    assert.equal(result.blocking,true);
    assert.ok(result.items.every(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'));
  });

  await t.test('near-miss: matching terminalWorkspaceId does not classify as PROJECTION_OTHER',async st=>{
    const h=await archived1(st);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.PROJECTION_OTHER,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });

  await t.test('corrupt bad JSON does not throw and emits PROJECTION_OTHER INVALID_JSON',async st=>{
    const h=await archived1(st);
    put(h.registry('managed/'+h.meta.sid+'.json'),'{broken');
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.path==='managed/'+h.meta.sid+'.json'&&item.evidence.reason==='INVALID_JSON'));
  });

  await t.test('corrupt UTF-8 BOM does not throw and emits PROJECTION_OTHER UTF8_BOM',async st=>{
    const h=await archived1(st);
    const raw=fs.readFileSync(h.agentFile(h.meta.agentId));
    put(h.agentFile(h.meta.agentId),Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),raw]));
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.path==='project/'+h.meta.agentId+'.json'&&item.evidence.reason==='UTF8_BOM'));
  });

  await t.test('corrupt duplicate JSON key does not throw and emits PROJECTION_OTHER DUPLICATE_JSON_KEY',async st=>{
    const h=createPf1Harness(st);
    put(h.ledgerFile,'{"v":1,"v":1,"bindings":{}}\n');
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.path==='bindings.json'&&item.evidence.reason==='DUPLICATE_JSON_KEY'));
  });

  await t.test('corrupt link (hardlink) does not throw and emits PROJECTION_OTHER LINK_FORBIDDEN',async st=>{
    const h=await archived1(st);
    const target=h.registry('managed/'+h.meta.sid+'.json');
    const alias=path.join(h.s.state,'hardlink-copy.json');
    fs.linkSync(target,alias);
    const result=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
    assertContractShape(result);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.path==='managed/'+h.meta.sid+'.json'&&item.evidence.reason==='LINK_FORBIDDEN'));
  });

  await t.test('corrupt illegal id does not throw and emits PROJECTION_OTHER',async st=>{
    const h=await archived1(st);
    put(h.registry('managed/'+h.meta.sid+'.json'),{...h.meta.binding,runId:'../escape/id'});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.evidence.reason==='INVALID_TERMINAL_OR_RUN_ID'));
  });
});

test('PF1 criterion 3 & 4: deterministic ordering, read-only guarantee, and no content leakage',async t=>{
  const h=await replayDeliveredArchived(t);
  const result=await runDeterministicReadOnly(h);
  assert.equal(result.blocking,false);
  assert.equal(JSON.stringify(result).includes(BODY_MARKER),false);
});
