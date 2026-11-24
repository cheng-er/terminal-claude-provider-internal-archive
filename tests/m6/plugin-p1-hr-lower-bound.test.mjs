import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const repo=path.resolve(import.meta.dirname,'../..');
const product=path.join(repo,'stage/terminal-chat');
const gateSource=path.join(product,'runtime/host-version-gate.ts');
const manifestFile=path.join(product,'paseo-plugin.json');
const id='srv_HRLowerBound1';
let sequence=0;
function client(version,overrides={}){
  const info={version,serverId:id,permissions:['daemon.read'],protocolVersion:1,...overrides};
  return {getLastServerInfoMessage:()=>info,getDaemonStatus:async()=>({version,serverId:id})};
}
async function gate(t,manifest){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'hr-lower-bound-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'runtime'));
  fs.copyFileSync(gateSource,path.join(root,'runtime/host-version-gate.ts'));
  fs.writeFileSync(path.join(root,'paseo-plugin.json'),JSON.stringify(manifest));
  return (await import(pathToFileURL(path.join(root,'runtime/host-version-gate.ts')).href+'?'+(++sequence))).qualifyHost;
}

test('H1 清单 requirements.paseo 只写最低版本且其余字节不变',()=>{
  const bytes=fs.readFileSync(manifestFile,'utf8');
  assert.equal(JSON.parse(bytes).requirements.paseo,'>=0.16.2');
  assert.equal(bytes,'{\n  "id": "terminal-claude-provider",\n  "name": "终端 Claude",\n  "description": "在 Paseo 里使用原版 Claude 终端",\n  "icon": "assets/icon.png",\n  "requirements": {\n    "paseo": ">=0.16.2"\n  }\n}\n');
});

test('H2 范围解析接受只写下限和上下限两种写法',async t=>{
  const onlyLower=await gate(t,{requirements:{paseo:'>=0.16.2'}});
  const both=await gate(t,{requirements:{paseo:'>=0.16.2 <0.17.0'}});
  assert.equal(await onlyLower(client('0.16.2')),'AVAILABLE');
  assert.equal(await onlyLower(client('0.17.0')),'AVAILABLE');
  assert.equal(await both(client('0.16.2')),'AVAILABLE');
  assert.equal(await both(client('0.16.9')),'AVAILABLE');
  assert.equal(await both(client('0.16.1')),'INCOMPATIBLE');
  assert.equal(await both(client('0.17.0')),'INCOMPATIBLE');
});

test('H3 只写下限时 0.16.2 及以后放行，过旧与预发布仍拒绝',async()=>{
  const {qualifyHost}=await import(pathToFileURL(gateSource).href);
  for(const version of ['0.16.2','0.16.3','0.17.0','0.17.3','1.0.0','0.17.0+local'])assert.equal(await qualifyHost(client(version)),'AVAILABLE',version);
  for(const version of ['0.16.1','0.16.0','0.15.9','0.17.4-rc.1','0.16.2-rc.1'])assert.equal(await qualifyHost(client(version)),'INCOMPATIBLE',version);
  for(const version of ['v0.17.3',' 0.17.3','0.17.3 ','0.17','0.17.3+'+'a'.repeat(250)])assert.equal(await qualifyHost(client(version)),'INVALID_VERSION',version);
});

test('H4 不合规的范围写法仍然拒绝',async t=>{
  for(const [label,manifest] of [
    ['下限大于上限',{requirements:{paseo:'>=0.17.0 <0.16.2'}}],
    ['两段号',{requirements:{paseo:'>=0.16'}}],
    ['运算符后有空格',{requirements:{paseo:'>= 0.16.2'}}],
    ['脱字符',{requirements:{paseo:'^0.16.2'}}],
    ['或范围',{requirements:{paseo:'>=0.16.2 || <0.15.0'}}],
    ['预发布下限',{requirements:{paseo:'>=0.16.2-beta.1'}}],
    ['v 前缀',{requirements:{paseo:'>=v0.16.2'}}],
    ['尾部空格',{requirements:{paseo:'>=0.16.2 '}}],
    ['数字字段',{requirements:{paseo:7}}],
    ['缺字段',{}],
  ]){
    const qualifyHost=await gate(t,manifest);
    assert.equal(await qualifyHost(client('0.16.2')),'INCOMPATIBLE',label);
  }
});

test('H5 身份、权限、协议号三道检查保持原样',async t=>{
  const qualifyHost=await gate(t,{requirements:{paseo:'>=0.16.2 <0.17.0'}});
  assert.equal(await qualifyHost(client('0.16.3')),'AVAILABLE');
  assert.equal(await qualifyHost(client('0.16.3',{serverId:'srv_Other0000001'})),'WRONG_IDENTITY');
  assert.equal(await qualifyHost(client('0.16.3',{permissions:[]})),'MISSING_CAPABILITY');
  assert.equal(await qualifyHost(client('0.16.3',{protocolVersion:2})),'UNKNOWN_ABI');
});
