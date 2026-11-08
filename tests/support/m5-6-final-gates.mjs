import {spawn} from 'node:child_process';import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..'),hash=process.argv[2],baseline='192cca5a945299b556d77e28fd85f14da3af1d2d68844e292643b82207bdffc4';
async function execute(args){const c=spawn(process.execPath,args,{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});c.stdout.pipe(process.stdout);c.stderr.pipe(process.stderr);return new Promise(r=>c.on('close',r));}
for(const [label,h,suite,profile,required]of [
 ['66-b2-watermark-green',hash,'unit','m5-6-b2',true],
 ['67-5c-ui-ordered',hash,'ui','m5-5c',true],
 ['68-5b-ui-observation',hash,'ui','m5-5b',false],['69-5b-baseline-observation',baseline,'ui','m5-5b',false],
 ['70-ui-final-candidate',hash,'ui','m5-6-ui',true],
 ['71-new-baseline-complete',baseline,'unit','m5-6',false],['72-new-final-complete',hash,'unit','m5-6',true]
]){const exit=await execute(['tests/support/m5-6-tools.mjs','run',label,h,suite,profile]);console.log(JSON.stringify({label,exit}));if(required&&exit!==0)throw Error('Focused correction failed; inspect before broad gates');}
process.exitCode=await execute(['tests/support/m5-6-gates.mjs',hash,'73']);
