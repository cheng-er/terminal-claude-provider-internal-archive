import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const root=process.env.M5_RUN_ROOT;
for(const fault of ['assertion','loader'])test('r5 real fixture outer teardown survives '+fault+' failure',()=>{
 const env={...process.env,M5_FIXTURE_FAULT:fault};delete env.NODE_TEST_CONTEXT;
 const r=spawnSync(process.execPath,['--test','--test-reporter=tap',path.resolve(import.meta.dirname,'../r3/m5-3f-r4-upgrade.test.mjs')],{encoding:'utf8',windowsHide:true,env,maxBuffer:16*1024*1024});
 fs.writeFileSync(path.join(root,'s1t-r5-fault-'+fault+'.log'),r.stdout+'\n'+r.stderr);
 assert.notEqual(r.status,0,'injected failure must propagate');assert.match(r.stdout,fault==='assertion'?/S1T_INJECTED_ASSERTION_FAILURE/:/S1T_INJECTED_LOADER_SETUP_FAILURE/);
 const reports=r.stdout.split('\n').flatMap(line=>{try{const x=JSON.parse(line.replace(/^# /,''));return x.fixtureCleanup?[x.fixtureCleanup]:[];}catch{return [];}});
 assert.equal(reports.length,5);for(const report of reports){assert.equal(report.ok,true);assert.deepEqual(report.created,report.deleted);assert.deepEqual(report.remaining,[]);}
 assert.deepEqual(fs.readdirSync(root).filter(n=>n.startsWith('r5-upgrade-')),[]);
 assert.equal(reports.reduce((n,report)=>n+report.diagnostics.length,0),fault==='assertion'?1:5,'each failed fixture retains a small diagnosis before removal');for(const report of reports)for(const diagnostic of report.diagnostics){assert(fs.existsSync(diagnostic.path));assert(fs.statSync(diagnostic.path).size<16384);assert.match(fs.readFileSync(diagnostic.path,'utf8'),fault==='assertion'?/S1T_INJECTED_ASSERTION_FAILURE/:/S1T_INJECTED_LOADER_SETUP_FAILURE/);}
 console.log(JSON.stringify({fault,childExit:r.status,created:reports.flatMap(r=>r.created),deleted:reports.flatMap(r=>r.deleted),remaining:[],diagnosticCount:reports.reduce((n,r)=>n+r.diagnostics.length,0)}));
});
