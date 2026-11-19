import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import {run} from '../../deploy/plugin-p1/check.mjs';
const repo=path.resolve(import.meta.dirname,'../..');
function fixture(t){
  const top=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework3/fixtures'));
  fs.mkdirSync(top,{recursive:true});const root=fs.mkdtempSync(path.join(top,'entry-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const write=(f,s)=>{const file=path.join(root,f);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,s);};
  return {root,write};
}
test('review3 deploy 必须先运行 build-sdk --check 并保留拒绝码',t=>{
  const {root,write}=fixture(t);
  write('deploy/run-tests.mjs',fs.readFileSync(path.join(repo,'deploy/run-tests.mjs')));
  write('deploy/check-plugin-p1.mjs','process.exitCode=0;');
  write('stage/terminal-chat/tools/build-sdk.mjs',"process.exitCode=JSON.stringify(process.argv.slice(2))==='[\"--check\"]'?51:52;");
  const env={...process.env,M6_D1_TEST_SCRATCH:root};delete env.NODE_TEST_CONTEXT;
  const r=spawnSync(process.execPath,['deploy/run-tests.mjs'],{cwd:root,env,encoding:'utf8'});
  assert.equal(r.status,51,r.stdout+r.stderr);
});
test('review3 固定 loader 缺失退出 2',t=>{
  const {root,write}=fixture(t);
  write('stage/terminal-chat/sdk.mjs','export {};');
  const r=run(root,'S1');
  assert.equal(r.exit,2);assert.ok(r.findings.some(f=>f.reason==='MISSING_SDK_LOADER'));
});
test('review3 删除 logging 并同步候选清单仍会报告丢失依赖',t=>{
  const {root,write}=fixture(t);
  write('stage/terminal-chat/bridge.mjs',"import './logging.mjs';");
  write('deploy/candidate-manifest.json','{"files":{"bridge.mjs":"fixture"}}');
  const r=run(root,'A1');
  assert.ok(r.findings.some(f=>f.reason==='MISSING_DEPENDENCY' && f.file.endsWith('/logging.mjs')));
});
