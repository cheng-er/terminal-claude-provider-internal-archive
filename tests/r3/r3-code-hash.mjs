import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
const root=path.join(import.meta.dirname,'../../stage0','terminal-chat'),files=[];
const walk=dir=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())walk(p);else if(e.isFile())files.push(p);}};walk(root);
const rows=files.map(file=>({path:path.relative(root,file).replaceAll('\\','/'),bytes:fs.statSync(file).size,sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')})).sort((a,b)=>a.path.localeCompare(b.path));
const treeHash=createHash('sha256').update(rows.map(r=>r.path+':'+r.sha256).join('\n')).digest('hex');
fs.mkdirSync(path.join(import.meta.dirname,'logs'),{recursive:true});fs.writeFileSync(path.join(import.meta.dirname,'logs','r3-final-code-sha256.json'),JSON.stringify({stage:root,files:rows.length,treeHash,filesList:rows},null,1));
console.log(JSON.stringify({files:rows.length,treeHash}));
