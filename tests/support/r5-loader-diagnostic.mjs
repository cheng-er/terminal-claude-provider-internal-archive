import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {syncBuiltinESMExports} from 'node:module';
import {pathToFileURL} from 'node:url';
import {mRoot,validateSut} from './snapshot.mjs';
import {readJson,sha256} from './manifest.mjs';
const [hash,label]=process.argv.slice(2);assert(/^[a-z0-9-]+$/.test(label??''));
const sut=path.join(mRoot,'artifacts/snapshots',hash,'terminal-chat');validateSut(sut,hash);
const root=path.join(mRoot,'artifacts/runs','s1t-r5-real-loader-'+label);assert(!fs.existsSync(root));
const marker='S1T_ACTUAL_R5_LOADER_IMPORT_FAILURE';
const injection=`import fs from 'node:fs';import path from 'node:path';import {syncBuiltinESMExports} from 'node:module';
const write=fs.writeFileSync;fs.writeFileSync=function(file,data,...rest){if(typeof file==='string'&&path.basename(file)==='fault.mjs'&&path.dirname(file).startsWith(path.resolve(process.env.M5_RUN_ROOT)+path.sep+'r5-upgrade-')){data=${JSON.stringify('throw new Error('+JSON.stringify(marker)+');')};}return write.call(this,file,data,...rest);};syncBuiltinESMExports();`;
let injected=0;
const spawn=cp.spawn;
cp.spawn=function(command,args,options){
 if(options?.env?.M5_RUN_ROOT===root&&args?.some(a=>String(a).endsWith('m5-3f-r4-upgrade.test.mjs'))){
  const file=path.join(root,'s1t-real-loader-injector.mjs');fs.writeFileSync(file,injection);injected++;
  options={...options,env:{...options.env,NODE_OPTIONS:options.env.NODE_OPTIONS+' --import='+pathToFileURL(file).href}};
 }
 return spawn.call(this,command,args,options);
};
syncBuiltinESMExports();
let exit;
try{const {run}=await import('./run.mjs');exit=await run({sut,'expected-tree-hash':hash,suite:'unit',profile:'r5','run-root':root});}
finally{cp.spawn=spawn;syncBuiltinESMExports();}
assert.equal(injected,1);assert.equal(exit,1);
const m=readJson(path.join(root,'manifest.json'));assert.equal(m.exitCode,1);assert.equal(m.validation.ok,false);assert.deepEqual(m.counts,{tests:5,pass:0,fail:5,skip:0});assert.equal(m.cleanup.ok,true);assert.equal(m.processCheck.exit,0);assert.equal(m.beforeHash,hash);assert.equal(m.afterHash,hash);
const evidence=path.join(root,'evidence'),records=fs.readdirSync(evidence).filter(n=>/^s1t-r5-r5-upgrade-.*\.json$/.test(n)).map(n=>({file:path.join(evidence,n),...readJson(path.join(evidence,n))}));assert.equal(records.length,5);
for(const r of records){assert.equal(r.records.length,1);assert.notEqual(r.records[0].exit,0);assert.match(r.records[0].stderr,new RegExp('Error: '+marker));assert.match(r.records[0].stderr,/fault\.mjs:1/);}
const cleanup=fs.readFileSync(path.join(root,'s1t-tests.log'),'utf8').split('\n').flatMap(line=>{try{const j=JSON.parse(line.replace(/^# /,''));return j.fixtureCleanup?[j.fixtureCleanup]:[];}catch{return [];}});assert.equal(cleanup.length,5);
for(const c of cleanup){assert.equal(c.ok,true);assert.deepEqual(c.created,c.deleted);assert.deepEqual(c.remaining,[]);assert.equal(c.diagnostics.length,1);for(const d of c.created)assert(!fs.existsSync(d));}
const proof={at:new Date().toISOString(),auditScope:'Actual Node --import failure inside the unchanged r5 fixture; five real failed parent tests, never a passing product profile.',sutHash:hash,testHash:m.testHash,extraDiagnosticInjection:{file:path.join(root,'s1t-real-loader-injector.mjs'),sha256:sha256(injection),driverSha256:sha256(fs.readFileSync(import.meta.filename)),notPartOfFinalConvergenceCorpus:true},manifest:path.join(root,'manifest.json'),workloadExit:exit,counts:m.counts,records:records.map(r=>({file:r.file,sha256:sha256(fs.readFileSync(r.file)),childExit:r.records[0].exit,stderr:r.records[0].stderr})),cleanup,passed:true};
fs.writeFileSync(path.join(root,'s1t-r5-real-loader-proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify({root,auditPassed:true,realFailedTests:5,created:5,deleted:5,remaining:0}));
