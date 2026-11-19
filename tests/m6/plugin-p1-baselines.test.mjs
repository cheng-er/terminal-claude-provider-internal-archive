import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {run} from '../../deploy/plugin-p1/check.mjs';

const repo=path.resolve(import.meta.dirname,'../..');
const plugin='stage/terminal-chat/';
function fixture(t) {
  const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework2/fixtures'));
  fs.mkdirSync(parent,{recursive:true});
  const root=fs.mkdtempSync(path.join(parent,'scope-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  function write(name,bytes) {
    const file=path.join(root,plugin,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,bytes);
  }
  function fromGit(ref,name) {
    const bytes=execFileSync('git',['cat-file','blob',ref+':'+plugin+name],{cwd:repo,windowsHide:true});
    write(name,bytes);
    return bytes;
  }
  return {root,write,fromGit};
}

for(const ref of ['7eaff84','b64b9ca','f2f4dc8']) {
  test('返工2 同路径 Git blob、单字节改动、还原和移动 '+ref,t=>{
    const {root,write,fromGit}=fixture(t);
    const file='bridge.mjs',bytes=fromGit(ref,file);
    const scan=()=>run(root,'S5');
    const full=run(root,'S5',{historical:true}).findings;
    assert.ok(full.length>0);
    assert.equal(scan().exit,0);
    write(file,Buffer.concat([bytes,Buffer.from(' ')]));
    assert.deepEqual(scan().findings,full);
    write(file,bytes);
    assert.equal(scan().exit,0);
    write('moved/'+file,bytes);
    const moved=scan().findings;
    assert.equal(moved.length,full.length);
    assert.ok(moved.every(row=>row.file===plugin+'moved/'+file));
  });
}

test('返工2 旧清单向新增模块传播版本来源，到期及清除分别报告',t=>{
  const {root,write,fromGit}=fixture(t);
  fromGit('f2f4dc8','paseo-plugin.json');
  assert.equal(run(root,'S2').exit,0);
  const due=run(root,'S2',{phase:'T3'});
  assert.ok(due.findings.some(row=>row.deadline==='T3' && row.reason==='HOST_RANGE_REQUIRED'));
  write('server/new.ts',"import manifest from '../paseo-plugin.json';export const host=manifest.requirements.paseo;");
  const findings=run(root,'S2').findings;
  assert.ok(findings.length && findings.every(row=>row.file===plugin+'server/new.ts'));
  write('paseo-plugin.json','{"requirements":{"paseo":">=0.16.2 <0.17.0"}}');
  assert.ok(run(root,'S2',{phase:'T3'}).notices.some(row=>row.file===plugin+'paseo-plugin.json'));
});

test('返工2 新模块使用来自未改旧模块的异常类型',t=>{
  const {root,write,fromGit}=fixture(t);
  fromGit('f2f4dc8','takeover.mjs');
  write('index.server.ts',"import {StaleEpochError as E} from './takeover.mjs';export const run=()=>{const raw=new E();return raw.message;};");
  const result=run(root,'S3');
  assert.equal(result.exit,1);
  assert.ok(result.findings.length && result.findings.every(row=>row.file===plugin+'index.server.ts'));
});
