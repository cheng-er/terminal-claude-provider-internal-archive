import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const product=path.resolve(import.meta.dirname,'../../stage/terminal-chat/runtime/host-version-gate.ts');
const source=process.env.T3B_GATE_SOURCE??product;
const range='>=0.16.2 <0.17.0';
const id='srv_T3bFixture01';
let sequence=0;
async function gate(t,manifest={requirements:{paseo:range}}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'t3b-gate-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'runtime'));
  fs.copyFileSync(source,path.join(root,'runtime/host-version-gate.ts'));
  fs.writeFileSync(path.join(root,'paseo-plugin.json'),JSON.stringify(manifest));
  return (await import(pathToFileURL(path.join(root,'runtime/host-version-gate.ts')).href+'?'+(++sequence))).qualifyHost;
}
const info=(overrides={})=>({version:'0.16.2',serverId:id,permissions:['daemon.read'],protocolVersion:1,...overrides});
const client=(handshake,status={version:'0.16.2',serverId:id})=>({
  getLastServerInfoMessage:typeof handshake==='function'?handshake:()=>handshake,
  getDaemonStatus:typeof status==='function'?status:async()=>status,
});

test('T3b-1 版本门行为表：范围、预发行、空白与 v 前缀、能力、ABI',async t=>{
  const qualifyHost=await gate(t);
  for(const [version,expected,overrides] of [
    ['0.16.2','AVAILABLE'],['0.16.3','AVAILABLE'],['0.16.10','AVAILABLE'],['0.16.99','AVAILABLE'],
    ['0.16.0','INCOMPATIBLE'],['0.16.1','INCOMPATIBLE'],['0.17.0','INCOMPATIBLE'],['1.0.0','INCOMPATIBLE'],['0.15.9','INCOMPATIBLE'],
    ['0.16.3-rc.1','INCOMPATIBLE'],['0.16.2-beta.1','INCOMPATIBLE'],
    ['?','INVALID_VERSION'],['',  'INVALID_VERSION'],[' v0.16.2','INVALID_VERSION'],['v0.16.2','INVALID_VERSION'],
    [' 0.16.2','INVALID_VERSION'],['0.16.2 ','INVALID_VERSION'],['0.16','INVALID_VERSION'],['00.16.2','INVALID_VERSION'],
    [null,'INVALID_VERSION'],[undefined,'INVALID_VERSION'],[16,'INVALID_VERSION'],
    ['0.16.2','MISSING_CAPABILITY',{permissions:[]}],['0.16.2','MISSING_CAPABILITY',{permissions:undefined}],
    ['0.16.2','MISSING_CAPABILITY',{permissions:['workspace.read']}],
    ['0.16.2','UNKNOWN_ABI',{protocolVersion:99}],['0.16.2','UNKNOWN_ABI',{protocolVersion:undefined}],['0.16.2','UNKNOWN_ABI',{protocolVersion:'1'}],
  ]){
    assert.equal(await qualifyHost(client(info({version,...overrides}))),expected,JSON.stringify([version,overrides]));
  }
});

test('T3b-1 版本门身份：握手与状态 RPC 的 serverId 必须一致且都存在',async t=>{
  const qualifyHost=await gate(t);
  assert.equal(await qualifyHost(client(info())),'AVAILABLE');
  for(const [handshake,status] of [
    [info(),{version:'0.16.2',serverId:'srv_Other0000001'}],
    [info(),{version:'0.16.2'}],
    [info(),{version:'0.16.2',serverId:null}],
    [info(),null],
    [info({serverId:'srv_Other0000001'}),{version:'0.16.2',serverId:id}],
    [info({serverId:''}),{version:'0.16.2',serverId:''}],
    [info({serverId:undefined}),{version:'0.16.2',serverId:undefined}],
  ])assert.equal(await qualifyHost(client(handshake,status)),'WRONG_IDENTITY',JSON.stringify([handshake.serverId,status]));
});

test('T3b-1 版本门：拿不到 serverInfo 与状态请求失败',async t=>{
  const qualifyHost=await gate(t);
  let statusCalls=0;
  const counted=async()=>{statusCalls++;return {version:'0.16.2',serverId:id};};
  assert.equal(await qualifyHost(client(null,counted)),'no_server_info');
  assert.equal(await qualifyHost(client(()=>{throw Error('secret');},counted)),'no_server_info');
  assert.equal(statusCalls,0);
  assert.equal(await qualifyHost(client(info(),async()=>{throw Error('secret');})),'host_unreachable');
  assert.equal(await qualifyHost(client(info(),()=>{throw Error('secret');})),'host_unreachable');
  assert.equal(await qualifyHost(client(info(),()=>Promise.reject('secret'))),'host_unreachable');
});

test('T3b-1 版本门：版本只取自 serverInfo，状态里的版本不参与',async t=>{
  const qualifyHost=await gate(t);
  assert.equal(await qualifyHost(client(info(),{version:'invalid status version',serverId:id})),'AVAILABLE');
  assert.equal(await qualifyHost(client(info({version:'0.16.1'}),{version:'0.16.2',serverId:id})),'INCOMPATIBLE');
});

test('T3b-1 版本门：清单范围缺失、精确值或无法解析一律拒绝',async t=>{
  for(const manifest of [{},{requirements:{}},{requirements:{paseo:'0.16.2'}},{requirements:{paseo:'*'}},
    {requirements:{paseo:'>=0.17.0 <0.16.2'}},{requirements:{paseo:7}}]){
    const qualifyHost=await gate(t,manifest);
    assert.equal(await qualifyHost(client(info())),'INCOMPATIBLE',JSON.stringify(manifest));
  }
});

test('T3b-1 版本门导出 lastHostQualification 和 qualifyHost，且 qualifyHost 是异步函数',async t=>{
  const module=await import(pathToFileURL(source).href);
  assert.deepEqual(Object.keys(module),['lastHostQualification','qualifyHost']);
  assert.ok(module.qualifyHost(client(null)) instanceof Promise);
});
