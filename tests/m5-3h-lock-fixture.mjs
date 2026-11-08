// Apply after the bounded I2 diagnostic, then freeze the new common corpus.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {mRoot} from './support/snapshot.mjs';import {sha256} from './support/manifest.mjs';
const file=path.join(mRoot,'tests/r3/m5-3f-r2-unknown.mjs'),before=fs.readFileSync(file,'utf8');
const previous="await wait(()=>read(dir+'/coordinator.lock')?.token!==lock.token,30000,'old coordinator gone');";
const replacement="await wait(()=>{let bytes;try{bytes=fs.readFileSync(dir+'/coordinator.lock','utf8');}catch(e){if(e.code==='ENOENT')return true;throw e;}if(bytes.length===0)return false;return JSON.parse(bytes).token!==lock.token;},30000,'old coordinator gone');";
assert(before.includes(previous));const after=before.replace(previous,replacement);fs.writeFileSync(file,after);
const coverageFile=path.join(mRoot,'tests/coverage-map.json'),coverage=JSON.parse(fs.readFileSync(coverageFile));
coverage.m5_3h.fixtureAdjustments.push({file:'tests/r3/m5-3f-r2-unknown.mjs',reason:'old coordinator gone poll can observe new coordinator.lock after open(wx) and before lease.writeFile; only zero bytes remains pending, ENOENT keeps original success, malformed nonempty JSON still fails, same 30000 deadline and all scene checks retained',evidence:'artifacts/runs/m5-3h-final-05-legacy-ui/s1t-ui-3500ab587a513293.log',productSource:'coordinator.mjs:23-32'});
fs.writeFileSync(coverageFile,JSON.stringify(coverage,null,2)+'\n');
fs.writeFileSync(path.join(mRoot,'logs/m5-3h-lock-publication-fixture.json'),JSON.stringify({at:new Date().toISOString(),classification:'fixture publication readiness',file,before:sha256(before),after:sha256(after),replacement,timeoutMs:30000,retainedFailure:'nonempty malformed JSON',originalEvidence:'artifacts/runs/m5-3h-final-05-legacy-ui/s1t-ui-3500ab587a513293.log',sourceFacts:{open:'coordinator.mjs:23',write:'coordinator.mjs:32',reason:'new replacement lock exists before writeFile fulfills; fixture read is not a readiness receipt'},productChange:false},null,2));
console.log(JSON.stringify({file,changed:true,timeoutMs:30000}));
