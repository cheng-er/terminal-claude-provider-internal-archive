import fs from 'node:fs';import {spawnSync} from 'node:child_process';process.chdir(import.meta.dirname);
const run=(name,command,...args)=>{const r=spawnSync(process.execPath,['m5-3f-run.mjs','r1-'+name,command,...args],{stdio:'inherit',windowsHide:true});if(r.status!==0)throw Error(name+' failed '+r.status);};
const ps=(name,file,...args)=>run(name,'powershell','-NoProfile','-ExecutionPolicy','Bypass','-File',file,...args),node=(name,file,...args)=>run(name,process.execPath,file,...args);
try{
 const b=JSON.parse(fs.readFileSync('../../logs/m5-3e-final-B.log','utf8').split('\n')[1].slice(8));run('final-B',...b);
 ps('preflight-cleanup','m5-3f-cleanup.ps1');node('A-wrapper','m5-3f-r1-suite.mjs','r1-final-A');ps('start','start.ps1','-PreserveConfig');ps('web','m5-3f-start-web.ps1');
 for(const name of ['unknown','unknown2','native-unknown','takeover-scenes','control-scenes'])node(name.replace('-scenes',''),'m5-3f-r1-'+name+'.mjs');
 node('isolation','m5-3f-isolation.mjs','r1');
}finally{ps('cleanup','m5-3f-cleanup.ps1');ps('health','m5-3f-health.ps1');for(const [from,to]of [['m5-3f-post-test-health.json','m5-3f-r1-health.json'],['m5-3f-cleanup.json','m5-3f-r1-cleanup.json'],['m5-3f-web.stdout.log','m5-3f-r1-web.stdout.log'],['m5-3f-web.stderr.log','m5-3f-r1-web.stderr.log']])fs.copyFileSync('../../logs/'+from,'../../logs/'+to);}
fs.copyFileSync('../../logs/m5-3f-isolation-r1.json','../../logs/m5-3f-r1-isolation.json');
node('final-audit','m5-3f-audit.mjs');fs.copyFileSync('../../logs/m5-3f-final-audit.json','../../logs/m5-3f-r1-final-audit.json');node('diff','m5-3f-diff.mjs');node('proof','m5-3f-r1-proof.mjs');
