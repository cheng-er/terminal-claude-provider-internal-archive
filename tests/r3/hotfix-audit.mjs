import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {manifest} from './r4-run.mjs';
const root=import.meta.dirname,logs=path.resolve(root,'../../logs'),m=manifest(),before=JSON.parse(fs.readFileSync(root+'/tmp/hotfix-before/manifest.json','utf8'));
assert.equal(before.treeHash,'a9fa655a57bd85b8bec8b3f2ee1a67776384c4db38db2a16cac11a2a21acd7aa');
const old=new Map(before.filesList.map(r=>[r.path,r.sha256])),changed=m.filesList.filter(r=>r.sha256!==old.get(r.path)).map(r=>r.path).sort();
assert.deepEqual(changed,['bridge.mjs','coordinator.mjs','delivery.mjs','hook/register.mjs','managed-launcher.mjs','managed-owner.mjs','plugin/server/reader.mjs','registration.mjs'].sort());assert.equal(before.files,m.files);assert(!changed.some(f=>f.startsWith('vendor/')));
let diff='';for(const file of changed){const run=spawnSync('git',['diff','--no-index','--',root+'/tmp/hotfix-before/'+file,m.stage+'/'+file],{encoding:'utf8',windowsHide:true});assert([0,1].includes(run.status),run.stderr);diff+=run.stdout;}
fs.writeFileSync(logs+'/m5-2-r4-hotfix-final.diff',diff);fs.writeFileSync(logs+'/m5-2-r4-hotfix-code-audit.json',JSON.stringify({beforeHash:before.treeHash,treeHash:m.treeHash,files:m.files,changed,vendorUnchanged:true},null,2));fs.writeFileSync(logs+'/m5-2-final-code-sha256.json',JSON.stringify(m,null,2));
console.log(JSON.stringify({treeHash:m.treeHash,files:m.files,changed,vendorUnchanged:true}));
