import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
import {snapshot,mRoot} from './snapshot.mjs';import {manifest} from './manifest.mjs';
const m=manifest(path.join(mRoot,'stage/terminal-chat')),sut=snapshot(m.root).sut;
if(m.treeHash!=='3c51d9df4b56aa8162fa9475f9489b58c4cdaa6a7c821b02d052f606e2cda407')throw Error('Unexpected final candidate');
fs.writeFileSync(path.join(mRoot,'logs/m5-5c-final-code-sha256.json'),JSON.stringify(m,null,2));
const gates=[['unit','m5-5c'],['unit','all'],...['m5-5b','m5-5b-s2','m5-5b-c3','m5-3j','restart','stop-race','stop-lease','stop-receipt','stop-failure','hotfix-3k','m5-5a-c1-focus','m5-5a-c1-fixture'].map(p=>['unit',p]),['integration','native'],['ui','ui']];
const results=[];
for(let i=0;i<gates.length;i++){
 const [suite,profile]=gates[i],label=String(i+30)+'-'+profile,runRoot=path.join(mRoot,'artifacts/runs/m5-5c-s1-'+label),log=path.join(mRoot,'logs/m5-5c-s1-'+label+'.log');
 const args=[path.join(mRoot,'tests/support/run.mjs'),'--sut',sut,'--expected-tree-hash',m.treeHash,'--suite',suite,'--profile',profile,'--run-root',runRoot],command=[process.execPath,...args],fd=fs.openSync(log,'wx');fs.writeSync(fd,JSON.stringify({treeHash:m.treeHash,cwd:path.dirname(mRoot),command})+'\n');console.log(JSON.stringify({started:profile,suite,runRoot}));
 const child=spawn(process.execPath,args,{cwd:path.dirname(mRoot),env:{...process.env,M5_3K_SUT:sut},windowsHide:true,stdio:['ignore',fd,fd]});const exitCode=await new Promise((r,j)=>{child.on('error',j);child.on('close',r);});fs.closeSync(fd);
 const receipt=JSON.parse(fs.readFileSync(path.join(runRoot,'manifest.json'))),r={suite,profile,command,exitCode,runRoot,log,counts:receipt.counts,failures:receipt.runs.flatMap(r=>r.failures??[]),validation:receipt.validation,cleanup:receipt.cleanup.ok};results.push(r);fs.writeFileSync(path.join(mRoot,'logs/m5-5c-s1-gates.json'),JSON.stringify({treeHash:m.treeHash,sut,results},null,2));console.log(JSON.stringify(r));
}
process.exitCode=results.some(r=>r.exitCode!==0)?1:0;
