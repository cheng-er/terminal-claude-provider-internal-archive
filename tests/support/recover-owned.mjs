// Explicit recovery of this task's interrupted run-owned work, never stock r3.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {mRoot} from './snapshot.mjs';
import {readJson,sha256,inside} from './manifest.mjs';
for(const id of process.argv.slice(2)){
 if(!/^s1t-[a-z0-9-]+$/.test(id))throw Error('Explicit S1-T run ID required');
 const root=path.join(mRoot,'artifacts/runs',id),records=[];
 const health=spawnSync('powershell',['-NoProfile','-File',path.join(import.meta.dirname,'process-health.ps1'),'-RunRoot',root,'-RunnerPid',String(process.pid)],{encoding:'utf8',windowsHide:true});if(health.status!==0)throw Error('Recovery requires no listeners or owned processes: '+health.stderr);
 for(const name of fs.readdirSync(root).filter(n=>n.startsWith('work-'))){
  const directory=path.join(root,name),stat=fs.lstatSync(directory),marker=path.join(directory,'.s1t-owner.json');
  if(!path.isAbsolute(directory)||!inside(root,directory)||stat.isSymbolicLink()||!stat.isDirectory()||path.dirname(fs.realpathSync(directory))!==fs.realpathSync(root))throw Error('Recovery boundary rejected');
  const files=fs.readdirSync(directory),proofFile=path.join(root,'manifest.json'),prior=fs.existsSync(proofFile)?readJson(proofFile):null;
  if(fs.existsSync(marker)){const owner=readJson(marker);if(owner.directory!==directory||!owner.token)throw Error('Recovery owner mismatch');}
  else if(!prior?.cleanup?.created?.includes(directory)||!prior.cleanup.remaining.includes(directory))throw Error('No ownership receipt for partially removed leftover');
  const diagnostic={directory,reason:'explicit recovery after failed/interrupted runner; prior pass status remains failed',files:files.slice(0,40)},diagnosticFile=path.join(root,'s1t-recovery-'+name+'.json');fs.writeFileSync(diagnosticFile,JSON.stringify(diagnostic,null,2));
  const links=[];function walk(d){for(const entry of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,entry.name);if(entry.isSymbolicLink()){if(p!==path.join(directory,'sut/terminal-chat')&&!inside(path.join(directory,'home'),p))throw Error('Unknown recovery link '+p);links.push({path:p,target:fs.readlinkSync(p)});fs.unlinkSync(p);}else if(entry.isDirectory())walk(p);}}
  walk(directory);fs.rmSync(directory,{recursive:true,maxRetries:5,retryDelay:100});records.push({created:[directory],deleted:[directory],remaining:[],ok:true,links,diagnostic:{path:diagnosticFile,sha256:sha256(fs.readFileSync(diagnosticFile))}});
 }
 fs.writeFileSync(path.join(root,'s1t-recovery-cleanup.json'),JSON.stringify({at:new Date().toISOString(),records,originalProofUnchanged:true},null,2));console.log(JSON.stringify({id,cleaned:records.length}));
}
