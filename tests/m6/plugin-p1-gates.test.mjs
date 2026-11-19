import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {run,validateRegistry} from '../../deploy/plugin-p1/check.mjs';
import {sha} from '../../deploy/plugin-p1/scan.mjs';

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
  const answer=run(root,rule,{registry:[]});
  assert.equal(answer.exit,exit,JSON.stringify(answer));
  if(reason)assert.ok(answer.findings.some(row=>row.reason===reason),reason);
}
test('A1 follows re-exports and type-only edges across bundle sides',context=>{
  const root=tree(context,{'index.client.tsx':"export * from './client/api';",'client/api.ts':"export type { Value } from '../shared/common';",'shared/common.ts':'export type Value = string;','server/private.ts':'export type Value = number;'});
  result(root,'A1',0);
  write(root,'shared/common.ts',"export type { Value } from '../server/private';");
  result(root,'A1',1,'BUNDLE_BOUNDARY');
  write(root,'shared/common.ts',"export const value=import(process.env.MODULE);");
  result(root,'A1',1,'DYNAMIC_EDGE');
});
test('S1 authenticates actual closure and requires verifier before import',context=>{
  const root=tree(context,{});
  const pkg={name:'@getpaseo/client',version:'1',integrity:'fixture'},member='node_modules/@getpaseo/client/index.js';
  const lock=JSON.stringify({packages:{'node_modules/@getpaseo/client':pkg}});
  const manifest={schema:1,kind:'terminal-claude-sdk-artifact',entries:[member],fileCount:1,files:{[member]:sha('export default 1;')},clientVersion:'1',packages:[pkg],lockfile:{sha256:sha(lock)}};
  const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
  write(root,'sdk/manifest.json',JSON.stringify(manifest));write(root,'sdk/'+member,'export default 1;');write(root,'package-lock.json',lock);
  write(root,'vendor-version.mjs',"export const ARTIFACT_MANIFEST_ANCHOR='"+sha(JSON.stringify(stable(manifest)))+"';");
  const loader="import {readSdkArtifact} from './vendor-version.mjs'; export async function loadSdkFrom(root){readSdkArtifact({root,fresh:true}); return import(entryUrl(root,'entry'));}";
  write(root,'sdk.mjs',loader);result(root,'S1',0);
  write(root,'sdk.mjs',loader.replace('readSdkArtifact({root,fresh:true});',''));result(root,'S1',1,'LOAD_BEFORE_VERIFY');
  write(root,'sdk.mjs',loader);write(root,'sdk/'+member,'changed');result(root,'S1',1,'SDK_BYTES');
  write(root,'sdk/unlisted','extra');result(root,'S1',1,'SDK_FILE_SET');
  write(root,'package-lock.json',JSON.stringify({packages:{}}));result(root,'S1',1,'SDK_LOCK');
  write(root,'vendor-version.mjs','export const ARTIFACT_MANIFEST_ANCHOR="other";');result(root,'S1',1,'SDK_ANCHOR');
});
test('S3 disallows unbounded error output and rereading error.name',context=>{
  const root=tree(context,{'server/host-settings.ts':"function report(error: unknown){return 'PROBE_FAILED';}"});
  result(root,'S3',0);
  write(root,'server/host-settings.ts',"function report(error: Error){return allowed.has(error.name)?error.name:'Other';}");
  result(root,'S3',1,'UNTRUSTED_ERROR_NAME');
  write(root,'server/host-settings.ts','function report(err: Error){console.warn(err.stack);}');
  result(root,'S3',1,'RAW_EXCEPTION');
  write(root,'server/host-settings.ts','const pendingError = redactText(read.error, home);');
  result(root,'S3',1,'FREE_TEXT_DIAGNOSTIC');
});
test('S5 examines parser trivia, not string, regex or template contents',context=>{
  const root=tree(context,{'bridge.mjs':"#!/usr/bin/env node\nconst url='http://local';const regex=/[/][/]/;const template=`/*not*/`;"});
  result(root,'S5',0);
  write(root,'bridge.mjs',"const template=`x${/*actual*/ 4}`; // tail\n");
  const found=run(root,'S5',{registry:[]});assert.equal(found.findings.length,2);
});
test('S4 requires the same-mapping resume guard before success',context=>{
  const guard="function mappingProgress(prior,next){const resume=Object.hasOwn(prior,'pendingStart')?prior.pendingStart:prior.checkpoint; if(!Number.isSafeInteger(resume)||resume<0||resume>prior.checkpoint||next.pendingStart<resume)return false;return true;}";
  const root=tree(context,{'deploy/active-baseline.mjs':guard});
  result(root,'S4',0);write(root,'deploy/active-baseline.mjs',guard.replace('next.pendingStart<resume','false'));
  result(root,'S4',1,'OFFSET_REGRESSION_UNGUARDED');
});
test('registry rejects duplicates, stale, modified and expired instances',context=>{
  const root=tree(context,{'bridge.mjs':'// legacy\nexport {};'});
  const {file,site,hash,line}=run(root,'S5',{registry:[]}).findings[0];
  const entry={file,site,hash,line,rule:'S5',reason:'FIRST_PARTY_COMMENT',baseline:'7eaff84',owner:'T3',deadline:'T3',approval:'主会话 11-19 第二轮任务单预批（未改旧点）'};
  assert.equal(run(root,'S5',{registry:[entry],apply:true}).exit,0);
  assert.throws(()=>validateRegistry([entry,entry]));assert.throws(()=>validateRegistry([entry],'T3'));
  assert.throws(()=>validateRegistry([{...entry,file:'stage/terminal-chat/*'}]));
  write(root,'bridge.mjs','// legacy\nexport const changed=true;');
  assert.ok(run(root,'S5',{registry:[entry],apply:true}).findings.some(row=>row.reason==='STALE_REGISTRATION'));
  write(root,'bridge.mjs','export {};');assert.equal(run(root,'S5',{registry:[entry],apply:true}).exit,1);
});
test('CLI returns 2 for no coverage, malformed input, bad flags',context=>{
  const root=tree(context,{'bridge.mjs':'export {};'});
  const cli=path.resolve(import.meta.dirname,'../../deploy/check-plugin-p1.mjs');
  const code=args=>spawnSync(process.execPath,[cli,'--root',root,...args],{encoding:'utf8',windowsHide:true}).status;
  assert.equal(code(['--rule','S5']),0);assert.equal(code(['--rule','A1']),2);assert.equal(code(['--rule','unknown']),2);
  write(root,'bridge.mjs','const = ;');assert.equal(code(['--rule','S5']),2);
});
