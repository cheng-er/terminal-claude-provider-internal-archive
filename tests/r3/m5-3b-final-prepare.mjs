import fs from 'node:fs';const root=import.meta.dirname;
fs.writeFileSync(root+'/m5-3b-no-title.mjs',fs.readFileSync(root+'/m5-3r3-no-title.mjs','utf8').replaceAll('m5-3r3','m5-3b'));
for(const suffix of ['log','json']){const f=root+'/../../logs/m5-3b-'+(suffix==='log'?'new-ui':'ui')+'.'+suffix;if(fs.existsSync(f))fs.renameSync(f,root+'/../../logs/m5-3b-ui-trial-final.'+suffix);}
