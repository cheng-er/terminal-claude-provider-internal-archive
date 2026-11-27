import {copyProductContract} from './fixtures/plugin-p1-product-contract.mjs';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {run} from '../../deploy/plugin-p1/check.mjs';
import {currentPhase,history} from '../../deploy/plugin-p1/git-authority.mjs';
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
  const manifest='stage/terminal-chat/paseo-plugin.json';
  fs.copyFileSync(path.join(repo,manifest),path.join(root,manifest));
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
  const good="export function lastHostQualification(){return null;}export async function qualifyHost(client:QualificationClient):Promise<VersionDecision>{return 'AVAILABLE';}";
  put("runtime/typed.mts",head+good);
  put(file,"export {lastHostQualification,qualifyHost} from './typed.mts';");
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

test('the current phase requires product contracts even when fallback fixtures exist',t=>{
  const {root,put}=fixture(t);
  const phase=currentPhase(repo,history(repo));
  fs.unlinkSync(path.join(root,'stage/terminal-chat/server/diagnostic-outlet.ts'));
  for(const [rule,file] of [['S2','runtime/host-version-gate.ts'],['S3','server/diagnostic-outlet.ts']]){
    const missing=run(root,rule);
    assert.equal(missing.exit,2);
    assert.deepEqual(missing.statuses,[]);
    assert.ok(missing.findings.some(hit=>hit.file==='stage/terminal-chat/'+file && hit.reason==='MISSING_REQUIRED_CONTRACT'));
    assert.equal(run(root,rule,{phase}).exit,2);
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
    copyProductContract(root,rule);
    assert.equal(run(root,rule,{fixtureRoot:broken}).exit,0);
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
  put('runtime/host-version-gate.ts',"import type {QualificationClient,VersionDecision} from "+contract+";export function lastHostQualification(){return null;}export async function qualifyHost(client:QualificationClient):Promise<VersionDecision>{return 'AVAILABLE';}"+helper(sdk));
  put('server/diagnostic-outlet.ts',outlet+helper(host));
  for(const [rule,target] of [['S2',sdk],['S3',host]]){
    assert.deepEqual(run(root,rule).findings,[]);
    put('server/conversion.ts',helper(target));
    assert.ok(run(root,rule).findings.some(f=>f.reason==='PROTECTED_TYPE_ERASED'));
    fs.unlinkSync(path.join(root,'stage/terminal-chat/server/conversion.ts'));
  }
});

test('IMPLICIT_ANY checks edited TS and TSX while typed registrations use S3',t=>{
  const {root,put,outlet}=fixture(t);
  const host="import type {PluginServerContext} from '@getpaseo/plugin/server';";
  const file='index.server.ts';
  put(file,"export default function register(server){server.registerSettings({});}");
  put('client/view.tsx',"export function view({label}){return label;}");
  put('server/field.ts',"export class Wiring{server;}");
  put('server/untyped.mjs',"export const wire=server=>server.handle(1,2);");
  const reasons=run(root,'IMPLICIT_ANY').findings;
  assert.deepEqual(reasons.map(hit=>[hit.file,hit.reason]).sort(),['client/view.tsx',file,'server/field.ts'].map(name=>['stage/terminal-chat/'+name,'IMPLICIT_ANY']).sort());
  put('client/view.tsx',"export function view({label}:{label:string}){return label;}");
  put('server/field.ts',"export class Wiring{server:unknown;}");
  const hook="function register(server:PluginServerContext){server.registerSettings({} as never);}";
  put(file,host+hook);
  assert.equal(run(root,'IMPLICIT_ANY').exit,0);
  assert.ok(run(root,'S3').findings.some(h=>h.file.endsWith(file) && h.reason==='REGISTRATION_OUTSIDE_OUTLET'));
  put(file,'export {};');
  put('server/diagnostic-outlet.ts',outlet+host+hook);
  assert.equal(run(root,'IMPLICIT_ANY').exit,0);
  assert.equal(run(root,'S3').exit,0);
});

test('返工5-裁定3 SDK 类型红例覆盖懒初始化、函数解构、版本读取与跨模块传参',t=>{
  const {root,put}=fixture(t);
  put('sdk.mjs',fs.readFileSync(path.join(repo,'stage/terminal-chat/sdk.mjs')));
  const sdk="import {DaemonClient} from '../sdk.mjs';";
  const shapes={
    lazy:"let client:DaemonClient|undefined;export function read(o:ConstructorParameters<typeof DaemonClient>[0]){client??=new DaemonClient(o);return client.getDaemonStatus();}",
    bindings:"export function read({getDaemonStatus:status}:DaemonClient){return status();}",
    field:"export class Gate{constructor(c:DaemonClient){this.info=c.getLastServerInfoMessage();}info;}",
    event:"export function watch(c:DaemonClient){return c.on('status',m=>m.payload.version);}",
    helper:"export const take=(c:DaemonClient)=>c.getLastServerInfoMessage()?.version;",
  };
  for(const [name,body] of Object.entries(shapes))put('server/'+name+'.ts',sdk+body);
  put('server/caller.ts',sdk+"import {take} from './helper';export const read=(c:DaemonClient)=>take(c);");
  const expressions=['{...c.getLastServerInfoMessage()}','c.getLastServerInfoMessage()?.version===expected',
    "c.getLastServerInfoMessage()?.['version']","Reflect.get(c.getLastServerInfoMessage()??{},'version')",
    '[c.getLastServerInfoMessage()]','JSON.parse(JSON.stringify(c.getLastServerInfoMessage()))',
    'Object.assign({},c.getLastServerInfoMessage())','c.getLastServerInfoMessage()?.capabilities'];
  put('server/read.ts',sdk+"\nexport function read(c:DaemonClient,expected:string){return [\n"+expressions.join(',\n')+"\n];}");
  const hits=run(root,'S2').findings.filter(h=>h.reason==='VERSION_MATERIAL_OUTSIDE_GATE');
  for(const name of Object.keys(shapes))assert.ok(hits.some(h=>h.file.endsWith('/'+name+'.ts')),name);
  assert.deepEqual(hits.filter(h=>h.file.endsWith('/read.ts')).map(h=>h.line),expressions.map((_,i)=>i+3));
});
test('返工5-裁定3 宿主类型红例覆盖字段、参数属性、入口解构、辅助函数及模块变量',t=>{
  const {root,put}=fixture(t);
  const host="import type {PluginServerContext as Host} from '@getpaseo/plugin/server';";
  put('server/source.ts',host+'export declare const host:Host;');
  put('server/field.mjs',"import {host} from './source.ts';export class Wiring{constructor(server=host){this.server=server;}start(){this.server.handle(route,fn);}}");
  const shapes={
    property:'export class Wiring{constructor(private readonly server:Host){}start(){this.server.registerSettings(def);}}',
    object:'export function wire({host}:{host:Host}){host.handle(route,fn);}',
    module:'let server:Host;export function set(s:Host){server=s;}export function later(){server.registerSettings(def);}',
    second:'export function wire(options:unknown,server:Host){server.registerSettings(def);}',
    helper:'export function wire(server:Host){const {handle:h}=server;h(route,fn);}',
  };
  for(const [name,body] of Object.entries(shapes))put('server/'+name+'.ts',host+body);
  put('index.server.ts',host+'export default function contribute({handle,registerSettings}:Host){registerSettings(def);handle(route,fn);}');
  const hits=run(root,'S3').findings.filter(h=>h.reason==='REGISTRATION_OUTSIDE_OUTLET');
  for(const name of ['index.server.ts','server/field.mjs',...Object.keys(shapes).map(key=>'server/'+key+'.ts')]){
    assert.ok(hits.some(h=>h.file==='stage/terminal-chat/'+name),name);
  }
});

test('IMPLICIT_ANY reports only changed lines of the existing TS entry',t=>{
  const {root,put}=fixture(t);
  const file='index.server.ts';
  const original=fs.readFileSync(path.join(repo,'stage/terminal-chat',file));
  put(file,original);
  assert.equal(run(root,'IMPLICIT_ANY').exit,0);
  put(file,Buffer.concat([original,Buffer.from('\n')]));
  assert.equal(run(root,'IMPLICIT_ANY').exit,0);
  const source=original.toString('utf8'),signature='function contribute(server)';
  const changedLine=source.split('\n').findIndex(line=>line.includes(signature))+1;
  assert.ok(changedLine>0,'fixture must change the untyped contribute parameter');
  put(file,source.replace(signature,'function contribute(host)'));
  const checked=run(root,'IMPLICIT_ANY');
  assert.equal(checked.exit,1);
  assert.deepEqual(checked.findings.map(hit=>[hit.file,hit.reason,hit.line]),[['stage/terminal-chat/'+file,'IMPLICIT_ANY',changedLine]]);
});

test('IMPLICIT_ANY respects contextual React state and React Native event types',t=>{
  const {root,put}=fixture(t);
  put('client/view.tsx',"import {useState} from 'react';import {TextInput} from 'react-native';export function View(){const [,set]=useState<string[]>([]);return <TextInput onChangeText={value=>set(previous=>[...previous,value])}/>;}");
  const result=run(root,'IMPLICIT_ANY');
  assert.equal(result.exit,0,JSON.stringify(result.findings));
});
