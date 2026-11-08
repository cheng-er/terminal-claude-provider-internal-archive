import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {mRoot} from './support/snapshot.mjs';import {inside,manifest} from './support/manifest.mjs';
const id=process.argv[2];if(!/^m5-3h-[a-z0-9-]+$/.test(id??''))throw Error('explicit task run id required');
const root=path.join(mRoot,'artifacts/runs',id);const records=[];
for(const name of fs.readdirSync(root).filter(n=>n.startsWith('work-'))){
 const work=path.join(root,name),marker=JSON.parse(fs.readFileSync(path.join(work,'.s1t-owner.json')));
 if(!inside(root,work)||fs.lstatSync(work).isSymbolicLink()||fs.realpathSync(work)!==work||marker.directory!==work||!marker.token)throw Error('ownership/boundary mismatch');
 const dest=path.join(root,'evidence');fs.mkdirSync(dest,{recursive:true});
 for(const [a,b]of [['logs',''],['tests/r3/logs','test-logs'],['tests/r3/sol-registry','registry']])if(fs.existsSync(path.join(work,a)))fs.cpSync(path.join(work,a),path.join(dest,b),{recursive:true});
 const adaptation=path.join(work,'adaptation.json');if(fs.existsSync(adaptation))fs.copyFileSync(adaptation,path.join(root,'adaptation.json'));else if(fs.existsSync(path.join(root,'s1t-environment-start.log')))throw Error('Missing adaptation after environment startup; preserve for diagnosis');
 const support=path.join(mRoot,'tests/support');
 for(const [file,args]of [['browser-child-cleanup.ps1',['-RunRoot',root]],['process-health.ps1',['-RunRoot',root,'-RunnerPid',String(process.pid)]]]){const r=spawnSync('powershell',['-NoProfile','-File',path.join(support,file),...args],{encoding:'utf8',windowsHide:true});if(r.status!==0)throw Error(file+': '+r.stdout+r.stderr);}
 const links=[];function unlink(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,e.name);if(e.isSymbolicLink()){if(f!==path.join(work,'sut/terminal-chat')&&!inside(path.join(work,'home'),f))throw Error('unexpected link '+f);links.push({path:f,target:fs.readlinkSync(f)});fs.unlinkSync(f);}else if(e.isDirectory())unlink(f);}}
 unlink(work);const diagnostic={work,marker,links,evidence:manifest(dest),setupInterrupted:!fs.existsSync(adaptation),reason:process.argv[3]??'superseded candidate; driver stopped after detecting cross-provider recovery and RV readiness failures; original failed logs retained'};fs.writeFileSync(path.join(root,'m5-3h-aborted.json'),JSON.stringify(diagnostic,null,2));
 // The absolute path and ordinary directory ownership were verified above.
 fs.rmSync(work,{recursive:true,maxRetries:5,retryDelay:100});records.push({directory:work,deleted:true,remaining:fs.existsSync(work),cleanup:true});
}
fs.writeFileSync(path.join(root,'m5-3h-recovery-cleanup.json'),JSON.stringify({records,ok:records.every(r=>!r.remaining)},null,2));console.log(records);
