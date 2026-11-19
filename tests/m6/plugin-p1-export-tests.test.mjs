import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {run} from '../../deploy/plugin-p1/check.mjs';
const repo=path.resolve(import.meta.dirname,'../..');
const contracts=path.join(import.meta.dirname,'fixtures/plugin-p1-contracts');
function fixture(t){
  const top=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework3/fixtures'));
  fs.mkdirSync(top,{recursive:true});
  const root=fs.mkdtempSync(path.join(top,'contract-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(name,text)=>{const dest=path.join(root,'stage/terminal-chat',name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,text);};
  const types=path.join(repo,'deploy/plugin-p1/outlet-contract.ts').replaceAll('\\','/');
  put('server/error-classification.ts',fs.readFileSync(path.join(contracts,'classifier.ts'),'utf8'));
  const outlet=fs.readFileSync(path.join(contracts,'outlet.ts'),'utf8').replace('../../../../deploy/plugin-p1/outlet-contract.ts',types).replace('./classifier.ts','./error-classification.ts');
  put('server/diagnostic-outlet.ts',outlet);
  return {root,put,outlet};
}
test('自加 出口调用方的处理器成功值必须是封闭 DTO',t=>{
  const {root,put}=fixture(t);
  const file='server/route.ts';
  const pre="import {registerDiagnostic} from './diagnostic-outlet.ts';declare const host:Parameters<typeof registerDiagnostic>[0];";
  put(file,pre+"registerDiagnostic(host,{kind:'rpc',rpc:{name:'test'}},()=>({code:'TYPE',message:'Invalid input'}));");
  assert.equal(run(root,'S3').exit,0);
  put(file,pre+"declare const external:string;registerDiagnostic(host,{kind:'rpc',rpc:{name:'test'}},()=>({code:'TYPE',message:external}));");
  const rejected=()=>assert.ok(run(root,'S3').findings.some(f=>f.file.endsWith(file)&&f.reason==='INVALID_HANDLER_DTO'));
  rejected();
  for(const handler of ["():any=>({raw:'x'})","()=>({code:'TYPE',message:'Invalid input',detail:'raw'} as const)"]){
    put(file,pre+"registerDiagnostic(host,{kind:'rpc',rpc:{name:'test'}},"+handler+");");
    rejected();
  }
});
test('自加 出口拒绝自由文本参数及额外导出',t=>{
  const {root,put,outlet}=fixture(t);
  for(const code of [outlet.replace('emitDiagnostic(code:DiagnosticCode)','emitDiagnostic(code:string)'),outlet+'\nexport const unbounded=String;']){
    put('server/diagnostic-outlet.ts',code);assert.ok(run(root,'S3').findings.some(x=>x.reason==='INVALID_OUTLET_CONTRACT'));
  }
});
test('自加 资格模块不得向外放出版本原料或第二个导出',t=>{
  const {root,put}=fixture(t);
  const file='runtime/host-version-gate.mjs';
  put("runtime/typed.mts","export function qualifyHost():\u0027AVAILABLE\u0027{return \u0027AVAILABLE\u0027;}");
  put(file,"export {qualifyHost} from \u0027./typed.mts\u0027;");
  assert.equal(run(root,'S2').exit,0);
  for(const code of ["export function qualifyHost(x){return x.version;}","export function qualifyHost(){return 'AVAILABLE';}export const extra=1;"]){
    put(file,code);assert.ok(run(root,'S2').findings.some(x=>x.reason==='INVALID_VERSION_CONTRACT'));
  }
});
