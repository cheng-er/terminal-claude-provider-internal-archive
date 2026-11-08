import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {manifest,sha256} from './support/manifest.mjs';
const read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const hash='3ae0a67673611278bef69f99c3efdc67265cad1225adb379ec9d5645f9e3a002',stage=manifest('stage/terminal-chat'),snapshot=manifest('artifacts/snapshots/'+hash+'/terminal-chat');
assert.equal(stage.treeHash,hash);assert.equal(snapshot.treeHash,hash);assert.equal(stage.files,269);
const incidence=read('logs/m5-5b-c1-incidence.json'),prefix=read('logs/m5-5b-c1-prefix-diagnostics.json'),gate=read('logs/m5-5b-c1-gates.json'),timeline=read('logs/m5-5b-c1-reset-timeline.json');
assert.equal(incidence.records.length,10);for(const label of ['B5a','B5b-c0'])assert.equal(incidence.rates[label].runs,5);
assert.equal(prefix.results.length,2);for(const r of [...incidence.records,...prefix.results]){const m=read(r.manifest);assert(m.cleanup.ok);assert.equal(m.beforeHash,m.afterHash);assert(m.runs.some(x=>x.file==='sol-reset-runtime.mjs'));}
assert.equal(gate.records.length,5);assert.equal(new Set(gate.records.map(r=>r.testHash)).size,1);const operations=[],deterministicOrders=[];
for(const r of gate.records){const m=read(r.manifest);assert.equal(m.exitCode,0);assert(m.validation.ok&&m.cleanup.ok);assert.equal(m.counts.tests,m.counts.pass);assert.equal(m.counts.fail,0);assert.equal(m.counts.skip,0);assert(m.counts.tests>0);assert.equal(m.beforeHash,m.afterHash);
 if(r.suite!=='ui'){
  const file=path.join(path.dirname(r.manifest),'m5-3h-before-sequence.json'),sequence=read(file),states=sequence.events.filter(e=>e.event==='after-tick').map(e=>e.binding);
  assert.equal(sequence.creates,1);assert.equal(sequence.stops,0);assert.equal(states[0].state,'starting');assert.equal(states[0].recoveryRestart,undefined);assert.equal(states.at(-1).state,'running');
  deterministicOrders.push({id:r.id,file,creates:sequence.creates,stops:sequence.stops,states:states.map(b=>({runId:b.runId,state:b.state,lastRestartRequest:b.lastRestartRequest,recoveryStart:b.recoveryStart,recoveryRestart:b.recoveryRestart,oldUiPredicate:b.runId!=='old-run'&&b.state==='starting'&&b.recoveryRestart?.status==='pending'}))});continue;
 }
 const dir=path.dirname(r.manifest),proofFile=dir+'/evidence/test-logs/m5-3h-r1-reset-barrier.json',p=read(proofFile),reset=m.runs.find(x=>x.file==='sol-reset-runtime.mjs');assert(reset&&reset.exitCode===0);
 assert.notEqual(p.pending.runId,p.previous.runId);assert.equal(p.pending.state,'starting');assert.equal(p.pending.recoveryRestart.status,'pending');assert(!p.pending.recoveryStart);assert.equal(p.ready.state,'running');assert.equal(p.ready.runId,p.pending.runId);
 const registry=dir+'/evidence/registry',end=Date.parse(reset.end),jobs=fs.readdirSync(registry+'/launch').filter(n=>n.endsWith('.json')&&!/\.(exit|settings)\.json$/.test(n)).map(n=>read(registry+'/launch/'+n)).filter(j=>j.agentId===p.previous.agentId&&Date.parse(j.startedAt)<=end).sort((a,b)=>a.epoch-b.epoch);assert.deepEqual(jobs.map(j=>j.epoch),[1,2]);
 const fakeFile=dir+'/evidence/test-logs/fake-'+p.ready.runId+'.ndjson',events=fs.readFileSync(fakeFile,'utf8').trim().split('\n').map(JSON.parse),ready=events.find(e=>e.event==='ready');assert(ready);assert(p.pendingObservedAt<=p.releasedAt&&p.releasedAt<=ready.at);assert.equal(events.filter(e=>e.event==='submit'&&e.text==='/exit'&&e.at<=end).length,0);
 operations.push({id:r.id,proofFile,resetEnd:reset.end,epochs:jobs.map(j=>j.epoch),pendingObservedAt:p.pendingObservedAt,releasedAt:p.releasedAt,readyAt:ready.at,exitSubmits:0});
}
const final=gate.records.find(r=>r.id==='c1-ui-final');assert(final);assert.equal(final.counts.tests,123);
for(const name of ['agent-progress','always-allow','task-notification','autonomous-working','replay','compact-incomplete'])assert(fs.existsSync(path.join(path.dirname(final.manifest),'evidence/shots/m5-5b-'+name+'.png')));
const report='M5-5b-\u5b9e\u65bd\u62a5\u544a.md',bytes=fs.readFileSync(report);assert.equal(sha256(bytes.subarray(0,timeline.reportPrefix.bytes)),timeline.reportPrefix.sha256);
const cleanup=read('logs/m5-5b-final-cleanup.json');assert(cleanup.ok&&cleanup.remainingOwnedCount===0&&cleanup.listenerCount===0);assert.equal(cleanup.remainingWorkDirectories.length,0);
const out={at:new Date().toISOString(),complete:true,productChanged:false,treeHash:hash,files:stage.files,snapshot:snapshot.root,reportPrefixPreserved:true,reportPrefix:timeline.reportPrefix,incidence:incidence.rates,diagnosticRuns:incidence.records.map(r=>({id:r.id,manifest:r.manifest,exitCode:r.exitCode,resetExit:r.resetExit,resetFailure:r.resetFailure})),prefixDiagnostics:prefix.results.map(r=>({id:r.id,manifest:r.manifest,exitCode:r.exitCode,counts:r.counts})),gates:gate.records.map(({output,runs,...r})=>r),operations,cleanup,corpusScopeSha256:sha256(fs.readFileSync('tests/support/corpus-scope.mjs')),originalResetSha256:sha256(fs.readFileSync('logs/m5-5b-c1-reset-original.mjs')),finalResetSha256:sha256(fs.readFileSync('tests/r3/sol-reset-runtime.mjs'))};
out.deterministicOrders=deterministicOrders;
assert.equal(out.corpusScopeSha256,'847a403a5b0dfac582cf4a467e1ef1c7b491662889cc26e875349e3ff33bd0ef');fs.writeFileSync('logs/m5-5b-c1-convergence.json',JSON.stringify(out,null,2));fs.writeFileSync('logs/m5-5b-final-code-sha256.json',JSON.stringify(snapshot,null,2));console.log(JSON.stringify({complete:true,treeHash:hash,fullUi:final.counts,operations:operations.length,reportPrefixPreserved:true}));
