import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const checks=[];
for(const f of ['deploy/engine.mjs','deploy/close-timeout.test.mjs','deploy/run-tests.mjs','deploy/terminal-chat-deploy.mjs','artifacts/m6-close-timeout/real-copy-rehearsal.mjs']){const r=spawnSync(process.execPath,['--check',f],{encoding:'utf8',windowsHide:true});checks.push({file:f,exit:r.status});}
const manifest=JSON.parse(fs.readFileSync('deploy/candidate-manifest.json','utf8'));const bad=[];
for(const [f,h]of Object.entries(manifest.files)){const b=fs.readFileSync(path.join('stage/terminal-chat',f));const actual=createHash('sha1').update(Buffer.from('blob '+b.length+'\0')).update(b).digest('hex');if(h!==actual)bad.push(f);}
const diff=spawnSync('git',['-c','core.whitespace=cr-at-eol','diff','--check','7612168'],{encoding:'utf8',windowsHide:true});
const stage=spawnSync('git',['diff','--stat','7612168','--','stage'],{encoding:'utf8',windowsHide:true});
const out={checks,candidateCount:Object.keys(manifest.files).length,candidateMismatches:bad,diffCheckExit:diff.status,diffCheckOutput:diff.stdout,stageDiffExit:stage.status,stageDiffEmpty:!stage.stdout.trim(),rehearsalRootsRemoved:['D:/CCSwitch/tmp/ct-rehearsal-1115a','D:/CCSwitch/tmp/ct-rehearsal-1115b'].every(f=>!fs.existsSync(f))};fs.writeFileSync('artifacts/m6-close-timeout/static-checks.json',JSON.stringify(out,null,2)+'\n');console.log(out);if(checks.some(c=>c.exit!==0)||bad.length||diff.status||stage.stdout.trim()||!out.rehearsalRootsRemoved)process.exitCode=1;
