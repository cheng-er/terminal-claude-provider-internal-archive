import {spawnSync} from 'node:child_process';
const cases=[['final-takeover','takeover-scenes'],['final-visible-timeout','visible-timeout'],['final-exitdraft','exitdraft'],['final-native-recovery','native-recovery']],results=[];
for(const [tag,name]of cases){const r=spawnSync(process.execPath,['m5-3g-r2-run.mjs',tag,process.execPath,'m5-3g-r2-'+name+'.mjs'],{cwd:import.meta.dirname,stdio:'inherit',windowsHide:true});results.push({tag,exit:r.status});}
console.log(JSON.stringify(results));process.exitCode=results.some(r=>r.exit!==0)?1:0;
