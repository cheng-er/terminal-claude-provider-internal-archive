import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {manifest} from './r4-run.mjs';
const [name,cmd,...args]=process.argv.slice(2);if(!name||!cmd)throw Error('run name command args');process.chdir(import.meta.dirname);
for(const a of args.filter(a=>a.endsWith('.test.mjs')))if(!fs.existsSync(a))throw Error('Missing test: '+a);
const hash=manifest().treeHash,log=fs.createWriteStream(path.resolve('../../logs/m5-2-r3-'+name+'.log'));log.write('treeHash='+hash+'\ncwd='+process.cwd()+'\ncommand='+JSON.stringify([cmd,...args])+'\n');
const c=spawn(cmd,args,{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,M5_ACCEPT_CLOSE_DIALOG:'1'}});let output='';for(const s of [c.stdout,c.stderr])s.on('data',b=>{output+=b;log.write(b);});c.on('error',e=>{log.write(String(e));process.exitCode=1;});c.on('close',code=>{const changed=manifest().treeHash!==hash;log.end('\nexit='+code+'\ncodeChanged='+changed+'\n');console.log(JSON.stringify({name,exit:code,changed,tail:output.slice(-1400)}));process.exitCode=changed?1:code??1;});
c.on('exit',()=>{setTimeout(()=>{c.stdout.destroy();c.stderr.destroy();},100);});
