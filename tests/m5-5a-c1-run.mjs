import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
const [hash,suite,profile,id]=process.argv.slice(2),m=path.resolve(import.meta.dirname,'..'),runRoot=path.join(m,'artifacts/runs/m5-5a-c1-'+id),args=[path.join(m,'tests/support/run.mjs'),'--sut',path.join(m,'artifacts/snapshots',hash,'terminal-chat'),'--expected-tree-hash',hash,'--suite',suite,'--profile',profile,'--run-root',runRoot],log=path.join(m,'logs/m5-5a-c1-'+id+'.log');
if(fs.existsSync(runRoot)||fs.existsSync(log))throw Error('New run id required');
fs.writeFileSync(log,JSON.stringify({treeHash:hash,cwd:process.cwd(),command:[process.execPath,...args]})+'\n');
const child=spawn(process.execPath,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});for(const stream of [child.stdout,child.stderr])stream.on('data',b=>fs.appendFileSync(log,b));const exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
const receipt=fs.existsSync(path.join(runRoot,'manifest.json'))?JSON.parse(fs.readFileSync(path.join(runRoot,'manifest.json'),'utf8')):null;
console.log(JSON.stringify({id,exitCode,profile,hash,counts:receipt?.counts,failures:receipt?.runs?.flatMap(x=>x.failures??[]),validation:receipt?.validation,cleanup:receipt?.cleanup?.ok}));process.exitCode=exitCode;
