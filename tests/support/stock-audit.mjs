import fs from 'node:fs';
import path from 'node:path';
import {mRoot} from './snapshot.mjs';
import {readJson} from './manifest.mjs';
const inventory=readJson(path.join(mRoot,'logs/s1t-existing-temporary-directories.json'));
function stats(directory){let bytes=0,files=0,latest=0;for(const e of fs.readdirSync(directory,{withFileTypes:true})){const p=path.join(directory,e.name),s=fs.lstatSync(p);latest=Math.max(latest,s.mtimeMs);if(e.isSymbolicLink())continue;if(e.isDirectory()){const child=stats(p);bytes+=child.bytes;files+=child.files;latest=Math.max(latest,child.latest);}else{bytes+=s.size;files++;}}return {bytes,files,latest};}
const changes=[];for(const old of inventory.directories){if(!fs.existsSync(old.path)){changes.push({path:old.path,error:'missing'});continue;}const now=stats(old.path);if(now.bytes!==old.bytes||now.files!==old.files)changes.push({path:old.path,before:{bytes:old.bytes,files:old.files},after:now});}
const root=path.join(mRoot,'tests/r3'),known=new Set(inventory.directories.map(d=>d.path)),extra=[];
for(const e of fs.readdirSync(root,{withFileTypes:true}))if(e.isDirectory()&&!e.isSymbolicLink()&&e.name.startsWith('tmp-')&&!known.has(path.join(root,e.name))){const p=path.join(root,e.name),s=stats(p);extra.push({path:p,prefix:'tmp-',count:1,...s,latestModified:new Date(s.latest||fs.statSync(p).mtimeMs).toISOString(),possibleCreators:inventory.creators.filter(c=>c.code.includes(e.name)||c.code.includes('tmp-')).map(c=>c.file+':'+c.line)});}
const result={at:new Date().toISOString(),operation:'read-only verification; no stock deleted',originalInventory:'logs/s1t-existing-temporary-directories.json',checked:inventory.directories.length,rootMatched:inventory.directories.filter(d=>path.dirname(d.path)===root).length,changes,additionalFixedNameTmp:extra};
const out=path.join(mRoot,'logs/s1t-stock-preservation.json');fs.writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify({out,checked:result.checked,changed:changes.length,additional:extra.length}));if(changes.length)process.exitCode=1;
