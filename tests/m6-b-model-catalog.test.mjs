import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {MODEL_MANIFEST_ENTRY,DEFAULT_PASEO_INSTALL_ROOT,readAsarFile,loadInstalledClaudeManifest,initializeModelCatalog,catalog,getManifestModels,modelCatalogStatus} from '../stage/terminal-chat/managed-contract.mjs';
import {modelCapacity} from '../stage/terminal-chat/usage.mjs';
import {LOCKED_CLAUDE_VERSION} from './helpers/claude-cli-lock.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b3-catalog-'));
after(()=>fs.rmSync(dir,{recursive:true,force:true}));
const vendorSource=fs.readFileSync(path.resolve(import.meta.dirname,'../stage/terminal-chat/vendor/claude-model-manifest.mjs'),'utf8');
function manifestSource(extra=''){
 return vendorSource.replace('export const CLAUDE_MODEL_MANIFEST = [','export const CLAUDE_MODEL_MANIFEST = ['+extra);
}
function asar(files){
 const root={files:{}},chunks=[];let offset=0;
 for(const [name,value] of Object.entries(files)){
  const bytes=Buffer.isBuffer(value)?value:Buffer.from(value),parts=name.replace(/^\/+/,'').split('/');let node=root;
  for(let i=0;i<parts.length-1;i++){node.files[parts[i]]??={files:{}};node=node.files[parts[i]];}
  node.files[parts.at(-1)]={size:bytes.length,offset:String(offset),integrity:{algorithm:'SHA256',hash:createHash('sha256').update(bytes).digest('hex')}};
  chunks.push(bytes);offset+=bytes.length;
 }
 const json=Buffer.from(JSON.stringify(root)),padding=(4-json.length%4)%4,jsonBytes=Buffer.concat([json,Buffer.alloc(padding,0x20)]),header=Buffer.alloc(16);
 header.writeUInt32LE(4,0);header.writeUInt32LE(jsonBytes.length+8,4);header.writeUInt32LE(jsonBytes.length+4,8);header.writeUInt32LE(jsonBytes.length,12);
 return Buffer.concat([header,jsonBytes,...chunks]);
}
function fakeAsar(name,files){
 const root=path.join(dir,name+'-'+Math.random().toString(16).slice(2)),resources=path.join(root,'resources');fs.mkdirSync(resources,{recursive:true});
 const file=path.join(resources,'app.asar');fs.writeFileSync(file,asar(files));return {root,asar:file};
}
const sentinel='{id:"claude-installed-only",label:"Installed Only",description:"sentinel",defaultPriority:99,contextWindowMaxTokens:123456,effortLevels:CLAUDE_EFFORT_LEVELS.xhigh},';
const discovery='{id:"claude-discovery-only",label:"Discovery Only",description:"sentinel",requiresDiscovery:true,contextWindowMaxTokens:200000,effortLevels:CLAUDE_EFFORT_LEVELS.xhigh},';
const future='{id:"claude-future-only",label:"Future Only",description:"sentinel",minimumClaudeCodeVersion:"9.9.9",contextWindowMaxTokens:200000,effortLevels:CLAUDE_EFFORT_LEVELS.xhigh},';
const official=m=>m.isSelectable!==false&&m.thinkingOptions?.some(o=>!['default','off','ultracode'].includes(o.id));

test('B3 installed Paseo manifest wins over vendor and drives catalog plus usage capacity',()=>{
 const fake=fakeAsar('installed',{[MODEL_MANIFEST_ENTRY]:manifestSource(sentinel+discovery+future),'/package.json':JSON.stringify({version:'0.99.0-test'})});
 const status=initializeModelCatalog({installRoot:fake.root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.equal(status.source,'installed');assert.equal(status.reason,null);assert.equal(status.paseoVersion,'0.99.0-test');assert.equal(status.claudeVersion,LOCKED_CLAUDE_VERSION);
 assert.equal(catalog.some(m=>m.id==='claude-installed-only'),true);assert.equal(catalog.some(m=>m.id==='claude-discovery-only'),false);assert.equal(catalog.some(m=>m.id==='claude-future-only'),false);
 assert.equal(getManifestModels().some(m=>m.id==='claude-discovery-only'),true);
 assert.equal(modelCapacity('claude-installed-only'),123456);
 const loaded=loadInstalledClaudeManifest({installRoot:fake.root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.deepEqual(catalog.map(m=>m.id),[...loaded.visible].filter(official).map(m=>m.id));
});

test('B3 requiresDiscovery models are never listed without a discovery source',()=>{
 const fake=fakeAsar('discovery',{[MODEL_MANIFEST_ENTRY]:manifestSource(sentinel+discovery),'/package.json':JSON.stringify({version:'0.99.0-test'})});
 initializeModelCatalog({installRoot:fake.root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.equal(catalog.some(m=>m.id==='claude-discovery-only'),false);
 assert.equal(getManifestModels().some(m=>m.id==='claude-discovery-only'),true);
 assert.equal(catalog.some(m=>m.id==='claude-installed-only'),true);
});

test('B3 version filtering uses the installed Claude version',()=>{
 const fake=fakeAsar('version',{[MODEL_MANIFEST_ENTRY]:manifestSource(future+'{id:"claude-needs-280",label:"Needs 280",description:"sentinel",minimumClaudeCodeVersion:"2.1.280",contextWindowMaxTokens:200000,effortLevels:CLAUDE_EFFORT_LEVELS.xhigh},'),'/package.json':JSON.stringify({version:'0.99.0-test'})});
 initializeModelCatalog({installRoot:fake.root,claudeVersion:'2.1.0'});
 assert.equal(catalog.some(m=>m.id==='claude-future-only'),false);
 assert.equal(catalog.some(m=>m.id==='claude-needs-280'),false);
 initializeModelCatalog({installRoot:fake.root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.equal(catalog.some(m=>m.id==='claude-future-only'),false);
 assert.equal(catalog.some(m=>m.id==='claude-needs-280'),true);
});

test('B3 read failure falls back to the vendor manifest with a visible diagnostic and no throw',()=>{
 const root=path.join(dir,'missing-'+Math.random().toString(16).slice(2));fs.mkdirSync(root,{recursive:true});
 const status=initializeModelCatalog({installRoot:root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.equal(status.source,'vendor');assert.equal(status.reason,'MODEL_CATALOG_ASAR_INVALID');assert.ok(status.error);assert.equal(status.claudeVersion,LOCKED_CLAUDE_VERSION);
 assert.equal(catalog.some(m=>m.id==='claude-fable-5-2'),true);assert.equal(catalog.some(m=>m.id==='claude-mythos-5-2'),false);
 assert.equal(catalog.length>0,true);
 assert.equal(modelCatalogStatus.reason,'MODEL_CATALOG_ASAR_INVALID');
});

test('B3 structurally invalid installed manifest falls back with a visible diagnostic',()=>{
 const fake=fakeAsar('invalid',{[MODEL_MANIFEST_ENTRY]:'export function getClaudeManifestModels(){return [{provider:"claude",id:"broken"}]}','/package.json':JSON.stringify({version:'0.99.0-test'})});
 const status=initializeModelCatalog({installRoot:fake.root,claudeVersion:LOCKED_CLAUDE_VERSION});
 assert.equal(status.source,'vendor');assert.match(status.reason,/MODEL_CATALOG_(INVALID|CHILD_FAILED)/);assert.match(status.error,/MODEL_CATALOG_/);
 assert.equal(catalog.some(m=>m.id==='claude-installed-only'),false);assert.equal(catalog.some(m=>m.id==='claude-fable-5-2'),true);
});

test('B3 real installed Paseo read-only catalog matches official filtering and excludes discovery models',async()=>{
 const asarPath=path.join(DEFAULT_PASEO_INSTALL_ROOT,'resources','app.asar');
 if(!fs.existsSync(asarPath))return;
 const claudeVersion=LOCKED_CLAUDE_VERSION,loaded=loadInstalledClaudeManifest({installRoot:DEFAULT_PASEO_INSTALL_ROOT,claudeVersion});
 const status=initializeModelCatalog({installRoot:DEFAULT_PASEO_INSTALL_ROOT,claudeVersion});
 assert.equal(status.source,'installed');
 const source=readAsarFile(asarPath,MODEL_MANIFEST_ENTRY),api=await import('data:text/javascript;base64,'+source.toString('base64')),independent=api.getClaudeManifestModels(claudeVersion,new Set()).filter(official);
 assert.deepEqual(catalog.map(m=>m.id),[...independent].map(m=>m.id));
 const claudeExe=path.join(process.env.ProgramFiles??'C:\\Program Files','nodejs','node_global','node_modules','@anthropic-ai','claude-code','bin','claude.exe');
 if(fs.existsSync(claudeExe)){const detected=initializeModelCatalog({installRoot:DEFAULT_PASEO_INSTALL_ROOT,claudePath:claudeExe});assert.equal(detected.source,'installed');assert.equal(detected.claudeVersion,claudeVersion);}
 assert.equal(catalog.some(m=>m.id==='claude-fable-5-2'),true);
 assert.equal(catalog.some(m=>m.id==='claude-mythos-5-2'),false);
 assert.deepEqual(catalog.map(m=>m.id),[...loaded.visible].filter(official).map(m=>m.id));
 const evidence=path.resolve(import.meta.dirname,'../artifacts/m6-b/launch-model-b-1113/real-installed-catalog.json');
 fs.mkdirSync(path.dirname(evidence),{recursive:true});
 fs.writeFileSync(evidence,JSON.stringify({asarPath,paseoVersion:status.paseoVersion,claudeVersion,manifestModels:getManifestModels().map(m=>m.id),catalog:catalog.map(m=>m.id),source:status.source},null,2)+'\n');
});
