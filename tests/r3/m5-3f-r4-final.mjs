import fs from 'node:fs';import {spawnSync} from 'node:child_process';import {manifest} from './r4-run.mjs';process.chdir(import.meta.dirname);
const run=(name,command,...args)=>{const r=spawnSync(process.execPath,['m5-3f-run.mjs','r4-'+name,command,...args],{stdio:'inherit',windowsHide:true});if(r.status!==0)throw Error(name+' failed '+r.status);};
const ps=(name,file,...args)=>run(name,'powershell','-NoProfile','-ExecutionPolicy','Bypass','-File',file,...args),node=(name,file,...args)=>run(name,process.execPath,file,...args);
try{
 ps('preflight-cleanup','m5-3f-cleanup.ps1');
 if(process.argv.includes('--reuse-a')){const lines=fs.readFileSync('../../logs/m5-3f-r4-final-A.log','utf8').trim().split('\n'),end=JSON.parse(lines.at(-1));if(JSON.parse(lines[0]).treeHash!==manifest().treeHash||end.exit!==0||end.codeChanged||end.pass!==456||end.fail||end.skipped)throw Error('Cannot reuse A');}else node('A-wrapper','m5-3f-r4-suite.mjs','r4-final-A');
 const b=JSON.parse(fs.readFileSync('../../logs/m5-3e-final-B.log','utf8').split('\n')[1].slice(8));b.splice(b.indexOf('--test')+1,0,'--test-concurrency=4');run('final-B',...b);
 run('rules',process.execPath,'--test','--test-reporter=tap','m5-3-rules.test.mjs','stage3a/vendor.test.mjs');ps('start','start.ps1','-PreserveConfig');ps('web','m5-3f-start-web.ps1');
 for(const name of ['exitdraft','native-recovery','takeover-scenes','visible-timeout'])node(name.replace('-scenes',''),'m5-3f-r4-'+name+'.mjs');node('isolation','m5-3f-isolation.mjs','r4');
}finally{
 ps('cleanup','m5-3f-cleanup.ps1');ps('health','m5-3f-health.ps1');for(const [from,to]of [['m5-3f-post-test-health.json','m5-3f-r4-health.json'],['m5-3f-cleanup.json','m5-3f-r4-cleanup.json'],['m5-3f-web.stdout.log','m5-3f-r4-web.stdout.log'],['m5-3f-web.stderr.log','m5-3f-r4-web.stderr.log']])if(fs.existsSync('../../logs/'+from))fs.copyFileSync('../../logs/'+from,'../../logs/'+to);
}
fs.copyFileSync('../../logs/m5-3f-isolation-r4.json','../../logs/m5-3f-r4-isolation.json');node('audit','m5-3f-audit.mjs');fs.copyFileSync('../../logs/m5-3f-final-audit.json','../../logs/m5-3f-r4-final-audit.json');node('diff','m5-3f-diff.mjs');
