import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {mRoot} from './snapshot.mjs';
import {readJson,sha256} from './manifest.mjs';
const unresolved=(readJson(path.join(mRoot,'tests/coverage-map.json')).baselineProductGaps??[]).filter(g=>g.status!=='resolved');assert.equal(unresolved.length,0,'Supplement 4: unresolved baseline product gap; retain legacy entrypoints');
const file=path.join(mRoot,'logs/s1t-convergence.json'),proof=readJson(file);assert(proof.passed&&proof.records.length===25,'Both convergence gates must pass before archival');
const r3=path.join(mRoot,'tests/r3'),entries=fs.readdirSync(r3).filter(n=>/(?:-suite|-proof|-run)\.mjs$/.test(n)).sort().map(n=>({file:'tests/r3/'+n,sha256:sha256(fs.readFileSync(path.join(r3,n))),classification:'archived-in-place; read-only historical comparison input; not a current execution entrypoint'}));
const out=path.join(mRoot,'tests/fixtures/legacy-entrypoints.json');if(fs.existsSync(out))throw Error('Archive index already exists');fs.writeFileSync(out,JSON.stringify({schemaVersion:1,archivedAt:new Date().toISOString(),convergence:'logs/s1t-convergence.json',convergenceHash:sha256(fs.readFileSync(file)),currentEntrypoint:'tests/support/run.mjs',caseManifest:'tests/cases.json',policy:'Historical paths/bytes are retained for provenance and the legacy comparison profile. Do not execute stage defaults directly. No new rN entrypoints are created.',entries},null,2));console.log(JSON.stringify({out,archived:entries.length}));
