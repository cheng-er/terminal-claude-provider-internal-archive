import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {withCleanupFixture} from './cleanup-fixture.mjs';
import {ownedDirectory} from './owned.mjs';
const root=process.env.M5_RUN_ROOT;
const {ManagedOwner}=await import(pathToFileURL(path.join(process.env.M5_SUT,'managed-owner.mjs')).href);
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),wait=async fn=>{const end=Date.now()+2000;while(Date.now()<end){if(await fn())return;await sleep(20);}throw Error('fixture readiness timeout');};
function source(){const owned=ownedDirectory(path.join(root,'cleanup-helper-tests'),'source-'),directory=path.join(owned.directory,'registry'),agentId='00000000-0000-4000-8000-000000000001',sid='terminal-cleanup-fixture';fs.mkdirSync(path.join(directory,'managed'),{recursive:true});fs.mkdirSync(path.join(directory,'attachments',agentId),{recursive:true});fs.writeFileSync(path.join(directory,'managed',sid+'.json'),JSON.stringify({agentId,acpSessionId:sid,state:'archived',nativeArchived:true,terminalAt:new Date(Date.now()-91*86400000).toISOString(),runId:'old-run',terminalId:'old-terminal'}));fs.writeFileSync(path.join(directory,'attachments',agentId,'image.png'),'test-image');fs.writeFileSync(path.join(directory,'bindings.json'),'{}');return {...owned,directory,sid,agentId};}
test('independent cleanup copies complete inputs and preserves original registry',async()=>{const original=source(),evidence={};try{await withCleanupFixture({sourceRegistry:original.directory,runRoot:root,wait,sleep,evidence},async directory=>{const owner=new ManagedOwner({directory,runtime:{},log:()=>{}});await owner.cleanup({bindings:{}},async()=>{},[]);assert(!fs.existsSync(path.join(directory,'managed',original.sid+'.json')));assert(!fs.existsSync(path.join(directory,'attachments',original.agentId,'image.png')));});assert(fs.existsSync(path.join(original.directory,'managed',original.sid+'.json')));assert(fs.existsSync(path.join(original.directory,'attachments',original.agentId,'image.png')));assert.equal(evidence.beforeCopy.treeHash,evidence.copy.treeHash);assert.deepEqual(evidence.afterCleanup,evidence.protectedBefore);assert.deepEqual(evidence.originalRegistryWriteAttempts,[]);assert.equal(evidence.cleanup.ok,true);}finally{original.cleanup();}});
test('independent cleanup rejects original-registry writes and still cleans its fixture',async()=>{const original=source(),evidence={};try{await assert.rejects(withCleanupFixture({sourceRegistry:original.directory,runRoot:root,wait,sleep,evidence},async()=>{fs.writeFileSync(path.join(original.directory,'bindings.json'),'corrupt');}),/attempted original registry write/);assert.equal(fs.readFileSync(path.join(original.directory,'bindings.json'),'utf8'),'{}');assert.equal(evidence.originalRegistryWriteAttempts.length,1);assert.equal(evidence.cleanup.ok,true);assert.deepEqual(evidence.cleanup.remaining,[]);assert.equal(evidence.cleanup.diagnostics.length,1);}finally{original.cleanup();}});

test('live source heartbeat after capture cannot invalidate independent cleanup inputs',async()=>{
 const original=source(),evidence={},externalWrite=fs.writeFileSync.bind(fs),heartbeat=path.join(original.directory,'recovery-access',original.sid+'.json');
 fs.mkdirSync(path.dirname(heartbeat));fs.writeFileSync(heartbeat,JSON.stringify({accessedAt:Date.now()-60000}));
 try{await withCleanupFixture({sourceRegistry:original.directory,runRoot:root,wait,sleep,evidence},async directory=>{
  const captured=fs.readFileSync(path.join(directory,'recovery-access',original.sid+'.json'),'utf8');
  // A separate bridge process would not be subject to this process's write guard.
  externalWrite(heartbeat,JSON.stringify({accessedAt:Date.now()}));
  assert.equal(fs.readFileSync(path.join(directory,'recovery-access',original.sid+'.json'),'utf8'),captured);
  const owner=new ManagedOwner({directory,runtime:{},log(){}});await owner.cleanup({bindings:{}},async()=>{},[]);
  assert(!fs.existsSync(path.join(directory,'managed',original.sid+'.json')));
 });assert.equal(evidence.cleanup.ok,true);}finally{original.cleanup();}
});

test('independent cleanup guard catches protected copy content tampering',async()=>{
 const original=source(),evidence={},externalWrite=fs.writeFileSync.bind(fs);
 try{await assert.rejects(withCleanupFixture({sourceRegistry:original.directory,runRoot:root,wait,sleep,evidence},async()=>{externalWrite(path.join(evidence.protectedDirectory,'bindings.json'),'corrupt');}),/protected cleanup input hash\/mtime changed/);assert.equal(evidence.cleanup.ok,true);assert.notEqual(evidence.afterCleanup.treeHash,evidence.protectedBefore.treeHash);}finally{original.cleanup();}
});

test('independent cleanup guard catches protected copy mtime-only tampering',async()=>{
 const original=source(),evidence={},externalUtimes=fs.utimesSync.bind(fs);
 try{await assert.rejects(withCleanupFixture({sourceRegistry:original.directory,runRoot:root,wait,sleep,evidence},async()=>{const file=path.join(evidence.protectedDirectory,'bindings.json'),stat=fs.statSync(file);externalUtimes(file,stat.atime,new Date(stat.mtimeMs+2000));}),/protected cleanup input hash\/mtime changed/);assert.equal(evidence.afterCleanup.treeHash,evidence.protectedBefore.treeHash);assert.notDeepEqual(evidence.afterCleanup,evidence.protectedBefore);assert.equal(evidence.cleanup.ok,true);}finally{original.cleanup();}
});

test('independent cleanup rejects direct protected input writes',async()=>{
 const original=source(),evidence={};
 try{await assert.rejects(withCleanupFixture({sourceRegistry:original.directory,runRoot:root,wait,sleep,evidence},async()=>{fs.writeFileSync(path.join(evidence.protectedDirectory,'bindings.json'),'corrupt');}),/attempted protected input write/);assert.equal(evidence.protectedInputWriteAttempts.length,1);assert.deepEqual(evidence.afterCleanup,evidence.protectedBefore);assert.equal(evidence.cleanup.ok,true);}finally{original.cleanup();}
});

test('capture rejects a concurrent source change before accepting a consistent copy',async()=>{
 const original=source(),evidence={},nativeCp=fs.cpSync,externalWrite=fs.writeFileSync.bind(fs),heartbeat=path.join(original.directory,'recovery-access',original.sid+'.json');let injected=false;
 fs.mkdirSync(path.dirname(heartbeat));fs.writeFileSync(heartbeat,JSON.stringify({accessedAt:1}));
 fs.cpSync=function(from,to,...args){const result=nativeCp.call(this,from,to,...args);if(!injected&&from===path.dirname(heartbeat)){injected=true;externalWrite(heartbeat,JSON.stringify({accessedAt:2}));}return result;};
 try{await withCleanupFixture({sourceRegistry:original.directory,runRoot:root,wait,sleep,evidence},async directory=>{assert.equal(JSON.parse(fs.readFileSync(path.join(directory,'recovery-access',original.sid+'.json'))).accessedAt,2);});assert.equal(injected,true);assert.equal(evidence.captureAttempts.length,2);assert.equal(evidence.captureAttempts[0].consistent,false);assert.equal(evidence.captureAttempts[0].cleanup.ok,true);assert.equal(evidence.captureAttempts[1].consistent,true);assert.equal(evidence.cleanup.ok,true);}finally{fs.cpSync=nativeCp;original.cleanup();}
});

test('M5-5a-c1 pathless ENOENT retries only a confirmed source change',async()=>{
 const original=source(),evidence={},nativeCp=fs.cpSync;let injected=false;
 const transient=path.join(original.directory,'terminal-writes');fs.mkdirSync(transient);
 fs.cpSync=function(from,to,...args){if(!injected&&from===transient){injected=true;fs.rmdirSync(transient);const error=Error('ENOENT: missing '+to);error.code='ENOENT';throw error;}return nativeCp.call(this,from,to,...args);};
 try{await withCleanupFixture({sourceRegistry:original.directory,runRoot:root,wait,sleep,evidence},async directory=>assert(fs.existsSync(path.join(directory,'bindings.json'))));assert(injected);assert.equal(evidence.captureAttempts.length,2);assert.equal(evidence.captureAttempts[0].sourceChanged.code,'ENOENT');assert.equal(evidence.captureAttempts[0].cleanup.ok,true);assert.equal(evidence.cleanup.ok,true);}finally{fs.cpSync=nativeCp;original.cleanup();}
});
test('M5-5a-c1 pathless ENOENT with unchanged source remains an error',async()=>{
 const original=source(),evidence={},nativeCp=fs.cpSync;let injected=false;
 fs.cpSync=function(from,to,...args){if(!injected){injected=true;const error=Error('ENOENT: missing '+to);error.code='ENOENT';throw error;}return nativeCp.call(this,from,to,...args);};
 try{await assert.rejects(withCleanupFixture({sourceRegistry:original.directory,runRoot:root,wait,sleep,evidence},async()=>assert.fail('must not run')),/ENOENT/);assert.equal(evidence.captureAttempts.length,1);assert.equal(evidence.cleanup.ok,true);}finally{fs.cpSync=nativeCp;original.cleanup();}
});
