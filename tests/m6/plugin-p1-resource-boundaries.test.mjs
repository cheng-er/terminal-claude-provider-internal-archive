import {copyProductContract} from './fixtures/plugin-p1-product-contract.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {run} from '../../deploy/plugin-p1/check.mjs';
import {baseFiles} from './fixtures/plugin-p1-review2.mjs';

const repo=path.resolve(import.meta.dirname,'../..');
const prefix='stage/terminal-chat/';
const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework5/fixtures'));
function fixture(t,rule){
  fs.mkdirSync(parent,{recursive:true});
  const root=fs.mkdtempSync(path.join(parent,'resources-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  if(rule)copyProductContract(root,rule);
  function write(file,text){
    const target=path.join(root,prefix,file);
    fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,text);
  }
  for(const [name,body] of Object.entries(baseFiles))if(!name.startsWith('deploy/'))write(name,body);
  for(const file of ['sdk.mjs','tools/plugin-files/sdk.mjs','sdk-artifact.mjs','tools/plugin-files/sdk-artifact.mjs']){
    const target=path.join(repo,prefix,file);
    if(fs.existsSync(target))write(file,fs.readFileSync(target));
  }
  function reasons(rule,file,body){
    write(file,body);
    const result=run(root,rule);
    assert.notEqual(result.exit,2,JSON.stringify(result.findings));
    return result.findings.filter(f=>f.file===prefix+file).map(f=>f.reason);
  }
  return {root,write,reasons};
}
test('review5 S1 SDK root exports, path segments and documentation',t=>{
  const {write,reasons}=fixture(t);
  write('server/barrel.mjs',"export {manifestFile as location} from '../sdk-artifact.mjs';");
  const file='server/load5.mjs';
  for(const code of [
    "import {artifactRoot} from '../sdk-artifact.mjs';export const dist=artifactRoot;",
    "import {artifactManifest} from '../tools/plugin-files/sdk.mjs';export const m=artifactManifest;",
    "import {location as x} from './barrel.mjs';export const m=x;",
    "import path from 'node:path';export const m=path.resolve(import.meta.dirname,'..','sdk','manifest.json');"
  ])assert.ok(reasons('S1',file,code).length,code);
  assert.deepEqual(reasons('S1',file,"export const help='详见 https://docs.claude.com/en/docs/claude-code/sdk/sdk-overview';"),[]);
});
test('review5 S2 resolved manifest paths, reader helper and loader verification',t=>{
  const {reasons}=fixture(t,'S2'),file='server/ver5.mjs';
  for(const body of [
    "import fs from 'node:fs';import path from 'node:path';export const range=()=>JSON.parse(fs.readFileSync(path.join(import.meta.dirname,'..','paseo-plugin.json'),'utf8')).requirements.paseo;",
    "import fs from 'node:fs';const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8'));export const range=()=>readJson(new URL('../paseo-plugin.json',import.meta.url)).requirements.paseo;"
  ])assert.ok(reasons('S2',file,body).includes('VERSION_MATERIAL_OUTSIDE_GATE'));
  const body="import {readSdkArtifact} from './sdk-artifact.mjs';export const verify=()=>readSdkArtifact();";
  for(const file of ['sdk.mjs','tools/plugin-files/sdk.mjs'])assert.deepEqual(reasons('S2',file,body),[]);
  assert.ok(reasons('S2',file,body.replace('./sdk-artifact','../sdk-artifact')).length);
});
test('review5 S3 ACP protocol writer, stream inspection and fd routing',t=>{
  const {reasons}=fixture(t,'S3'),file='server/diag5.mjs';
  assert.deepEqual(reasons('S3',file,'export const tty=()=>Boolean(process.stdout.isTTY);export const width=()=>process.stdout.columns??80;'),[]);
  for(const code of ["process.stdout.write('x');","import {stdout as channel} from 'node:process';channel.write('x');","import fs from 'node:fs';fs.writeSync(1,'x');"]){
    assert.ok(reasons('S3',file,code).includes('STDOUT_OUTSIDE_PROTOCOL_WRITER'),code);
    assert.deepEqual(reasons('S3','bridge.mjs',code),[]);
    assert.ok(reasons('S3','logging.mjs',code).includes('STDOUT_OUTSIDE_PROTOCOL_WRITER'));
  }
  assert.ok(reasons('S3',file,"import fs from 'node:fs';fs.writeSync(2,'x');").includes('DIAGNOSTIC_SINK_OUTSIDE_OUTLET'));
});
test('review5 S3 environment destructuring and bracket access identify the log root',t=>{
  const {reasons}=fixture(t,'S3');
  for(const body of [
    "import fs from 'node:fs';import path from 'node:path';const {TERMINAL_CHAT_LOG_DIR:dir}=process.env;export function report(e){fs.appendFileSync(path.join(dir,'plugin.ndjson'),e.message);}",
    "import fs from 'node:fs/promises';import path from 'node:path';export async function report(e){await fs.appendFile(path.join(process.env['TERMINAL_CHAT_LOG_DIR'],'plugin.ndjson'),e.message);}"
  ])assert.ok(reasons('S3','server/diag5.mjs',body).includes('LOG_FILE_OUTSIDE_OUTLET'));
});
