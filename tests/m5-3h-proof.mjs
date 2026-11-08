import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {manifest,sha256} from './support/manifest.mjs';
import {mRoot,validateSut} from './support/snapshot.mjs';
import {compareEffects} from './support/compare-effects.mjs';
const [gateName,redName,performanceName]=process.argv.slice(2);
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const gate=read(path.join(mRoot,'logs',gateName)),red=read(path.join(mRoot,'logs',redName)),perf=read(path.join(mRoot,'logs',performanceName)),failures=[],pairs=[],additionalEvidence=[];
const check=(v,msg)=>{if(!v)failures.push(msg);};
check(gate.complete,'gate incomplete');check(red.complete,'red evidence incomplete');check(perf.complete&&perf.records.length===5,'five performance runs missing');
for(const profile of ['A','B','rules','extras','self','known-fail','restart','native','ui'])for(const p of [profile,'legacy-'+profile])check(gate.records.some(r=>r.profile===p),'missing required profile '+p);
check(perf.hash===gate.hash,'performance snapshot differs');
for(const r of gate.records){const m=read(r.manifest);validateSut(m.sut,gate.hash);check(r.exit===0&&m.exitCode===0&&m.validation.ok&&m.cleanup.ok,'invalid final proof '+r.profile);check(m.processCheck.exit===0&&!m.requiredMissing.length,'health/required case '+r.profile);}
check(new Set(gate.records.map(r=>r.testHash)).size===1,'final testHash changed');check(new Set(gate.records.map(r=>r.fixtureHash)).size===1,'final fixtureHash changed');
for(const r of gate.records.filter(r=>r.profile.startsWith('legacy-'))){const n=gate.records.find(n=>n.profile===r.profile.slice(7));check(!!n,'missing pair '+r.profile);if(!n)continue;const a={...read(r.manifest),manifestFile:r.manifest},b={...read(n.manifest),manifestFile:n.manifest};check(JSON.stringify(a.counts)===JSON.stringify(b.counts),'counts differ '+r.profile);const effects=compareEffects(a,b),output=path.join(mRoot,'logs','m5-3h-effects-'+n.profile+'.json');fs.writeFileSync(output,JSON.stringify(effects,null,2));check(effects.pass,'effects differ '+n.profile+': '+effects.failures.join('; '));pairs.push({profile:n.profile,counts:a.counts,oldRaw:a.rawSideEffects.counts,newRaw:b.rawSideEffects.counts,pass:effects.pass,evidence:output});}
for(const r of red.records){const m=read(r.manifest);check(r.exit!==0&&m.counts.fail>0&&m.counts.skip===0&&m.cleanup.ok,'not a real clean red '+r.profile);check(m.beforeHash===red.hash&&m.afterHash===red.hash,'red snapshot changed');check(m.testHash===gate.records[0]?.testHash,'red/green corpus differs');}
for(const r of perf.records){check(r.exit===0&&r.cleanup&&r.timings.length===1&&r.timings[0]<1000,'F13 performance failed '+r.suffix);check(r.testHash===gate.records[0]?.testHash,'performance corpus differs');}
const current=manifest(path.join(mRoot,'stage/terminal-chat'));check(current.treeHash===gate.hash,'stage changed');
if(gate.priorUnresolvedEvidence){const m=read(gate.priorUnresolvedEvidence.manifest);check(m.counts.fail>0&&m.runs.some(r=>r.failures?.includes('I2 externally archived chat followed by new SessionStart creates new chat')),'prior I2 red missing');check(false,'Unresolved '+gate.priorUnresolvedEvidence.finding+': prior raw red remains open per adjudication 1');for(const file of [gate.priorUnresolvedEvidence.manifest,...['i2-baseline','i2-candidate','final-05-legacy-ui'].map(n=>path.join(mRoot,'artifacts/runs/m5-3h-'+n+'/manifest.json'))])additionalEvidence.push({manifest:file,manifestSha256:sha256(fs.readFileSync(file)),scope:'historical red or bounded diagnosis; not a replacement passing final profile'});}
const baseline=manifest(path.join(mRoot,'artifacts/snapshots',red.hash,'terminal-chat'));
const code={...current,baselineHash:baseline.treeHash,differences:current.filesList.filter(r=>baseline.filesList.find(b=>b.path===r.path)?.sha256!==r.sha256)};fs.writeFileSync(path.join(mRoot,'logs/m5-3h-final-code-sha256.json'),JSON.stringify(code,null,2));
const result={at:new Date().toISOString(),hash:gate.hash,testHash:gate.records[0]?.testHash,fixtureHash:gate.records[0]?.fixtureHash,gate,red,performance:perf,pairs,additionalEvidence,failures,passed:failures.length===0,algorithmHash:sha256(fs.readFileSync(import.meta.filename)),algorithmHashes:Object.fromEntries(['support/compare-effects.mjs','support/branches.mjs','support/proof.mjs','support/run.mjs','m5-3h-gates.mjs','m5-3h-finish-gates.mjs','m5-3h-repeat-gates.mjs','m5-3h-final-six.mjs','m5-3h-i2-proof.mjs','m5-3h-lock-fixture.mjs'].map(n=>[n,sha256(fs.readFileSync(path.join(mRoot,'tests',n)))]))};
const out=path.join(mRoot,'logs/m5-3h-final-convergence.json');fs.writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify({out,passed:result.passed,failures}));process.exitCode=result.passed?0:1;
