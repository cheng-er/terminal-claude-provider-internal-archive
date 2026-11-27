import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {atomicJson,writeRegistration} from '../../stage/terminal-chat/registration.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {exportSnapshot,MIGRATION_COMPONENT_PINS} from '../../stage/terminal-chat/native-migration-export.mjs';
import {createFixture,cleanupFixtures,reviewFieldBoundary} from '../helpers/m6-migration-rehearsal.mjs';

test('0.17.4 field review accepts matching components and rejects each tampered component',()=>{
 const o=createFixture(1),file=o.records[0],review=reviewFieldBoundary(o,file);
 const dir=o.sourceRoot,put=(name,value)=>fs.writeFileSync(path.join(dir,name),JSON.stringify(value));
 put('review.json',review);
 const manifest={v:1,productVersion:'0.17.4',registry:'registry',agents:'agents',timelines:{},transcriptMap:{},fieldReviews:{'agent-1':'review.json'}};
 put('snapshot.json',manifest);fs.mkdirSync(path.join(dir,'registry'));put('registry/bindings.json',{v:1,bindings:{},history:[]});
 const options={snapshotRoot:dir,snapshotManifest:path.join(dir,'snapshot.json'),candidate:o.candidateFile,version:o.versionFile,config:o.configFile};
 const accepted=exportSnapshot(options);
 assert.ok(!accepted.issues.some(i=>i.code==='INVALID_FIELD_REVIEW'),JSON.stringify(accepted.issues));
 assert.equal(accepted.fieldReviews[0].reviewRef,'review.json');
 for(const [component,digest] of Object.entries(review.componentHashes)){
  review.componentHashes[component]='0'.repeat(64);put('review.json',review);
  const result=exportSnapshot(options);
  assert.equal(result.offlineChecksPassed,false);
  assert.ok(result.issues.some(i=>i.code==='INVALID_FIELD_REVIEW'),component);
  review.componentHashes[component]=digest;
 }
 review.productVersion='0.17.3';put('review.json',review);
 assert.ok(exportSnapshot(options).issues.some(i=>i.code==='INVALID_FIELD_REVIEW'));
 review.productVersion='0.17.4';put('review.json',review);
 put('snapshot.json',{...manifest,productVersion:'0.17.3'});put('version.json',{version:'0.17.3'});
 const mismatched=exportSnapshot(options);
 assert.ok(mismatched.issues.some(i=>i.code==='FIELD_REVIEW_VERSION_MISMATCH'),JSON.stringify(mismatched.issues));
});
