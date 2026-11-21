import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createFixture,cleanupFixtures,rehearse,rollback,recover,acquireFixtureLock,sourceHashes,officialReloadRewrite} from './helpers/m6-migration-rehearsal.mjs';
test.after(cleanupFixtures);

const originals=o=>new Map(o.records.map(f=>[f,fs.readFileSync(f)]));
const equalOriginal=(o,before)=>{for(const [f,b]of before)assert.deepEqual(fs.readFileSync(f),b);};
const unchanged=(o,before)=>assert.deepEqual(sourceHashes(o),before);
test('official upsert preserves identity and every unrelated field, then rollback restores exact bytes',()=>{
 const o=createFixture(),before=originals(o),all=sourceHashes(o),result=rehearse(o);
 assert.equal(result.phase,'applied');assert.equal(result.verified,true);
 for(const f of o.records){const raw=JSON.parse(before.get(f).toString('utf8').replace(/^\uFEFF/,'')),next=JSON.parse(fs.readFileSync(f));assert.equal(next.id,raw.id);assert.ok(next.persistence.sessionId.startsWith('plugin:'));next.persistence=raw.persistence;assert.deepEqual(next,raw);}
 const restored=rollback(o);assert.equal(restored.phase,'rolled-back');equalOriginal(o,before);unchanged(o,all);
 assert.deepEqual(rollback(o),restored);assert.equal(rehearse(o).phase,'rolled-back');equalOriginal(o,before);
});
test('backup is complete and immutable before first source write',()=>{
 const o=createFixture(),before=originals(o);let checked=false;
 rehearse(o,{beforeWrites(manifest){checked=true;assert.equal(Object.keys(manifest.sourceFiles).length,Object.keys(sourceHashes(o)).length);for(const r of manifest.records)assert.deepEqual(fs.readFileSync(path.join(o.transactionRoot,r.backupRef)),before.get(path.join(o.sourceRoot,r.ref)));assert.ok(fs.existsSync(path.join(o.transactionRoot,'backups-complete.json')));}});
 assert.equal(checked,true);const backups=fs.readFileSync(path.join(o.transactionRoot,'manifest.json'));rollback(o);assert.deepEqual(fs.readFileSync(path.join(o.transactionRoot,'manifest.json')),backups);
});
test('incomplete backup refuses writes and can only recover as aborted before write',()=>{
 const o=createFixture(),all=sourceHashes(o);
 assert.throws(()=>rehearse(o,{failBackupAt:1}),/INJECTED_BACKUP_FAILURE/);unchanged(o,all);assert.equal(recover(o).phase,'aborted-before-write');unchanged(o,all);
});
test('source edit after backup blocks before any record write',()=>{
 const o=createFixture(),before=originals(o);
 assert.throws(()=>rehearse(o,{beforeWrites(){fs.appendFileSync(o.unmodifiedFile,'external');}}),/SOURCE_HASH_CONFLICT/);equalOriginal(o,before);
 assert.throws(()=>recover(o),/SOURCE_HASH_CONFLICT/);assert.ok(fs.readFileSync(o.unmodifiedFile,'utf8').endsWith('external'));
});
test('official atomic write failure reports error and retains original bytes',()=>{
 const o=createFixture(),all=sourceHashes(o);
 assert.throws(()=>rehearse(o,{failWriteAt:0}),/INJECTED_WRITE_FAILURE/);unchanged(o,all);assert.equal(recover(o).phase,'rolled-back');unchanged(o,all);
});
test('partial completion is recorded and all records roll back exactly',()=>{
 const o=createFixture(),before=originals(o),all=sourceHashes(o);
 assert.throws(()=>rehearse(o,{failWriteAt:1}),/INJECTED_WRITE_FAILURE/);
 assert.notDeepEqual(fs.readFileSync(o.records[0]),before.get(o.records[0]));assert.deepEqual(fs.readFileSync(o.records[1]),before.get(o.records[1]));
 assert.equal(recover(o).phase,'rolled-back');equalOriginal(o,before);unchanged(o,all);
});
test('real process exit after rename and before receipt is recovered from planned byte hashes',()=>{
 const o=createFixture(),before=originals(o),all=sourceHashes(o);
 const module=pathToFileURL(path.resolve('tests/helpers/m6-migration-rehearsal.mjs')).href;
 const child=spawnSync(process.execPath,['--input-type=module','-'],{encoding:'utf8',input:`import {rehearse} from ${JSON.stringify(module)};rehearse(${JSON.stringify(o)},{afterWriteBeforeReceipt(){process.exit(73);}});`});
 assert.equal(child.status,73,child.stderr);assert.ok(fs.existsSync(path.join(o.root,'.fixture-lock')));
 assert.equal(recover(o).phase,'rolled-back');equalOriginal(o,before);unchanged(o,all);
});
test('rollback detects external target edits before changing any record',()=>{
 const o=createFixture();rehearse(o);fs.appendFileSync(o.records[1],'external');const first=fs.readFileSync(o.records[0]),other=fs.readFileSync(o.records[1]);
 assert.throws(()=>rollback(o),/ROLLBACK_TARGET_CONFLICT/);assert.deepEqual(fs.readFileSync(o.records[0]),first);assert.deepEqual(fs.readFileSync(o.records[1]),other);
});
test('backup corruption blocks rollback without changing any source',()=>{
 const o=createFixture();rehearse(o);const manifest=JSON.parse(fs.readFileSync(path.join(o.transactionRoot,'manifest.json')));fs.appendFileSync(path.join(o.transactionRoot,manifest.records[0].backupRef),'corrupt');const current=sourceHashes(o);
 assert.throws(()=>rollback(o),/BACKUP_HASH_CONFLICT/);unchanged(o,current);
});
test('rollback interruption is recoverable and restores original bytes',()=>{
 const o=createFixture(),before=originals(o);rehearse(o);
 assert.throws(()=>rollback(o,{failRestoreAt:1}),/INJECTED_RESTORE_FAILURE/);assert.deepEqual(fs.readFileSync(o.records[0]),before.get(o.records[0]));
 assert.equal(recover(o).phase,'rolled-back');equalOriginal(o,before);
});
test('same-process and second-process concurrent rehearsals are rejected',()=>{
 const o=createFixture(),all=sourceHashes(o),release=acquireFixtureLock(o);
 try{assert.throws(()=>rehearse(o),/LOCK_BUSY/);
  const module=pathToFileURL(path.resolve('tests/helpers/m6-migration-rehearsal.mjs')).href;
  const child=spawnSync(process.execPath,['--input-type=module','-'],{encoding:'utf8',input:`import {rehearse} from ${JSON.stringify(module)};try{rehearse(${JSON.stringify(o)});process.exit(2);}catch(e){process.stdout.write(e.message);process.exit(e.message==='LOCK_BUSY'?0:3);}`});
  assert.equal(child.status,0,child.stderr);assert.equal(child.stdout,'LOCK_BUSY');assert.throws(()=>recover(o),/LOCK_BUSY/);
 }finally{release();}unchanged(o,all);
});
for(const [name,edit,pattern] of [
 ['missing owner marker',o=>fs.unlinkSync(o.ownershipFile),/OWNERSHIP_REQUIRED/],
 ['wrong ownership',o=>o.ownerToken='wrong',/OWNERSHIP_REQUIRED/],
 ['wrong fixture version',o=>fs.writeFileSync(o.versionFile,JSON.stringify({version:'0.15'})),/VERSION_MISMATCH/],
 ['outside record',o=>o.records[0]=path.resolve(o.root,'../outside.json'),/OUTSIDE_OWNED_ROOT/],
 ['legacy record path',o=>{const p=path.join(o.agentsRoot,'agent-1.json');fs.renameSync(o.records[0],p);o.records[0]=p;},/RELOCATION_FORBIDDEN/],
 ['duplicate target',o=>o.records[1]=o.records[0],/DUPLICATE_TARGET/],
])test(name+' refuses rehearsal',()=>{const o=createFixture();edit(o);assert.throws(()=>rehearse(o),pattern);});
test('post-reload official get and setTitle/upsert demonstrably discard unknown fields',()=>{
 const o=createFixture(),before=originals(o);rehearse(o);const result=officialReloadRewrite(o,o.records[0]);
 assert.equal(result.loadedUnknownField,false);assert.equal(result.persistedUnknownField,false);assert.equal(result.sameAgentId,true);
 assert.throws(()=>rollback(o),/ROLLBACK_TARGET_CONFLICT/);assert.ok(before.has(o.records[0]));
});
test('official loader rejects BOM record without overwriting source',()=>{
 const o=createFixture();fs.writeFileSync(o.records[0],Buffer.concat([Buffer.from('\uFEFF'),fs.readFileSync(o.records[0])]));const all=sourceHashes(o);
 assert.throws(()=>rehearse(o),/OFFICIAL_PARSE_FAILURE/);unchanged(o,all);assert.equal(recover(o).phase,'rolled-back');unchanged(o,all);
});
test('target source hash and candidate edits are rejected before the first write',()=>{
 for(const field of ['records','candidateFile']){const o=createFixture(),before=originals(o);assert.throws(()=>rehearse(o,{beforeWrites(){fs.appendFileSync(field==='records'?o.records[1]:o.candidateFile,' ');}}),/SOURCE_HASH_CONFLICT/);assert.deepEqual(fs.readFileSync(o.records[0]),before.get(o.records[0]));}
});
test('tampered backup manifest cannot authorize restore',()=>{
 const o=createFixture();rehearse(o);fs.appendFileSync(path.join(o.transactionRoot,'manifest.json'),' ');const current=sourceHashes(o);assert.throws(()=>rollback(o),/MANIFEST_HASH_CONFLICT/);unchanged(o,current);
});
test('junction inside an owned fixture is rejected before following it',()=>{
 const o=createFixture(),other=createFixture(),before=sourceHashes(other);fs.symlinkSync(other.sourceRoot,path.join(o.sourceRoot,'escape'),'junction');
 assert.throws(()=>rehearse(o),/SYMLINK_FORBIDDEN/);unchanged(other,before);
});
test('failure to persist an error preserves both causes and remains recoverable',()=>{
 const o=createFixture(),before=originals(o),rename=fs.renameSync;
 try{assert.throws(()=>rehearse(o,{afterWriteBeforeReceipt(){fs.renameSync=(a,b)=>{if(b===path.join(o.transactionRoot,'journal.json'))throw Error('JOURNAL_FAULT');return rename(a,b);};throw Error('WORK_FAULT');}}),error=>error instanceof AggregateError&&error.errors[0].message==='WORK_FAULT'&&error.errors[1].message==='JOURNAL_FAULT');}
 finally{fs.renameSync=rename;}
 assert.equal(recover(o).phase,'rolled-back');equalOriginal(o,before);
});
