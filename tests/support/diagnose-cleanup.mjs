import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {mRoot} from './snapshot.mjs';import {readJson,inside} from './manifest.mjs';
const id=process.argv[2];if(!/^s1t-[a-z0-9-]+$/.test(id??''))throw Error('Explicit owned run ID required');const root=path.join(mRoot,'artifacts/runs',id),proof=readJson(path.join(root,'manifest.json')),records=[];
const health=spawnSync('powershell',['-NoProfile','-File',path.join(import.meta.dirname,'process-health.ps1'),'-RunRoot',root,'-RunnerPid',String(process.pid)],{encoding:'utf8',windowsHide:true});if(health.status!==0)throw Error(health.stderr);
for(const directory of proof.cleanup.remaining){if(!path.isAbsolute(directory)||!inside(root,directory)||path.dirname(directory)!==root||fs.lstatSync(directory).isSymbolicLink()||!proof.cleanup.created.includes(directory))throw Error('Ownership/boundary rejected');
 const removed=[];function check(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isSymbolicLink())throw Error('No-follow rejection '+p);if(e.isDirectory())check(p);}}check(directory);
 let current;function remove(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);current=p;if(e.isDirectory())remove(p);else{fs.unlinkSync(p);removed.push(p);}}current=d;fs.rmdirSync(d);removed.push(d);}
 try{remove(directory);records.push({directory,removed:removed.length,remaining:[],ok:true});}catch(e){records.push({directory,removed:removed.length,current,error:String(e.stack??e),stat:fs.lstatSync(current),ok:false});process.exitCode=1;}
}
fs.writeFileSync(path.join(root,'s1t-cleanup-diagnosis.json'),JSON.stringify({at:new Date().toISOString(),records,originalProofUnchanged:true},null,2));console.log(JSON.stringify(records,null,2));
