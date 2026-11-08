import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {mRoot} from './support/snapshot.mjs';
const hash='47864cee4bc21755c8b1aaaa0b3481d9eb78997c66cf84568f15f3342fffe4f4',baseline='5b9f923d2a1f973f4180f0913b9d368f926530628551a35b08642371cdb2eb3b';
async function run(args,label,expected){const child=spawn(process.execPath,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';for(const s of [child.stdout,child.stderr])s.on('data',b=>output+=b);const exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});fs.writeFileSync(path.join(mRoot,'logs/m5-3h-'+label+'-driver.log'),JSON.stringify({args,exit})+'\n'+output);console.log(JSON.stringify({label,exit}));if(expected!==undefined&&exit!==expected)throw Error('Unexpected exit '+exit+' for '+label);return exit;}
await run([path.join(mRoot,'tests/m5-3h-lock-fixture.mjs')],'lock-fixture',0);
await run([path.join(mRoot,'tests/support/freeze-tests.mjs'),'m5-3h-final-06'],'freeze-06',0);
fs.renameSync(path.join(mRoot,'logs/s1t-test-freeze-m5-3h-final-06.json'),path.join(mRoot,'logs/m5-3h-test-freeze-final-06.json'));
const driver=path.join(mRoot,'tests/m5-3h-gates.mjs');
await run([driver,baseline,'before-06','red'],'before-06',1);
await run([driver,hash,'final-06','full'],'final-06');
await run([driver,hash,'performance-06','B5continue'],'performance-06');
const gate=JSON.parse(fs.readFileSync(path.join(mRoot,'logs/m5-3h-final-06.json')));if(!gate.complete)throw Error('matrix incomplete');
gate.priorUnresolvedEvidence={finding:'B3G-I2-EXTRA-CREATE-SUSPECTED',manifest:path.join(mRoot,'artifacts/runs/m5-3h-final-05-B/manifest.json'),rule:'A later passing run does not resolve the observed unmodified I2 red'};
fs.writeFileSync(path.join(mRoot,'logs/m5-3h-final-gate.json'),JSON.stringify(gate,null,2));
await run([path.join(mRoot,'tests/m5-3h-proof.mjs'),'m5-3h-final-gate.json','m5-3h-before-06.json','m5-3h-performance-06.json'],'proof-06');
