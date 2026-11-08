import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';import {manifest} from './r4-run.mjs';
const root=path.resolve(import.meta.dirname,'../..'),m=manifest(),baseline=JSON.parse(fs.readFileSync(root+'/logs/m5-3f-before-code-sha256.json'));
const old=new Map(baseline.filesList.map(r=>[r.path,r])),current=new Map(m.filesList.map(r=>[r.path,r]));
const diff={added:m.filesList.filter(r=>!old.has(r.path)),modified:m.filesList.filter(r=>old.has(r.path)&&old.get(r.path).sha256!==r.sha256),removed:baseline.filesList.filter(r=>!current.has(r.path))};
const source='D:/CCSwitch/RemoteAgent/terminal-chat';const walk=(dir,prefix='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name),prefix+e.name+'/'):e.isFile()?[{path:prefix+e.name,sha256:createHash('sha256').update(fs.readFileSync(path.join(dir,e.name))).digest('hex')}]:[]);const online=walk(source).sort((a,b)=>a.path.localeCompare(b.path));if(online.length!==baseline.filesList.length)throw Error('Online file count changed');
const onlineHash=createHash('sha256').update(online.map(r=>r.path+':'+r.sha256).join('\n')).digest('hex');
if(onlineHash!==baseline.treeHash)throw Error('Online code differs from baseline; inspect without writing');
const syntax=[];for(const r of [...diff.added,...diff.modified].filter(r=>r.path.endsWith('.mjs'))){const p=spawnSync(process.execPath,['--check',path.join(m.stage,r.path)],{encoding:'utf8',windowsHide:true});syntax.push({file:r.path,exit:p.status,error:p.stderr});}
if(syntax.some(r=>r.exit!==0))throw Error('syntax failed');
fs.writeFileSync(root+'/logs/m5-3f-final-code-sha256.json',JSON.stringify(m,null,2));
const result={treeHash:m.treeHash,baselineHash:baseline.treeHash,onlineHash,files:m.files,diff,syntax,vendor:[...diff.added,...diff.modified].filter(r=>r.path.startsWith('vendor/'))};
fs.writeFileSync(root+'/logs/m5-3f-final-audit.json',JSON.stringify(result,null,2));console.log(JSON.stringify({treeHash:m.treeHash,onlineHash,files:m.files,added:diff.added.length,modified:diff.modified.length,removed:diff.removed.length,syntax:syntax.length}));
