import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import {workDir,cleanup,treeHash} from '../fixtures/s1o/vendor-fixture.mjs';
import {sutRoot} from '../fixtures/s1o/sut.mjs';

const {root:product}=sutRoot();
const paseo='C:/Program Files/Paseo/Paseo.exe';

function prepare(label){
 const dir=workDir(label),auditDir=workDir(label+'-audit');
 fs.cpSync(path.join(product,'vendor'),path.join(dir,'vendor'),{recursive:true});
 fs.copyFileSync(path.join(product,'vendor-sync.mjs'),path.join(dir,'vendor-sync.mjs'));
 fs.copyFileSync(path.join(product,'vendor-version.mjs'),path.join(dir,'vendor-version.mjs'));
 return {dir,auditDir,vendor:path.join(dir,'vendor'),audit:path.join(auditDir,'audit.ndjson'),done:()=>{cleanup(dir);cleanup(auditDir);}};
}
function run(dir,args){
 assert.ok(fs.existsSync(paseo),'Paseo.exe is required');
 const result=spawnSync(paseo,[path.join(dir,'vendor-sync.mjs'),...args],{
  encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024,
  env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},
 });
 const lines=result.stdout.split('\n').map(line=>line.trim()).filter(line=>line.startsWith('{'));
 const output=lines.length?JSON.parse(lines.at(-1)):null;
 return {status:result.status,stdout:result.stdout,stderr:result.stderr,output};
}
function auditRows(file){
 return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
}
function leftovers(dir){
 return fs.readdirSync(dir).filter(name=>name.startsWith('.vendor-stage-')||name.startsWith('.vendor-backup-'));
}

test('S1-O2 main path keeps old vendor bytes on a same-content no-op',t=>{
 const {dir,vendor,audit,done}=prepare('o2-main-noop');t.after(done);
 const beforeTree=treeHash(vendor),beforeVersion=fs.readFileSync(path.join(vendor,'VERSION.json'));
 const result=run(dir,['--audit',audit]);
 assert.equal(result.status,0,result.stderr);
 assert.equal(result.output.noop,true);
 assert.equal(result.output.reason,'synced-at-only');
 assert.equal(result.output.auditEntry.decision,'noop');
 assert.equal(treeHash(vendor),beforeTree);
 assert.deepEqual(fs.readFileSync(path.join(vendor,'VERSION.json')),beforeVersion);
 assert.deepEqual(leftovers(dir),[]);
 assert.equal(auditRows(audit).at(-1).decision,'noop');
});

test('S1-O2 main path rejects an untrusted baseline by default',t=>{
 const {dir,vendor,audit,done}=prepare('o2-main-reject');t.after(done);
 fs.appendFileSync(path.join(vendor,'task-state.mjs'),'\n');
 const beforeTree=treeHash(vendor),beforeVersion=fs.readFileSync(path.join(vendor,'VERSION.json'));
 const result=run(dir,['--audit',audit]);
 assert.notEqual(result.status,0,result.stdout||result.stderr);
 assert.equal(result.output.status,'rejected');
 assert.equal(result.output.reason,'baseline-invalid');
 assert.equal(result.output.reviewRequired,true);
 assert.equal(result.output.auditEntry.decision,'reject');
 assert.equal(treeHash(vendor),beforeTree);
 assert.deepEqual(fs.readFileSync(path.join(vendor,'VERSION.json')),beforeVersion);
 assert.deepEqual(leftovers(dir),[]);
 const row=auditRows(audit).at(-1);
 assert.equal(row.decision,'reject');
 assert.equal(row.backup,null);
});

test('S1-O2 explicit untrusted acceptance backs up the old tree before replacement',t=>{
 const {dir,vendor,audit,done}=prepare('o2-main-accept');t.after(done);
 fs.appendFileSync(path.join(vendor,'task-state.mjs'),'\n');
 const oldTree=treeHash(vendor);
 const result=run(dir,['--audit',audit,'--accept-untrusted-baseline']);
 assert.equal(result.status,0,result.stderr);
 assert.equal(result.output.noop,false);
 assert.equal(result.output.reviewRequired,true);
 assert.match(result.output.oldTreeHash,/^[a-f0-9]{64}$/);
 assert.equal(result.output.auditEntry.backup,result.output.backup);
 assert.match(result.output.backup,/vendor-backup-/);
 const row=auditRows(audit).at(-1);
 assert.equal(row.decision,'replace');
 assert.equal(row.oldTreeHash,oldTree);
 assert.ok(row.backup&&path.isAbsolute(row.backup));
 assert.equal(treeHash(row.backup),oldTree);
 assert.equal(treeHash(vendor),result.output.candidateTreeHash);
 assert.deepEqual(leftovers(dir),[]);
});

