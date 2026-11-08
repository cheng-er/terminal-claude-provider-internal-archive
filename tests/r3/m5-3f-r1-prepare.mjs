import fs from 'node:fs';import path from 'node:path';
const root=import.meta.dirname,logs=path.resolve(root,'../../logs');
if(!fs.existsSync(logs+'/m5-3f-r1-before-code-sha256.json'))fs.copyFileSync(logs+'/m5-3f-final-code-sha256.json',logs+'/m5-3f-r1-before-code-sha256.json');
for(const name of ['unknown','unknown2']){
 const original=fs.readFileSync(path.resolve(root,'../../review/m53r1/m53f-'+name+'.mjs'),'utf8');
 const copy=original.replaceAll('6962','6960').replace("'../logs/f-"+name+".json'","'../../logs/m5-3f-r1-"+name+".json'");
 fs.writeFileSync(root+'/m5-3f-r1-'+name+'.mjs',copy);
}
let suite=fs.readFileSync(root+'/m5-3f-suite.mjs','utf8').replace('"m5-3f-architecture.test.mjs"]','"m5-3f-architecture.test.mjs","m5-3f-r1-fixes.test.mjs"]');
fs.writeFileSync(root+'/m5-3f-r1-suite.mjs',suite);
console.log('review repro copies: infrastructure paths/port only; native UI copy adds assertions and composer input');
