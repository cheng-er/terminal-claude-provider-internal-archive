import fs from 'node:fs';
import path from 'node:path';
import {sha256} from './manifest.mjs';
export const CORPUS_EXCLUDED_PREFIXES=Object.freeze(['tests/r3/s1l-','tests/r3/s1o-','tests/fixtures/s1l/','tests/fixtures/s1o/']);
export function corpusExcluded(relative,directory=false){const p=relative.replaceAll('\\','/')+(directory&&!relative.endsWith('/')?'/':'');return CORPUS_EXCLUDED_PREFIXES.some(prefix=>p.startsWith(prefix));}
export function corpusSources(root){
 const files=[];
 function walk(dir,recurse=false){for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  const p=path.join(dir,e.name),source=path.relative(root,p).replaceAll('\\','/');if(corpusExcluded(source,e.isDirectory()))continue;
  if(e.isSymbolicLink())throw Error('source link');
  if(e.isFile()&&/\.(mjs|cjs|ps1|json)$/.test(e.name))files.push({source,before:sha256(fs.readFileSync(p,'utf8'))});
  else if(e.isDirectory()&&(recurse||['regression','stage3a'].includes(e.name))&&!['fixture','tmp','logs','shots','review'].includes(e.name))walk(p,true);
 }}walk(path.join(root,'tests/r3'));return files;
}
export const hashTestCorpus=({files,core,catalog,legacy})=>sha256(files.map(r=>r.source+':'+r.before).sort().join('\n')+core.map(r=>r.file+':'+r.sha256).join('\n')+catalog+legacy);
export function excludedCorpusInventory(root){
 const files=[],counts=Object.fromEntries(CORPUS_EXCLUDED_PREFIXES.map(p=>[p,0]));
 function count(dir,prefix){let entries;try{if(fs.lstatSync(dir).isSymbolicLink())return;entries=fs.readdirSync(dir,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return;throw e;}
  for(const e of entries){const p=path.join(dir,e.name);if(e.isSymbolicLink())continue;if(e.isDirectory())count(p,prefix);else if(e.isFile()){files.push(path.relative(root,p).replaceAll('\\','/'));counts[prefix]++;}}
 }
 for(const prefix of CORPUS_EXCLUDED_PREFIXES){if(prefix.endsWith('/'))count(path.join(root,prefix),prefix);else{const parent=path.join(root,path.posix.dirname(prefix)),name=path.posix.basename(prefix);let entries;try{entries=fs.readdirSync(parent,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')continue;throw e;}
  for(const e of entries.filter(e=>e.name.startsWith(name))){const p=path.join(parent,e.name);if(e.isSymbolicLink())continue;if(e.isDirectory())count(p,prefix);else if(e.isFile()){files.push(path.relative(root,p).replaceAll('\\','/'));counts[prefix]++;}}
 }}return {excludedPrefixes:[...CORPUS_EXCLUDED_PREFIXES],excludedFileCount:files.length,countsByPrefix:counts,excludedFiles:files.sort()};
}
