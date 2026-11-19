import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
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
  for(const handler of ['()=>({code:JSON.parse("42"),message:"Invalid input"} as const)',"():any=>({raw:'x'})","()=>({code:'TYPE',message:'Invalid input',detail:'raw'} as const)"]){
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
  const file='runtime/host-version-gate.ts';
  const types=path.join(repo,'deploy/plugin-p1/outlet-contract.ts').replaceAll('\\','/');
  const head="import type {QualificationClient,VersionDecision} from "+JSON.stringify(types)+";";
  const good="export async function qualifyHost(client:QualificationClient):Promise<VersionDecision>{return 'AVAILABLE';}";
  put("runtime/typed.mts",head+good);
  put(file,"export {qualifyHost} from './typed.mts';");
  assert.equal(run(root,'S2').exit,0);
  for(const bad of [good+"qualifyHost.serverInfo='raw';",good.replace('client:QualificationClient','client:QualificationClient,cb?:(raw:string)=>void'),good.replace('client:QualificationClient','')]){
    put('runtime/typed.mts',head+bad);
    assert.ok(run(root,'S2').findings.some(x=>x.reason==='INVALID_VERSION_CONTRACT'));
  }
  for(const code of ["export function qualifyHost(x){return x.version;}","export function qualifyHost(){return 'AVAILABLE';}export const extra=1;"]){
    put(file,code);assert.ok(run(root,'S2').findings.some(x=>x.reason==='INVALID_VERSION_CONTRACT'));
  }
});

test('review4 tsc 拒绝 JSON.parse 的 any 成功码并接受常量码',t=>{
  const {root}=fixture(t);
  const file=path.join(root,'call.ts');
  const types=path.join(repo,'deploy/plugin-p1/outlet-contract.ts').replaceAll('\\','/');
  const pre="import type {RegisterDiagnostic} from "+JSON.stringify(types)+";declare const register:RegisterDiagnostic;declare const host:Parameters<RegisterDiagnostic>[0];";
  const check=code=>{
    fs.writeFileSync(file,pre+"register(host,{kind:'rpc',rpc:{name:'x'}},()=>({code:"+code+",message:'Invalid input'} as const));");
    return spawnSync(process.execPath,[path.join(repo,'deploy/plugin-p1/node_modules/typescript/bin/tsc'),'--strict','--noEmit','--skipLibCheck','--module','nodenext',file],{encoding:'utf8'});
  };
  assert.equal(check("'TYPE'").status,0);
  const rejected=check("JSON.parse('null')");
  assert.equal(rejected.status,2,rejected.stdout);assert.match(rejected.stdout,/TS2554|TS2345/);
});

test('phase controls missing contracts and fixtures are mandatory',t=>{
  const {root,put}=fixture(t);
  fs.unlinkSync(path.join(root,'stage/terminal-chat/server/diagnostic-outlet.ts'));
  for(const [rule,file] of [['S2','runtime/host-version-gate.ts'],['S3','server/diagnostic-outlet.ts']]){
    const pending=run(root,rule);
    assert.equal(pending.exit,0);
    assert.deepEqual(pending.statuses,[{rule,file:'stage/terminal-chat/'+file,pending:'T3'}]);
    assert.equal(run(root,rule,{phase:'T3'}).exit,2);
    assert.equal(run(root,rule,{fixtureRoot:path.join(root,'absent')}).exit,2);
    const broken=path.join(root,'broken-fixtures');
    fs.mkdirSync(broken,{recursive:true});
    fs.writeFileSync(path.join(broken,rule==='S2'?'version.ts':'outlet.ts'),'export !;');
    assert.equal(run(root,rule,{fixtureRoot:broken}).exit,2);
    put(file.replace('.ts','.mjs'),'export {};');
    assert.equal(run(root,rule).exit,2);
    fs.unlinkSync(path.join(root,'stage/terminal-chat',file.replace('.ts','.mjs')));
    const alternate='other/'+path.basename(file);
    put(alternate,'export {};');
    assert.equal(run(root,rule).exit,2);
    fs.unlinkSync(path.join(root,'stage/terminal-chat',alternate));
  }
});

test('unrelated diagnostics in an outlet consumer do not violate its contract',t=>{
  const {root,put}=fixture(t);
  put('server/unrelated.ts',"export const other:number='bad';");
  put('server/uses.ts',"import './unrelated.ts';import path from 'node:path';import {emitDiagnostic} from './diagnostic-outlet.ts';const bad:number='other';emitDiagnostic('TYPE');");
  assert.deepEqual(run(root,'S3').findings,[]);
});

test('S2 and S3 allow protected conversions inside their contract modules',t=>{
  const {root,put,outlet}=fixture(t);
  const checkerDir=path.join(repo,'deploy/plugin-p1').replaceAll('\\','/');
  const type=(file,name)=>"import("+JSON.stringify(checkerDir+'/node_modules/'+file)+")."+name;
  const sdk=type('@getpaseo/client/dist/daemon-client.d.ts','DaemonClient');
  const host=type('@getpaseo/plugin/dist/server/contracts.d.ts','PluginServerContext');
  const helper=target=>"function internal(value:"+target+"){return value as unknown;}";
  const contract=JSON.stringify(checkerDir+'/outlet-contract.ts');
  put('runtime/host-version-gate.ts',"import type {QualificationClient,VersionDecision} from "+contract+";export async function qualifyHost(client:QualificationClient):Promise<VersionDecision>{return 'AVAILABLE';}"+helper(sdk));
  put('server/diagnostic-outlet.ts',outlet+helper(host));
  for(const [rule,target] of [['S2',sdk],['S3',host]]){
    assert.deepEqual(run(root,rule).findings,[]);
    put('server/conversion.ts',helper(target));
    assert.ok(run(root,rule).findings.some(f=>f.reason==='PROTECTED_TYPE_ERASED'));
    fs.unlinkSync(path.join(root,'stage/terminal-chat/server/conversion.ts'));
  }
});
