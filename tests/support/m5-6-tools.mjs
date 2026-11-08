import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {manifest} from './manifest.mjs';
const root=path.resolve(import.meta.dirname,'../..');
const [action,...args]=process.argv.slice(2);
if(action==='register'){
 const [item,file,suite='unit']=args,cfile=path.join(root,'tests/cases.json'),mfile=path.join(root,'tests/coverage-map.json');
 const c=JSON.parse(fs.readFileSync(cfile)),m=JSON.parse(fs.readFileSync(mfile));
 const profile='m5-6-'+item,id=profile,source=fs.readFileSync(path.join(root,'tests/r3',file),'utf8');
 const names=[...source.matchAll(/test\('([^']+)'/g)].map(x=>x[1]);
 const assertions=names.map((name,i)=>({id:`assert-${id}-${i+1}`,name}));
 c.profiles.push(profile);c.requiredProfiles[profile]={[suite]:[id]};
 c.cases.push({id,file,suite,profiles:['all','m5-6',profile],required:true,tags:['m5-6','fake-only'],responsibility:item,assertions});
 if(!c.profiles.includes('m5-6')){c.profiles.push('m5-6');c.requiredProfiles['m5-6']={};}
 (c.requiredProfiles['m5-6'][suite]??=[]).push(id);if(c.requiredProfiles.all?.[suite])c.requiredProfiles.all[suite].push(id);
 for(const a of assertions)m.mappings.push({oldCase:'M5-6 '+a.name,oldFile:'tests/r3/'+file,newCaseId:id,newAssertionId:a.id,responsibility:a.name,suite,profiles:['all','m5-6',profile],originalProblem:item,failureBoundary:'B5c versus frozen polish candidate',adopted:true});
 m.mapped=m.mappings.length;
 fs.writeFileSync(cfile,JSON.stringify(c,null,2)+'\n');fs.writeFileSync(mfile,JSON.stringify(m,null,2)+'\n');
}else if(action==='freeze'){
 const {snapshot}=await import('./snapshot.mjs');console.log(JSON.stringify(snapshot(path.join(root,'stage/terminal-chat'))));
}else if(action==='run'){
 const [label,hash,suite,profile]=args,run=path.join(root,'artifacts/runs/m5-6-'+label);
 const r=spawnSync(process.execPath,[path.join(root,'tests/support/run.mjs'),'--sut',path.join(root,'artifacts/snapshots',hash,'terminal-chat'),'--expected-tree-hash',hash,'--suite',suite,'--profile',profile,'--run-root',run],{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024});
 fs.mkdirSync(path.join(root,'logs'),{recursive:true});fs.writeFileSync(path.join(root,'logs','m5-6-'+label+'.log'),JSON.stringify({hash,cwd:root,command:r.spawnargs??[process.execPath,'tests/support/run.mjs',suite,profile],exitCode:r.status})+'\n'+r.stdout+r.stderr);
 console.log(r.stdout,r.stderr,'EXIT',r.status);process.exitCode=r.status;
}else if(action==='summary'){
 for(const name of fs.readdirSync(path.join(root,'artifacts/runs')).filter(x=>x.startsWith('m5-6-'))){const f=path.join(root,'artifacts/runs',name,'manifest.json');if(fs.existsSync(f)){const m=JSON.parse(fs.readFileSync(f));console.log(JSON.stringify({name,hash:m.beforeHash,profile:m.profile,suite:m.suite,exit:m.exitCode,counts:m.counts,failures:m.runs?.flatMap(r=>r.failures??[]),error:m.error,cleanup:m.cleanup?.ok}));}}
}
