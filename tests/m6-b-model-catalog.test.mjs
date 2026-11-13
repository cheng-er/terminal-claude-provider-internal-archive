import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {MODEL_MANIFEST_ENTRY,defaultPaseoAsarPath,loadInstalledClaudeManifest,initializeModelCatalog,catalog,getManifestModels,modelCatalogStatus} from '../stage/terminal-chat/managed-contract.mjs';
import {modelCapacity} from '../stage/terminal-chat/usage.mjs';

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
function fakeAsar(name,files){const file=path.join(dir,name+'-'+Math.random().toString(16).slice(2)+'.asar');fs.writeFileSync(file,asar(files));return file;}
const sentinel='{id:"claude-installed-only",label:"Installed Only",description:"sentinel",defaultPriority:99,contextWindowMaxTokens:123456,effortLevels:CLAUDE_EFFORT_LEVELS.xhigh},';
const discovery='{id:"claude-discovery-only",label:"Discovery Only",description:"sentinel",requiresDiscovery:true,contextWindowMaxTokens:200000,effortLevels:CLAUDE_EFFORT_LEVELS.xhigh},';
const future='{id:"claude-future-only",label:"Future Only",description:"sentinel",minimumClaudeCodeVersion:"9.9.9",contextWindowMaxTokens:200000,effortLevels:CLAUDE_EFFORT_LEVELS.xhigh},';
const official=m=>m.isSelectable!==false&&m.thinkingOptions?.some(o=>!['default','off','ultracode'].includes(o.id));

test('B3 installed Paseo manifest wins over vendor and drives catalog plus usage capacity',()=>{
 const file=fakeAsar('installed',{[MODEL_MANIFEST_ENTRY]:manifestSource(sentinel+discovery+future),'/package.json':JSON.stringify({version:'0.99.0-test'})});
 const status=initializeModelCatalog({asarPath:file,claudeVersion:'2.1.323'});
 assert.equal(status.source,'installed');assert.equal(status.reason,null);assert.equal(status.paseoVersion,'0.99.0-test');assert.equal(status.claudeVersion,'2.1.323');
 assert.equal(catalog.some(m=>m.id==='claude-installed-only'),true);assert.equal(catalog.some(m=>m.id==='claude-discovery-only'),false);assert.equal(catalog.some(m=>m.id==='claude-future-only'),false);
 assert.equal(getManifestModels().some(m=>m.id==='claude-discovery-only'),true);
 assert.equal(modelCapacity('claude-installed-only'),123456);
 const loaded=loadInstalledClaudeManifest({asarPath:file,claudeVersion:'2.1.323'});
 assert.deepEqual(catalog.map(m=>m.id),[...loaded.visible].filter(official).map(m=>m.id));
});

test('B3 requiresDiscovery models are never listed without a discovery source',()=>{
 const file=fakeAsar('discovery',{[MODEL_MANIFEST_ENTRY]:manifestSource(sentinel+discovery),'/package.json':JSON.stringify({version:'0.99.0-test'})});
 initializeModelCatalog({asarPath:file,claudeVersion:'2.1.323'});
 assert.equal(catalog.some(m=>m.id==='claude-discovery-only'),false);
 assert.equal(getManifestModels().some(m=>m.id==='claude-discovery-only'),true);
 assert.equal(catalog.some(m=>m.id==='claude-installed-only'),true);
});

test('B3 version filtering uses the installed Claude version',()=>{
 const file=fakeAsar('version',{[MODEL_MANIFEST_ENTRY]:manifestSource(future+'{id:"claude-needs-280",label:"Needs 280",description:"sentinel",minimumClaudeCodeVersion:"2.1.280",contextWindowMaxTokens:200000,effortLevels:CLAUDE_EFFORT_LEVELS.xhigh},'),'/package.json':JSON.stringify({version:'0.99.0-test'})});
 initializeModelCatalog({asarPath:file,claudeVersion:'2.1.0'});
 assert.equal(catalog.some(m=>m.id==='claude-future-only'),false);
 assert.equal(catalog.some(m=>m.id==='claude-needs-280'),false);
 initializeModelCatalog({asarPath:file,claudeVersion:'2.1.323'});
 assert.equal(catalog.some(m=>m.id==='claude-future-only'),false);
 assert.equal(catalog.some(m=>m.id==='claude-needs-280'),true);
});

test('B3 read failure falls back to the vendor manifest with a visible diagnostic and no throw',()=>{
 const missing=path.join(dir,'missing-'+Math.random().toString(16).slice(2)+'.asar');
 const status=initializeModelCatalog({asarPath:missing,claudeVersion:'2.1.323'});
 assert.equal(status.source,'vendor');assert.equal(status.reason,'ENOENT');assert.ok(status.error);assert.equal(status.claudeVersion,'2.1.323');
 assert.equal(catalog.some(m=>m.id==='claude-fable-5-2'),true);assert.equal(catalog.some(m=>m.id==='claude-mythos-5-2'),false);
 assert.equal(catalog.length>0,true);
 assert.equal(modelCatalogStatus.reason,'ENOENT');
});

test('B3 structurally invalid installed manifest falls back with a visible diagnostic',()=>{
 const file=fakeAsar('invalid',{[MODEL_MANIFEST_ENTRY]:'export function getClaudeManifestModels(){return [{provider:"claude",id:"broken"}]}','/package.json':JSON.stringify({version:'0.99.0-test'})});
 const status=initializeModelCatalog({asarPath:file,claudeVersion:'2.1.323'});
 assert.equal(status.source,'vendor');assert.equal(status.reason,'MODEL_CATALOG_INVALID');assert.match(status.error,/MODEL_CATALOG_INVALID/);
 assert.equal(catalog.some(m=>m.id==='claude-installed-only'),false);assert.equal(catalog.some(m=>m.id==='claude-fable-5-2'),true);
});

test('B3 real installed Paseo read-only catalog matches official filtering and excludes discovery models',()=>{
 const asarPath=defaultPaseoAsarPath();
 if(!fs.existsSync(asarPath))return;
 const claudeVersion='2.1.323',loaded=loadInstalledClaudeManifest({asarPath,claudeVersion});
 const status=initializeModelCatalog({asarPath,claudeVersion});
 assert.equal(status.source,'installed');
 const claudeExe=path.join(process.env.ProgramFiles??'C:\\Program Files','nodejs','node_global','node_modules','@anthropic-ai','claude-code','bin','claude.exe');
 if(fs.existsSync(claudeExe)){const detected=initializeModelCatalog({asarPath,claudePath:claudeExe});assert.equal(detected.source,'installed');assert.equal(detected.claudeVersion,claudeVersion);}
 assert.equal(catalog.some(m=>m.id==='claude-fable-5-2'),true);
 assert.equal(catalog.some(m=>m.id==='claude-mythos-5-2'),false);
 assert.deepEqual(catalog.map(m=>m.id),[...loaded.visible].filter(official).map(m=>m.id));
 const evidence=path.resolve(import.meta.dirname,'../artifacts/m6-b/launch-model-b-1113/real-installed-catalog.json');
 fs.mkdirSync(path.dirname(evidence),{recursive:true});
 fs.writeFileSync(evidence,JSON.stringify({asarPath,paseoVersion:status.paseoVersion,claudeVersion,manifestModels:getManifestModels().map(m=>m.id),catalog:catalog.map(m=>m.id),source:status.source},null,2)+'\n');
});
