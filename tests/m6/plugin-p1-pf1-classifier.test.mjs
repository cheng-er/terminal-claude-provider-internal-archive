import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {inspectRegistry} from '../../stage/terminal-chat/tools/rollback-preflight.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {legacyCases} from './legacy-takeover-fixture.mjs';
import {AT,BODY_MARKER,createPf1Harness,put,readJson,snapshotTreeMeta} from './plugin-p1-pf1-fixtures.mjs';

const VALID_DISPOSITIONS=new Set(['block','archive-then-retry','verify-then-clear','user','record-only']);

function assertContractShape(result){
  assert.equal(result.version,1);
  assert.ok(Array.isArray(result.items));
  assert.equal(typeof result.counts,'object');
  assert.equal(typeof result.blocking,'boolean');
  const expectedCounts={};
  for(const item of result.items){
    assert.equal(typeof item.class,'string');
    assert.equal(typeof item.path,'string');
    assert.equal(item.path.includes('\\'),false,'path must use forward slashes: '+item.path);
    assert.equal(typeof item.id,'string');
    assert.ok(item.id.length>0);
    assert.ok(VALID_DISPOSITIONS.has(item.disposition),'invalid disposition: '+item.disposition);
    assert.equal(typeof item.evidence,'object');
    assert.notEqual(item.evidence,null);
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
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-clean',sid:'terminal-eq-clean'});
        await h.stopRunningSession(s,{archive:true,pid:21001});
      }
    },
    {
      name:'clean archived hidden run (missing binding synthesis)',
      expectConflict:false,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-synth',sid:'terminal-eq-synth'});
        await h.stopRunningSession(s,{archive:true,pid:21002});
        delete h.state.bindings[s.binding.terminalId];
        await h.save();
      }
    },
    {
      name:'clean restarted multi-epoch agent',
      expectConflict:false,
      setup:async h=>{
        const e1=await h.startSession({agentId:'eq-multi',sid:'terminal-eq-multi'});
        await h.stopRunningSession(e1,{archive:false,pid:21003});
        const e2=await h.startSession({agentId:'eq-multi',sid:'terminal-eq-multi',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
        await h.stopRunningSession(e2,{archive:true,pid:21004});
      }
    },
    {
      name:'clean stopped agent',
      expectConflict:false,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-stopped',sid:'terminal-eq-stopped'});
        await h.stopRunningSession(s,{archive:false,pid:21005});
      }
    },
    {
      name:'U-1 old epoch ended false passes plan and only emits record-only OLD_EPOCH_NOT_ENDED',
      expectConflict:false,
      expectRecordOnlyClass:'OLD_EPOCH_NOT_ENDED',
      setup:async h=>{
        const e1=await h.startSession({agentId:'eq-u1',sid:'terminal-eq-u1'});
        await h.stopRunningSession(e1,{archive:false,pid:21006,sendSessionEnd:false});
        const e2=await h.startSession({agentId:'eq-u1',sid:'terminal-eq-u1',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
        await h.stopRunningSession(e2,{archive:true,pid:21007,sendSessionEnd:true});
      }
    },
    {
      name:'U-2 archive-confirmed replay unverified passes plan and preflight',
      expectConflict:false,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-u2-ok',sid:'terminal-eq-u2-ok'});
        await h.seedDeliveryQueue(s,{mode:'unverified',replay:true});
        await h.stopRunningSession(s,{archive:true,pid:21008});
        assert.equal(inspectRegistry(h.s.registry).safe,true);
      }
    },
    {
      name:'archive-confirmed replay delivered passes plan and preflight',
      expectConflict:false,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-u2-del',sid:'terminal-eq-u2-del'});
        await h.seedDeliveryQueue(s,{mode:'delivered',replay:true});
        await h.stopRunningSession(s,{archive:true,pid:21009});
        assert.equal(inspectRegistry(h.s.registry).safe,true);
      }
    },
    {
      name:'conflict: MANAGED_RUNNING (live running session)',
      expectConflict:true,
      setup:async h=>{
        await h.startSession({agentId:'eq-run',sid:'terminal-eq-run'});
      }
    },
    {
      name:'conflict: MANAGED_START_FAILED (real start-failed)',
      expectConflict:true,
      setup:async h=>{
        await h.seedStartFailed({agentId:'eq-sf',sid:'terminal-eq-sf',pid:21010});
      }
    },
    {
      name:'conflict: MANAGED_RECOVERY_MISSING (real recovery-missing)',
      expectConflict:true,
      setup:async h=>{
        await h.seedRecoveryMissing({agentId:'eq-rm',sid:'terminal-eq-rm'});
      }
    },
    {
      name:'conflict: MANAGED_OTHER_STATE (real close-timeout)',
      expectConflict:true,
      setup:async h=>{
        await h.seedCloseTimeout({agentId:'eq-ct',sid:'terminal-eq-ct',pid:21011});
      }
    },
    {
      name:'conflict: RUN_NOT_ENDED (current epoch ended false)',
      expectConflict:true,
      setup:async h=>{
        const e1=await h.startSession({agentId:'eq-rne',sid:'terminal-eq-rne'});
        await h.stopRunningSession(e1,{archive:false,pid:21012,sendSessionEnd:true});
        const e2=await h.startSession({agentId:'eq-rne',sid:'terminal-eq-rne',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
        await h.stopRunningSession(e2,{archive:true,pid:21013,sendSessionEnd:false});
      }
    },
    {
      name:'conflict: RUN_REGISTRATION_MISSING',
      expectConflict:true,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-rrm',sid:'terminal-eq-rrm'});
        await h.stopRunningSession(s,{archive:true,pid:21014});
        await fsp.unlink(h.registry('runs/'+s.binding.runId+'.json'));
      }
    },
    {
      name:'conflict: ORPHAN_AGENT',
      expectConflict:true,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-orph',sid:'terminal-eq-orph'});
        await h.stopRunningSession(s,{archive:true,pid:21015});
        await fsp.unlink(h.registry('managed/'+s.sid+'.json'));
        delete h.state.bindings[s.binding.terminalId];
        await h.save();
      }
    },
    {
      name:'conflict: ARCHIVED_WHILE_STARTING (current missing with two archived old epochs)',
      expectConflict:true,
      setup:async h=>{
        const e1=await h.startSession({agentId:'eq-aws',sid:'terminal-eq-aws'});
        await h.stopRunningSession(e1,{archive:false,pid:21016});
        const e2=await h.startSession({agentId:'eq-aws',sid:'terminal-eq-aws',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
        await h.stopRunningSession(e2,{archive:false,pid:21017});
        const e3=await h.startSession({agentId:'eq-aws',sid:'terminal-eq-aws',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
        await h.stopRunningSession(e3,{archive:true,pid:21018});
        delete h.state.bindings[e3.binding.terminalId];
        await h.save();
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (workspaceId mismatch)',
      expectConflict:true,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-ws',sid:'terminal-eq-ws'});
        await h.stopRunningSession(s,{archive:true,pid:21019});
        for(const file of ['runs/'+s.binding.runId+'.json',s.binding.terminalId+'.json']){
          put(h.registry(file),{...readJson(h.registry(file)),workspaceId:h.projectWs});
        }
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (two unarchived bindings)',
      expectConflict:true,
      setup:async h=>{
        const e1=await h.startSession({agentId:'eq-amb1',sid:'terminal-eq-amb1'});
        await h.stopRunningSession(e1,{archive:false,pid:21020});
        const e2=await h.startSession({agentId:'eq-amb1',sid:'terminal-eq-amb1',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
        await h.stopRunningSession(e2,{archive:true,pid:21021});
        h.state.bindings[e1.binding.terminalId].archived=false;
        h.state.bindings[e2.binding.terminalId].archived=false;
        await h.save();
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (two archived none current)',
      expectConflict:true,
      setup:async h=>{
        const e1=await h.startSession({agentId:'eq-amb2',sid:'terminal-eq-amb2'});
        await h.stopRunningSession(e1,{archive:false,pid:21022});
        const e2=await h.startSession({agentId:'eq-amb2',sid:'terminal-eq-amb2',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
        await h.stopRunningSession(e2,{archive:true,pid:21023});
        h.state.bindings[e2.binding.terminalId].runId='run-unmatched';
        await h.save();
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (old epoch unarchived)',
      expectConflict:true,
      setup:async h=>{
        const e1=await h.startSession({agentId:'eq-oldu',sid:'terminal-eq-oldu'});
        await h.stopRunningSession(e1,{archive:false,pid:21024});
        const e2=await h.startSession({agentId:'eq-oldu',sid:'terminal-eq-oldu',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
        await h.stopRunningSession(e2,{archive:true,pid:21025});
        h.state.bindings[e1.binding.terminalId].archived=false;
        await h.save();
      }
    },
    {
      name:'conflict: PROJECTION_OTHER (invalid terminalId format)',
      expectConflict:true,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-badid',sid:'terminal-eq-badid'});
        await h.stopRunningSession(s,{archive:true,pid:21026});
        put(h.registry('managed/'+s.sid+'.json'),{...s.binding,terminalId:'../bad/id'});
      }
    },
    {
      name:'preflight block: REPLAY_UNVERIFIED (stopped run not archive-confirmed)',
      expectConflict:false,
      expectPreflightBlock:true,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-rep',sid:'terminal-eq-rep'});
        await h.seedDeliveryQueue(s,{mode:'unverified',replay:true});
        await h.stopRunningSession(s,{archive:false,pid:21027});
        assert.equal(inspectRegistry(h.s.registry).safe,false);
      }
    },
    {
      name:'preflight block: LEGACY_TAKEOVER_PENDING',
      expectConflict:false,
      expectPreflightBlock:true,
      setup:async h=>{
        const s=await h.startSession({agentId:'eq-tk',sid:'terminal-eq-tk'});
        await h.stopRunningSession(s,{archive:true,pid:21028});
        const pending=legacyCases.find(([name])=>name==='ready hidden restart before completion')[2];
        const row=JSON.parse(JSON.stringify(pending,(_k,v)=>v===pending.key?s.sid:v===pending.source.agentId?s.agentId:v));
        await atomicJson(h.registry('takeover/'+s.sid+'.json'),row);
        assert.equal(inspectRegistry(h.s.registry).safe,false);
      }
    }
  ];

  for(const scenario of scenarios){
    await t.test(scenario.name,async st=>{
      const h=createPf1Harness(st);
      await scenario.setup(h);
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
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'mr-neg',sid:'terminal-mr-neg'});
    await h.stopRunningSession(s,{archive:true,pid:22001});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MANAGED_RUNNING,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: MANAGED_START_FAILED positive and near-miss',async t=>{
  await t.test('positive: real start-failed classifies as MANAGED_START_FAILED archive-then-retry',async st=>{
    const h=createPf1Harness(st);
    await h.seedStartFailed({agentId:'sf-pos',sid:'terminal-sf-pos',pid:22101});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'MANAGED_START_FAILED');
    assert.equal(result.items[0].disposition,'archive-then-retry');
    assert.equal(result.items[0].path,'managed/terminal-sf-pos.json');
    assert.equal(result.items[0].id,'terminal-sf-pos');
  });

  await t.test('near-miss: stopped session with exit receipt does not classify as MANAGED_START_FAILED',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'sf-neg',sid:'terminal-sf-neg'});
    await h.stopRunningSession(s,{archive:false,pid:22102});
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
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'rm-neg',sid:'terminal-rm-neg'});
    await h.stopRunningSession(s,{archive:true,pid:22201});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MANAGED_RECOVERY_MISSING,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: MANAGED_OTHER_STATE positive and near-miss',async t=>{
  await t.test('positive: real close-timeout classifies as MANAGED_OTHER_STATE user',async st=>{
    const h=createPf1Harness(st);
    await h.seedCloseTimeout({agentId:'mo-pos',sid:'terminal-mo-pos',pid:22301});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'MANAGED_OTHER_STATE');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.items[0].evidence.state,'close-timeout');
  });

  await t.test('near-miss: closed managed state is accepted and not MANAGED_OTHER_STATE',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'mo-neg',sid:'terminal-mo-neg'});
    await h.stopRunningSession(s,{archive:true,pid:22302});
    put(h.registry('managed/'+s.sid+'.json'),{...s.binding,state:'closed'});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.MANAGED_OTHER_STATE,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: RUN_NOT_ENDED positive (block & verify-then-clear) and near-miss',async t=>{
  await t.test('positive verify-then-clear: matching exit receipt confirms process gone via directExitMatches',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'rne-exit',sid:'terminal-rne-exit'});
    await h.stopRunningSession(s,{archive:true,pid:22401,sendSessionEnd:false});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'RUN_NOT_ENDED');
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].path,'runs/'+s.binding.runId+'.json');
    assert.equal(result.items[0].id,s.binding.runId);
    assert.equal(result.items[0].evidence.verification.method,'directExitMatches');
    assert.equal(result.items[0].evidence.verification.confirmedGone,true);
  });

  await t.test('positive verify-then-clear: finished child process confirmed gone via directProcessIdentity',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'rne-gone',sid:'terminal-rne-gone'});
    const child=spawn(process.execPath,['-e','process.stdin.resume()'],{windowsHide:true,stdio:['pipe','ignore','ignore']});
    st.after(()=>child.stdin.end());
    const done=once(child,'exit');
    await once(child,'spawn');
    const identity=h.currentProcessIdentity(child.pid);
    child.stdin.end();
    assert.deepEqual(await done,[0,null]);
    await h.stopRunningSession(s,{archive:true,pid:22403,sendSessionEnd:false});
    await fsp.unlink(h.registry('launch/'+s.binding.runId+'.exit.json'));
    h.writeLaunchExit(s.binding,identity.pid,{createdAt:identity.createdAt,skipExit:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'RUN_NOT_ENDED');
    assert.equal(result.items[0].disposition,'verify-then-clear');
    assert.equal(result.items[0].evidence.verification.method,'directProcessIdentity');
    assert.equal(result.items[0].evidence.verification.confirmedGone,true);
  });

  await t.test('positive block: live process identity keeps disposition block',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'rne-live',sid:'terminal-rne-live'});
    const identity=h.currentProcessIdentity(process.pid);
    await h.stopRunningSession(s,{archive:true,pid:22404,sendSessionEnd:false});
    await fsp.unlink(h.registry('launch/'+s.binding.runId+'.exit.json'));
    h.writeLaunchExit(s.binding,identity.pid,{createdAt:identity.createdAt,skipExit:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'RUN_NOT_ENDED');
    assert.equal(result.items[0].disposition,'block');
    assert.equal(result.items[0].evidence.verification.method,'directProcessIdentity');
    assert.equal(result.items[0].evidence.verification.reason,'PROCESS_STILL_ALIVE');
  });

  await t.test('near-miss: run with ended true does not classify as RUN_NOT_ENDED',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'rne-neg',sid:'terminal-rne-neg'});
    await h.stopRunningSession(s,{archive:true,pid:22402,sendSessionEnd:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.RUN_NOT_ENDED,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: RUN_REGISTRATION_MISSING positive and near-miss',async t=>{
  await t.test('positive: deleted current run registration classifies as RUN_REGISTRATION_MISSING user',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'rrm-pos',sid:'terminal-rrm-pos'});
    await h.stopRunningSession(s,{archive:true,pid:22501});
    await fsp.unlink(h.registry('runs/'+s.binding.runId+'.json'));
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'RUN_REGISTRATION_MISSING');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.items[0].path,'runs/'+s.binding.runId+'.json');
    assert.equal(result.items[0].id,s.binding.runId);
  });

  await t.test('near-miss: missing old epoch run registration does not trigger RUN_REGISTRATION_MISSING',async st=>{
    const h=createPf1Harness(st);
    const e1=await h.startSession({agentId:'rrm-neg',sid:'terminal-rrm-neg'});
    await h.stopRunningSession(e1,{archive:false,pid:22502});
    const e2=await h.startSession({agentId:'rrm-neg',sid:'terminal-rrm-neg',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:22503});
    await fsp.unlink(h.registry('runs/'+e1.binding.runId+'.json'));
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.RUN_REGISTRATION_MISSING,undefined);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: OLD_EPOCH_NOT_ENDED positive and near-miss',async t=>{
  await t.test('positive: old epoch ended false emits record-only OLD_EPOCH_NOT_ENDED and blocking false',async st=>{
    const h=createPf1Harness(st);
    const e1=await h.startSession({agentId:'oe-pos',sid:'terminal-oe-pos'});
    await h.stopRunningSession(e1,{archive:false,pid:22601,sendSessionEnd:false});
    const e2=await h.startSession({agentId:'oe-pos',sid:'terminal-oe-pos',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:22602,sendSessionEnd:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'OLD_EPOCH_NOT_ENDED');
    assert.equal(result.items[0].disposition,'record-only');
    assert.equal(result.items[0].path,'runs/'+e1.binding.runId+'.json');
    assert.equal(result.items[0].id,e1.binding.runId);
    assert.equal(result.blocking,false);
  });

  await t.test('near-miss: old epoch ended true emits nothing',async st=>{
    const h=createPf1Harness(st);
    const e1=await h.startSession({agentId:'oe-neg',sid:'terminal-oe-neg'});
    await h.stopRunningSession(e1,{archive:false,pid:22603,sendSessionEnd:true});
    const e2=await h.startSession({agentId:'oe-neg',sid:'terminal-oe-neg',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:22604,sendSessionEnd:true});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.OLD_EPOCH_NOT_ENDED,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: ORPHAN_AGENT positive and near-miss',async t=>{
  await t.test('positive: terminal-claude agent with no managed record and no binding classifies as ORPHAN_AGENT user',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'oa-pos',sid:'terminal-oa-pos'});
    await h.stopRunningSession(s,{archive:true,pid:22701});
    await fsp.unlink(h.registry('managed/'+s.sid+'.json'));
    delete h.state.bindings[s.binding.terminalId];
    await h.save();
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'ORPHAN_AGENT');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.items[0].path,'project/oa-pos.json');
    assert.equal(result.items[0].id,'oa-pos');
  });

  await t.test('near-miss: non-terminal-claude agent without managed record or binding is ignored',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'oa-neg',sid:'terminal-oa-neg'});
    await h.stopRunningSession(s,{archive:true,pid:22702});
    await fsp.unlink(h.registry('managed/'+s.sid+'.json'));
    delete h.state.bindings[s.binding.terminalId];
    await h.save();
    put(h.agentFile('oa-neg'),{...readJson(h.agentFile('oa-neg')),provider:'codex'});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.ORPHAN_AGENT,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: ARCHIVED_WHILE_STARTING positive and near-miss',async t=>{
  await t.test('positive: new epoch archived while starting leaves only old binding row',async st=>{
    const h=createPf1Harness(st);
    const e1=await h.startSession({agentId:'aws-pos1',sid:'terminal-aws-pos1'});
    await h.stopRunningSession(e1,{archive:false,pid:22801});
    const e2=await h.startStartingSession({agentId:'aws-pos1',sid:'terminal-aws-pos1',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:22802,sendSessionEnd:false});
    assert.equal(e2.binding.state,'archived');
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'ARCHIVED_WHILE_STARTING');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.items[0].path,'managed/terminal-aws-pos1.json');
    assert.equal(result.items[0].id,'terminal-aws-pos1');
  });

  await t.test('positive: starting new epoch with agent archivedAt set and only old binding row',async st=>{
    const h=createPf1Harness(st);
    const e1=await h.startSession({agentId:'aws-pos2',sid:'terminal-aws-pos2'});
    await h.stopRunningSession(e1,{archive:false,pid:22803});
    const e2=await h.startStartingSession({agentId:'aws-pos2',sid:'terminal-aws-pos2',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    e2.agentRecord.archivedAt=AT;
    put(h.agentFile(e2.agentId),e2.agentRecord);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'ARCHIVED_WHILE_STARTING');
    assert.equal(result.items[0].disposition,'user');
    assert.equal(result.counts.MANAGED_RUNNING,undefined);
  });

  await t.test('near-miss: starting new epoch without archivedAt classifies as MANAGED_RUNNING not ARCHIVED_WHILE_STARTING',async st=>{
    const h=createPf1Harness(st);
    const e1=await h.startSession({agentId:'aws-neg',sid:'terminal-aws-neg'});
    await h.stopRunningSession(e1,{archive:false,pid:22804});
    await h.startStartingSession({agentId:'aws-neg',sid:'terminal-aws-neg',resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.ARCHIVED_WHILE_STARTING,undefined);
    assert.equal(result.counts.MANAGED_RUNNING,1);
  });
});

test('PF1 criterion 2: REPLAY_UNVERIFIED positive and near-miss',async t=>{
  await t.test('positive: unverified replay entry on non-archive-confirmed run classifies as REPLAY_UNVERIFIED block',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'rep-pos',sid:'terminal-rep-pos'});
    await h.seedDeliveryQueue(s,{mode:'unverified',replay:true,body:BODY_MARKER});
    await h.stopRunningSession(s,{archive:false,pid:22901});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'REPLAY_UNVERIFIED');
    assert.equal(result.items[0].disposition,'block');
    assert.equal(result.items[0].path,'delivery-replay/'+s.binding.runId+'.json');
    assert.equal(result.items[0].id,s.binding.runId);
    assert.deepEqual(result.items[0].evidence.states,['unverified']);
  });

  await t.test('near-miss: unverified replay entry on archive-confirmed run is settled and not REPLAY_UNVERIFIED',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'rep-neg',sid:'terminal-rep-neg'});
    await h.seedDeliveryQueue(s,{mode:'unverified',replay:true,body:BODY_MARKER});
    await h.stopRunningSession(s,{archive:true,pid:22902});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.REPLAY_UNVERIFIED,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2: LEGACY_TAKEOVER_PENDING positive and near-miss (existing repo snapshots)',async t=>{
  await t.test('positive: unfinished legacy takeover snapshot classifies as LEGACY_TAKEOVER_PENDING block',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'tk-pos',sid:'terminal-tk-pos'});
    await h.stopRunningSession(s,{archive:true,pid:23001});
    const pending=legacyCases.find(([name])=>name==='ready hidden restart before completion')[2];
    const row=JSON.parse(JSON.stringify(pending,(_k,v)=>v===pending.key?s.sid:v===pending.source.agentId?s.agentId:v));
    await atomicJson(h.registry('takeover/'+s.sid+'.json'),row);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].class,'LEGACY_TAKEOVER_PENDING');
    assert.equal(result.items[0].disposition,'block');
    assert.equal(result.items[0].path,'takeover/'+s.sid+'.json');
    assert.equal(result.items[0].id,s.sid);
  });

  await t.test('near-miss: completed legacy takeover snapshot does not classify as LEGACY_TAKEOVER_PENDING',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'tk-neg',sid:'terminal-tk-neg'});
    await h.stopRunningSession(s,{archive:true,pid:23002});
    const completed=legacyCases.find(([name])=>name==='completed hidden restart')[2];
    const row=JSON.parse(JSON.stringify(completed,(_k,v)=>v===completed.key?s.sid:v===completed.source.agentId?s.agentId:v));
    await atomicJson(h.registry('takeover/'+s.sid+'.json'),row);
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.LEGACY_TAKEOVER_PENDING,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });
});

test('PF1 criterion 2 & 5: PROJECTION_OTHER and corrupt inputs never throw',async t=>{
  await t.test('positive: workspace mismatch classifies as PROJECTION_OTHER user',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'po-ws',sid:'terminal-po-ws'});
    await h.stopRunningSession(s,{archive:true,pid:23101});
    for(const file of ['runs/'+s.binding.runId+'.json',s.binding.terminalId+'.json']){
      put(h.registry(file),{...readJson(h.registry(file)),workspaceId:h.projectWs});
    }
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.PROJECTION_OTHER>=1,true);
    assert.equal(result.blocking,true);
    assert.ok(result.items.every(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'));
  });

  await t.test('near-miss: matching terminalWorkspaceId does not classify as PROJECTION_OTHER',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'po-neg',sid:'terminal-po-neg'});
    await h.stopRunningSession(s,{archive:true,pid:23102});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.counts.PROJECTION_OTHER,undefined);
    assert.equal(result.items.length,0);
    assert.equal(result.blocking,false);
  });

  await t.test('corrupt bad JSON does not throw and emits PROJECTION_OTHER INVALID_JSON',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'cor-json',sid:'terminal-cor-json'});
    await h.stopRunningSession(s,{archive:true,pid:23103});
    put(h.registry('managed/'+s.sid+'.json'),'{broken');
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.path==='managed/'+s.sid+'.json'&&item.evidence.reason==='INVALID_JSON'));
  });

  await t.test('corrupt UTF-8 BOM does not throw and emits PROJECTION_OTHER UTF8_BOM',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'cor-bom',sid:'terminal-cor-bom'});
    await h.stopRunningSession(s,{archive:true,pid:23104});
    const raw=fs.readFileSync(h.agentFile(s.agentId));
    put(h.agentFile(s.agentId),Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),raw]));
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.path==='project/cor-bom.json'&&item.evidence.reason==='UTF8_BOM'));
  });

  await t.test('corrupt duplicate JSON key does not throw and emits PROJECTION_OTHER DUPLICATE_JSON_KEY',async st=>{
    const h=createPf1Harness(st);
    put(h.ledgerFile,'{"v":1,"v":1,"bindings":{}}\n');
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.path==='bindings.json'&&item.evidence.reason==='DUPLICATE_JSON_KEY'));
  });

  await t.test('corrupt link (hardlink) does not throw and emits PROJECTION_OTHER LINK_FORBIDDEN',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'cor-link',sid:'terminal-cor-link'});
    await h.stopRunningSession(s,{archive:true,pid:23105});
    const target=h.registry('managed/'+s.sid+'.json');
    const alias=path.join(h.s.state,'hardlink-copy.json');
    fs.linkSync(target,alias);
    const result=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
    assertContractShape(result);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.path==='managed/'+s.sid+'.json'&&item.evidence.reason==='LINK_FORBIDDEN'));
  });

  await t.test('corrupt illegal id does not throw and emits PROJECTION_OTHER',async st=>{
    const h=createPf1Harness(st);
    const s=await h.startSession({agentId:'cor-id',sid:'terminal-cor-id'});
    await h.stopRunningSession(s,{archive:true,pid:23106});
    put(h.registry('managed/'+s.sid+'.json'),{...s.binding,runId:'../escape/id'});
    const result=await runDeterministicReadOnly(h);
    assert.equal(result.blocking,true);
    assert.ok(result.items.some(item=>item.class==='PROJECTION_OTHER'&&item.disposition==='user'&&item.evidence.reason==='INVALID_TERMINAL_OR_RUN_ID'));
  });
});

test('PF1 criterion 3 & 4: deterministic ordering, read-only guarantee, and no content leakage',async t=>{
  const h=createPf1Harness(t);
  await h.seedStartFailed({agentId:'det-b',sid:'terminal-det-b',pid:23201});
  await h.startSession({agentId:'det-a',sid:'terminal-det-a'});
  const result=await runDeterministicReadOnly(h);
  assert.equal(result.items.length,2);
  assert.deepEqual(result.items.map(i=>i.class),['MANAGED_RUNNING','MANAGED_START_FAILED']);
  assert.equal(JSON.stringify(result).includes(BODY_MARKER),false);
});
