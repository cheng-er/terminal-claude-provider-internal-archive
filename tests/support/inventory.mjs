import fs from 'node:fs';
import path from 'node:path';
import {mRoot} from './snapshot.mjs';
const root=path.join(mRoot,'tests/r3'),sources=[],directories=[];
function sourceFiles(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.isSymbolicLink())continue;const p=path.join(dir,e.name);if(e.isFile()&&/\.(mjs|cjs|ps1)$/.test(e.name))sources.push(p);else if(e.isDirectory()&&['regression','stage3a'].includes(e.name))sourceFiles(p);}}
sourceFiles(root);
const creators=[];for(const file of sources)for(const [i,line]of fs.readFileSync(file,'utf8').split('\n').entries())if(/mkdtemp|mkdirSync|mkdir\(|New-Item/.test(line))creators.push({file:path.relative(mRoot,file).replaceAll('\\','/'),line:i+1,code:line.slice(0,1800)});
const stats=dir=>{let bytes=0,files=0,latest=0,links=[];function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,e.name),s=fs.lstatSync(f);latest=Math.max(latest,s.mtimeMs);if(e.isSymbolicLink())links.push(f);else if(e.isDirectory())walk(f);else{bytes+=s.size;files++;}}}walk(dir);return {bytes,files,latestModified:latest?new Date(latest).toISOString():fs.statSync(dir).mtime.toISOString(),links};};
for(const folder of [root,path.join(root,'fixture'),path.join(root,'tmp'),path.join(root,'regression/fixture')])if(fs.existsSync(folder))for(const e of fs.readdirSync(folder,{withFileTypes:true}))if(e.isDirectory()&&!e.isSymbolicLink()){
 const m=e.name.match(/^(\.test-[\w-]+-|launcher-|r[1-5]-|tmp-|r5-upgrade-|upgrade-|prepared-|m5-[\w-]+-)(?:[a-f0-9]{8}-|[a-zA-Z0-9]{6}$)/);if(m)directories.push({path:path.join(folder,e.name),prefix:m[1],...stats(path.join(folder,e.name))});
}
const groups=Object.values(Object.groupBy(directories,d=>d.prefix)).map(rows=>({prefix:rows[0].prefix,count:rows.length,bytes:rows.reduce((n,r)=>n+r.bytes,0),latestModified:rows.map(r=>r.latestModified).sort().at(-1),possibleCreators:creators.filter(c=>c.code.includes(rows[0].prefix)||c.code.includes(rows[0].prefix.replace(/-$/,''))).map(c=>c.file+':'+c.line)}));
const out=path.join(mRoot,'logs/s1t-existing-temporary-directories.json');fs.writeFileSync(out,JSON.stringify({at:new Date().toISOString(),operation:'inventory only; no existing directory deleted',groups,directories,creators},null,2));console.log(JSON.stringify({out,count:directories.length,bytes:directories.reduce((n,r)=>n+r.bytes,0),groups}));
