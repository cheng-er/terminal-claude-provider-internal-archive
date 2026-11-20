import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const product=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const outletFile=path.join(product,'server/diagnostic-outlet.ts');
const classifierFile=path.join(product,'server/error-classification.ts');
const marker='T3B Private/Synthetic Marker';
const messages={TYPE:'Invalid input',PROBE_FAILED:'Probe failed',unknown:'Unknown error'};
const load=file=>import(pathToFileURL(file).href);

test('T3b-1 classifyError 只返回有限码，不读可变字段，不透传输入',async()=>{
  const {classifyError}=await load(classifierFile);
  let reads=0;
  const changing=Object.defineProperty(new Error(marker),'name',{get:()=>++reads===1?'TypeError':marker});
  const throwingName=Object.defineProperty(new TypeError(marker),'name',{get(){throw marker;}});
  const hostile=new Proxy({},{getPrototypeOf(){throw marker;},get(){throw marker;}});
  const decorated=Object.assign(new Error(marker),{name:marker,stack:marker,cause:new Error(marker)});
  for(const [input,expected] of [[new TypeError(marker),'TYPE'],[throwingName,'TYPE'],[decorated,'PROBE_FAILED'],[changing,'PROBE_FAILED'],
    [hostile,'PROBE_FAILED'],['C:/'+marker,'PROBE_FAILED'],[42,'PROBE_FAILED'],[null,'PROBE_FAILED'],[undefined,'PROBE_FAILED']]){
    const code=classifyError(input);
    assert.equal(code,expected);
    assert.ok(!JSON.stringify(code).includes(marker));
  }
  assert.equal(reads,0);
});

function fakeHost(){
  const callbacks=new Map(),settings=[];
  return {callbacks,settings,host:{handle:(definition,fn)=>callbacks.set(definition.name,fn),registerSettings:definition=>{settings.push(definition.id);return {};}}};
}
const outcomes=[
  ['同步 throw',()=>{throw Error(marker);},'PROBE_FAILED'],
  ['同步 throw TypeError',()=>{throw new TypeError(marker);},'TYPE'],
  ['异步 reject TypeError',()=>Promise.reject(new TypeError(marker)),'TYPE'],
  ['异步 reject 非 Error',()=>Promise.reject(marker),'PROBE_FAILED'],
  ['同步 throw 非 Error',()=>{throw {code:'TYPE',message:marker};},'PROBE_FAILED'],
  ['未知成功码',()=>({code:marker,message:marker}),'unknown'],
  ['已知码配私有文本',()=>({code:'TYPE',message:marker}),'TYPE'],
  ['异步已知码',async()=>({code:'PROBE_FAILED',message:'Probe failed'}),'PROBE_FAILED'],
  ['返回非对象',()=>marker,'unknown'],
  ['返回 null',()=>null,'unknown'],
  ['返回值读取即抛',()=>({get code(){throw new TypeError(marker);}}),'TYPE'],
];
for(const kind of ['rpc','settings'])for(const [label,handler,expected] of outcomes){
  test('T3b-1 registerDiagnostic '+kind+' '+label+' 转成封闭 DTO',async()=>{
    const {registerDiagnostic}=await load(outletFile);
    const {host,callbacks,settings}=fakeHost();
    let calls=0;
    const counted=()=>{calls++;return handler();};
    const route={kind,rpc:{name:'diag'},...(kind==='settings'?{settings:{id:'fixture'}}:{})};
    assert.doesNotThrow(()=>registerDiagnostic(host,route,counted));
    assert.equal(calls,0,'业务函数只能在宿主回调里执行');
    assert.deepEqual(settings,kind==='settings'?['fixture']:[]);
    assert.deepEqual([...callbacks.keys()],['diag']);
    const pending=callbacks.get('diag')();
    assert.ok(pending instanceof Promise,'宿主回调返回 Promise，由出口 await 业务结果');
    const response=await pending;
    assert.equal(calls,1);
    assert.deepEqual(response,{code:expected,message:messages[expected]});
    assert.deepEqual(Object.keys(response).sort(),['code','message']);
    assert.ok(!JSON.stringify(response).includes(marker));
  });
}

test('T3b-1 emitDiagnostic 只向 stderr 写固定文本，stdout 保持空',()=>{
  const script=`import assert from 'node:assert/strict';
const {processDiagnosticSink}=await import(${JSON.stringify(pathToFileURL(path.join(product,'logging.mjs')).href)});
assert.equal(processDiagnosticSink(),undefined);
const {emitDiagnostic}=await import(${JSON.stringify(pathToFileURL(outletFile).href)});
for(const code of ['TYPE','PROBE_FAILED','unknown',${JSON.stringify(marker)},null])emitDiagnostic(code);`;
  const proc=spawnSync(process.execPath,['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON','--input-type=module','-e',script],{encoding:'utf8',windowsHide:true});
  assert.equal(proc.status,0,proc.stderr);
  assert.equal(proc.stdout,'');
  const lines=proc.stderr.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
  assert.deepEqual(lines,[
    {event:'terminal-chat-diagnostic',code:'TYPE',message:'Invalid input'},
    {event:'terminal-chat-diagnostic',code:'PROBE_FAILED',message:'Probe failed'},
    {event:'terminal-chat-diagnostic',code:'unknown',message:'Unknown error'},
    {event:'terminal-chat-diagnostic',code:'unknown',message:'Unknown error'},
    {event:'terminal-chat-diagnostic',code:'unknown',message:'Unknown error'},
  ]);
  assert.ok(!proc.stderr.includes(marker));
});

test('T3b-1 出口只导出两个值入口',async()=>{
  assert.deepEqual(Object.keys(await load(outletFile)).sort(),['emitDiagnostic','registerDiagnostic']);
  assert.deepEqual(Object.keys(await load(classifierFile)),['classifyError']);
});
