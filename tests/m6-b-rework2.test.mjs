import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {verifyLaunchProgram} from '../stage/terminal-chat/native-mcp-launch-trust.mjs';
import {MODEL_MANIFEST_ENTRY,initializeModelCatalog,catalog,defaults,configOptions,argv} from '../stage/terminal-chat/managed-contract.mjs';
import {launchFixture} from './m6-mcp-https-fixture.mjs';
import {cleanupRunRoot} from './m6-mcp-registry-tls-fixtures.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b-r2-'));
after(()=>{cleanupRunRoot();fs.rmSync(dir,{recursive:true,force:true});});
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
const cleanCache=()=>new Map();

test('R2-N1 unpacked manifest and package entries are rejected with UNPACKED_NOT_ALLOWED',()=>{
 const f=archive('unpacked-manifest',`export function getClaudeManifestModels(){return [${model()}];}`,{unpacked:true}),outside=path.join(dir,'outside-manifest');
 const target=path.join(outside,MODEL_MANIFEST_ENTRY.replace(/^\/+/,''));fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,`export function getClaudeManifestModels(){return [${model('outside')}];}`);
 const link=f.asar+'.unpacked';if(!fs.existsSync(link))fs.symlinkSync(outside,link,'junction');
 const status=initializeModelCatalog({installRoot:f.root,claudeVersion:'2.1.323'});
 assert.equal(status.source,'vendor');assert.match(String(status.reason),/UNPACKED_NOT_ALLOWED/);assert.equal(catalog.some(m=>m.id==='outside'),false);
 const pkg=archive('unpacked-package',`export function getClaudeManifestModels(){return [${model()}];}`,{packageUnpacked:true});
 const pkgStatus=initializeModelCatalog({installRoot:pkg.root,claudeVersion:'2.1.323'});
 assert.equal(pkgStatus.source,'vendor');assert.match(String(pkgStatus.reason),/UNPACKED_NOT_ALLOWED/);
});

for(const code of ['ENOENT','EBUSY'])for(const stage of ['open','stat','read'])test(`R2-N2 ${stage} ${code} is normalized and retried once`,()=>{
 const file=path.join(dir,`${stage}-${code}-${Math.random().toString(16).slice(2)}.exe`);fs.writeFileSync(file,'synthetic');const real=fs.realpathSync.native?fs.realpathSync.native(file):fs.realpathSync(file);
 let calls=0,sleeps=0,restore;
 if(stage==='open'){const original=fs.openSync;restore=()=>{fs.openSync=original;};fs.openSync=function(p,...args){if(p===real){calls++;if(calls===1)throw Object.assign(Error('transient '+code),{code});}return original.call(this,p,...args);};}
 if(stage==='stat'){const original=fs.statSync;restore=()=>{fs.statSync=original;};fs.statSync=function(p,...args){if(p===real){calls++;if(calls===1)throw Object.assign(Error('transient '+code),{code});}return original.call(this,p,...args);};}
 if(stage==='read'){const original=fs.readSync;restore=()=>{fs.readSync=original;};fs.readSync=function(...args){calls++;if(calls===1)throw Object.assign(Error('transient '+code),{code});return original.apply(this,args);};}
 let result,error;try{result=verifyLaunchProgram(real,real,sha('synthetic'),{sleep:()=>{sleeps++;}});}catch(e){error=e;}finally{restore();}
 assert.equal(error,undefined,error?.code);assert.equal(result.sha256,sha('synthetic'));assert.equal(calls,2);assert.equal(sleeps,1);
});

test('R2-N3 one unsupported model is removed with a diagnostic; only unusable catalog falls back',()=>{
 const mixed=archive('mixed-effort',`export function getClaudeManifestModels(){return [${model('good')},${model('banana','[{"id":"banana","label":"Banana"}]','banana')}];}`);
 const status=initializeModelCatalog({installRoot:mixed.root,claudeVersion:'2.1.323'});
 assert.equal(status.source,'installed');assert.equal(catalog.some(m=>m.id==='good'),true);assert.equal(catalog.some(m=>m.id==='banana'),false);
 assert.equal(Array.isArray(status.removedModels),true);assert.equal(status.removedModels.some(row=>row.id==='banana'&&/EFFORT/.test(row.reason)),true);
 assert.doesNotThrow(()=>argv(defaults()));
 const only=archive('only-banana',`export function getClaudeManifestModels(){return [${model('banana','[{"id":"banana","label":"Banana"}]','banana')}];}`);
 const onlyStatus=initializeModelCatalog({installRoot:only.root,claudeVersion:'2.1.323'});
 assert.equal(onlyStatus.source,'vendor');assert.ok(catalog.length>0);assert.doesNotThrow(()=>argv(defaults()));assert.ok(configOptions(defaults())[1].options.length>0);
});

test('R2-N4 recovery lease waiting is bounded by the launch deadline',async()=>{
 const f=await launchFixture();f.persist();
 const lock=path.join(f.f.registry,'terminal-writes','recovery-'+f.job.acpSessionId+'.lock');fs.mkdirSync(path.dirname(lock),{recursive:true});fs.writeFileSync(lock,JSON.stringify({pid:process.pid,token:'rework2-lock-holder'}));
 const started=Date.now();let child,stderr='';
 try{
  child=spawn(process.execPath,[path.resolve('stage/terminal-chat/managed-launcher.mjs'),f.file],{env:f.env,stdio:['ignore','pipe','pipe'],windowsHide:true});
  child.stderr.on('data',chunk=>stderr+=chunk);
  const timer=setTimeout(()=>{try{fs.unlinkSync(lock);}catch{}},11200);
  const guard=setTimeout(()=>{try{child.kill();}catch{}},20000);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);clearTimeout(guard);
  const elapsed=Date.now()-started,receiptFile=path.join(f.f.registry,'launch',f.job.runId+'.exit.json');
  const receipt=fs.existsSync(receiptFile)?JSON.parse(fs.readFileSync(receiptFile,'utf8')):null;
  console.log(JSON.stringify({case:'lock-deadline',elapsed,code,receipt,modelChildStarted:fs.existsSync(f.marker)}));
  assert.ok(elapsed<=10500,'elapsed '+elapsed);assert.notEqual(code,0);assert.equal(fs.existsSync(f.marker),false);
  assert.match(String(receipt?.error),/MCP_LAUNCH_PROGRAM_UNAVAILABLE|MCP_LAUNCH_LEASE_TIMEOUT/);
 }finally{if(fs.existsSync(lock))try{fs.unlinkSync(lock);}catch{}}
});

for(const value of [' 2.1.323','2.1.323 ','2.1.323\n'])test(`R2-N5 file version whitespace ${JSON.stringify(value)} is rejected`,()=>{
 const file=path.join(dir,'version-'+Math.random().toString(16).slice(2)+'.exe');fs.writeFileSync(file,'synthetic');
 assert.throws(()=>verifyLaunchProgram(file,file,{claudeMinVersion:'2.1.320'},{fileVersionReader:()=>value,signatureVerifier:()=>({status:'Valid',subject:'CN="Anthropic, PBC"'}),cache:cleanCache()}),{code:'MCP_LAUNCH_VERSION_READ_FAILED'});
});
