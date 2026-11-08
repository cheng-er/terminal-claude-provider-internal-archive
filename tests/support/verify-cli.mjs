import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mRoot,snapshotRoot} from './snapshot.mjs';
const hash=process.argv[2];if(!/^[a-f0-9]{64}$/.test(hash??''))throw Error('snapshot hash required');
const label=process.argv[3];if(label&&!/^[a-z0-9-]+$/.test(label))throw Error('safe label required');
const sut=path.join(snapshotRoot,hash,'terminal-chat'),common=['--expected-tree-hash',hash,'--suite','unit','--profile','A','--run-root',path.join(mRoot,'artifacts/runs/s1t-must-not-exist-'+Date.now())],records=[];
for(const [name,args,match]of [['missing-sut',common,/Explicit --sut/],['missing-hash',['--sut',sut],/Explicit --sut/],['mutable-stage',['--sut',path.join(mRoot,'stage/terminal-chat'),...common],/writable source rejected/],['wrong-hash',['--sut',sut,...common.map(v=>v===hash?'0'.repeat(64):v)],/frozen hash-addressed snapshot|hash mismatch/],['zero-selection',['--sut',sut,...common.map(v=>v==='unit'?'ui':v)],/Zero cases selected/]]){
 const r=spawnSync(process.execPath,[path.join(import.meta.dirname,'run.mjs'),...args],{encoding:'utf8',windowsHide:true});assert.notEqual(r.status,0,name);assert.match(r.stderr,match,name);records.push({name,command:[process.execPath,'run.mjs',...args],exit:r.status,stdout:r.stdout,stderr:r.stderr,passed:true});
}
const file=path.join(mRoot,'logs/s1t-runner-cli-rejections-'+hash.slice(0,12)+(label?'-'+label:'')+'.json');if(fs.existsSync(file))throw Error('Output already exists');fs.writeFileSync(file,JSON.stringify({hash,records},null,2));console.log(JSON.stringify({file,pass:records.length,fail:0}));
