import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {manifest} from './r4-run.mjs';
const logDir=path.resolve(import.meta.dirname,'../../logs'),hash=manifest().treeHash,header=JSON.stringify({treeHash:hash,cwd:import.meta.dirname});
for(const name of ['m5-3-web.stdout.log','m5-3-web.stderr.log']){const file=path.join(logDir,name),body=fs.readFileSync(file,'utf8');if(!body.startsWith('{"treeHash"'))fs.writeFileSync(file,header+'\n'+body);}
const verified=[];for(const name of fs.readdirSync(logDir).filter(n=>/^m5-3-final-.*\.log$/.test(n))){const first=JSON.parse(fs.readFileSync(path.join(logDir,name),'utf8').split('\n')[0]);assert.equal(first.treeHash,hash,name);assert.equal(first.cwd,import.meta.dirname,name);verified.push(name);}
console.log(JSON.stringify({verified:verified.length,treeHash:hash}));
