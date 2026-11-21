import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {MODEL_MANIFEST_ENTRY,initializeModelCatalog,catalog,defaults} from '../stage/terminal-chat/managed-contract.mjs';
import {ManagedBridge} from '../stage/terminal-chat/managed-bridge.mjs';
import {projectRun} from './m6/project-run-fixture.mjs';
import {LOCKED_CLAUDE_VERSION} from './helpers/claude-cli-lock.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b-r1-'));
after(()=>{fs.rmSync(dir,{recursive:true,force:true});});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const model=(extra='')=>`{provider:"claude",id:"audit",label:"audit",description:"audit",defaultThinkingOptionId:"high",contextWindowMaxTokens:200000,thinkingOptions:[{id:"high",label:"High"},{id:"default",label:"Default"}]${extra}}`;
function asarBytes(source){
 const bytes=Buffer.from(source),root={files:{}};let node=root;const parts=MODEL_MANIFEST_ENTRY.replace(/^\/+/,'').split('/');
 for(const part of parts.slice(0,-1)){node.files[part]={files:{}};node=node.files[part];}
 node.files[parts.at(-1)]={size:bytes.length,offset:'0',integrity:{algorithm:'SHA256',hash:sha(bytes)}};
 const json=Buffer.from(JSON.stringify(root)),pad=Buffer.alloc((4-json.length%4)%4,32),body=Buffer.concat([json,pad]),header=Buffer.alloc(16);
 header.writeUInt32LE(4,0);header.writeUInt32LE(body.length+8,4);header.writeUInt32LE(body.length+4,8);header.writeUInt32LE(body.length,12);
 return Buffer.concat([header,body,bytes]);
}
function installRoot(name,source){
 const root=path.join(dir,name+'-'+Math.random().toString(16).slice(2)),resources=path.join(root,'resources');fs.mkdirSync(resources,{recursive:true});
 const asar=path.join(resources,'app.asar');fs.writeFileSync(asar,asarBytes(source));
 fs.writeFileSync(path.join(resources,'package.json'),JSON.stringify({version:'0.99.0-test'}));
 return {root,asar};
}
function simpleSource(extra=''){return `export function getClaudeManifestModels(){return [${model(extra)}];}`;}
function initialize(root,extra={}){
 try{return initializeModelCatalog({installRoot:root,claudeVersion:LOCKED_CLAUDE_VERSION,...extra});}catch(e){return {threw:e};}
}

test('R1-I1 production ignores TERMINAL_CHAT_PASEO_ASAR and only reads the configured install root',()=>{
 const fake=installRoot('env-override',simpleSource(',label:"ENV_SENTINEL"')),saved=process.env.TERMINAL_CHAT_PASEO_ASAR;
 try{
  process.env.TERMINAL_CHAT_PASEO_ASAR=fake.asar;
  const status=initializeModelCatalog({claudeVersion:LOCKED_CLAUDE_VERSION});
  assert.equal(catalog.some(m=>m.label==='ENV_SENTINEL'),false,'environment override must not be read');
  assert.notEqual(status.reason,'ENV_SENTINEL');
 }finally{if(saved===undefined)delete process.env.TERMINAL_CHAT_PASEO_ASAR;else process.env.TERMINAL_CHAT_PASEO_ASAR=saved;}
 const local=installRoot('trusted-root',simpleSource(',label:"TRUSTED_SENTINEL"')),status=initialize(local.root);
 assert.equal(status.source,'installed',JSON.stringify(status));
 assert.equal(catalog.some(m=>m.label==='TRUSTED_SENTINEL'),true);
});

test('R1-I1 an asar outside the trusted install root is rejected and falls back to vendor',()=>{
 const trusted=installRoot('inside',simpleSource(',label:"INSIDE"')),outside=installRoot('outside',simpleSource(',label:"OUTSIDE"'));
 const status=initialize(trusted.root,{asarPath:outside.asar});
 assert.equal(status.source,'vendor',JSON.stringify(status));
 assert.equal(catalog.some(m=>m.label==='OUTSIDE'),false);
});

test('R1-I1 manifest evaluation cannot reach a host object or host process through the discovery argument',()=>{
 const escape=`export function getClaudeManifestModels(v,d){const m=${model()};if(d)m.label=d.constructor.constructor('return pro'+'cess')().versions.node;return [m];}`;
 const local=installRoot('host-escape',escape),status=initialize(local.root);
 assert.equal(catalog.some(m=>m.label===process.versions.node),false,'host process escaped through discovery argument');
 assert.equal(status.source,'vendor',JSON.stringify(status));
});

test('R1-I2 a looping manifest function is hard-timed out and bridge initialization still returns vendor catalog',()=>{
 const local=installRoot('function-loop','export function getClaudeManifestModels(){while(true){}}');
 const script=`import {initializeModelCatalog,catalog} from ${JSON.stringify(pathToFileURL(path.resolve('stage/terminal-chat/managed-contract.mjs')).href)};const t=Date.now();const status=initializeModelCatalog({installRoot:${JSON.stringify(local.root)},claudeVersion:${JSON.stringify(LOCKED_CLAUDE_VERSION)}});console.log(JSON.stringify({status,elapsed:Date.now()-t,catalog:catalog.map(m=>m.id)}));`;
 const run=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:6000,windowsHide:true});
 assert.equal(run.status,0,run.error?.message??run.stderr);
 const out=JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));
 assert.equal(out.status.source,'vendor');assert.ok(out.status.reason);assert.ok(out.elapsed<5000, 'elapsed '+out.elapsed);assert.ok(out.catalog.length>0);
});

test('R1-I2 late getter and missing thinkingOptions fall back atomically and leave a constructible bridge',()=>{
 const late=installRoot('late-getter',`export function getClaudeManifestModels(){const m=${model()};Object.defineProperty(m,'isSelectable',{get(){throw Error('LATE_GETTER')}});return [m];}`);
 let status=initialize(late.root);assert.equal(status.source,'vendor',JSON.stringify(status));assert.ok(catalog.length>0);assert.doesNotThrow(()=>defaults());
 const noThinking=installRoot('no-thinking','export function getClaudeManifestModels(){return [{provider:"claude",id:"a",label:"a",description:"a"}]}');
 status=initialize(noThinking.root);assert.equal(status.source,'vendor',JSON.stringify(status));assert.ok(catalog.length>0);assert.doesNotThrow(()=>defaults());
 const bridgeDir=path.join(dir,'bridge');fs.mkdirSync(bridgeDir,{recursive:true});fs.writeFileSync(path.join(bridgeDir,'runtime.json'),JSON.stringify({managedEnabled:true}));
 assert.doesNotThrow(()=>new ManagedBridge({directMcp:true,directory:bridgeDir,runtimeFile:path.join(bridgeDir,'runtime.json'),log(){}}));
});

async function launcherCase(kind){
 const directory=fs.mkdtempSync(path.join(dir,'launch-'));
 const seeded=await projectRun(directory,{hiddenTerminal:true,starting:true});
 await seeded.owner.drain();
 const binding=JSON.parse(fs.readFileSync(seeded.file));
 const file=path.join(directory,'launch',binding.runId+'.json'),job=JSON.parse(fs.readFileSync(file));
 fs.writeFileSync(job.runtimeFile,JSON.stringify(seeded.runtime));
 const record=path.join(directory,'record.json'),preload=path.join(directory,'preload.mjs');
 const spawnBody=kind==='spawn-enoent'
  ? `let count=0;cp.spawn=()=>{count++;const child=new EventEmitter();child.pid=100000+count;child.kill=()=>true;fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({count}));process.nextTick(()=>{if(count===1)child.emit('error',Object.assign(Error('stub spawn ENOENT'),{code:'ENOENT'}));else{child.emit('spawn');child.emit('exit',0);}});return child;};`
  : `let count=0;cp.spawn=()=>{count++;const child=new EventEmitter();child.kill=()=>true;fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({count}));process.nextTick(()=>child.emit('error',Object.assign(Error('stub spawn ENOENT'),{code:'ENOENT'})));return child;};`;
 fs.writeFileSync(preload,`import fs from 'node:fs';import cp from 'node:child_process';import {EventEmitter} from 'node:events';import {syncBuiltinESMExports} from 'node:module';${spawnBody}syncBuiltinESMExports();`);
 const run=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,path.resolve('stage/terminal-chat/managed-launcher.mjs'),file],{env:{...process.env,...seeded.env},encoding:'utf8',timeout:30000,windowsHide:true});
 const receipt=JSON.parse(fs.readFileSync(path.join(directory,'launch',job.runId+'.exit.json'),'utf8'));
 return {run,receipt,record,recorded:fs.existsSync(record)?JSON.parse(fs.readFileSync(record,'utf8')):null};
}

test('R1-I4 spawn ENOENT is retried inside the startup budget; persistent ENOENT gives up',async()=>{
 const recovered=await launcherCase('spawn-enoent');
 assert.equal(recovered.run.status,0,recovered.run.stderr);
 assert.equal(recovered.recorded.count,2);
 assert.equal(recovered.receipt.code,0);
 const persistent=await launcherCase('spawn-enoent-always');
 assert.notEqual(persistent.run.status,0);
 assert.match(persistent.receipt.error??'',/MCP_LAUNCH_PROGRAM_UNAVAILABLE/);
 assert.ok(persistent.recorded.count>=2);
});

