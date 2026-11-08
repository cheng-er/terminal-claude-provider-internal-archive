import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {mRoot,validateSut} from './snapshot.mjs';
import {readJson,sha256} from './manifest.mjs';
import {validateResult} from './proof.mjs';
// Collect completed profiles only when every actual proof belongs to the same
// frozen corpus/SUT. Preserve every selected failure and exit nonzero; collecting
// a failed proof is never acceptance or a rewrite of its historical status.
const [phase,hash,label,freezeFile,specFile]=process.argv.slice(2);
assert(['baseline','candidate'].includes(phase)&&/^[a-z0-9-]+$/.test(label??''));
validateSut(path.join(mRoot,'artifacts/snapshots',hash,'terminal-chat'),hash);
const freeze=readJson(freezeFile),spec=readJson(specFile),records=[],sources=[];
const expected=['legacy-A','A','legacy-B','B','legacy-rules','rules','legacy-extras','extras','legacy-native','native','legacy-ui','ui',...(phase==='candidate'?['self']:[])];
for(const pick of spec){const file=path.resolve(pick.file),gate=readJson(file);assert.equal(gate.phase,phase);assert.equal(gate.hash,hash);sources.push({file,sha256:sha256(fs.readFileSync(file)),selectedProfiles:pick.profiles,reportedWholeGatePass:gate.passed});for(const profile of pick.profiles){assert(expected.includes(profile));assert(!records.some(r=>r.profile===profile),'Duplicate profile');const r=gate.records.find(r=>r.profile===profile);assert(r,'Source missing '+profile);const m=readJson(r.manifest);assert.equal(m.profile,profile);assert.equal(r.exit,m.exitCode,'Exit receipt mismatch '+profile);assert.equal(validateResult(m).ok,m.validation.ok,'Validation receipt mismatch '+profile);assert.equal(m.cleanup.ok,true);assert.equal(m.processCheck.exit,0);assert.equal(m.testHash,freeze.testHash,'Corpus mismatch '+profile);assert.equal(m.beforeHash,hash);assert.equal(m.afterHash,hash);records.push({...r,sourceGate:file,manifestHash:sha256(fs.readFileSync(r.manifest))});}}
assert.deepEqual([...records.map(r=>r.profile)].sort(),[...expected].sort(),'Full phase matrix missing');
assert.equal(new Set(records.map(r=>readJson(r.manifest).fixtureHash)).size,1,'Fixture mismatch');
records.sort((a,b)=>expected.indexOf(a.profile)-expected.indexOf(b.profile));
const output=path.join(mRoot,'logs',`s1t-gate-${phase}-${label}.json`);assert(!fs.existsSync(output),'Output already exists');
const failedProfiles=records.filter(r=>r.exit!==0||r.validated?.ok!==true).map(r=>({profile:r.profile,exit:r.exit,counts:r.counts,validation:r.validated})),passed=failedProfiles.length===0;
fs.writeFileSync(output,JSON.stringify({phase,hash,label,at:new Date().toISOString(),testHash:freeze.testHash,freezeFile:path.resolve(freezeFile),freezeHash:sha256(fs.readFileSync(freezeFile)),sources,records,complete:true,passed,failedProfiles,policy:'Every selected manifest matches the complete common frozen corpus. Selected failures remain failed; unselected failures from mixed source gates remain historical failures. Collection is not acceptance.'},null,2));
console.log(JSON.stringify({output,profiles:records.length,testHash:freeze.testHash,passed,failedProfiles}));process.exitCode=passed?0:1;
