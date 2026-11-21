import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {MODEL_MANIFEST_ENTRY,initializeModelCatalog,catalog,defaults,configOptions,argv} from '../stage/terminal-chat/managed-contract.mjs';
import {LOCKED_CLAUDE_VERSION} from './helpers/claude-cli-lock.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b-r2-'));
after(()=>{fs.rmSync(dir,{recursive:true,force:true});});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function asarBytes(source,{unpacked=false,packageUnpacked=false}={}){
 const bytes=Buffer.from(source),root={files:{}};let node=root;const parts=MODEL_MANIFEST_ENTRY.replace(/^\/+/,'').split('/');
 for(const part of parts.slice(0,-1)){node.files[part]={files:{}};node=node.files[part];}
 node.files[parts.at(-1)]={size:bytes.length,offset:'0',...(unpacked?{unpacked:true}:{}),integrity:{algorithm:'SHA256',hash:sha(bytes)}};
 root.files['package.json']={size:2,offset:String(bytes.length),...(packageUnpacked?{unpacked:true}:{}),integrity:{algorithm:'SHA256',hash:sha(Buffer.from('{}'))}};
 const json=Buffer.from(JSON.stringify(root)),body=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]),header=Buffer.alloc(16);
 header.writeUInt32LE(4,0);header.writeUInt32LE(body.length+8,4);header.writeUInt32LE(body.length+4,8);header.writeUInt32LE(body.length,12);
 return Buffer.concat([header,body,bytes,Buffer.from('{}')]);
}
function archive(name,source,options={}){
 const root=path.join(dir,name+'-'+Math.random().toString(16).slice(2)),resources=path.join(root,'resources');fs.mkdirSync(resources,{recursive:true});
 const asar=path.join(resources,'app.asar');fs.writeFileSync(asar,asarBytes(source,options));return {root,asar};
}
const model=(id='audit',efforts='[{"id":"high","label":"High"}]',defaultEffort='high')=>`{provider:"claude",id:"${id}",label:"${id}",description:"audit",thinkingOptions:${efforts},defaultThinkingOptionId:"${defaultEffort}",contextWindowMaxTokens:200000}`;


test('R2-N1 unpacked manifest and package entries are rejected with UNPACKED_NOT_ALLOWED',()=>{
 const f=archive('unpacked-manifest',`export function getClaudeManifestModels(){return [${model()}];}`,{unpacked:true}),outside=path.join(dir,'outside-manifest');
 const target=path.join(outside,MODEL_MANIFEST_ENTRY.replace(/^\/+/,''));fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,`export function getClaudeManifestModels(){return [${model('outside')}];}`);
 const link=f.asar+'.unpacked';if(!fs.existsSync(link))fs.symlinkSync(outside,link,'junction');
 const status=initializeModelCatalog({installRoot:f.root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.equal(status.source,'vendor');assert.match(String(status.reason),/UNPACKED_NOT_ALLOWED/);assert.equal(catalog.some(m=>m.id==='outside'),false);
 const pkg=archive('unpacked-package',`export function getClaudeManifestModels(){return [${model()}];}`,{packageUnpacked:true});
 const pkgStatus=initializeModelCatalog({installRoot:pkg.root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.equal(pkgStatus.source,'vendor');assert.match(String(pkgStatus.reason),/UNPACKED_NOT_ALLOWED/);
});

test('R2-N3 one unsupported model is removed with a diagnostic; only unusable catalog falls back',()=>{
 const mixed=archive('mixed-effort',`export function getClaudeManifestModels(){return [${model('good')},${model('banana','[{"id":"banana","label":"Banana"}]','banana')}];}`);
 const status=initializeModelCatalog({installRoot:mixed.root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.equal(status.source,'installed');assert.equal(catalog.some(m=>m.id==='good'),true);assert.equal(catalog.some(m=>m.id==='banana'),false);
 assert.equal(Array.isArray(status.removedModels),true);assert.equal(status.removedModels.some(row=>row.id==='banana'&&/EFFORT/.test(row.reason)),true);
 assert.doesNotThrow(()=>argv(defaults()));
 const only=archive('only-banana',`export function getClaudeManifestModels(){return [${model('banana','[{"id":"banana","label":"Banana"}]','banana')}];}`);
 const onlyStatus=initializeModelCatalog({installRoot:only.root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.equal(onlyStatus.source,'vendor');assert.ok(catalog.length>0);assert.doesNotThrow(()=>argv(defaults()));assert.ok(configOptions(defaults())[1].options.length>0);
});

