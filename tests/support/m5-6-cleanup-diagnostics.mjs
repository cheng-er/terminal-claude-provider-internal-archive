import fs from 'node:fs';import path from 'node:path';import {manifest,sha256,inside} from './manifest.mjs';
const root=path.resolve(import.meta.dirname,'../..'),runs=path.join(root,'artifacts/runs'),archive=path.join(root,'logs/m5-6-retained-diagnostics'),receipt=[];
// Invoke only after every M5-6 run/process has ended. Preserve failed probe
// evidence before removing run-root temporary directories left by thrown tests.
for(const name of fs.readdirSync(runs).filter(n=>n.startsWith('m5-6-'))){
 const run=path.join(runs,name),mf=path.join(run,'manifest.json');if(!fs.existsSync(mf))throw Error('Unfinished run: '+run);
 for(const entry of fs.readdirSync(run,{withFileTypes:true}).filter(e=>e.isDirectory())){
  const dir=path.resolve(run,entry.name),mark=path.join(dir,'.s1t-owner.json');if(!fs.existsSync(mark))continue;
  const owner=JSON.parse(fs.readFileSync(mark));if(!inside(run,dir)||fs.realpathSync(dir)!==dir||owner.directory!==dir||!owner.token)throw Error('Unsafe/foreign directory: '+dir);
  const before=manifest(dir),dst=path.join(archive,name,entry.name);if(fs.existsSync(dst))throw Error('Diagnostic archive already exists');
  fs.mkdirSync(path.dirname(dst),{recursive:true});fs.cpSync(dir,dst,{recursive:true,errorOnExist:true,force:false});const retained=manifest(dst);if(retained.treeHash!==before.treeHash)throw Error('Diagnostic copy mismatch');
  fs.rmSync(dir,{recursive:true});receipt.push({removed:dir,retained:dst,treeHash:before.treeHash,files:before.files,originalRunManifestSHA256:sha256(fs.readFileSync(mf))});
 }
}
fs.writeFileSync(path.join(root,'logs/m5-6-temporary-cleanup.json'),JSON.stringify({at:new Date().toISOString(),relocated:receipt,note:'Original run manifests remain historical; probe evidence with unchanged bytes moved to retained diagnostics before temporary deletion.'},null,2)+'\n');console.log(JSON.stringify({removed:receipt.length,remaining:0}));
