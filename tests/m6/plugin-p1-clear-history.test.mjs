import {copyProductContract} from './fixtures/plugin-p1-product-contract.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {run} from '../../deploy/plugin-p1/check.mjs';
const repo=path.resolve(import.meta.dirname,'../..');
const all=JSON.parse(execFileSync('git',['show','be4ce9606070950253721b69c925c7be68a4493e:deploy/plugin-p1/must-clear.json'],{cwd:repo}));
const item=all.find(row=>row.reason==='HOST_RANGE_REQUIRED');
test('review3 删除清单项、改为不存在路径、原样移动与真正修复',t=>{
  const top=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework3/fixtures'));
  fs.mkdirSync(top,{recursive:true});
  const root=fs.mkdtempSync(path.join(top,'clear-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  copyProductContract(root, 'S2');
  const target=path.join(root,item.file);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,execFileSync('git',['cat-file','blob','f2f4dc84505376a8ec5d8b816db1a6182909a990:'+item.file],{cwd:repo}));
  fs.writeFileSync(path.join(path.dirname(target),'index.server.ts'),'export {};');
  const rest=all.filter(row=>row!==item);
  const check=entries=>run(root,'S2',{entries});
  for(const list of [rest,[...rest,{...item,file:item.file+'.missing'}]]){
    const r=check(list);
    assert.ok(r.findings.some(v=>v.reason==='LIVE_MUST_CLEAR_REMOVED'&&v.file===item.file));
  }
  fs.renameSync(target,target+'.moved');
  assert.ok(check(rest).findings.some(v=>v.reason==='LIVE_MUST_CLEAR_REMOVED'&&v.file===item.file+'.moved'));
  fs.unlinkSync(target+'.moved');
  const deleted=check(rest);
  assert.equal(deleted.exit,1);
  assert.deepEqual(deleted.findings.map(row=>row.reason),['INVALID_VERSION_CONTRACT']);
  fs.writeFileSync(target,'{"requirements":{"paseo":">=0.16.2 <0.17.0"}}');
  assert.equal(check(rest).exit,0);
});

test('自加 同路径另一历史字节版本改名且原 site 仍在',t=>{
  const top=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework3/fixtures'));
  fs.mkdirSync(top,{recursive:true});
  const root=fs.mkdtempSync(path.join(top,'older-rename-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const original='stage/terminal-chat/sdk-artifact.mjs',moved='stage/terminal-chat/renamed-artifact.mjs';
  fs.mkdirSync(path.dirname(path.join(root,moved)),{recursive:true});
  fs.writeFileSync(path.join(root,moved),execFileSync('git',['cat-file','blob','c03b173^:'+original],{cwd:repo}));
  const r=run(root,'S2',{entries:all.filter(row=>row.file!==original)});
  assert.ok(r.findings.some(f=>f.reason==='LIVE_MUST_CLEAR_REMOVED'&&f.file===moved));
});

test('review4 同字节改名且清零条目被删时优先报告原点',t=>{
  const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework4/fixtures'));
  fs.mkdirSync(parent,{recursive:true});
  const root=fs.mkdtempSync(path.join(parent,'candidate-rename-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file='stage/terminal-chat/vendor-version.mjs';
  const moved='stage/terminal-chat/renamed-version.mjs';
  fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
  fs.writeFileSync(path.join(root,moved),execFileSync('git',['cat-file','blob','e1c37c7:'+file],{cwd:repo}));
  fs.mkdirSync(path.join(root,'deploy'));
  fs.writeFileSync(path.join(root,'deploy/candidate-manifest.json'),JSON.stringify({files:{'vendor-version.mjs':{}}}));
  const r=run(root,'S2',{entries:all.filter(e=>e.file!==file)});
  assert.ok(r.findings.some(f=>f.reason==='LIVE_MUST_CLEAR_REMOVED' && f.file===moved && f.original===file));
});
