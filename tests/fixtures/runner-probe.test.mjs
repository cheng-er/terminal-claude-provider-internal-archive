import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
test('full runner controlled boundary fault',()=>{
 const root=process.env.M5_SOURCE_ROOT,sut=process.env.M5_SUT,run=process.env.M5_RUN_ROOT;
 assert(root.includes('cli-negative-factories'));assert(sut.startsWith(root+path.sep));assert(run.startsWith(root+path.sep));
 if(process.env.M5_CLI_FAULT==='mutation'){
  const env={...process.env};delete env.NODE_OPTIONS;
  const r=spawnSync(process.execPath,['--eval',"require('fs').appendFileSync(process.argv[1],'\\nS1T_SYNTHETIC_MUTATION\\n')",path.join(sut,'README.md')],{env,encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);
 }else if(process.env.M5_CLI_FAULT==='cleanup'){
  const target=path.join(run,'probe-target');fs.mkdirSync(target);fs.writeFileSync(path.join(target,'sentinel'),'retain');fs.symlinkSync(target,path.resolve(import.meta.dirname,'../..','s1t-probe-link'),'junction');
 }else throw Error('Explicit controlled fault required');
});
