import fs from 'node:fs';
const root=import.meta.dirname;
for(const suffix of ['run.mjs','start-web.ps1','stop-web.ps1','stop-daemon.ps1','cleanup.ps1','health.ps1','audit.mjs','ui-extra.mjs','manual-title.mjs','title-persist.mjs','manual-persist.mjs','isolation.mjs','diff.mjs']){const src=root+'/m5-3r2-'+suffix;fs.writeFileSync(root+'/m5-3r3-'+suffix,fs.readFileSync(src,'utf8').replaceAll('m5-3r2','m5-3r3'));}
fs.writeFileSync(root+'/m5-3r3-rv-legacy.mjs',fs.readFileSync(root+'/m5-3r2-rv-legacy.mjs','utf8').replaceAll('m5-3r2','m5-3r3'));
fs.copyFileSync(root+'/../../logs/m5-3-final-code-sha256.json',root+'/../../logs/m5-3r3-before-code-sha256.json');
