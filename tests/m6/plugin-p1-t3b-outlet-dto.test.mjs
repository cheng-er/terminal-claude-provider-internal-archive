import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const outlet=pathToFileURL(path.resolve(import.meta.dirname,'../../stage/terminal-chat/server/diagnostic-outlet.ts')).href;
const fixed={TYPE:'Invalid input',PROBE_FAILED:'Probe failed',unknown:'Unknown error'};

function register(registerDiagnostic,handler){
  let callback;
  registerDiagnostic({handle:(_definition,fn)=>{callback=fn;},registerSettings:()=>({})},{kind:'rpc',rpc:{name:'diag'}},handler);
  return callback;
}
function tamper(dto){
  for(const [key,value] of [['code','unknown'],['message','tampered'],['extra','tampered']])Reflect.set(dto,key,value);
  Reflect.deleteProperty(dto,'message');
}

for(const [label,handler,code] of [
  ['已知码',()=>({code:'TYPE',message:'Invalid input'}),'TYPE'],
  ['异常分类',()=>{throw Error('x');},'PROBE_FAILED'],
  ['未知码',()=>({code:'other',message:'x'}),'unknown'],
]){
  test('T3b-1 返工1 诊断回调每次返回新的冻结 DTO：'+label,async()=>{
    const {registerDiagnostic}=await import(outlet);
    const callback=register(registerDiagnostic,handler);
    const first=await callback();
    assert.ok(Object.isFrozen(first),'返回值必须冻结');
    tamper(first);
    const second=await callback();
    assert.notEqual(second,first,'每次返回新对象');
    assert.deepEqual(second,{code,message:fixed[code]});
    assert.ok(Object.isFrozen(second));
    const other=await register(registerDiagnostic,handler)();
    assert.notEqual(other,first);
    assert.deepEqual(other,{code,message:fixed[code]});
  });
}

test('T3b-1 返工1 接收方改动答复后，stderr 的固定文案不受影响',()=>{
  const script=`const {registerDiagnostic,emitDiagnostic}=await import(${JSON.stringify(outlet)});
let callback;registerDiagnostic({handle:(_d,fn)=>{callback=fn;},registerSettings:()=>({})},{kind:'rpc',rpc:{name:'d'}},()=>({code:'TYPE',message:'Invalid input'}));
for(const code of ['TYPE','PROBE_FAILED','unknown']){
  const dto=await callback();for(const [k,v] of [['code',code],['message','tampered']])Reflect.set(dto,k,v);
}
const probe=await (async()=>{let cb;registerDiagnostic({handle:(_d,fn)=>{cb=fn;},registerSettings:()=>({})},{kind:'rpc',rpc:{name:'p'}},()=>{throw Error('x');});const dto=await cb();Reflect.set(dto,'message','tampered');})();
const unknown=await (async()=>{let cb;registerDiagnostic({handle:(_d,fn)=>{cb=fn;},registerSettings:()=>({})},{kind:'rpc',rpc:{name:'u'}},()=>({code:'z',message:'z'}));const dto=await cb();Reflect.set(dto,'message','tampered');})();
for(const code of ['TYPE','PROBE_FAILED','unknown'])emitDiagnostic(code);`;
  const proc=spawnSync(process.execPath,['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON','--input-type=module','-e',script],{encoding:'utf8',windowsHide:true});
  assert.equal(proc.status,0,proc.stderr);
  assert.deepEqual(proc.stderr.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)),
    ['TYPE','PROBE_FAILED','unknown'].map(code=>({event:'terminal-chat-diagnostic',code,message:fixed[code]})));
});
