import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {mRoot} from './support/snapshot.mjs';import {sha256} from './support/manifest.mjs';
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const rounds=[],summaries=[];
for(const side of ['baseline','candidate']){
 const directory=path.join(mRoot,'artifacts/runs/m5-3h-i2-'+side),m=read(path.join(directory,'manifest.json'));
 assert.equal(m.counts.tests,20);assert.equal(m.counts.skip,0);assert(m.cleanup.ok);assert.equal(m.beforeHash,m.afterHash);
 let affectedFunctionHits=0,coverageMissing=0;
 for(let iteration=1;iteration<=20;iteration++){
  const file=path.join(directory,'evidence/regression-logs/m5-3h-i2-round-'+iteration+'.json'),r=read(file);
  const coverageFile=path.join(directory,'evidence/regression-logs/m5-3h-i2-coverage-'+iteration+'.json'),v=read(coverageFile);if(!v.files.length)coverageMissing++;
  const affected=v.coverage.filter(s=>!s.url.endsWith('/coordinator.mjs')).flatMap(s=>s.functions.filter(f=>f.functionName).map(f=>({module:s.url,name:f.functionName,count:f.ranges[0].count})));
  affectedFunctionHits+=affected.reduce((n,f)=>n+f.count,0);
  const creates=r.calls.filter(c=>c.m==='createAgent'),initial=r.timeline.find(e=>e.event==='initial-agent-observed'),published=r.timeline.find(e=>e.event==='archive-published');
  assert(creates.every(c=>c.stack.includes('coordinator.mjs:133:')),'unexpected create caller');
  if(creates.length===2)assert.deepEqual(creates.map(c=>c.registration?.sessionId),['one','two']);
  rounds.push({side,iteration,creates:creates.length,passed:creates.length===2,initialBinding:initial.bindings,createCalls:creates,archiveRead:r.timeline.find(e=>e.event==='archive-read'),archivePublished:published,affected,raw:{file,sha256:sha256(fs.readFileSync(file)),coverageFile,coverageSha256:sha256(fs.readFileSync(coverageFile))}});
 }
 summaries.push({side,sut:m.sut,hash:m.beforeHash,counts:m.counts,exit:m.exitCode,cleanup:m.cleanup.ok,manifest:path.join(directory,'manifest.json'),affectedFunctionHits:coverageMissing?null:affectedFunctionHits,coverageMissing});
}
const sourceFiles=['coordinator.mjs','hook/register.mjs','registration.mjs','plugin/server/registry.mjs','sdk.mjs','attachment-retention.mjs','delivery.mjs','interactions.mjs','logging.mjs'];
const sourceComparison=sourceFiles.map(file=>{const a=sha256(fs.readFileSync(path.join(summaries[0].sut,file))),b=sha256(fs.readFileSync(path.join(summaries[1].sut,file)));return {file,baseline:a,candidate:b,equal:a===b};});
assert(sourceComparison.every(r=>r.equal));assert(summaries.every(r=>r.affectedFunctionHits===null||r.affectedFunctionHits===0),'Changed managed methods executed: classify candidate regression');
const classification=summaries[1].counts.fail>0&&summaries[0].counts.fail===0?'B-unresolved':'C-suspected';
const readiness=rounds.map(r=>({side:r.side,iteration:r.iteration,initialBindingCommitted:!!r.initialBinding?.bindings?.r3,archiveReadCalls:r.archiveRead.calls.length,archivePublishCalls:r.archivePublished.calls.length,interveningSdkCalls:r.archivePublished.calls.slice(r.archiveRead.calls.length)}));
const result={at:new Date().toISOString(),classification,id:'B3G-I2-EXTRA-CREATE-SUSPECTED',authorization:'m5/M5-3h-裁定1.md',summaries,sourceComparison,rounds,readiness,modifiedProductMethodsExecuted:'excluded by setup/control flow, not measured with V8',controlFlow:{source:'coordinator.mjs:64-66',runtimeDefault:{},managedEnabled:false,fixtureWrites:['sdk/package.json','sdk/index.js','sdk/daemon-client.js','calls.ndjson','agents.json','one.jsonl','two.jsonl','hook registration files'],runtimeWrittenByFixture:false,runtimeEnvironment:'runner clears all TERMINAL_CHAT_ variables; fixture sets SDK only',createCaller:'all captured stacks point to coordinator.mjs:133',bridgeSpawned:false,modifiedDiffs:'all product edits are inside ManagedOwner/ManagedBridge/bridge prompt functions; no edited top-level initializer'},v8Limitation:'NODE_V8_COVERAGE was requested but all receipts contain no files; Windows child termination did not provide coverage. No zero-call measurement is claimed; no extra I2 samples after the 40 cap.',staticImport:'coordinator statically imports managed-owner declarations; actual managed constructor/tick is gated by absent managedEnabled',originalFinalFailure:'artifacts/runs/m5-3h-final-05-B/s1t-tests.log:192',limits:{perSide:20,total:40},fixtureChange:false};
fs.writeFileSync(path.join(mRoot,'logs/m5-3h-i2-diagnosis.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify({classification:result.classification,summaries,extraCreates:rounds.filter(r=>!r.passed).map(r=>({side:r.side,iteration:r.iteration,creates:r.creates}))}));
