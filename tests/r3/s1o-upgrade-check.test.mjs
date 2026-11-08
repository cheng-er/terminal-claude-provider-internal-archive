import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureRoot,workDir,cleanup,writeVendor,treeHash,writeConvergenceProof,writeMinimalAsar} from '../fixtures/s1o/vendor-fixture.mjs';
import {sutRoot} from '../fixtures/s1o/sut.mjs';

const {root:product}=sutRoot();
const tool=path.join(product,'tools','upgrade-check.mjs');
const metadata=path.join(fixtureRoot,'install-metadata.json');
const logs=name=>path.join(fixtureRoot,'logs',name);

function check(args){
 const result=spawnSync(process.execPath,[tool,...args],{encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024});
 assert.equal(result.status,0,result.stderr||result.stdout);
 return JSON.parse(result.stdout);
}
function work(label){
 const dir=workDir(label);
 return {dir,done:()=>cleanup(dir)};
}
function makeVendor(dir,options={}){
 const vendor=path.join(dir,'product','vendor');
 writeVendor(vendor,options);
 return {vendor,sut:path.dirname(vendor)};
}
function proofArgs(vendor,proof){
 return ['--vendor',vendor,'--sut',path.dirname(vendor),'--install-metadata',metadata,'--logs',logs('current'),'--proof',proof,'--now','2026-11-06T01:00:00.000Z'];
}
function writeProof(dir,vendor,options={}){
 return writeConvergenceProof(dir,{sutHash:treeHash(path.dirname(vendor)),vendorHash:treeHash(vendor),...options});
}

test('S1-O1 current running observation and a complete convergence proof are reported',t=>{
 const {dir,done}=work('o1-current');t.after(done);
 const {vendor,sut}=makeVendor(dir);
 const proof=writeProof(dir,vendor).file;
 const result=check(proofArgs(vendor,proof));
 assert.equal(result.installed.status,'ok');
 assert.equal(result.installed.version,'0.15.2');
 assert.equal(result.installed.fingerprint,'a'.repeat(64));
 assert.equal(result.running.status,'current');
 assert.equal(result.running.version,'0.15.2');
 assert.equal(result.running.fingerprint,'unknown');
 assert.equal(result.validated.status,'validated');
 assert.equal(result.validated.version,'0.15.2');
 assert.equal(result.validated.fingerprint,treeHash(vendor));
 assert.equal(result.validated.sutHash,treeHash(sut));
 assert.deepEqual(result.validated.proof.errors,[]);
 assert.match(result.dedupKey,/^[a-f0-9]{64}$/);
});

test('S1-O1 only a passed convergence proof can validate; aliases and local manifests do not',t=>{
 const {dir,done}=work('o1-proof');t.after(done);
 const {vendor}=makeVendor(dir);
 const noProof=check(['--vendor',vendor,'--install-metadata',metadata,'--logs',logs('current'),'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(noProof.validated.status,'unverified');
 assert.equal(noProof.validated.version,'0.15.2');
 assert.equal(noProof.validated.proof,null);
 const forged=path.join(dir,'forged.json');
 fs.writeFileSync(forged,JSON.stringify({version:'0.15.2',fingerprint:treeHash(vendor),status:'validated'}));
 const alias=check(proofArgs(vendor,forged));
 assert.equal(alias.validated.status,'unverified');
 assert.ok(alias.validated.proof.errors.includes('proof-not-convergence'));
 const statusOnly=path.join(dir,'status-only.json');
 fs.writeFileSync(statusOnly,JSON.stringify({status:'passed',vendorHash:treeHash(vendor)}));
 const statusResult=check(proofArgs(vendor,statusOnly));
 assert.equal(statusResult.validated.status,'unverified');
 assert.ok(statusResult.validated.proof.errors.includes('proof-not-convergence'));
 const local=path.join(dir,'known-fail-manifest.json');
 fs.writeFileSync(local,JSON.stringify({
  schemaVersion:1,profile:'known-fail',suite:'unit',exitCode:0,counts:{tests:1,pass:1,fail:0,skip:0},
  validation:{ok:true},cleanup:{ok:true},beforeHash:treeHash(path.dirname(vendor)),afterHash:treeHash(path.dirname(vendor)),
  versions:{paseoValidated:'0.15.2',vendorHash:treeHash(vendor)},finishedAt:'2026-11-06T00:00:00.000Z',
 }));
 const localResult=check(proofArgs(vendor,local));
 assert.equal(localResult.validated.status,'unverified');
 assert.ok(localResult.validated.proof.errors.includes('proof-not-convergence'));
});

test('S1-O1 a proof for another SUT or a changed manifest is unverified',t=>{
 const {dir,done}=work('o1-proof-identity');t.after(done);
 const {vendor}=makeVendor(dir);
 const other=writeProof(dir,vendor,{candidateHash:'f'.repeat(64)});
 const otherResult=check(proofArgs(vendor,other.file));
 assert.equal(otherResult.validated.status,'unverified');
 assert.ok(otherResult.validated.proof.errors.includes('proof-candidate-sut-mismatch'));
 const changed=writeProof(path.join(dir,'changed'),vendor);
 fs.appendFileSync(changed.records[0].manifest,'\n');
 const changedResult=check(proofArgs(vendor,changed.file));
 assert.equal(changedResult.validated.status,'unverified');
 assert.ok(changedResult.validated.proof.errors.includes('proof-manifest-hash-mismatch'));
 const zero=writeProof(path.join(dir,'zero'),vendor,{mutateManifest:(manifest,phase,profile)=>{
  if(phase==='candidate'&&profile==='self')manifest.counts={tests:1,pass:0,fail:0,skip:1};
 }});
 const zeroResult=check(proofArgs(vendor,zero.file));
 assert.equal(zeroResult.validated.status,'unverified');
 assert.ok(zeroResult.validated.proof.errors.includes('proof-counts-invalid'));
});

test('S1-O1 --sut must equal the vendor parent after realpath comparison',t=>{
 const {dir,done}=work('o1-sut-mismatch');t.after(done);
 const {vendor}=makeVendor(dir);
 const other=path.join(dir,'OtherProduct');fs.mkdirSync(other);fs.writeFileSync(path.join(other,'marker.txt'),'other\n');
 const proof=writeConvergenceProof(path.join(dir,'other-proof'),{
  sutHash:treeHash(other),vendorHash:treeHash(vendor),
 }).file;
 const result=check(['--vendor',vendor,'--sut',other,'--install-metadata',metadata,'--logs',logs('current'),'--proof',proof,'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(result.validated.status,'unverified');
 assert.ok(result.validated.errors.includes('sut-vendor-mismatch'));
});

test('S1-O1 unknown running state when no observation exists',t=>{
 const {dir,done}=work('o1-unknown');t.after(done);
 const {vendor}=makeVendor(dir);
 const empty=path.join(dir,'logs');fs.mkdirSync(empty);
 const result=check(['--vendor',vendor,'--install-metadata',metadata,'--logs',empty,'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(result.running.status,'unknown');
 assert.equal(result.running.version,null);
 assert.equal(result.running.fingerprint,'unknown');
 assert.equal(result.running.sourceTime,null);
});

test('S1-O1 stale observation is stale, not current',t=>{
 const {dir,done}=work('o1-stale');t.after(done);
 const {vendor}=makeVendor(dir);
 const result=check(['--vendor',vendor,'--install-metadata',metadata,'--logs',logs('stale'),'--now','2026-11-06T00:00:00.000Z']);
 assert.equal(result.running.status,'stale');
 assert.equal(result.running.version,'0.15.1');
 assert.equal(result.running.fingerprint,'unknown');
});

test('S1-O1 mismatch observation is not treated as a match',t=>{
 const {dir,done}=work('o1-mismatch');t.after(done);
 const {vendor}=makeVendor(dir);
 const result=check(['--vendor',vendor,'--install-metadata',metadata,'--logs',logs('mismatch'),'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(result.running.status,'mismatch');
 assert.equal(result.running.version,'0.15.3');
 assert.equal(result.running.event,'vendor-version-mismatch');
});

test('S1-O1 unavailable observation stays unknown',t=>{
 const {dir,done}=work('o1-unavailable');t.after(done);
 const {vendor}=makeVendor(dir);
 const result=check(['--vendor',vendor,'--install-metadata',metadata,'--logs',logs('unavailable'),'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(result.running.status,'unknown');
 assert.equal(result.running.version,null);
});

test('S1-O1 installed is unknown when the ASAR cannot be read',t=>{
 const {dir,done}=work('o1-installed');t.after(done);
 const {vendor}=makeVendor(dir);
 const result=check(['--vendor',vendor,'--asar',path.join(dir,'missing.asar'),'--logs',logs('current'),'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(result.installed.status,'unknown');
 assert.equal(result.installed.version,null);
 assert.equal(result.installed.fingerprint,'unknown');
});

test('S1-O1 installed reads a minimal ASAR and verifies entry integrity',t=>{
 const {dir,done}=work('o1-asar');t.after(done);
 const {vendor}=makeVendor(dir);
 const asar=path.join(dir,'fixture.asar'),info=writeMinimalAsar(asar,{version:'9.9.9'});
 const result=check(['--vendor',vendor,'--asar',asar,'--logs',logs('current'),'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(result.installed.status,'ok');
 assert.equal(result.installed.version,'9.9.9');
 assert.equal(result.installed.fingerprint,info.fingerprint);
 assert.equal(result.installed.integrity,'verified');
});

test('S1-O1 ASAR header size and integrity mismatches are not reported ok',t=>{
 const {dir,done}=work('o1-asar-bad');t.after(done);
 const {vendor}=makeVendor(dir);
 const shifted=path.join(dir,'shifted.asar');writeMinimalAsar(shifted,{headerDelta:4});
 const shiftedResult=check(['--vendor',vendor,'--asar',shifted,'--logs',logs('current'),'--now','2026-11-06T01:00:00.000Z']);
 assert.notEqual(shiftedResult.installed.status,'ok');
 const tampered=path.join(dir,'tampered.asar');writeMinimalAsar(tampered,{tamperEntry:'node_modules/@getpaseo/client/dist/index.js'});
 const tamperedResult=check(['--vendor',vendor,'--asar',tampered,'--logs',logs('current'),'--now','2026-11-06T01:00:00.000Z']);
 assert.notEqual(tamperedResult.installed.status,'ok');
 assert.equal(tamperedResult.installed.integrity,'mismatch');
});

test('S1-O1 dedupKey uses version and content fingerprint only, not freshness status',t=>{
 const {dir,done}=work('o1-dedup');t.after(done);
 const {vendor}=makeVendor(dir);
 const current=check(['--vendor',vendor,'--install-metadata',metadata,'--logs',logs('current'),'--now','2026-11-06T01:00:00.000Z']);
 const stale=check(['--vendor',vendor,'--install-metadata',metadata,'--logs',logs('current'),'--now','2026-11-07T02:00:00.000Z']);
 assert.equal(current.running.status,'current');
 assert.equal(stale.running.status,'stale');
 assert.equal(current.dedupKey,stale.dedupKey);
 const changed=path.join(dir,'changed-product','vendor');writeVendor(changed,{content:'export const marker = "changed";\n'});
 const newContent=check(['--vendor',changed,'--install-metadata',metadata,'--logs',logs('current'),'--now','2026-11-06T01:00:00.000Z']);
 assert.notEqual(current.dedupKey,newContent.dedupKey);
});

test('S1-O1 reminded keys persist outside the product tree and are not repeated',t=>{
 const {dir,done}=work('o1-reminders');t.after(done);
 const {vendor}=makeVendor(dir);
 const auditDir=path.join(dir,'audit');
 const first=check(['--vendor',vendor,'--install-metadata',metadata,'--logs',logs('current'),'--audit-dir',auditDir,'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(first.reminder.reminded,false);
 assert.equal(first.reminder.recorded,true);
 const file=first.reminder.file;
 assert.ok(fs.existsSync(file));
 const before=fs.readFileSync(file);
 const second=check(['--vendor',vendor,'--install-metadata',metadata,'--logs',logs('current'),'--audit-dir',auditDir,'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(second.reminder.reminded,true);
 assert.equal(second.reminder.recorded,false);
 assert.deepEqual(fs.readFileSync(file),before);
 const changed=path.join(dir,'changed-product','vendor');writeVendor(changed,{content:'export const marker = "changed";\n'});
 const third=check(['--vendor',changed,'--install-metadata',metadata,'--logs',logs('current'),'--audit-dir',auditDir,'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(third.reminder.reminded,false);
 assert.equal(third.reminder.recorded,true);
 assert.notEqual(third.dedupKey,first.dedupKey);
});

test('S1-O1 checker leaves every input byte unchanged',t=>{
 const {dir,done}=work('o1-readonly');t.after(done);
 const {vendor}=makeVendor(dir);
 fs.cpSync(metadata,path.join(dir,'install-metadata.json'));
 fs.cpSync(logs('current'),path.join(dir,'logs'),{recursive:true});
 const before=treeHash(dir);
 check(['--vendor',vendor,'--install-metadata',path.join(dir,'install-metadata.json'),'--logs',path.join(dir,'logs'),'--now','2026-11-06T01:00:00.000Z']);
 assert.equal(treeHash(dir),before);
});
