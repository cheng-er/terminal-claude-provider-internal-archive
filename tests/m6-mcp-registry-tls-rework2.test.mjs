import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {writeEvidence} from './m6-mcp-registry-tls-fixtures.mjs';

test('R2a every key generation path rechecks the current protected keyRoot before OpenSSL',async t=>{
 const spawned=spawnSync(process.execPath,[path.resolve('tests/m6-mcp-registry-tls-rework2-child.mjs')],{env:{...process.env,M6_TLS_SHORT_ROOT:'1'},encoding:'utf8',timeout:60000,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let output;try{output=JSON.parse(spawned.stdout);}catch{output={parse:false,stdout:String(spawned.stdout).slice(0,300),stderr:String(spawned.stderr).slice(0,300)};}
 writeEvidence(process.env.M6_REWORK3_RED==='1'?'rework3-r2b-red.json':'rework3-r2b-green.json',{exit:spawned.status,signal:spawned.signal,output});
 t.diagnostic(`child exit=${spawned.status} signal=${spawned.signal}`);
 assert.equal(spawned.status,0,`R2a child failed: ${JSON.stringify(output)}`);
 assert.equal(output.fatal,undefined,`R2a child fatal: ${JSON.stringify(output.fatal)}`);
 assert.equal(output.cases?.length,3);
 for(const row of output.cases)await t.test(`${row.name} rejects before OpenSSL and writes no key`,()=>{assert.equal(row.code,'M6_TLS_KEY_ROOT_UNPROTECTED');assert.equal(row.keyoutCalls,0);});
 await t.test('reparse root rejects before OpenSSL and writes no key',()=>{assert.equal(output.reparse?.code,'M6_TLS_KEY_ROOT_UNPROTECTED');assert.equal(output.reparse?.keyoutCalls,0);});
 await t.test('normal CA/leaf/key generation after ACL restore still succeeds',()=>{assert.equal(output.normal?.ok,true);assert.ok(output.normal?.keyoutCalls>=3);});
 await t.test('all executed OpenSSL keyouts saw a currently protected parent',()=>{assert.ok(output.keyouts?.length>=3);assert.ok(output.keyouts.every(row=>row.secure===true&&row.executed===true));});
 await t.test('reparse decoy stayed empty and no key copy was attempted',()=>{assert.equal(output.copyAttempts?.length,0);assert.deepEqual(output.decoy?.before,[]);assert.deepEqual(output.decoy?.after,[]);assert.equal(output.decoy?.containsKey,false);assert.equal(output.decoy?.copyAttempts,0);assert.equal(output.decoy?.junction?.isSymbolicLink,true);assert.equal(output.decoy?.junction?.isDirectory,false);});
 assert.equal(output.cleanup,true);
});
