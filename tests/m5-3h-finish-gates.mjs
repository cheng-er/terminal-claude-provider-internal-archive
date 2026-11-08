import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {mRoot} from './support/snapshot.mjs';
const hash=process.argv[2],uiFile=path.join(mRoot,'logs/m5-3h-final-ui-04.json');
if(!/^[a-f0-9]{64}$/.test(hash??''))throw Error('hash required');
for(;;){if(fs.existsSync(uiFile)){const g=JSON.parse(fs.readFileSync(uiFile));if(g.records.some(r=>r.exit!==0))throw Error('UI gate failed; no further suites started');if(g.complete)break;}await new Promise(r=>setTimeout(r,1000));}
async function run(args){const child=spawn(process.execPath,args,{windowsHide:true,stdio:'inherit'});const exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});if(exit!==0)throw Error('Gate command failed: '+args.join(' '));}
await run([path.join(mRoot,'tests/m5-3h-gates.mjs'),hash,'final-b-five','B5']);
await run([path.join(mRoot,'tests/m5-3h-gates.mjs'),hash,'final-rest','remaining']);
const gates=['m5-3h-final-ui-03.json','m5-3h-final-rest.json'].map(n=>JSON.parse(fs.readFileSync(path.join(mRoot,'logs',n))));
if(gates.some(g=>!g.complete||!g.passed||g.hash!==hash))throw Error('incomplete final gate');
fs.writeFileSync(path.join(mRoot,'logs/m5-3h-final-gate.json'),JSON.stringify({hash,complete:true,passed:true,sources:gates.map(g=>g.mode),records:gates.flatMap(g=>g.records)},null,2));
await run([path.join(mRoot,'tests/m5-3h-proof.mjs'),'m5-3h-final-gate.json','m5-3h-before-sealed.json','m5-3h-final-b-five.json']);
