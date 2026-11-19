import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {run} from '../../deploy/plugin-p1/check.mjs';
const repo=path.resolve(import.meta.dirname,'../..');
const all=JSON.parse(fs.readFileSync(path.join(repo,'deploy/plugin-p1/must-clear.json')));
const item=all.find(row=>row.reason==='HOST_RANGE_REQUIRED');
test('review3 删除清单项、改为不存在路径、原样移动与真正修复',t=>{
  const top=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework3/fixtures'));
  fs.mkdirSync(top,{recursive:true});
  const root=fs.mkdtempSync(path.join(top,'clear-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const target=path.join(root,item.file);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.copyFileSync(path.join(repo,item.file),target);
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
  assert.equal(check(rest).exit,0);
  fs.writeFileSync(target,'{"requirements":{"paseo":">=0.16.2 <0.17.0"}}');
  assert.equal(check(rest).exit,0);
});
