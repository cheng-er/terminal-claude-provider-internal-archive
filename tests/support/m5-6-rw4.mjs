import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import {snapshot} from './snapshot.mjs';
const root=path.resolve(import.meta.dirname,'../..'),[label,profile,suite='unit',givenHash]=process.argv.slice(2);
const hash=givenHash??snapshot(path.join(root,'stage/terminal-chat')).treeHash;
const args=['tests/support/run.mjs','--sut',path.join(root,'artifacts/snapshots',hash,'terminal-chat'),'--expected-tree-hash',hash,'--suite',suite,'--profile',profile,'--run-root',path.join(root,'artifacts/runs/m5-6-rw4-'+label)];
const r=spawnSync(process.execPath,args,{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:24*1024*1024});
fs.writeFileSync(path.join(root,'logs/m5-6-rw4-'+label+'.log'),JSON.stringify({hash,command:[process.execPath,...args],exit:r.status})+'\n'+r.stdout+r.stderr);console.log(r.stdout,r.stderr);process.exitCode=r.status??1;
