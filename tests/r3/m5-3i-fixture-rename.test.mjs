import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {renameFixtureSync,FIXTURE_RENAME_MAX_RETRIES,FIXTURE_RENAME_RETRY_MS} from './m5-3f-bridge-harness.mjs';
const records=[];
test('fixture rename retries EPERM then performs exactly one successful publish',()=>{
 let attempts=0,publishes=0;const retries=[],delays=[],error=Object.assign(Error('injected EPERM'),{code:'EPERM'});
 renameFixtureSync('from','to',{rename(){if(++attempts<=2)throw error;publishes++;},pause:ms=>delays.push(ms),onRetry:r=>retries.push(r)});
 assert.equal(attempts,3);assert.equal(publishes,1);assert.deepEqual(retries.map(r=>r.retry),[1,2]);assert.deepEqual(delays,[50,50]);records.push({case:'eventual publish',attempts,publishes,retries,delays});
});
test('fixture rename exhausts twenty retries and throws the original EPERM',()=>{
 let attempts=0;const retries=[],delays=[],error=Object.assign(Error('injected persistent EPERM'),{code:'EPERM'});
 assert.throws(()=>renameFixtureSync('from','to',{rename(){attempts++;throw error;},pause:ms=>delays.push(ms),onRetry:r=>retries.push(r)}),e=>e===error);
 assert.equal(FIXTURE_RENAME_MAX_RETRIES,20);assert.equal(FIXTURE_RENAME_RETRY_MS,50);assert.equal(attempts,21);assert.equal(retries.length,20);assert.deepEqual(retries.map(r=>r.retry),Array.from({length:20},(_,i)=>i+1));assert(delays.every(ms=>ms===50));records.push({case:'exhaustion',attempts,retries,delays,originalErrorRethrown:true});
});
test('fixture rename does not retry a different filesystem error',()=>{
 const error=Object.assign(Error('injected ENOENT'),{code:'ENOENT'});let attempts=0;
 assert.throws(()=>renameFixtureSync('from','to',{rename(){attempts++;throw error;},pause(){assert.fail('no pause');},onRetry(){assert.fail('no retry');}}),e=>e===error);assert.equal(attempts,1);records.push({case:'other error',attempts,originalErrorRethrown:true});
 fs.writeFileSync(path.join(process.env.M5_RUN_ROOT,'m5-3i-s1-rename-injection.json'),JSON.stringify(records,null,2));
});
