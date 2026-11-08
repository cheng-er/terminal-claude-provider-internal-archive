import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import assert from 'node:assert/strict';import {mRoot} from './support/snapshot.mjs';
const hash='18816c7a1bf44a8c53f4eb29d632addc4a0960c4a686d960f5b73354118af041',baseline='5b9f923d2a1f973f4180f0913b9d368f926530628551a35b08642371cdb2eb3b',old='47864cee4bc21755c8b1aaaa0b3481d9eb78997c66cf84568f15f3342fffe4f4';
const read=f=>JSON.parse(fs.readFileSync(path.join(mRoot,'logs',f)));
// Superseded preliminary driver stopped; its current UI runner finishes and cleans itself.
// Gate driver waits for ports to be free before starting the new frozen snapshot.
async function run(h,label,mode,expected){const existing=path.join(mRoot,'logs/m5-3h-'+label+'.json');if(['r1-before-04','r1-old-candidate-04'].includes(label)&&fs.existsSync(existing)){const v=read(path.basename(existing));assert(v.complete&&v.hash===h&&v.mode===mode&&v.records.every(r=>r.testHash==='de08a77ea0ace3d4e68b3ff49a1d81a40bdb459b97eaa3fe39167cfa85515431'));assert.equal(v.passed?0:1,expected);console.log('Reusing frozen baseline evidence '+label);return;}console.log('Starting '+label);const child=spawn(process.execPath,[path.join(mRoot,'tests/m5-3h-gates.mjs'),h,label,mode],{windowsHide:true,stdio:'inherit'});const exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});assert.equal(exit,expected,label);}
await run(baseline,'r1-before-04','red',1);
await run(old,'r1-old-candidate-04','target',1);
await run(hash,'r1-final-06-target','target',0);
await run(hash,'r1-final-06','full',0);
await run(hash,'r1-performance-06','B5continue',0);
const first=read('m5-3h-r1-final-01.json'),repeat=read('m5-3h-r1-final-06.json');const records=repeat.records;assert.equal(records.length,18);assert(records.every(r=>r.exit===0&&r.cleanup));assert.equal(new Set(records.map(r=>r.testHash)).size,1);
fs.writeFileSync(path.join(mRoot,'logs/m5-3h-r1-final-gate.json'),JSON.stringify({hash,complete:true,passed:true,records,provenance:['m5-3h-r1-final-06.json'],superseded:first.records.filter(r=>repeat.records.some(n=>n.profile===r.profile)),reason:'All 18 profiles rerun after final source and test freeze; preliminary raw manifests remain.'},null,2));console.log('Final gates assembled');
