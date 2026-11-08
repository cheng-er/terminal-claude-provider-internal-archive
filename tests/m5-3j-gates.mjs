import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {mRoot} from './support/snapshot.mjs';
const [hash,label,mode='full',resumeLabel]=process.argv.slice(2);
if(!/^[a-f0-9]{64}$/.test(hash??'')||!/^[a-z0-9-]+$/.test(label??''))throw Error('HASH unique-label mode');
if(!['full','unit','self','failure','lease','receipt','A-retry','race','b3g','repeat-ui'].includes(mode))throw Error('Unknown gate mode: '+mode);
const pairs=['A','B','rules','extras','self','known-fail','restart','stop-race','stop-lease','stop-receipt','stop-failure','m5-3j'].flatMap(p=>['legacy-'+p,p]).map(p=>['unit',p]);
const matrix=mode==='self'?[['unit','self']]:mode==='failure'?[['unit','stop-failure']]:mode==='lease'?[['unit','stop-lease']]:mode==='receipt'?[['unit','stop-receipt']]:mode==='A-retry'?[['unit','legacy-A']]:mode==='race'?[['unit','stop-race']]:mode==='b3g'?[['unit','restart']]:mode==='repeat-ui'?[['ui','ui']]:mode==='unit'?pairs:[...pairs,['integration','legacy-native'],['integration','native'],['ui','legacy-ui'],['ui','ui']];
const output=path.join(mRoot,'logs','m5-3j-'+label+'.json');if(fs.existsSync(output))throw Error('output exists');const records=[];
if(resumeLabel){
 if(mode!=='full'||!/^[a-z0-9-]+$/.test(resumeLabel))throw Error('resume requires full mode and valid label');
 const previous=JSON.parse(fs.readFileSync(path.join(mRoot,'logs','m5-3j-'+resumeLabel+'.json')));if(previous.hash!==hash)throw Error('resume hash mismatch');
 for(const r of previous.records){if(r.exit!==0||!r.cleanup)continue;const m=JSON.parse(fs.readFileSync(r.manifest));if(m.exitCode!==0||!m.validation.ok||!m.cleanup.ok||m.beforeHash!==hash||m.afterHash!==hash||m.testHash!==r.testHash)throw Error('invalid resume receipt '+r.profile);records.push({...r,reusedFrom:resumeLabel});}
}
for(const [suite,profile,suffix=profile]of matrix){
 if(records.some(r=>r.profile===profile))continue;
 if(fs.existsSync(path.join(mRoot,'logs','m5-3j-'+label+'.stop'))){fs.writeFileSync(output,JSON.stringify({hash,mode,records,complete:false,passed:false,stopped:true},null,2));console.log('Stopped between profiles by owned marker');break;}
 // Never stop or reuse another run's listeners. Wait before starting this run.
 while(spawnSync('powershell',['-NoProfile','-Command',"if(Get-NetTCPConnection -State Listen -LocalPort 6960,18460 -ErrorAction SilentlyContinue){exit 3}"],{windowsHide:true}).status===3){console.log('Waiting for isolated ports');await new Promise(r=>setTimeout(r,10000));}
 let testLoadGuardExit=null;if(['B','legacy-B'].includes(profile)){do{testLoadGuardExit=spawnSync('powershell',['-NoProfile','-Command',"if(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*--test*' }){exit 4}"],{windowsHide:true}).status;if(testLoadGuardExit===4){console.log('Waiting for other test suites');await new Promise(r=>setTimeout(r,10000));}}while(testLoadGuardExit===4);if(testLoadGuardExit!==0)throw Error('test load inventory failed');}
 const runRoot=path.join(mRoot,'artifacts/runs','m5-3j-'+label+'-'+suffix),args=[path.join(mRoot,'tests/support/run.mjs'),'--sut',path.join(mRoot,'artifacts/snapshots',hash,'terminal-chat'),'--expected-tree-hash',hash,'--suite',suite,'--profile',profile,'--run-root',runRoot];
 const start=new Date().toISOString(),child=spawn(process.execPath,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});let text='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>text+=b);
 const exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});fs.writeFileSync(path.join(mRoot,'logs','m5-3j-'+label+'-'+suffix+'.log'),JSON.stringify({hash,cwd:process.cwd(),args,start,exit})+'\n'+text);
 const manifest=path.join(runRoot,'manifest.json'),m=fs.existsSync(manifest)?JSON.parse(fs.readFileSync(manifest)):null;
 const timingFile=path.join(runRoot,profile.startsWith('legacy-')?'evidence/m5-3g-r2-s1t-old-tests.log':'s1t-tests.log'),timings=fs.existsSync(timingFile)?[...fs.readFileSync(timingFile,'utf8').matchAll(/\{"metric":"F13-hook-elapsed","elapsedMs":([\d.]+)\}/g)].map(m=>Number(m[1])):[];
 records.push({suite,profile,suffix,exit,testLoadGuardExit,counts:m?.counts,cleanup:m?.cleanup?.ok,manifest,testHash:m?.testHash,fixtureHash:m?.fixtureHash,timings,validation:m?.validation});fs.writeFileSync(output,JSON.stringify({hash,mode,records,complete:records.length===matrix.length,passed:records.every(r=>r.exit===0&&r.cleanup)},null,2));console.log(JSON.stringify(records.at(-1)));
 if(exit!==0)break;
}
process.exitCode=records.every(r=>r.exit===0&&r.cleanup)?0:1;
