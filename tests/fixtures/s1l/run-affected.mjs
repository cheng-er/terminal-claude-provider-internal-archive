// S1-L1/L2 helper: run the existing unit files that touch LaunchSpec/launcher/
// takeover against one frozen snapshot, using the runner's own path adapter and
// runtime guard. One node --test process per file so failures are attributable.
// Usage: node run-affected.mjs <SUT> <expectedHash> <newRunRoot> [--skip a,b]
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
import {prepareTests} from '../../support/adapter.mjs';import {validateSut} from '../../support/snapshot.mjs';
const [sut,hash,runRoot]=process.argv.slice(2),skipArg=process.argv.indexOf('--skip'),skip=new Map(skipArg>0?process.argv[skipArg+1].split(',').map(x=>x.split('=')):[]);
validateSut(sut,hash);if(!path.isAbsolute(runRoot)||fs.existsSync(runRoot))throw Error('fresh absolute run root required');
const mRoot=path.resolve(import.meta.dirname,'../../..'),cases=JSON.parse(fs.readFileSync(path.join(mRoot,'tests/cases.json'),'utf8')).cases;
const pattern=/launch-spec|managed-launcher|launchArguments|hook-settings|takeover\.mjs|takeover-worker|managed-owner|managed-contract/;
const files=[...new Set(cases.filter(c=>c.suite==='unit'&&!c.file.startsWith('../')&&pattern.test(fs.readFileSync(path.join(mRoot,'tests/r3',c.file),'utf8'))).map(c=>c.file))];
fs.mkdirSync(runRoot,{recursive:true});const work=path.join(runRoot,'work');const setup=prepareTests(work,sut);
const guard=path.join(runRoot,'runtime-guard.mjs');fs.copyFileSync(path.join(mRoot,'tests/support/runtime-guard.mjs'),guard);
const home=path.join(runRoot,'home'),tmp=path.join(work,'tests/r3/tmp');for(const d of [home,path.join(home,'AppData/Roaming'),path.join(home,'AppData/Local'),tmp])fs.mkdirSync(d,{recursive:true});
const env={...process.env,M5_SUT:sut,M5_RUN_ROOT:runRoot,M5_SOURCE_ROOT:mRoot,TEMP:tmp,TMP:tmp,M5_FORBIDDEN_PROFILE:process.env.USERPROFILE,USERPROFILE:home,HOME:home,APPDATA:path.join(home,'AppData/Roaming'),LOCALAPPDATA:path.join(home,'AppData/Local'),NODE_OPTIONS:'--import='+pathToFileURL(guard).href};
for(const k of Object.keys(env))if(/^(TERMINAL_CHAT_|TERMINAL_MIRROR_|PASEO_|S1L_)/.test(k))delete env[k];
const tap=t=>{const n=k=>Number((t.match(new RegExp('^# '+k+' (\\d+)$','m'))??[])[1]??-1);return {tests:n('tests'),pass:n('pass'),fail:n('fail'),skip:n('skipped'),cancelled:n('cancelled')};};
const results=[];
for(const file of files){
 if(skip.has(file)){results.push({file,skipped:skip.get(file)});continue;}
 const started=Date.now(),r=spawnSync(process.execPath,['--test','--test-concurrency=1','--test-reporter=tap',file],{cwd:setup.testRoot,env,encoding:'utf8',windowsHide:true,timeout:600000,maxBuffer:64*1024*1024});
 const out=(r.stdout??'')+(r.stderr??'');fs.writeFileSync(path.join(runRoot,file.replaceAll('/','__')+'.tap'),out);
 const failures=[...out.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map(m=>m[1]).filter(n=>!n.endsWith('.mjs'));
 results.push({file,exit:r.status,signal:r.signal,ms:Date.now()-started,...tap(out),failures});
}
const summary={sut,treeHash:hash,testHash:setup.testHash,files:results};fs.writeFileSync(path.join(runRoot,'summary.json'),JSON.stringify(summary,null,2));
for(const r of results)console.log(r.skipped?`SKIP ${r.file}: ${r.skipped}`:`${r.exit===0?'ok  ':'FAIL'} ${r.file} exit=${r.exit} tests=${r.tests} pass=${r.pass} fail=${r.fail} skip=${r.skip}${r.failures.length?' :: '+r.failures.join(' | '):''}`);
