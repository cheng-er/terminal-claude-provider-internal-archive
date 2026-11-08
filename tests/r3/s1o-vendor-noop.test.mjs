import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {syncBuiltinESMExports} from 'node:module';
import {workDir,cleanup,writeVendor,treeHash,writeConvergenceProof} from '../fixtures/s1o/vendor-fixture.mjs';
import {sutRoot} from '../fixtures/s1o/sut.mjs';

const {root:product,treeHash:productHash}=sutRoot();
const {classifyVendorSync,commitVendor,appendVendorAudit}=await import(pathToFileURL(path.join(product,'vendor-sync.mjs')).href);
function work(label){
 const dir=workDir(label);
 return {dir,candidate:path.join(dir,'candidate'),destination:path.join(dir,'destination'),backup:path.join(dir,'backup'),done:()=>cleanup(dir)};
}
function pair({dest,version='0.15.2',syncedAt='2026-11-05T16:36:15.349Z',content='export const marker = "same";\n'}={},candidateOptions={}){
 const old=writeVendor(dest,{version,syncedAt,content});
 const candidate=writeVendor(path.join(path.dirname(dest),'candidate'),{version,syncedAt:'2026-11-06T00:00:00.000Z',content,...candidateOptions});
 return {old,candidate};
}

test('S1-O2 same version and identical content is a no-op',t=>{
 const {dir,candidate,destination,backup,done}=work('o2-same');t.after(done);
 const old=writeVendor(destination);
 writeVendor(candidate,{syncedAt:old.manifest.syncedAt});
 const decision=classifyVendorSync({candidate,destination});
 assert.equal(decision.decision,'noop');
 assert.equal(decision.reason,'identical');
 assert.equal(decision.reviewRequired,false);
 const beforeBytes=fs.readFileSync(path.join(destination,'VERSION.json'));
 const committed=commitVendor({stage:candidate,destination,backup,decision});
 assert.equal(committed.applied,false);
 assert.deepEqual(fs.readFileSync(path.join(destination,'VERSION.json')),beforeBytes);
 assert.equal(treeHash(destination),treeHash(path.join(dir,'candidate')));
});

test('S1-O2 only syncedAt differs is a no-op and preserves old bytes',t=>{
 const {dir,candidate,destination,backup,done}=work('o2-synced');t.after(done);
 const old=writeVendor(destination);
 writeVendor(candidate,{syncedAt:'2026-11-06T00:00:00.000Z'});
 const before=fs.readFileSync(path.join(destination,'VERSION.json')),beforeTree=treeHash(destination);
 const decision=classifyVendorSync({candidate,destination});
 assert.equal(decision.decision,'noop');
 assert.equal(decision.reason,'synced-at-only');
 const committed=commitVendor({stage:candidate,destination,backup,decision});
 assert.equal(committed.applied,false);
 assert.deepEqual(fs.readFileSync(path.join(destination,'VERSION.json')),before);
 assert.equal(treeHash(destination),beforeTree);
 assert.equal(JSON.parse(before.toString('utf8')).syncedAt,old.manifest.syncedAt);
});

test('S1-O2 a tampered vendor file is not a no-op and needs review',t=>{
 const {dir,candidate,destination,done}=work('o2-tamper-file');t.after(done);
 pair({dest:destination});
 fs.writeFileSync(path.join(destination,'node_modules/@getpaseo/client/dist/index.js'),'export const marker = "tampered";\n');
 const decision=classifyVendorSync({candidate,destination});
 assert.equal(decision.decision,'replace');
 assert.equal(decision.reviewRequired,true);
 assert.equal(decision.reason,'baseline-invalid');
});

test('S1-O2 a tampered VERSION hash is not a no-op and needs review',t=>{
 const {dir,candidate,destination,done}=work('o2-tamper-version');t.after(done);
 pair({dest:destination});
 const file=path.join(destination,'VERSION.json'),manifest=JSON.parse(fs.readFileSync(file,'utf8'));
 manifest.files['node_modules/@getpaseo/client/dist/index.js']='f'.repeat(64);
 fs.writeFileSync(file,JSON.stringify(manifest,null,2)+'\n');
 const decision=classifyVendorSync({candidate,destination});
 assert.equal(decision.decision,'replace');
 assert.equal(decision.reviewRequired,true);
 assert.ok(decision.errors.some(error=>error.startsWith('content-hash-mismatch:')));
});

test('S1-O2 different versions are not a no-op',t=>{
 const {dir,candidate,destination,done}=work('o2-version');t.after(done);
 pair({dest:destination}, {version:'0.15.3'});
 const decision=classifyVendorSync({candidate,destination});
 assert.equal(decision.decision,'replace');
 assert.equal(decision.reason,'version-changed');
 assert.equal(decision.reviewRequired,false);
});

test('S1-O2 same version with different content is not a no-op',t=>{
 const {dir,candidate,destination,done}=work('o2-content');t.after(done);
 pair({dest:destination}, {content:'export const marker = "changed";\n'});
 const decision=classifyVendorSync({candidate,destination});
 assert.equal(decision.decision,'replace');
 assert.equal(decision.reason,'metadata-or-content-changed');
});

test('S1-O2 a missing baseline is reported for review, never no-op',t=>{
 const {dir,candidate,destination,done}=work('o2-missing');t.after(done);
 writeVendor(candidate);
 assert.equal(fs.existsSync(destination),false);
 const decision=classifyVendorSync({candidate,destination});
 assert.equal(decision.decision,'replace');
 assert.equal(decision.reviewRequired,true);
 assert.equal(decision.reason,'baseline-invalid');
});

test('S1-O2 mtime alone cannot prevent a no-op',t=>{
 const {dir,candidate,destination,done}=work('o2-mtime');t.after(done);
 pair({dest:destination});
 const file=path.join(destination,'node_modules/@getpaseo/client/dist/index.js');
 fs.utimesSync(file,new Date('2020-01-01T00:00:00.000Z'),new Date('2020-01-01T00:00:00.000Z'));
 const decision=classifyVendorSync({candidate,destination});
 assert.equal(decision.decision,'noop');
 assert.equal(decision.reason,'synced-at-only');
});

test('S1-O2 a passed convergence proof must bind the old full vendor hash',t=>{
 const {dir,candidate,destination,done}=work('o2-proof');t.after(done);
 pair({dest:destination});
 const good=writeConvergenceProof(path.join(dir,'good'),{sutHash:productHash,vendorHash:treeHash(destination)});
 assert.equal(classifyVendorSync({candidate,destination,proof:good.proof}).decision,'noop');
 const bad=writeConvergenceProof(path.join(dir,'bad'),{sutHash:productHash,vendorHash:'f'.repeat(64)});
 const rejected=classifyVendorSync({candidate,destination,proof:bad.proof});
 assert.equal(rejected.decision,'replace');
 assert.equal(rejected.reviewRequired,true);
 assert.equal(rejected.reason,'proof-invalid');
 const wrongSut=writeConvergenceProof(path.join(dir,'wrong-sut'),{sutHash:'f'.repeat(64),vendorHash:treeHash(destination)});
 const sutRejected=classifyVendorSync({candidate,destination,proof:wrongSut.proof});
 assert.equal(sutRejected.decision,'replace');
 assert.equal(sutRejected.reviewRequired,true);
 assert.equal(sutRejected.reason,'proof-invalid');
 assert.ok(sutRejected.errors.includes('proof-candidate-sut-mismatch'));
});

test('S1-O2 invalid time fields and unlisted files invalidate the baseline',t=>{
 const {dir,candidate,destination,done}=work('o2-invalid');t.after(done);
 pair({dest:destination});
 const file=path.join(destination,'VERSION.json'),manifest=JSON.parse(fs.readFileSync(file,'utf8'));
 manifest.syncedAt='not-a-date';
 fs.writeFileSync(file,JSON.stringify(manifest,null,2)+'\n');
 const badTime=classifyVendorSync({candidate,destination});
 assert.equal(badTime.reviewRequired,true);
 assert.ok(badTime.errors.includes('synced-at-invalid'));
 writeVendor(destination);
 fs.writeFileSync(path.join(destination,'extra.bin'),'extra');
 const extra=classifyVendorSync({candidate,destination});
 assert.equal(extra.reviewRequired,true);
 assert.ok(extra.errors.includes('unlisted-file:extra.bin'));
});

test('S1-O2 commit replaces on a real decision and restores the old tree on rename failure',t=>{
 const {dir,candidate,destination,backup,done}=work('o2-commit');t.after(done);
 pair({dest:destination});
 const decision=classifyVendorSync({candidate,destination});
 assert.equal(decision.decision,'noop');
 writeVendor(candidate,{content:'export const marker = "new";\n'});
 const replace=classifyVendorSync({candidate,destination});
 assert.equal(replace.decision,'replace');
 commitVendor({stage:candidate,destination,backup,decision:replace});
 assert.equal(fs.existsSync(candidate),false);
 assert.equal(fs.existsSync(backup),false);
 assert.equal(fs.readFileSync(path.join(destination,'node_modules/@getpaseo/client/dist/index.js'),'utf8'),'export const marker = "new";\n');
 const before=treeHash(destination);
 const blocked=path.join(dir,'blocked');
 writeVendor(blocked,{content:'export const marker = "later";\n'});
 const recoveryBackup=path.join(dir,'recovery-backup'),calls=[];
 const original=fs.renameSync;
 fs.renameSync=(from,to)=>{
  calls.push([path.resolve(from),path.resolve(to)]);
  if(calls.length===2)throw Object.assign(Error('INJECTED_SECOND_RENAME'),{code:'EIO'});
  return original(from,to);
 };
 try{
  syncBuiltinESMExports();
  assert.throws(()=>commitVendor({stage:blocked,destination,backup:recoveryBackup,decision:classifyVendorSync({candidate:blocked,destination})}),/INJECTED_SECOND_RENAME/);
 }finally{
  fs.renameSync=original;
  syncBuiltinESMExports();
 }
 assert.equal(calls.length,3);
 assert.deepEqual(calls[0],[path.resolve(destination),path.resolve(recoveryBackup)]);
 assert.deepEqual(calls[1],[path.resolve(blocked),path.resolve(destination)]);
 assert.deepEqual(calls[2],[path.resolve(recoveryBackup),path.resolve(destination)]);
 assert.equal(treeHash(destination),before);
 assert.equal(fs.existsSync(recoveryBackup),false);
});

test('S1-O2 audit entries are written outside the product tree',t=>{
 const {dir,done}=work('o2-audit');t.after(done);
 const audit=path.join(dir,'audit.ndjson');
 appendVendorAudit(audit,{decision:'noop',reason:'synced-at-only'},{productRoot:path.join(dir,'product')});
 const rows=fs.readFileSync(audit,'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(rows.length,1);
 assert.equal(rows[0].decision,'noop');
 assert.match(rows[0].at,/^\d{4}-\d\d-\d\dT/);
 assert.throws(()=>appendVendorAudit(path.join(dir,'product','audit.ndjson'),{},{productRoot:path.join(dir,'product')}));
});

test('S1-O2 product-tree audit path check is case-insensitive on Windows',t=>{
 const {dir,done}=work('o2-audit-case');t.after(done);
 const product=path.join(dir,'Product');fs.mkdirSync(product);
 const lower=path.join(dir,'product','audit.ndjson');
 assert.throws(()=>appendVendorAudit(lower,{},{productRoot:product}));
});

