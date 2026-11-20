import {copyProductContract} from './fixtures/plugin-p1-product-contract.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {run} from '../../deploy/plugin-p1/check.mjs';
import {sha} from '../../deploy/plugin-p1/scan.mjs';
import {checkOffsets} from '../../deploy/plugin-p1/history-offsets.mjs';

const repo=path.resolve(import.meta.dirname,'../..');
const entries=JSON.parse(execFileSync('git',['show','be4ce9606070950253721b69c925c7be68a4493e:deploy/plugin-p1/must-clear.json'],{cwd:repo}));
const prefix='stage/terminal-chat/';
function tree(context,files) {
  const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/gates/fixtures'));
  fs.mkdirSync(parent,{recursive:true});
  const root=fs.mkdtempSync(path.join(parent,'tree-'));
  context.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,prefix),{recursive:true});
  for(const [name,body] of Object.entries(files))write(root,name,body);
  return root;
}
function write(root,name,body) {
  const dest=path.join(root,name.startsWith('deploy/')?name:prefix+name);
  fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,body);
}
function result(root,rule,exit,reason) {
  const answer=run(root,rule,{entries});
  assert.equal(answer.exit,exit,JSON.stringify(answer));
  if(reason)assert.ok(answer.findings.some(row=>row.reason===reason),reason);
}
test('A1 follows re-exports and type-only edges across bundle sides',context=>{
  const root=tree(context,{'index.client.tsx':"export * from './client/api';",'client/api.ts':"export type { Value } from '../shared/common';",'shared/common.ts':'export type Value = string;','server/private.ts':'export type Value = number;'});
  result(root,'A1',0);
  write(root,'shared/common.ts',"export type { Value } from '../server/private';");
  result(root,'A1',1,'BUNDLE_BOUNDARY');
  write(root,'shared/common.ts',"export const value=import(process.env.MODULE);");
  assert.ok(run(root,'S1').findings.some(hit=>hit.reason==='UNRESOLVED_LOAD_TARGET'));
});
test('S1 authenticates actual closure and requires verifier before import',context=>{
  const root=tree(context,{});
  const pkg={name:'@getpaseo/client',version:'1',integrity:'fixture'},member='node_modules/@getpaseo/client/index.js';
  const lock=JSON.stringify({packages:{'node_modules/@getpaseo/client':pkg}});
  const manifest={schema:1,kind:'terminal-claude-sdk-artifact',entries:[member],fileCount:1,files:{[member]:sha('export default 1;')},clientVersion:'1',packages:[pkg],lockfile:{sha256:sha(lock)}};
  const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
  write(root,'sdk/manifest.json',JSON.stringify(manifest));write(root,'sdk/'+member,'export default 1;');write(root,'package-lock.json',lock);
  write(root,'vendor-version.mjs',"export const ARTIFACT_MANIFEST_ANCHOR='"+sha(JSON.stringify(stable(manifest)))+"';export function readSdkArtifact(){}");
  const loader="import {join as combine} from 'node:path'; import {pathToFileURL as url} from 'node:url'; import {readSdkArtifact as verify} from './vendor-version.mjs'; function location(base,entry){return url(combine(base,entry)).href;} export async function open(base){verify({root:base,fresh:true}); return import(location(base,'node_modules/@getpaseo/client/index.js'));}";
  write(root,'tools/plugin-files/sdk.mjs',loader);result(root,'S1',0);
  write(root,'tools/plugin-files/sdk.mjs',loader.replace('verify({root:base,fresh:true});',''));result(root,'S1',1,'LOAD_BEFORE_VERIFY');
  write(root,'tools/plugin-files/sdk.mjs',loader+"import proc from 'node:process';const vars=proc.env;await open(vars.SDK);");
  result(root,'S1',1,'UNBOUND_SDK_ROOT');
  write(root,'tools/plugin-files/sdk.mjs',loader+"const runtime=process;await open(runtime.env.SDK);");
  result(root,'S1',1,'UNBOUND_SDK_ROOT');
  write(root,'tools/plugin-files/sdk.mjs',loader+"const process={env:{SDK:'fixture'}};await open(process.env.SDK);");
  result(root,'S1',0);
  for(const changed of [
    loader.replace('function open(base)','function open(base,verify)'),
    loader.replace('import(location(base,','import(location(other,'),
    loader.replace('return import','base=other;return import'),
    loader.replace("location(base,'node_modules/@getpaseo/client/index.js')","location(base,'../other.js')"),
    loader.replace('url(combine(base,entry))','url(entry)')
  ]){write(root,'tools/plugin-files/sdk.mjs',changed);result(root,'S1',1,'LOAD_BEFORE_VERIFY');}
  write(root,'tools/plugin-files/sdk.mjs',loader);write(root,'sdk/'+member,'changed');result(root,'S1',1,'SDK_BYTES');
  write(root,'sdk/unlisted','extra');result(root,'S1',1,'SDK_FILE_SET');
  write(root,'package-lock.json',JSON.stringify({packages:{}}));result(root,'S1',1,'SDK_LOCK');
  write(root,'vendor-version.mjs','export const ARTIFACT_MANIFEST_ANCHOR="other";');result(root,'S1',1,'SDK_ANCHOR');
});
test('返工3-裁定1 改期望 S3 distinguishes internal values from console output',context=>{
  const root=tree(context,{'index.server.ts':"import './server/host-settings';",'server/host-settings.ts':"function report(error: unknown){return 'PROBE_FAILED';}"});
  copyProductContract(root,'S3');
  result(root,'S3',0);
  write(root,'server/host-settings.ts',"function report(error: Error){return allowed.has(error.name)?error.name:'Other';}");
  result(root,'S3',0);
  write(root,'server/host-settings.ts','function report(err: Error){console.warn(err.stack);}');
  result(root,'S3',1,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
  write(root,'server/host-settings.ts','const body={...process.env};');result(root,'S3',0);
  write(root,'server/host-settings.ts','function probe(f){try{f()}catch(problem){const read={error:problem};return redactText(read.error, home);}}');
  result(root,'S3',0);
});
test('S5 examines parser trivia, not string, regex or template contents',context=>{
  const root=tree(context,{'bridge.mjs':"#!/usr/bin/env node\nconst url='http://local';const regex=/[/][/]/;const template=`/*not*/`;"});
  result(root,'S5',0);
  write(root,'bridge.mjs',"const template=`x${/*actual*/ 4}`; // tail\n");
  const found=run(root,'S5');assert.equal(found.findings.length,2);
});
test('S4 requires the same-mapping resume guard before success',()=>{
  const verify=(prior,next)=>{
    const start=prior.pendingStart;
    return Number.isSafeInteger(start)&&start>=0&&Number.isSafeInteger(next.pendingStart)&&next.pendingStart>=start;
  };
  assert.equal(checkOffsets(verify).passed,true);
  const regression=checkOffsets((prior,next)=>next.pendingStart>=0);
  assert.equal(regression.cases.find(row=>row.name==='back').ok,false);
});
test('A2 refuses private entry imports, aliases and unguarded adapters',context=>{
  const root=tree(context,{'server/provider.ts':"import {runAcpProvider} from '@getpaseo/plugin/server/acp';"});
  result(root,'A2',0);write(root,'server/provider.ts',"import {DaemonClient as Wire} from '@getpaseo/client/dist/daemon-client.js'; new Wire();");
  result(root,'A2',1,'PRIVATE_SDK_EDGE');result(root,'A2',1,'PRIVATE_HOST_CALL');
  write(root,'server/provider.ts','export {};');write(root,'runtime/paseo-private-adapter.mjs','export function openPrivateAdapter(){return undefined;}');
  result(root,'A2',1,'ADAPTER_GUARDS');
});
test('A3 rejects proxy, private card withdrawal and retired input',context=>{
  const root=tree(context,{'hook.mjs':"emit({type:'session.permission_resolved'});"});
  result(root,'A3',0);write(root,'native-mcp.mjs',"import https from 'node:https';https.createServer();");
  result(root,'A3',1,'CUSTOM_MCP_PROXY');write(root,'hook.mjs',"sink.write(term,'\\r'); register('/show-terminal'); client.respondToPermissionAndWait();");
  for(const reason of ['KEY_INPUT_CAPABILITY','RETIRED_COMMAND','APPROVAL_WITHOUT_HOOK'])result(root,'A3',1,reason);
});
test('A4 distinguishes own JSON, host writes, and rollback of the entire registry',context=>{
  const root=tree(context,{'state.mjs':"writeFile(join(stateRoot,'managed','s.json'),data);"});
  result(root,'A4',0);write(root,'state.mjs',"import {writeFile} from 'fs';import {join} from 'path';const agents=join(home,'.paseo','agents'); const file=join(agents,id); writeFile(file,data);");
  result(root,'A4',1,'HOST_INTERNAL_WRITE');write(root,'deploy/engine.mjs','const old=t.originalRegistry[name];');
  result(root,'A4',1,'RESTORE_STALE_TREE');
  write(root,'index.server.ts',"import {read} from './server/legacy-history';export default server=>server.handle('history.read',read);");
  write(root,'server/legacy-history.ts',"import fs from 'fs';export const read=()=>fs.writeFileSync(file,data);");result(root,'A4',1,'READ_ONLY_WRITER');
});
test('A5 rejects missing or form-supplied roots and denies settings writer capabilities',context=>{
  const wiring="import {registerHostSettings} from './server/host-settings';";
  const root=tree(context,{'index.server.ts':wiring+"import {runtime} from './server/trusted-bootstrap';registerHostSettings(server,{protectedRoots:runtime.protectedRoots});",
    'server/trusted-bootstrap.ts':'export const runtime={protectedRoots:[]};',
    'server/host-settings.ts':'export function registerHostSettings(server){server.registerSettings({});}'});
  result(root,'A5',0);write(root,'index.server.ts',wiring+'registerHostSettings(server);');result(root,'A5',1,'MISSING_TRUSTED_ROOTS');
  write(root,'index.server.ts','const runtime=form;registerHostSettings(server,{protectedRoots:runtime.protectedRoots});');result(root,'A5',1,'MISSING_TRUSTED_ROOTS');
  write(root,'index.server.ts',wiring+'registerHostSettings(server);');
  write(root,'server/host-settings.ts',"import fs from 'node:fs';export function registerHostSettings(server){server.registerSettings({});fs.writeFileSync('fixture','synthetic');}");result(root,'A5',1,'SETTINGS_ACTIVATION_WRITE');
});
test('返工5-裁定3 改期望 S2 keeps host qualification, integrity and private identity independent (synthetic only)',async context=>{
  const contract="export function qualify({version,required,identity,intact,abi}){const match=/^0[.]16[.]([0-9]+)$/.exec(version); const available=!!match && Number(match[1])>=2 && required && identity && intact;return {available,write:available && abi};}";
  const root=tree(context,{'startup-checks.mjs':contract});
  copyProductContract(root,'S2');
  result(root,'S2',0);
  const {qualify}=await import(pathToFileURL(path.join(root,prefix,'startup-checks.mjs')));
  const control={version:'0.16.2',required:true,identity:true,intact:true,abi:true};
  for(const [changes,available,writeAllowed] of [[{},true,true],[{version:'0.16.3'},true,true],[{required:false},false,false],[{version:'0.17.0'},false,false],[{version:'0.16.3-beta.1'},false,false],[{identity:false},false,false],[{abi:false},true,false],[{intact:false},false,false]]){
    assert.deepEqual(qualify({...control,...changes}),{available,write:writeAllowed});
  }
  write(root,'paseo-plugin.json','{"requirements":{"paseo":"0.16.2"}}');result(root,'S2',1,'HOST_RANGE_REQUIRED');
  write(root,'tools/plugin-files/sdk.mjs','export class DaemonClient {}');
  write(root,'index.server.ts',"import {ok} from './startup-checks.mjs';import {DaemonClient} from './tools/plugin-files/sdk.mjs';ok(new DaemonClient());");
  write(root,'startup-checks.mjs','export function ok(peer,sdkVersion){const daemonVersion=peer.getLastServerInfoMessage()?.version;return daemonVersion===sdkVersion;}');
  write(root,'paseo-plugin.json','{"requirements":{"paseo":">=0.16.2 <0.17.0"}}');
  result(root,'S2',0);
});
test('CLI returns 2 for no coverage, malformed input, bad flags',context=>{
  const root=tree(context,{'bridge.mjs':'export {};'});
  const cli=path.resolve(import.meta.dirname,'../../deploy/check-plugin-p1.mjs');
  const code=args=>spawnSync(process.execPath,[cli,'--root',root,...args],{encoding:'utf8',windowsHide:true}).status;
  assert.equal(code(['--rule','S5']),0);assert.equal(code(['--rule','A1']),2);assert.equal(code(['--rule','unknown']),2);
  write(root,'bridge.mjs','const = ;');assert.equal(code(['--rule','S5']),2);
});
