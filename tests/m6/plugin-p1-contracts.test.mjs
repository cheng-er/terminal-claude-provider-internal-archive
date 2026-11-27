import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {qualifyHost} from './fixtures/plugin-p1-contracts/version.ts';
import {lexical,dereferenceNull,leakStatusError} from './fixtures/plugin-p1-contracts/version-mutants.ts';
import {classifyError} from './fixtures/plugin-p1-contracts/classifier.ts';
import {registerDiagnostic} from './fixtures/plugin-p1-contracts/outlet.ts';
import {observeDiagnostics} from '../../deploy/plugin-p1/history-diagnostics.mjs';

const repo=path.resolve(import.meta.dirname,'../..'),product=path.join(repo,'stage/terminal-chat');
const phase=JSON.parse(fs.readFileSync(path.join(repo,'deploy/plugin-p1/phase.json'))).phase;
const marker='QA Private/Synthetic Marker';
async function versions(qualify){
  const samples=[
    ['0.16.2','AVAILABLE'],['0.16.3','AVAILABLE'],['0.16.0','INCOMPATIBLE'],['0.16.1','INCOMPATIBLE'],
    ['0.17.0','AVAILABLE'],['0.16.3-rc.1','INCOMPATIBLE'],['?','INVALID_VERSION'],
    [' v0.16.2','INVALID_VERSION'],['v0.16.2','INVALID_VERSION'],[' 0.16.2','INVALID_VERSION'],
    ['0.16.2','MISSING_CAPABILITY',{permissions:[]}],['0.16.2','WRONG_IDENTITY',{serverId:'other'}],
    ['0.16.2','UNKNOWN_ABI',{protocolVersion:99}],
  ];
  for(const [version,expected,overrides] of samples){
    const status={version,serverId:'fixture-daemon',permissions:['daemon.read'],protocolVersion:1,...overrides};
    const client={getLastServerInfoMessage:()=>status,getDaemonStatus:async()=>({version,serverId:'fixture-daemon'})};
    assert.equal(await qualify(client),expected,JSON.stringify([version,expected]));
  }
}
const available={version:'0.16.10',serverId:'fixture-daemon',permissions:['daemon.read'],protocolVersion:1};
async function runtimeCapabilities(qualify){
  for(const version of ['0.16.0','0.16.1','0.16.2','0.17.4','0.18.0','9.9.9','?']){
    const info={version,serverId:'fixture-daemon',permissions:['daemon.read'],protocolVersion:1};
    const client={getLastServerInfoMessage:()=>info,getDaemonStatus:async()=>({serverId:'fixture-daemon'})};
    assert.equal(await qualify(client),'AVAILABLE',version);
    assert.equal(await qualify({...client,getLastServerInfoMessage:()=>({...info,permissions:[]})}),'MISSING_CAPABILITY');
    assert.equal(await qualify({...client,getDaemonStatus:async()=>({serverId:'other'})}),'WRONG_IDENTITY');
    assert.equal(await qualify({...client,getLastServerInfoMessage:()=>({...info,protocolVersion:99})}),'UNKNOWN_ABI');
    assert.equal(await qualify({...client,getDaemonStatus:undefined}),'MISSING_STATUS_METHOD');
  }
}
const failure=new Error(marker);
const versionCases=[
  ['numeric patch ordering',()=>available,async()=>({version:'0.16.10',serverId:'fixture-daemon'}),'AVAILABLE',lexical],
  ['missing server info',()=>null,async()=>({version:'0.16.10'}),'no_server_info',dereferenceNull],
  ['unreachable host',()=>available,async()=>{throw failure;},'host_unreachable',leakStatusError],
];
for(const [label,info,status,expected,mutant] of versionCases){
  test('qualification table: '+label,async()=>{
    const client={getLastServerInfoMessage:info,getDaemonStatus:status};
    const check=async implementation=>assert.equal(await implementation(client),expected);
    await check(qualifyHost);
    await assert.rejects(check(mutant),e=>mutant===lexical?e.code==='ERR_ASSERTION':
      mutant===dereferenceNull?e instanceof TypeError:e===failure);
  });
}
test('server info owns version and lookup failure is closed',async()=>{
  const status=async()=>({version:'invalid status version',serverId:'fixture-daemon'});
  assert.equal(await qualifyHost({getLastServerInfoMessage:()=>available,getDaemonStatus:status}),'AVAILABLE');
  assert.equal(await qualifyHost({getLastServerInfoMessage(){throw failure;},getDaemonStatus:status}),'no_server_info');
});
function classify(table){
  let reads=0;
  const changing=Object.defineProperty(new Error(marker),'name',{get:()=>++reads===1?'TypeError':marker});
  const throwing=Object.defineProperty(new TypeError(marker),'name',{get(){throw marker;}});
  const proxy=new Proxy({}, {getPrototypeOf(){throw marker;},get(){throw marker;}});
  const decorated=Object.assign(new Error(marker),{name:marker,stack:marker,cause:new Error(marker)});
  for(const [input,expected] of [[decorated,'PROBE_FAILED'],[changing,'PROBE_FAILED'],[throwing,'TYPE'],[proxy,'PROBE_FAILED'],['C:/'+marker,'PROBE_FAILED'],[42,'PROBE_FAILED'],[null,'PROBE_FAILED']]){
    const result=table(input);
    assert.equal(result,expected);
    assert.ok(!JSON.stringify(result).includes(marker));
  }
}
async function clientTable(register){
  for(const kind of ['rpc','settings']){
    for(const [handler,expected] of [[()=>Promise.reject(new TypeError(marker)),'TYPE'],[()=>{throw Error(marker);},'PROBE_FAILED'],
      [()=>Promise.reject(marker),'PROBE_FAILED'],[()=>({code:marker,message:marker}),'unknown'],[()=>({code:'TYPE',message:'Invalid input'}),'TYPE']]){
      const callbacks=new Map();
      const definitions=[];
      const host={handle:(d,fn)=>callbacks.set(d.name,fn),registerSettings:d=>{definitions.push(d.id);return {};}};
      const route={kind,rpc:{name:'test'},...(kind==='settings'?{settings:{id:'fixture'}}:{})};
      register(host,route,handler);
      assert.deepEqual(definitions,kind==='settings'?['fixture']:[]);
      const response=await callbacks.get('test')();
      assert.deepEqual(response,{code:expected,message:expected==='TYPE'?'Invalid input':expected==='unknown'?'Unknown error':'Probe failed'});
      assert.ok(!JSON.stringify(response).includes(marker));
    }
  }
}
test('review4 S2 版本门四种错误实现各自被行为表拒绝',async()=>{
  await versions(qualifyHost);
  for(const mutate of [
    async()=> 'AVAILABLE',
    async c=>((await c.getDaemonStatus()).version==='0.16.3'?'INCOMPATIBLE':qualifyHost(c)),
    async c=>(/^0\.16\.[01]$/.test((await c.getDaemonStatus()).version)?'AVAILABLE':qualifyHost(c)),
    async c=>{const info=c.getLastServerInfoMessage();const version=info.version.trim().replace(/^v/,'');return qualifyHost({
      getLastServerInfoMessage:()=>({...info,version}),getDaemonStatus:()=>c.getDaemonStatus()});},
  ])await assert.rejects(versions(mutate),{code:'ERR_ASSERTION'});
});
test('自加 S3 分类数据表拒绝透传并接受常量结果',()=>{assert.throws(()=>classify(String));classify(classifyError);});
test('返工3-裁定1 已注册 RPC 与设置包装捕获 throw、reject、非 Error 值',async()=>{
  await assert.rejects(clientTable((host,route,fn)=>host.handle(route.rpc,fn)));
  const unsafeSuccess=(host,route,handler)=>{
    if(route.kind==='settings')host.registerSettings(route.settings);
    host.handle(route.rpc,async()=>{
      try{return await handler();}
      catch(e){return e instanceof TypeError?{code:'TYPE',message:'Invalid input'}:{code:'PROBE_FAILED',message:'Probe failed'};}
    });
  };
  await assert.rejects(clientTable(unsafeSuccess),error=>error.code==='ERR_ASSERTION' && error.actual?.code===marker);
  await clientTable(registerDiagnostic);
});
test('自加 S2/S3 当前阶段的真实模块和 tsc --noEmit 合同',async()=>{
  const compiler=path.join(repo,'deploy/plugin-p1/node_modules/typescript/bin/tsc');
  const inputs=['classifier.ts','outlet.ts','version.ts'].map(f=>path.join(import.meta.dirname,'fixtures/plugin-p1-contracts',f));
  const proc=spawnSync(process.execPath,[compiler,'--noEmit','--strict','--resolveJsonModule','--target','es2022','--module','esnext','--moduleResolution','bundler','--allowImportingTsExtensions',...inputs],{encoding:'utf8',windowsHide:true});
  assert.equal(proc.status,0,proc.stdout+proc.stderr);
  for(const [file,spec,check] of [['runtime/host-version-gate.ts','qualifyHost',runtimeCapabilities],
    ['server/error-classification.ts','classifyError',classify],['server/diagnostic-outlet.ts','registerDiagnostic',clientTable]]){
    const target=path.join(product,file);
    if(phase==='P1'&&!fs.existsSync(target))continue;
    await check((await import(pathToFileURL(target)))[spec]);
  }
});
test('自加 H8 当前树设置 RPC 及实际日志两路均不含标记',async()=>{
  for(const id of ['H8a','H8b']){
    const result=await observeDiagnostics(id,product,{settingsDiagnostics:true});
    assert.deepEqual(result.routes,['settings.runtime.candidates','settings.runtime.diagnostics']);
    assert.equal(result.readErrors,2);
    assert.deepEqual([result.passed,result.logLeaked,result.rpcLeaked],[true,false,false]);
    assert.ok(result.logCount>0);
  }
});
