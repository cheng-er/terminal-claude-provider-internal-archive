import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {mRoot} from './snapshot.mjs';
import {readJson,sha256} from './manifest.mjs';
const records=[];
for(const file of process.argv.slice(2)){
 const gate=readJson(file);assert(gate.complete);
 for(const row of gate.records.filter(r=>['legacy-ui','ui'].includes(r.profile))){
  const m=readJson(row.manifest),root=path.dirname(row.manifest);assert.equal(m.cleanup.ok,true);assert.equal(m.processCheck.exit,0);assert.equal(m.beforeHash,gate.hash);assert.equal(m.afterHash,gate.hash);
  const settings=m.runs.find(r=>r.file==='m5-3f-scenarios.mjs');assert(settings);assert.equal(settings.exitCode,0);assert.deepEqual(settings.counts,{tests:14,pass:14,fail:0,skip:0});
  for(const name of ['private settings generated in run-owned registry','real fake process receives one settings argument','real fake process settings argv references generated private file'])assert(settings.proof.checked.includes(name));
  const imageRun=m.runs.find(r=>r.file==='m5-3f-image-ui.mjs');assert(imageRun);assert.equal(imageRun.exitCode,0);assert.deepEqual(imageRun.counts,{tests:7,pass:7,fail:0,skip:0});
  const imageFile=path.join(root,'evidence/m5-3f-image-ui.json'),image=readJson(imageFile),f=image.facts.cleanupFixture;
  assert.equal(image.checks.length,7);assert.equal(image.error,undefined);assert.equal(f.authorization,'M5-4-S1-T-补充6.md');
  assert.deepEqual(f.inputs,['managed','launch','terminal-writes','intents','intents-done','recovery-access','attachments','bindings.json','attachment-retention.json']);
  assert.deepEqual(f.beforeCopy,f.afterCopy);assert.equal(f.copy.treeHash,f.beforeCopy.treeHash);assert.deepEqual(f.afterCleanup,f.schemaVersion===2?f.protectedBefore:f.afterCopy);assert.deepEqual(f.originalRegistryWriteAttempts,[]);
  if(f.schemaVersion===2){assert.equal(f.protectedBefore.treeHash,f.beforeCopy.treeHash);assert.deepEqual(f.protectedInputWriteAttempts,[]);assert(f.captureAttempts.every(a=>a.consistent||a.cleanup?.ok));}
  assert.equal(f.cleanup.ok,true);assert.equal(f.cleanup.created.length,1);assert.deepEqual(f.cleanup.created,f.cleanup.deleted);assert.deepEqual(f.cleanup.remaining,[]);
  for(const copied of f.copy.files){const original=f.beforeCopy.files.find(r=>r.path===copied.path);assert(original);assert.equal(copied.sha256,original.sha256);assert(Math.abs(copied.mtimeMs-original.mtimeMs)<1);}
  records.push({phase:gate.phase,profile:row.profile,wholeProfilePassing:m.validation.ok,manifest:row.manifest,manifestHash:sha256(fs.readFileSync(row.manifest)),testHash:m.testHash,fixtureHash:m.fixtureHash,settingsChecks:3,imageChecks:image.checks.length,imageFile,imageHash:sha256(fs.readFileSync(imageFile)),inputHash:f.beforeCopy.treeHash,copiedHash:f.copy.treeHash,afterCleanupHash:f.afterCleanup.treeHash,copiedFiles:f.copy.files.length,originalRegistryWriteAttempts:0,cleanup:f.cleanup});
 }
}
assert.equal(records.length,4);assert.equal(new Set(records.map(r=>r.phase+'/'+r.profile)).size,4);assert.equal(new Set(records.map(r=>r.testHash)).size,1);assert.equal(new Set(records.map(r=>r.fixtureHash)).size,1);
const output=path.join(mRoot,'logs/s1t-ui-fixture-proof-final.json');assert(!fs.existsSync(output));fs.writeFileSync(output,JSON.stringify({at:new Date().toISOString(),auditScope:'Only actual private-settings and independent-image-cleanup duties; never an overall UI pass.',records,passed:true,scopeLimit:'Concurrent cleanup and coordinator writes to the same real registry remain unverified; separate S4b work.'},null,2));console.log(JSON.stringify({output,runs:records.length,passed:true}));
