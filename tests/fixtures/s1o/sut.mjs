import fs from 'node:fs';
import path from 'node:path';

export function sutRoot(){
 const pointer=path.resolve(import.meta.dirname,'..','..','..','logs','s1o-snapshot.json');
 const data=JSON.parse(fs.readFileSync(pointer,'utf8').replace(/^\uFEFF/,''));
 if(!/^[a-f0-9]{64}$/.test(data.treeHash??''))throw Error('Invalid s1o snapshot pointer');
 const root=path.resolve(data.snapshot);
 if(!fs.existsSync(root))throw Error('Missing s1o snapshot: '+root);
 return {root,treeHash:data.treeHash,pointer};
}

