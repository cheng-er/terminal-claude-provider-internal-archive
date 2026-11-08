import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {mRoot} from './support/snapshot.mjs';import {inside,manifest} from './support/manifest.mjs';
const root=path.join(mRoot,'artifacts/runs/m5-3i-r2-final-A'),health=JSON.parse(fs.readFileSync(path.join(mRoot,'logs/m5-3i-final-health.json'),'utf8').replace(/^\uFEFF/,''));
assert.equal(health.remainingOwnedCount,0);assert.equal(health.ownedListenerCount,0);
const specs=[['r5-upgrade-8h0Neg','09bf8029-84d0-4956-b4cc-982fae5d3462'],['work-vHrgPA','466f6535-6071-41bd-b8ae-ab62a26dc9b7']],allowed=specs.map(([name])=>path.join(root,name));
assert.deepEqual([...health.remainingOwnedDirectories].sort(),[...allowed].sort());
const records=[],oldHash='391ce065448c2bc7f026964b052bf145ca261533e975b00028f6416c279dc89a',oldSnapshot=path.join(mRoot,'artifacts/snapshots',oldHash,'terminal-chat');
assert.equal(manifest(oldSnapshot).treeHash,oldHash);
for(const [name,token]of specs){
 const directory=path.join(root,name);assert(inside(root,directory));assert.equal(path.dirname(fs.realpathSync(directory)),fs.realpathSync(root));assert(!fs.lstatSync(directory).isSymbolicLink());
 const marker=JSON.parse(fs.readFileSync(path.join(directory,'.s1t-owner.json')));assert.equal(marker.token,token);assert.equal(marker.directory,directory);
 const links=[],junction=path.join(directory,'sut/terminal-chat');
 if(fs.existsSync(junction)){assert(fs.lstatSync(junction).isSymbolicLink());assert.equal(fs.realpathSync(junction),fs.realpathSync(oldSnapshot));links.push({path:junction,target:fs.readlinkSync(junction),operation:'unlink owned junction; target unchanged'});fs.unlinkSync(junction);}
 const files=[];function walk(d){for(const entry of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,entry.name),s=fs.lstatSync(p);assert(!s.isSymbolicLink(),'unexpected link '+p);if(s.isDirectory())walk(p);else files.push({path:path.relative(directory,p).replaceAll('\\','/'),bytes:s.size});}}walk(directory);
 const record={directory,marker,links,files,operation:'remove only explicitly identified interrupted-run temporary directory',removed:false};records.push(record);
 fs.writeFileSync(path.join(mRoot,'logs/m5-3i-r2-interrupted-temp-cleanup.json'),JSON.stringify({at:new Date().toISOString(),records,complete:false},null,2));
 fs.rmSync(directory,{recursive:true});record.removed=!fs.existsSync(directory);
}
assert.equal(manifest(oldSnapshot).treeHash,oldHash);assert.equal(manifest(path.join(mRoot,'stage/terminal-chat')).treeHash,'fcdc8994a2850abf603425726ae5301669a0942926ae199cfb22d06b399daaa7');
fs.writeFileSync(path.join(mRoot,'logs/m5-3i-r2-interrupted-temp-cleanup.json'),JSON.stringify({at:new Date().toISOString(),records,complete:records.every(r=>r.removed),oldSnapshotUnchanged:true,stageUnchanged:true},null,2));
console.log(JSON.stringify({removed:records.map(r=>({directory:r.directory,files:r.files.length,removed:r.removed})),stageUnchanged:true,oldSnapshotUnchanged:true}));
