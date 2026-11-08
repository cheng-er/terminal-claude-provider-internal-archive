import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {mRoot,validateSut} from './snapshot.mjs';
import {readJson,sha256} from './manifest.mjs';
const [label,freezeFile,baselineHash,candidateHash]=process.argv.slice(2);assert(/^[a-z0-9-]+$/.test(label??''));
const freeze=readJson(freezeFile),records=[];
for(const [phase,expectedHash]of [['baseline',baselineHash],['candidate',candidateHash]])for(const profile of ['known-fail','legacy-known-fail']){
 const root=path.join(mRoot,'artifacts/runs',`s1t-${phase}-${label}-${profile}`),file=path.join(root,'manifest.json'),m=readJson(file),sequence=readJson(path.join(root,'s1t-known-restart-sequence.json'));
 validateSut(m.sut,expectedHash);assert.equal(m.testHash,freeze.testHash);assert.equal(m.beforeHash,expectedHash);assert.equal(m.afterHash,expectedHash);assert.equal(m.exitCode,1);assert.equal(m.validation.ok,false);assert.deepEqual(m.counts,{tests:1,pass:0,fail:1,skip:0});assert.equal(m.cleanup.ok,true);assert.equal(m.processCheck.exit,0);assert.deepEqual(m.requiredMissing,[]);
 assert.equal(sequence.gapId,'B3G-RESTART-STALE-TERMINALS');assert.equal(sequence.result.state,'start-failed');assert.match(sequence.result.error,/仍有活终端，未重复启动/);
 const names=sequence.events.map(e=>e.event);assert(names.indexOf('tick-start')<names.indexOf('kill')&&names.indexOf('kill')<names.indexOf('tick-end'));assert.equal(sequence.events.filter(e=>e.event==='kill').length,1);assert.deepEqual(sequence.events.at(-1).liveIds,[]);
 const log=fs.readFileSync(path.join(root,'s1t-tests.log'),'utf8');const raw=profile.startsWith('legacy-')?fs.readFileSync(path.join(root,'evidence/m5-3g-r2-s1t-old-tests.log'),'utf8'):log;assert.match(raw,/ordinary restart consumed a stale terminal snapshot after kill/);
 records.push({phase,profile,manifest:file,manifestHash:sha256(fs.readFileSync(file)),counts:m.counts,exit:m.exitCode,cleanup:m.cleanup.ok,sequence:path.join(root,'s1t-known-restart-sequence.json'),ownerHash:sha256(fs.readFileSync(path.join(m.sut,'managed-owner.mjs'))),fakeClientKill:1,rawSDK:m.rawSideEffects.counts,expectedRedConfirmed:true});
}
assert.equal(new Set(records.map(r=>r.ownerHash)).size,1);
const output=path.join(mRoot,'logs',`s1t-known-product-gap-${label}.json`);assert(!fs.existsSync(output));fs.writeFileSync(output,JSON.stringify({at:new Date().toISOString(),gapId:'B3G-RESTART-STALE-TERMINALS',authorization:'M5-4-S1-T-补充4.md',testHash:freeze.testHash,records,productGapConfirmed:true,overallProductPassing:false,policy:'All four are real failed tests, never skips, inverted assertions, or allowed branches.'},null,2));console.log(JSON.stringify({output,realFailures:records.length,productGapConfirmed:true,overallProductPassing:false}));
