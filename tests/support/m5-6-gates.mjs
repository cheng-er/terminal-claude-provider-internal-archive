import {spawn} from 'node:child_process';import path from 'node:path';
const hash=process.argv[2],start=Number(process.argv[3]??34),root=path.resolve(import.meta.dirname,'../..');
const gates=[['unit','all'],['unit','m5-5c'],['unit','m5-5b'],['unit','m5-5b-s2'],['unit','m5-5b-c3'],['unit','m5-3j'],['unit','restart'],['unit','stop-race'],['unit','stop-lease'],['unit','stop-receipt'],['unit','stop-failure'],['unit','hotfix-3k'],['unit','m5-5a-c1-focus'],['unit','m5-5a-c1-fixture'],['unit','A'],['integration','native'],['ui','m5-6-ui'],['ui','ui']];
let failures=0;
for(const [i,[suite,profile]]of gates.entries()){
 const label=String(start+i).padStart(2,'0')+'-gate-'+profile;
 const child=spawn(process.execPath,[path.join(import.meta.dirname,'m5-6-tools.mjs'),'run',label,hash,suite,profile],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
 child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);const exit=await new Promise(resolve=>child.on('close',resolve));console.log(JSON.stringify({gate:label,exit}));if(exit!==0)failures++;
}

process.exitCode=failures?1:0;
