import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {readJson,sha256} from './manifest.mjs';
import {mRoot} from './snapshot.mjs';
import {compareEffects} from './compare-effects.mjs';
const file=process.argv[2],gate=readJson(file);assert(gate.complete&&gate.passed,'Completed passing phase required');
const results=[];for(const old of gate.records.filter(r=>r.profile.startsWith('legacy-'))){const newer=gate.records.find(r=>r.profile===old.profile.slice(7));assert(newer);const a={...readJson(old.manifest),manifestFile:old.manifest},b={...readJson(newer.manifest),manifestFile:newer.manifest};assert.deepEqual(a.counts,b.counts);assert.equal(a.testHash,b.testHash);assert.equal(a.fixtureHash,b.fixtureHash);results.push(compareEffects(a,b));}
const out=path.join(mRoot,'logs','s1t-transport-analysis-'+gate.phase+'-'+gate.label+'-phase.json');fs.writeFileSync(out,JSON.stringify({gate:file,gateHash:sha256(fs.readFileSync(file)),algorithm:sha256(fs.readFileSync(new URL('./compare-effects.mjs',import.meta.url))),results,pass:results.every(r=>r.pass)},null,2));console.log(JSON.stringify({out,pairs:results.length,pass:results.every(r=>r.pass),failures:results.flatMap(r=>r.failures)}));process.exitCode=results.every(r=>r.pass)?0:1;
