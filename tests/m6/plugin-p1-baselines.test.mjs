import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {approvedFiles,blobId} from '../../deploy/plugin-p1/git-authority.mjs';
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

for(const ref of ['f2f4dc84505376a8ec5d8b816db1a6182909a990']) {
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
  assert.equal(run(root,'S3').exit,0,'返工3-裁定1 改期望：内部传播');
  write('index.server.ts',"import {StaleEpochError as E} from './takeover.mjs';export const run=()=>{const raw=new E();console.error(raw.message);};");
  const result=run(root,'S3');
  assert.equal(result.exit,1);
  assert.ok(result.findings.length && result.findings.every(row=>row.file===plugin+'index.server.ts'));
});

test('review3 回退旧版 bridge 整份检查',t=>{
  const {root,fromGit}=fixture(t);
  fromGit('b64b9ca','bridge.mjs');
  assert.ok(run(root,'S5').findings.length>0);
});

test('review3 同名短标签不能替换批准的 Git 对象',t=>{
  const {root}=fixture(t);
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true}).trim();
  git(root,'init','--quiet');
  const objects=git(repo,'rev-parse','--path-format=absolute','--git-path','objects');
  fs.writeFileSync(path.join(root,'.git/objects/info/alternates'),objects+'\n');
  git(root,'update-ref','refs/tags/f2f4dc8',git(repo,'rev-parse','b64b9ca^{commit}'));
  const name=plugin+'bridge.mjs';
  const before=execFileSync('git',['cat-file','blob','b64b9ca:'+name],{cwd:repo});
  const merged=execFileSync('git',['cat-file','blob','f2f4dc84505376a8ec5d8b816db1a6182909a990:'+name],{cwd:repo});
  const approved=approvedFiles(root).get(name);
  assert.ok(approved.has(blobId(merged)));assert.ok(!approved.has(blobId(before)));
});
