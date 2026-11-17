// Preview leaves target untouched; apply requires the reviewed artifact hash.
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import {createHash,randomUUID} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'../..'),exe='C:/Program Files/Paseo/Paseo.exe',args=process.argv.slice(2),[from,to,prefix]=args,arg=n=>{const i=args.indexOf(n);return i<0?null:args[i+1];},sha=b=>createHash('sha256').update(b).digest('hex');
if(!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(from??'')||!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(to??'')||!/^m5-3f-r\d+-[a-z-]+$/.test(prefix??''))throw Error('Usage: from to log-prefix --stage ABS [--apply-to-stage --preview ABS --review-hash SHA256] [--work-root ABS] [--skip-source-diff REASON]');
const workRoot=arg('--work-root'),skipIndex=args.indexOf('--skip-source-diff'),skipReason=skipIndex<0?null:args[skipIndex+1];
if(workRoot!==null&&!path.isAbsolute(workRoot))throw Error('--work-root must be absolute');
if(skipIndex>=0&&(!skipReason||skipReason.startsWith('--')))throw Error('--skip-source-diff requires a reason');
const target=path.resolve(arg('--stage')??root+'/stage/terminal-chat'),logs=root+'/logs',env={...process.env,ELECTRON_RUN_AS_NODE:'1'};
const tree=d=>{const rows=[];const walk=(dir,p='')=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.isSymbolicLink())throw Error('Symbolic target path');const f=path.join(dir,e.name);if(e.isDirectory())walk(f,p+e.name+'/');else rows.push([p+e.name,sha(fs.readFileSync(f))]);}};walk(d);return sha(JSON.stringify(rows.sort((a,b)=>a[0].localeCompare(b[0]))));};
const run=(step,cmd,argv,customEnv=process.env)=>{const r=spawnSync(cmd,argv,{cwd:import.meta.dirname,env:customEnv,encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024});fs.writeFileSync(logs+'/'+prefix+'-'+step+'.log',JSON.stringify({cmd,argv,exit:r.status})+'\n'+r.stdout+'\n'+r.stderr);if(r.status!==0)throw r.error??Error(step+' failed '+r.status);return r.stdout;};
run('version',exe,['paseo-source-extract.cjs',to],env);
if(args.includes('--apply-to-stage')){
 const file=arg('--preview'),review=file&&JSON.parse(fs.readFileSync(file)),material=review&&JSON.stringify([review.target,review.beforeHash,review.candidateHash,sha(fs.readFileSync(review.diffJson)),sha(fs.readFileSync(review.diffPatch))]);
 if(!review||sha(material)!==arg('--review-hash')||review.reviewHash!==arg('--review-hash'))throw Error('Diff review not approved or artifact changed');
 if(review.target!==target||review.from!==from||review.to!==to||tree(target)!==review.beforeHash||tree(review.candidate)!==review.candidateHash)throw Error('Target/candidate changed since preview');
 const staged=target+'/.vendor-review-'+randomUUID(),backup=path.dirname(review.candidate)+'/previous-vendor';if(fs.existsSync(backup))throw Error('Preview already applied');
 let moved=false;
 try{fs.cpSync(review.candidate+'/vendor',staged,{recursive:true});fs.renameSync(target+'/vendor',backup);moved=true;fs.renameSync(staged,target+'/vendor');}
 catch(error){const errors=[error];if(moved)try{fs.renameSync(backup,target+'/vendor');}catch(e){errors.push(e);}try{if(path.dirname(path.resolve(staged))!==target||!/^\.vendor-review-[a-f0-9-]+$/.test(path.basename(staged)))throw Error('Unsafe apply cleanup path');fs.rmSync(staged,{recursive:true,force:true});}catch(e){errors.push(e);}throw errors.length===1?error:new AggregateError(errors,'Apply failed; rollback/cleanup also failed; preserve backup and inspect target');}
 console.log(JSON.stringify({status:'applied',target,backup,vendorVersion:to}));
}else{
 const beforeHash=tree(target),old=JSON.parse(fs.readFileSync(target+'/vendor/VERSION.json'));if(old.paseoVersion!==from)throw Error('From version does not match target');
 const workBase=workRoot?path.resolve(workRoot):path.join(import.meta.dirname,'fixture');if(workRoot)fs.mkdirSync(workBase,{recursive:true});
 const work=fs.mkdtempSync(path.join(workBase,'vendor-preview-')),candidate=work+'/candidate',source=work+'/source';try{fs.cpSync(target,candidate,{recursive:true});run('sync-candidate',exe,[candidate+'/vendor-sync.mjs'],env);run('extract',exe,['paseo-source-extract.cjs',to,candidate+'/vendor',source],env);
 const current=JSON.parse(fs.readFileSync(candidate+'/vendor/VERSION.json'));if(current.paseoVersion!==to)throw Error('Candidate version mismatch');
 const check=work+'/rules-check';fs.cpSync(candidate,check,{recursive:true});run('rules',process.execPath,[check+'/vendor-sync.mjs','--rules-only','--rules-source',source+'/node_modules/@getpaseo/server/dist/server/server/agent']);
 for(const name of Object.keys(current.files).filter(n=>!n.startsWith('node_modules/')))if(sha(fs.readFileSync(check+'/vendor/'+name))!==current.files[name])throw Error('Pure rule comparison failed: '+name);
 const diffJson=work+'/diff.json',diffPatch=work+'/diff.patch',diffArgs=['paseo-upstream-diff.mjs',target+'/vendor',candidate+'/vendor',diffJson,diffPatch];if(skipReason)run('diff',process.execPath,diffArgs);else run('diff',process.execPath,[...diffArgs,path.resolve(arg('--from-source')??root+'/probe/source-'+from),source]);if(skipReason){const diff=JSON.parse(fs.readFileSync(diffJson));diff.sourceDiffSkipped=skipReason;fs.writeFileSync(diffJson,JSON.stringify(diff,null,2));}if(tree(target)!==beforeHash)throw Error('Target changed during preview');
 const review={from,to,target,beforeHash,candidate,candidateHash:tree(candidate),diffJson,diffPatch},material=JSON.stringify([target,beforeHash,review.candidateHash,sha(fs.readFileSync(diffJson)),sha(fs.readFileSync(diffPatch))]);review.reviewHash=sha(material);
 const preview=work+'/review.json';fs.writeFileSync(preview,JSON.stringify(review,null,2));fs.copyFileSync(diffJson,logs+'/'+prefix+'-diff.json');fs.copyFileSync(diffPatch,logs+'/'+prefix+'-diff.patch');console.log(JSON.stringify({status:'awaiting-review',preview,reviewHash:review.reviewHash,targetUnchanged:true,packages:current.packages.map(p=>p.name).sort()}));
 }catch(error){try{if(path.dirname(path.resolve(work))!==path.resolve(workBase)||!/^vendor-preview-[a-zA-Z0-9_-]+$/.test(path.basename(work)))throw Error('Unsafe preview cleanup path');fs.rmSync(work,{recursive:true,force:true});}catch(e){throw new AggregateError([error,e],'Preview failed; cleanup also failed');}throw error;}
}
