import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {inspectRegistry} from '../../stage/terminal-chat/tools/rollback-preflight.mjs';
const evidence=JSON.parse(fs.readFileSync(path.join(import.meta.dirname,'../../logs/m5-3g-r2-session-scenes.json'),'utf8')).rollbackRefresh;
const dir=fs.mkdtempSync(path.join(import.meta.dirname,'.test-3g-r2-rollback-'));
try{
 fs.mkdirSync(dir+'/takeover');const file=dir+'/takeover/'+evidence.after.key+'.json',results={};
 for(const state of ['before','after']){fs.writeFileSync(file,JSON.stringify(evidence[state]));const bytes=fs.readFileSync(file),mtime=fs.statSync(file).mtimeMs;results[state]=inspectRegistry(dir);assert.deepEqual(fs.readFileSync(file),bytes);assert.equal(fs.statSync(file).mtimeMs,mtime);}
 assert.equal(results.before.safe,false);assert(results.before.unfinishedTakeover[0].reasons.includes('current-visible-session-differs-from-source'));assert(results.before.unfinishedTakeover[0].reasons.includes('restored-session-differs-from-source'));assert.equal(results.after.safe,true);assert.equal(evidence.after.source.sessionId,evidence.after.currentVisible.sessionId);assert.equal(evidence.after.source.sessionId,evidence.after.recovery.restoredSource.sessionId);assert.equal(evidence.after.previousOperation,evidence.before.operation);
 fs.writeFileSync(path.join(import.meta.dirname,'../../logs/m5-3g-r2-rollback-refresh.json'),JSON.stringify({checks:2,...results},null,2));console.log('PASS actual before/after records: preflight blocked -> safe; bytes and mtime unchanged');
}finally{assert.equal(path.dirname(dir),import.meta.dirname);fs.rmSync(dir,{recursive:true,force:true});}
