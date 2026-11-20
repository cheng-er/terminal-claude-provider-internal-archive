import {copyProductContract} from './fixtures/plugin-p1-product-contract.mjs';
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

const approvedRef='f2f4dc84505376a8ec5d8b816db1a6182909a990';
const ownerFile='managed-owner.mjs';

test('返工1 调用链接在改动行，虽从旧行开始仍报告',t=>{
  const {root,write,fromGit}=fixture(t);
  const lines=fromGit(approvedRef,ownerFile).toString('utf8').split('\n');
  assert.match(lines[205],/^ +}\);/);
  lines[205]=lines[205].replace('});','}).respondToPermissionAndWait();');
  write(ownerFile,lines.join('\n'));
  assert.ok(run(root,'A2').findings.some(hit=>hit.file===plugin+ownerFile&&hit.reason==='PRIVATE_APPROVAL'));
});

test('返工1 只改旧违规调用的接收者行也报告',t=>{
  const {root,write,fromGit}=fixture(t);
  const file='bridge.mjs',bytes=fromGit(approvedRef,file).toString('utf8');
  const call=/([\w?.]+)\.respondToPermissionAndWait\(/;
  assert.match(bytes,call);
  write(file,bytes.replace(call,'$1\n  .respondToPermissionAndWait('));
  assert.ok(run(root,'A2').findings.some(hit=>hit.file===plugin+file&&hit.reason==='PRIVATE_APPROVAL'));
});

test('返工1 只改旧违规调用的回调体不报告该调用',t=>{
  const {root,write,fromGit}=fixture(t);
  const file='server/host-settings.ts',bytes=fromGit(approvedRef,file).toString('utf8');
  const call=/(console\.error\(\r?\n)([^\r\n]*)/;
  const match=call.exec(bytes);
  assert.ok(match);
  const line=bytes.slice(0,match.index).split('\n').length;
  write(file,bytes.replace(call,'$1    (()=>{return "synthetic";})(),'));
  assert.ok(!run(root,'S3').findings.some(hit=>hit.file===plugin+file&&hit.line===line));
});

test('返工1 纯删除 SDK 校验行后报告未改的 import 调用',t=>{
  const {root,write,fromGit}=fixture(t),file='tools/plugin-files/sdk.mjs';
  const bytes=fromGit(approvedRef,file).toString('utf8');
  for(const name of ['sdk/manifest.json','sdk-artifact.mjs','package-lock.json'])fromGit(approvedRef,name);
  assert.ok(bytes.includes('    readSdkArtifact({root, fresh: true});\n'));
  write(file,bytes.replace('    readSdkArtifact({root, fresh: true});\n',''));
  assert.ok(run(root,'S1').findings.some(hit=>hit.file===plugin+file&&hit.reason==='LOAD_BEFORE_VERIFY'));
});

test('返工1 删除另一个文件的导入后，报告未改的不可达模块',t=>{
  const {root,write,fromGit}=fixture(t);
  const bridge=fromGit(approvedRef,'bridge.mjs').toString('utf8');
  fromGit(approvedRef,'managed-bridge.mjs');
  assert.ok(!run(root,'UNCLASSIFIED_MODULE').findings.some(hit=>hit.file===plugin+'managed-bridge.mjs'));
  write('bridge.mjs',bridge.replace(/^import [^\n]*from '\.\/managed-bridge\.mjs';\r?\n/m,''));
  assert.ok(run(root,'UNCLASSIFIED_MODULE').findings.some(hit=>hit.file===plugin+'managed-bridge.mjs'));
});

function bridgeFixture(t) {
  const {root,write,fromGit}=fixture(t);
  const file='bridge.mjs',bytes=fromGit(approvedRef,file),lines=bytes.toString('utf8').split('\n');
  const full=run(root,'S5',{historical:true}).findings;
  const index=full[0].line-1;
  assert.match(lines[index],/^\s*\/\//);
  return {root,write,file,bytes,lines,full,index,save:()=>write(file,lines.join('\n')),scan:()=>run(root,'S5')};
}

test('T3a 旧文件尾部空白不报，改动的违规行应报',t=>{
  const {write,file,bytes,lines,index,save,scan}=bridgeFixture(t);
  assert.equal(scan().exit,0);
  write(file,Buffer.concat([bytes,Buffer.from(' ')]));
  assert.deepEqual(scan().findings,[]);
  lines[index]+=' changed';
  save();
  assert.deepEqual(scan().findings.map(hit=>hit.line),[index+1]);
  write(file,bytes);
  assert.equal(scan().exit,0);
});

test('T3a 改相邻行或插行后的旧违规行不报',t=>{
  const {lines,index,save,scan}=bridgeFixture(t);
  lines[index+1]+=' ';
  lines.splice(index,0,'');
  save();
  assert.deepEqual(scan().findings,[]);
});

test('T3a 在同文件剪切违规行到新位置只报新址',t=>{
  const {lines,index,save,scan}=bridgeFixture(t);
  const [line]=lines.splice(index,1);
  lines.splice(lines.length-1,0,line);
  save();
  assert.deepEqual(scan().findings.map(hit=>hit.line),[lines.length-1]);
});

test('T3a 旧文件添加违规代码则报新增行',t=>{
  const {root,lines,save}=bridgeFixture(t);
  lines.splice(lines.length-1,0,'eval("synthetic");');
  save();
  const hits=run(root,'S1').findings.filter(hit=>hit.file===plugin+'bridge.mjs');
  assert.ok(hits.some(hit=>hit.line===lines.length-1 && hit.reason==='RESTRICTED_PRIMITIVE'));
  assert.ok(hits.every(hit=>hit.line===lines.length-1));
});

test('T3a Git 物理行与 TS Unicode 换行的报告行分别计算',t=>{
  const {root,lines,save}=bridgeFixture(t);
  lines.splice(lines.length-1,0,'\u2028eval("synthetic");');
  save();
  const hits=run(root,'S1').findings.filter(hit=>hit.file===plugin+'bridge.mjs');
  assert.ok(hits.some(hit=>hit.line===lines.length&&hit.reason==='RESTRICTED_PRIMITIVE'));
});

test('T3a 复制到基线中不存在的路径仍整份检查',t=>{
  const {write,file,bytes,full,scan}=bridgeFixture(t);
  write('moved/'+file,bytes);
  const moved=scan().findings;
  assert.equal(moved.length,full.length);
  assert.ok(moved.every(row=>row.file===plugin+'moved/'+file));
});

const entries=JSON.parse(execFileSync('git',['show','be4ce9606070950253721b69c925c7be68a4493e:deploy/plugin-p1/must-clear.json'],{cwd:repo}));
const runWithHistory=(root,rule,options)=>run(root,rule,{...options,entries});

test('返工2 旧清单向新增模块传播版本来源，到期及清除分别报告',t=>{
  const run=runWithHistory;
  const {root,write,fromGit}=fixture(t);
  copyProductContract(root,'S2');
  const manifest=fromGit(approvedRef,'paseo-plugin.json').toString('utf8');
  function assertDue(line){
    const result=run(root,'S2');
    assert.equal(result.exit,1);
    assert.deepEqual(result.findings.map(row=>[row.file,row.reason,row.deadline,row.line]),
      [[plugin+'paseo-plugin.json','HOST_RANGE_REQUIRED','T3',line]]);
  }
  assertDue(5);
  write('paseo-plugin.json','\n'+manifest);
  assertDue(6);
  write('paseo-plugin.json',manifest.replace('"0.16.2"','"0.16.3"'));
  assert.deepEqual(run(root,'S2').findings.map(row=>[row.reason,row.line]),[['HOST_RANGE_REQUIRED',5]]);
  write('paseo-plugin.json',manifest);
  write('server/new.ts',"import manifest from '../paseo-plugin.json';export const host=manifest.requirements.paseo;");
  const findings=run(root,'S2').findings;
  assert.deepEqual(findings.map(row=>[row.file,row.reason]).sort(),[
    [plugin+'paseo-plugin.json','HOST_RANGE_REQUIRED'],
    [plugin+'server/new.ts','VERSION_MATERIAL_OUTSIDE_GATE'],
  ]);
  write('paseo-plugin.json','{"requirements":{"paseo":">=0.16.2 <0.17.0"}}');
  assert.ok(run(root,'S2',{phase:'T3'}).notices.some(row=>row.file===plugin+'paseo-plugin.json'));
});

test('返工2 新模块使用来自未改旧模块的异常类型',t=>{
  const {root,write,fromGit}=fixture(t);
  copyProductContract(root,'S3');
  fromGit('f2f4dc8','takeover.mjs');
  write('index.server.ts',"import {StaleEpochError as E} from './takeover.mjs';export const run=()=>{const raw=new E();return raw.message;};");
  assert.equal(run(root,'S3').exit,0,'返工3-裁定1 改期望：内部传播');
  write('index.server.ts',"import {StaleEpochError as E} from './takeover.mjs';export const run=()=>{const raw=new E();console.error(raw.message);};");
  const result=run(root,'S3');
  assert.equal(result.exit,1);
  assert.ok(result.findings.length && result.findings.every(row=>row.file===plugin+'index.server.ts'));
});

test('review3 回退旧版 bridge 不重报未改的违规行，历史检查仍覆盖',t=>{
  const {root,fromGit}=fixture(t);
  fromGit('b64b9ca','bridge.mjs');
  assert.equal(run(root,'S5').exit,0);
  assert.ok(run(root,'S5',{historical:true}).findings.length>0);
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
