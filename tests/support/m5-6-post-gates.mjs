import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
const root=path.resolve(import.meta.dirname,'../..'),hash=process.argv[2],baseline='192cca5a945299b556d77e28fd85f14da3af1d2d68844e292643b82207bdffc4';
// Keep all listener-using suites sequential, including the original full UI gate.
while(!fs.existsSync(path.join(root,'artifacts/runs/m5-6-51-gate-ui/manifest.json')))await new Promise(r=>setTimeout(r,1000));
async function run(label,h,profile){const c=spawn(process.execPath,[path.join(import.meta.dirname,'m5-6-tools.mjs'),'run',label,h,'unit',profile],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});c.stdout.pipe(process.stdout);c.stderr.pipe(process.stderr);console.log(JSON.stringify({label,exit:await new Promise(r=>c.on('close',r))}));}
await run('52-stop-baseline-original',baseline,'stop-failure');
const file=path.join(root,'tests/r3/m5-3i-stop-failure-probe.mjs'),before=fs.readFileSync(file,'utf8'),old="put(path.join(directory,'coordinator.lock'),{pid:process.pid});",next="put(path.join(directory,'coordinator.lock'),{pid:process.pid,token:'fixture-live-coordinator'});";
if(!before.includes(old))throw Error('Original lease fixture changed; inspect before adapting');fs.writeFileSync(file,before.replace(old,next));
await run('53-stop-candidate-valid-lease',hash,'stop-failure');
await run('54-stop-baseline-valid-lease',baseline,'stop-failure');
await run('55-all-final',hash,'all');
await run('56-A-final',hash,'A');
