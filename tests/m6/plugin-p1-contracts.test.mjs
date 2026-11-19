import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {qualifyHost} from './fixtures/plugin-p1-contracts/version.ts';
import {classifyError} from './fixtures/plugin-p1-contracts/classifier.ts';
import {registerDiagnostic} from './fixtures/plugin-p1-contracts/outlet.ts';
import {observeDiagnostics} from '../../deploy/plugin-p1/history-diagnostics.mjs';

const repo=path.resolve(import.meta.dirname,'../..'),product=path.join(repo,'stage/terminal-chat');
const phase=JSON.parse(fs.readFileSync(path.join(repo,'deploy/plugin-p1/phase.json'))).phase;
const marker='QA Private/Synthetic Marker';
function versions(qualify){
  const input={version:'0.16.2',identity:true,capable:true,reviewedAbi:true};
  for(const [change,code] of [[{},'AVAILABLE'],[{version:'0.16.3'},'AVAILABLE'],[{capable:false},'MISSING_CAPABILITY'],
    [{version:'0.17.0'},'INCOMPATIBLE'],[{version:'0.16.3-rc.1'},'INCOMPATIBLE'],[{identity:false},'WRONG_IDENTITY'],
    [{reviewedAbi:false},'UNKNOWN_ABI'],[{version:'?'},'INVALID_VERSION']])assert.equal(qualify({...input,...change}),code);
}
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
      [()=>Promise.reject(marker),'PROBE_FAILED'],[()=>({code:'TYPE',message:'Invalid input'}),'TYPE']]){
      const callbacks=new Map();
      const definitions=[];
      const host={handle:(d,fn)=>callbacks.set(d.name,fn),registerSettings:d=>{definitions.push(d.id);return {};}};
      const route={kind,rpc:{name:'test'},...(kind==='settings'?{settings:{id:'fixture'}}:{})};
      register(host,route,handler);
      assert.deepEqual(definitions,kind==='settings'?['fixture']:[]);
      const response=await callbacks.get('test')();
      assert.deepEqual(response,{code:expected,message:expected==='TYPE'?'Invalid input':'Probe failed'});
      assert.ok(!JSON.stringify(response).includes(marker));
    }
  }
}
test('自加 S2 fixture 数据表拒绝坏判定并接受完整实现',()=>{assert.throws(()=>versions(()=>'AVAILABLE'));versions(qualifyHost);});
test('自加 S3 分类数据表拒绝透传并接受常量结果',()=>{assert.throws(()=>classify(String));classify(classifyError);});
test('返工3-裁定1 已注册 RPC 与设置包装捕获 throw、reject、非 Error 值',async()=>{
  await assert.rejects(clientTable((host,route,fn)=>host.handle(route.rpc,fn)));
  await clientTable(registerDiagnostic);
});
test('自加 S2/S3 当前阶段的真实模块和 tsc --noEmit 合同',async()=>{
  const compiler=path.join(repo,'deploy/plugin-p1/node_modules/typescript/bin/tsc');
  const inputs=['classifier.ts','outlet.ts','version.ts'].map(f=>path.join(import.meta.dirname,'fixtures/plugin-p1-contracts',f));
  const proc=spawnSync(process.execPath,[compiler,'--noEmit','--strict','--target','es2022','--module','esnext','--moduleResolution','bundler','--allowImportingTsExtensions',...inputs],{encoding:'utf8',windowsHide:true});
  assert.equal(proc.status,0,proc.stdout+proc.stderr);
  for(const [file,spec,check] of [['runtime/host-version-gate.mjs','qualifyHost',versions],
    ['server/error-classification.ts','classifyError',classify],['server/diagnostic-outlet.ts','registerDiagnostic',clientTable]]){
    const target=path.join(product,file);
    if(phase==='P1'&&!fs.existsSync(target))continue;
    await check((await import(pathToFileURL(target)))[spec]);
  }
});
test('自加 H8 当前树设置 RPC 及实际日志两路均不含标记',async()=>{
  for(const id of ['H8a','H8b']){
    const result=await observeDiagnostics(id,product);
    assert.deepEqual([result.passed,result.logLeaked,result.rpcLeaked],[true,false,false]);
    assert.ok(result.logCount>0);
  }
});
