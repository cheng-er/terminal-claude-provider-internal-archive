import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {mRoot,validateSut} from './support/snapshot.mjs';
const hash=process.argv[2];validateSut(path.join(mRoot,'artifacts/snapshots',hash,'terminal-chat'),hash);
const old=path.join(mRoot,'logs/m5-3h-final-rest.json');
for(;;){if(fs.existsSync(old)&&JSON.parse(fs.readFileSync(old)).complete)break;await new Promise(r=>setTimeout(r,1000));}
async function run(args,expected=0){const child=spawn(process.execPath,args,{windowsHide:true,stdio:'inherit'}),exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});if(exit!==expected)throw Error('Expected exit '+expected+', got '+exit+': '+args.join(' '));}
const driver=path.join(mRoot,'tests/m5-3h-gates.mjs');
await run([path.join(mRoot,'tests/support/freeze-tests.mjs'),'m5-3h-final-05']);
fs.renameSync(path.join(mRoot,'logs/s1t-test-freeze-m5-3h-final-05.json'),path.join(mRoot,'logs/m5-3h-test-freeze-final-05.json'));
await run([driver,hash,'self-05','self-pair']);
await run([driver,hash,'target-05','target']);
await run([driver,'5b9f923d2a1f973f4180f0913b9d368f926530628551a35b08642371cdb2eb3b','before-05','red'],1);
await run([driver,hash,'final-05','full']);
await run([driver,hash,'performance-05','B5']);
const gate=JSON.parse(fs.readFileSync(path.join(mRoot,'logs/m5-3h-final-05.json')));if(!gate.complete||!gate.passed)throw Error('final matrix did not pass');
fs.writeFileSync(path.join(mRoot,'logs/m5-3h-final-gate.json'),JSON.stringify(gate,null,2));
await run([path.join(mRoot,'tests/m5-3h-proof.mjs'),'m5-3h-final-gate.json','m5-3h-before-05.json','m5-3h-performance-05.json']);
