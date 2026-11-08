import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
export const hash=b=>createHash('sha256').update(b).digest('hex');
export function tree(root){const out={};const walk=dir=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isSymbolicLink())throw Error('Refusing symbolic link '+f);if(e.isDirectory())walk(f);else if(e.isFile())out[path.relative(root,f).split(path.sep).join('/')]=hash(fs.readFileSync(f));else throw Error('Non-regular file '+f);}};walk(root);return Object.fromEntries(Object.entries(out).sort(([a],[b])=>a.localeCompare(b)));}
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const contained=(root,name)=>{const f=path.resolve(root,name);if(!f.startsWith(path.resolve(root)+path.sep))throw Error('Path outside target');return f;};
const disjoint=(a,b)=>{a=path.resolve(a);b=path.resolve(b);if(a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep))throw Error('Source, target and backup must not overlap');};
const atomic=(f,b)=>{fs.mkdirSync(path.dirname(f),{recursive:true});const tmp=f+'.'+randomUUID()+'.tmp';fs.writeFileSync(tmp,b);try{fs.renameSync(tmp,f);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}};
export function upgrade({source,target,backup,apply=false}){
 [source,target,backup].forEach(p=>{if(!path.isAbsolute(p))throw Error('Absolute paths required');});disjoint(source,target);disjoint(backup,target);disjoint(backup,source);
 const wanted=tree(source),before=tree(target),manifestFile=path.join(backup,'manifest.json');let manifest;
 if(fs.existsSync(manifestFile)){manifest=JSON.parse(fs.readFileSync(manifestFile));if(manifest.status==='prepared')throw Error('Installation interrupted (prepared); refusing retry. Preserve the partial target for review. Verify backup/files against manifest.original, then restore the complete original file tree from backup/files and remove only newly introduced files listed by the reviewed upgrade plan. Compare all hashes to manifest.original; use a NEW backup directory for the next upgrade.');if(manifest.target!==target||manifest.source!==source||manifest.status!=='installed')throw Error('Backup belongs to another installation/cycle');if(!equal(before,manifest.installed))throw Error('Target changed since installation; refusing overwrite');}
 else if(fs.existsSync(backup))throw Error('Backup directory already exists without manifest');
 const changes=Object.keys(wanted).filter(k=>wanted[k]!==before[k]).map(file=>({file,before:before[file]??null,after:wanted[file]}));
 const plan={operation:'upgrade',dryRun:!apply,source,target,backup,changes,vendorChanges:changes.filter(x=>x.file.startsWith('vendor/')).length};
 if(!apply)return plan;
 if(!manifest){fs.mkdirSync(backup,{recursive:true});for(const name of Object.keys(before))atomic(contained(path.join(backup,'files'),name),fs.readFileSync(contained(target,name)));manifest={v:1,status:'prepared',source,target,original:before,installed:before};atomic(manifestFile,JSON.stringify(manifest,null,2));}
 if(!equal(tree(target),before))throw Error('Target changed while preparing backup');
 for(const change of changes){const bytes=fs.readFileSync(contained(source,change.file));if(hash(bytes)!==change.after)throw Error('Source changed during upgrade');atomic(contained(target,change.file),bytes);if(hash(fs.readFileSync(contained(target,change.file)))!==change.after)throw Error('Installed hash mismatch');}
 manifest.installed=tree(target);for(const [name,digest]of Object.entries(wanted))if(manifest.installed[name]!==digest)throw Error('Final verification failed '+name);
 manifest.status='installed';atomic(manifestFile,JSON.stringify(manifest,null,2));return {...plan,verified:true,installed:manifest.installed};
}
export function downgrade({target,backup,apply=false}){
 if(!path.isAbsolute(target)||!path.isAbsolute(backup))throw Error('Absolute paths required');disjoint(target,backup);
 const file=path.join(backup,'manifest.json'),m=JSON.parse(fs.readFileSync(file));if(m.v!==1||m.target!==target)throw Error('Backup target mismatch');
 const before=tree(target),expected=m.status==='rolledBack'?m.original:m.installed;if(!equal(before,expected))throw Error('Target changed after upgrade; refusing to discard external changes');
 if(!equal(tree(path.join(backup,'files')),m.original))throw Error('Backup hash mismatch');
 const names=new Set([...Object.keys(before),...Object.keys(m.original)]),changes=[...names].filter(n=>before[n]!==m.original[n]).map(file=>({file,before:before[file]??null,after:m.original[file]??null}));
 const plan={operation:'downgrade',dryRun:!apply,target,backup,changes};if(!apply)return plan;
 for(const c of changes){const f=contained(target,c.file);if(c.after===null)fs.unlinkSync(f);else atomic(f,fs.readFileSync(contained(path.join(backup,'files'),c.file)));}
 if(!equal(tree(target),m.original))throw Error('Rollback byte verification failed');m.status='rolledBack';atomic(file,JSON.stringify(m,null,2));return {...plan,verified:true,restored:m.original};
}
export function args(){const get=k=>{const i=process.argv.indexOf('--'+k);return i<0?undefined:process.argv[i+1];};const target=get('target'),backup=get('backup');if(!target||!backup)throw Error('Required: --target <absolute code directory> --backup <absolute backup directory>; default dry-run, --apply writes');return {source:get('source')??path.join(import.meta.dirname,'../../stage/terminal-chat'),target,backup,apply:process.argv.includes('--apply')};}
