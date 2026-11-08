import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {manifest,sha256,inside} from './manifest.mjs';
import {ownedDirectory} from './owned.mjs';
// Complete inputs read by ManagedOwner.cleanup and cleanupAttachments in B3g.
const inputs=['managed','launch','terminal-writes','intents','intents-done','recovery-access','attachments','bindings.json','attachment-retention.json'];
function snapshot(root){const files=[],missing=[],directories=[];const dirs=p=>{for(const e of fs.readdirSync(p,{withFileTypes:true})){assert(!e.isSymbolicLink(),'cleanup input link');if(e.isDirectory()){const child=path.join(p,e.name);directories.push(path.relative(root,child).replaceAll('\\','/'));dirs(child);}}};for(const name of inputs){const p=path.join(root,name);if(!fs.existsSync(p)){missing.push(name);continue;}const s=fs.lstatSync(p);assert(!s.isSymbolicLink(),'cleanup input link');if(s.isDirectory()){directories.push(name);dirs(p);}const rows=s.isDirectory()?manifest(p).filesList:[{path:'',sha256:sha256(fs.readFileSync(p)),bytes:s.size}];for(const row of rows){const relative=row.path?name+'/'+row.path:name,stat=fs.statSync(path.join(root,relative));files.push({path:relative,sha256:row.sha256,bytes:row.bytes,mtimeMs:stat.mtimeMs});}}files.sort((a,b)=>a.path.localeCompare(b.path));directories.sort();return {files,missing,directories,treeHash:sha256(files.map(f=>f.path+':'+f.sha256).join('\n')+'\ndirectories:'+directories.join(',')+'\nmissing:'+missing.join(','))};}
export async function withCleanupFixture({sourceRegistry,runRoot,wait,sleep,evidence},work){
 let owned,directory,protectedDirectory,error,lastDirectory;const attempts=[];evidence.schemaVersion=2;evidence.captureAttempts=attempts;
 const copyInputs=(from,to)=>{fs.mkdirSync(to);for(const name of inputs){const p=path.join(from,name);if(fs.existsSync(p))fs.cpSync(p,path.join(to,name),{recursive:true,preserveTimestamps:true,errorOnExist:true,force:false});}};
 const sameTimes=(copy,source)=>copy.files.every(row=>{const original=source.files.find(f=>f.path===row.path);return original&&Math.abs(row.mtimeMs-original.mtimeMs)<1;});
 try{
  // Each bounded poll either acquires one fully validated input image or deletes
  // that attempt. A later live heartbeat is not part of the acquired image.
  await wait(()=>{const capture=ownedDirectory(path.join(runRoot,'image-cleanup'),'registry-'),input=path.join(capture.directory,'input'),attempt={attempt:attempts.length+1,directory:capture.directory};lastDirectory=capture.directory;attempts.push(attempt);let accepted=false;
   try{attempt.before=snapshot(sourceRegistry);copyInputs(sourceRegistry,input);attempt.after=snapshot(sourceRegistry);attempt.copy=snapshot(input);attempt.consistent=JSON.stringify(attempt.before)===JSON.stringify(attempt.after)&&attempt.copy.treeHash===attempt.before.treeHash&&sameTimes(attempt.copy,attempt.before);if(!attempt.consistent)return false;owned=capture;protectedDirectory=input;directory=path.join(capture.directory,'registry');accepted=true;Object.assign(evidence,{beforeCopy:attempt.before,afterCopy:attempt.after,protectedBefore:attempt.copy,protectedDirectory});return true;}
   catch(e){const p=typeof e.path==='string'?path.resolve(e.path):null;let changed=false;
    if(e.code==='ENOENT'&&!p&&attempt.before){try{attempt.after=snapshot(sourceRegistry);changed=JSON.stringify(attempt.before)!==JSON.stringify(attempt.after);}catch(checkError){if(checkError.code!=='ENOENT')throw checkError;changed=true;}}
    if(e.code==='ENOENT'&&((p&&(p===path.resolve(sourceRegistry)||inside(sourceRegistry,p)))||changed)){attempt.consistent=false;attempt.sourceChanged={code:e.code,path:p,confirmedSnapshotChange:changed};return false;}throw e;}
   finally{if(!accepted)attempt.cleanup=capture.cleanup();}
  });
  copyInputs(protectedDirectory,directory);evidence.copy=snapshot(directory);evidence.inputs=inputs;evidence.directory=directory;evidence.sampledAt=new Date().toISOString();
  assert.equal(evidence.copy.treeHash,evidence.protectedBefore.treeHash,'incomplete cleanup fixture copy');
  assert(sameTimes(evidence.copy,evidence.protectedBefore),'copied input time changed');
  const writes=[],protectedWrites=[],restore=[];evidence.originalRegistryWriteAttempts=writes;evidence.protectedInputWriteAttempts=protectedWrites;
  const check=p=>{if(p instanceof URL)p=fileURLToPath(p);if(Buffer.isBuffer(p))p=p.toString();if(typeof p!=='string')return;const absolute=path.resolve(p);if(absolute===path.resolve(sourceRegistry)||inside(sourceRegistry,absolute)){writes.push(absolute);throw Error('cleanup fixture attempted original registry write: '+absolute);}if(absolute===protectedDirectory||inside(protectedDirectory,absolute)){protectedWrites.push(absolute);throw Error('cleanup fixture attempted protected input write: '+absolute);}};
  for(const object of [fs,fsp])for(const name of ['writeFile','appendFile','mkdir','rm','rmdir','unlink','truncate','chmod','utimes','rename','copyFile','cp','open',...object===fs?['writeFileSync','appendFileSync','mkdirSync','rmSync','rmdirSync','unlinkSync','truncateSync','chmodSync','utimesSync','renameSync','copyFileSync','cpSync','openSync']:[]]){if(typeof object[name]!=='function')continue;const original=object[name];object[name]=function(...args){if(/^open/.test(name)){if(typeof args[1]==='number'?(args[1]&(fs.constants.O_WRONLY|fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_APPEND))!==0:/[wa+]/.test(args[1]??'r'))check(args[0]);}else if(/copy|cp/.test(name)){check(args[1]);}else{check(args[0]);if(/rename/.test(name))check(args[1]);}return original.apply(this,args);};restore.push(()=>object[name]=original);}
  let workError;try{await work(directory);assert.equal(writes.length,0,'original registry write');}catch(e){workError=e;}
  finally{for(const reset of restore.reverse())reset();evidence.afterCleanup=snapshot(protectedDirectory);evidence.workAfterCleanup=snapshot(directory);try{assert.deepEqual(evidence.afterCleanup,evidence.protectedBefore,'protected cleanup input hash/mtime changed during independent cleanup');}catch(e){if(workError)throw new AggregateError([workError,e],'cleanup and input verification both failed');throw e;}}if(workError)throw workError;
 }catch(e){error=e;throw e;}
 finally{evidence.cleanup=owned?owned.cleanup({error,diagnosticRoot:path.join(runRoot,'diagnostics')}):{ok:attempts.every(a=>a.cleanup?.ok),created:attempts.flatMap(a=>a.cleanup?.created??[]),deleted:attempts.flatMap(a=>a.cleanup?.deleted??[]),remaining:attempts.flatMap(a=>a.cleanup?.remaining??[])};fs.writeFileSync(path.join(runRoot,'s1t-image-cleanup-fixture-'+path.basename(lastDirectory??'none')+'.json'),JSON.stringify(evidence,null,2));}
}
