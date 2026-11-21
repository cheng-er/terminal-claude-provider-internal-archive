import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const source=path.resolve('deploy/plugin-migration-quiesce-steps.mjs');
const testFiles=['tests/m6/plugin-p1-mg3a-quiesce.test.mjs','tests/m6/plugin-p1-mg3a-objects.test.mjs'];
const original=fs.readFileSync(source,'utf8');
const mutants=[
  ["kinds.some(k=>k!=='coordinator'&&counts[k])","false","writer inventory checks both roots and rejects every non-coordinator"],
  ["fail('COORDINATOR_STOP_TIMEOUT')","return done()","writer guard COORDINATOR_STOP_TIMEOUT"],
  ["if((Array.isArray(gate.active)?gate.active.length:gate.active)||gate.safe!==true)","if(gate.safe!==true)","snapshot guard REGISTRY_ACTIVE_OR_UNSAFE"],
  ["if((await deps.classify(spec)).blocking)","if(false)","snapshot guard MAINTENANCE_DATA_BLOCKING"],
  ["migrationReviewHash(all)!==reviewedInputs(spec).providers||","false||","provider requires reviewed semantics and desired bridge"],
  ["if(method==='rollback'&&name==='clear-provider-override')","if(false)","provider preserves sibling bytes, detects drift and requires stopped rollback"]
];
for(const [oldValue,newValue,expected] of mutants){
  assert.equal(original.split(oldValue).length,2);
  try{
    fs.writeFileSync(source,original.replace(oldValue,newValue));
    const result=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-concurrency=1',...testFiles],{encoding:'utf8',windowsHide:true});
    if(result.error)throw result.error;
    const failed=Array.from(result.stdout.matchAll(/^not ok \d+ - (.+)$/gm),m=>m[1].trim());
    assert.equal(result.status,1,result.stderr);
    assert.deepEqual(failed,[expected],result.stdout);
    console.log('detected',expected);
  }finally{fs.writeFileSync(source,original);}
}
