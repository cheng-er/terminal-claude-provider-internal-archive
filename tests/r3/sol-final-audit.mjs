import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {manifest} from './r4-run.mjs';
const root=import.meta.dirname,logDir=path.resolve(root,'../../logs'),final=manifest();
const previous=JSON.parse(fs.readFileSync(logDir+'/m5-2-final-code-sha256.json','utf8').replace(/^\uFEFF/,''));
const old=new Map(previous.filesList.map(f=>[f.path,f.sha256])),changed=final.filesList.filter(f=>old.get(f.path)!==f.sha256).map(f=>f.path),removed=[...old.keys()].filter(p=>!final.filesList.some(f=>f.path===p));
assert.deepEqual(changed.sort(),['MANAGED.md','bridge.mjs','managed-bridge.mjs','managed-owner.mjs','recovery-access.mjs'].sort());assert.deepEqual(removed,[]);
assert(!changed.some(p=>p.startsWith('vendor/')));
let diff='';for(const f of changed){const before=path.join(root,'tmp/sol-before',f),after=path.join(final.stage,f);if(fs.existsSync(before)){const run=spawnSync('git',['diff','--no-index','--',before,after],{encoding:'utf8',windowsHide:true});assert([0,1].includes(run.status),run.stderr);diff+=run.stdout;}else diff+='NEW '+f+'\n'+fs.readFileSync(after,'utf8')+'\n';}
fs.writeFileSync(logDir+'/m5-2-r4-final.diff',diff);
const daemon=fs.readFileSync(path.resolve(root,'../../paseo-home-r4/daemon.log'),'utf8');assert(daemon.includes('M5 isolation enforced'));assert(!daemon.includes('Loaded plugin'));assert(!daemon.includes('"provider":"claude"'));assert(!daemon.includes('"pluginId":'));
assert(!fs.readdirSync(root+'/fixture').some(n=>n.startsWith('m4-rehearsal-')));
const forbidden=[];const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,e.name);if(e.isDirectory())walk(f);else if(/claude.*settings.*before|credentials|\.key$/i.test(e.name))forbidden.push(path.relative(root,f));}};walk(root+'/fixture');assert.deepEqual(forbidden,[]);
fs.writeFileSync(logDir+'/m5-2-r4-code-audit.json',JSON.stringify({previousHash:previous.treeHash,treeHash:final.treeHash,files:final.files,changed,removed,vendorUnchanged:true,isolationVerified:true,forbiddenFixtureFiles:forbidden},null,2));
fs.writeFileSync(logDir+'/m5-2-final-code-sha256.json',JSON.stringify(final,null,2));
console.log(JSON.stringify({treeHash:final.treeHash,files:final.files,changed,isolationVerified:true,forbiddenFixtureFiles:forbidden}));
