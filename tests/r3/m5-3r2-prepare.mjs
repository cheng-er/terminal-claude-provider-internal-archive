import fs from 'node:fs';
const files=['start-web.ps1','stop-web.ps1','stop-daemon.ps1','cleanup.ps1','health.ps1','audit.mjs','ui-extra.mjs','title-persist.mjs'];
for(const f of files){const src='m5-3r1-'+f,dest='m5-3r2-'+f;let s=fs.readFileSync(new URL(src,import.meta.url),'utf8').replaceAll('m5-3r1','m5-3r2');fs.writeFileSync(new URL(dest,import.meta.url),s);}
for(const f of ['rv-e2e.mjs','rv-legacy.mjs'])fs.writeFileSync(new URL('m5-3r2-'+f,import.meta.url),fs.readFileSync(new URL(f,import.meta.url),'utf8').replaceAll('m5-3r1','m5-3r2'));
const file=new URL('m5-3r2-fixes.test.mjs',import.meta.url);fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('assert(a.changes[0].after.equals(b.changes[0].after));','for(let i=0;i<3;i++)assert(a.changes[i].after.equals(b.changes[i].after));'));
