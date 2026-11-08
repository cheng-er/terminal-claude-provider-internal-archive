import fs from 'node:fs';import {spawnSync} from 'node:child_process';process.chdir(import.meta.dirname);
for(const [source,target] of [['m5-3f-takeover-scenes.mjs','takeover-scenes'],['m5-3f-control-scenes.mjs','control-scenes']])fs.writeFileSync('m5-3f-r1-'+target+'.mjs',fs.readFileSync(source,'utf8').replaceAll('../../logs/m5-3f-'+target+'.json','../../logs/m5-3f-r1-'+target+'.json'));
const run=(name,file)=>{const r=spawnSync(process.execPath,['m5-3f-run.mjs','r1-'+name,process.execPath,file],{stdio:'inherit',windowsHide:true});if(r.status!==0)throw Error(name+' failed '+r.status);};
for(const [name,file] of [['unknown2','m5-3f-r1-unknown2.mjs'],['native-unknown','m5-3f-r1-native-unknown.mjs'],['takeover','m5-3f-r1-takeover-scenes.mjs'],['control','m5-3f-r1-control-scenes.mjs']])run(name,file);
console.log('R1 native/reviewer/takeover/control completed');
