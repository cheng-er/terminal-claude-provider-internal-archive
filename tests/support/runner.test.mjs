import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {tapCounts,validateResult,observedUnitCases,sceneCount} from './proof.mjs';
import {manifest} from './manifest.mjs';
import {ownedDirectory} from './owned.mjs';
import {checkedBranch} from './branches.mjs';
const base=process.env.M5_RUN_ROOT;
test('branch outside the explicit allowed set is rejected',()=>{assert.equal(checkedBranch({allowed:['cancelled','delivered']},'delivered'),'delivered');assert.throws(()=>checkedBranch({allowed:['cancelled','delivered']},'unknown'),/outside allowed set/);});
const valid=()=>({caseIds:['required'],counts:{tests:1,pass:1,fail:0,skip:0},beforeHash:'a'.repeat(64),afterHash:'a'.repeat(64),cleanup:{ok:true},exitCode:0});
test('valid nonzero proof accepted; required case omission rejected',()=>{assert(validateResult(valid()).ok);assert(!validateResult({...valid(),requiredMissing:['required']}).ok);});
for(const counts of [{tests:-1,pass:-1,fail:0,skip:0},{tests:0,pass:0,fail:0,skip:0},{tests:1,pass:0,fail:0,skip:1}])test('positive aggregate cannot hide invalid child counts '+JSON.stringify(counts),()=>{const aggregate={...valid(),counts:{tests:12,pass:12,fail:0,skip:0},runs:[{caseId:'unparsed-or-empty-child',counts,exitCode:0}]};const result=validateResult(aggregate);assert.equal(result.ok,false);assert(result.errors.some(e=>e.includes('child counts')));});
for(const [name,source]of [['zero case',''],['all skipped',"console.log('TAP version 13\\n1..1\\nok 1 - skipped # SKIP\\n# tests 1\\n# pass 0\\n# fail 0\\n# skipped 1')"],['unknown -1',"console.log('# tests -1\\n# pass -1\\n# fail -1\\n# skipped -1')"]])test(name+' output rejected',()=>{
 const r=spawnSync(process.execPath,['--eval',source],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);const result={...valid(),counts:tapCounts(r.stdout),...(name==='zero case'?{caseIds:[]}:{} )};assert(!validateResult(result).ok);
});
test('SUT modified by independent child during run is rejected',()=>{const owned=ownedDirectory(path.join(base,'runner-tests'),'sut-');try{const file=path.join(owned.directory,'file');fs.writeFileSync(file,'before');const before=manifest(owned.directory).treeHash;const r=spawnSync(process.execPath,['--eval',"require('fs').appendFileSync(process.argv[1],'changed')",file],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);const after=manifest(owned.directory).treeHash;assert.notEqual(before,after);assert(!validateResult({...valid(),beforeHash:before,afterHash:after}).ok);}finally{owned.cleanup();}});
test('cleanup refuses nested junction and proof fails without swallowing error',()=>{const owned=ownedDirectory(path.join(base,'runner-tests'),'cleanup-'),target=ownedDirectory(path.join(base,'runner-tests'),'external-'),link=path.join(owned.directory,'link');try{fs.symlinkSync(target.directory,link,'junction');assert.throws(()=>owned.cleanup(),/refuses nested link/);assert(!validateResult({...valid(),cleanup:owned.report}).ok);assert(fs.existsSync(target.directory));}finally{fs.unlinkSync(link);owned.cleanup();target.cleanup();}});

test('required module must produce its own named TAP observation',()=>{const cases=[{id:'seen',assertions:[{name:'seen test'}]},{id:'missing',assertions:[{name:'missing test'}]}],proof=observedUnitCases(cases,'# Subtest: seen test\nok 1 - seen test\n');assert.deepEqual(proof.observed,['seen']);const requiredMissing=cases.filter(c=>!proof.observed.includes(c.id)).map(c=>c.id);assert.deepEqual(requiredMissing,['missing']);assert.equal(validateResult({...valid(),requiredMissing}).ok,false);});

test('scene counters exclude setup metadata and require the actual composite guards',()=>{assert.equal(sceneCount({kind:'named-steps',exclude:['injected']},{steps:[{k:'injected'},{k:'failed'},{k:'recovered'}]}),2);const counter={kind:'validated-composite',requiredProofs:['timeout','no added keys']};assert.equal(sceneCount(counter,{facts:{}},{checked:['scene has no error','timeout','no added keys']}),1);assert.equal(sceneCount(counter,{facts:{}},{checked:['scene has no error']}),-1);});
