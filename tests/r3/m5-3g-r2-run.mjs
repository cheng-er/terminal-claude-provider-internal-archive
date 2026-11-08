import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {manifest} from './r4-run.mjs';
const [name,command,...args]=process.argv.slice(2);
process.chdir(import.meta.dirname);
const before=manifest(),cwd=process.cwd(),file=path.resolve('../../logs/m5-3g-r2-'+name+'.log');
const log=fs.createWriteStream(file);log.write(JSON.stringify({treeHash:before.treeHash,cwd})+'\ncommand='+JSON.stringify([command,...args])+'\n');
const child=spawn(command,args,{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,M5_ACCEPT_CLOSE_DIALOG:'1',M4_SHOT_DIR:path.resolve('shots/m5-3g-r2')}});
let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{output+=b;log.write(b);});
child.on('error',e=>{log.write(e.stack);process.exitCode=1;});
child.on('close',code=>{const changed=manifest().treeHash!==before.treeHash;const counts=Object.fromEntries(['tests','pass','fail','skipped'].map(k=>[k,Number(output.match(new RegExp('# '+k+' (\\d+)'))?.[1]??-1)]));log.end('\n'+JSON.stringify({exit:code,codeChanged:changed,...counts})+'\n');console.log(JSON.stringify({name,exit:code,codeChanged:changed,...counts,tail:output.slice(-2600)}));process.exitCode=changed?1:code??1;});
child.on('exit',()=>setTimeout(()=>{child.stdout.destroy();child.stderr.destroy();},100));


