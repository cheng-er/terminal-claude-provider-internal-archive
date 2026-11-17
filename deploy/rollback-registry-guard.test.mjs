import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {tree} from './engine.mjs';
import {sha} from './platform.mjs';
import {fixture} from './test-support.mjs';

const guard=path.join(import.meta.dirname,'rollback-registry-guard.mjs');
const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
function setup(t){
  const spec=fixture(t), cycle=spec.rehearsalRoot;
  fs.mkdirSync(spec.evidence,{recursive:true});
  const specFile=path.join(cycle,'spec.json'),names=path.join(cycle,'names.json');
  write(specFile,spec);
  write(names,[]);
  const runtime=path.join(spec.registry,'terminal-chat-runtime.json');
  fs.writeFileSync(runtime,'before');
  const b=tree(spec.registry);
  write(path.join(spec.evidence,'paused-baseline.json'),{
    version:1,fingerprint:sha(JSON.stringify(spec)),snapshot:{registry:b}
  });
  const call=mode=>{
    const result=spawnSync(process.execPath,[guard,mode,'--rehearsal','--spec',specFile,'--names',names],{
      windowsHide:true,encoding:'utf8',timeout:12000,env:{...process.env,NODE_OPTIONS:''}
    });
    assert.equal(result.error,undefined);
    assert.ok(result.stdout.trim(),result.stderr);
    return {status:result.status,...JSON.parse(result.stdout)};
  };
  return {call,spec,b,runtime};
}

test('pre-apply registry baseline refuses unjournaled differences from the paused baseline',t=>{
  const {call,spec}=setup(t);
  const late=path.join(spec.registry,'late.json');
  fs.writeFileSync(late,'new outside the cycle');
  const result=call('save');
  assert.equal(result.status,72);
  assert.deepEqual(result.differences,[{
    path:'late.json',change:'added',expectedSha256:null,currentSha256:sha('new outside the cycle')
  }]);
  assert.equal(fs.existsSync(path.join(spec.evidence,'pre-apply-registry.json')),false);
  assert.equal(fs.readFileSync(late,'utf8'),'new outside the cycle');
});

test('rollback gate requires an exact journal SHA even for a path owned by deploy',t=>{
  const {call,spec,b,runtime}=setup(t);
  assert.equal(call('save').status,0);
  const transactionId=randomUUID();
  write(path.join(spec.evidence,'transaction.json'),{
    version:1,phase:'apply',status:'interrupted',transactionId,
    specHash:sha(JSON.stringify(spec,null,2)+'\n'),originalRegistry:b,
    ops:[{file:runtime,before:sha('before'),after:sha('owned replacement'),status:'prepared'}]
  });
  for(const input of ['before','owned replacement']){
    fs.writeFileSync(runtime,input);
    assert.equal(call('check').status,0);
  }
  fs.writeFileSync(runtime,'outside replacement');
  const result=call('check');
  assert.equal(result.status,72);
  assert.equal(result.transactionId,transactionId);
  assert.deepEqual(result.differences,[{
    path:'terminal-chat-runtime.json',change:'modified',
    expectedSha256:sha('before'),currentSha256:sha('outside replacement')
  }]);
  assert.equal(fs.readFileSync(runtime,'utf8'),'outside replacement');
});
