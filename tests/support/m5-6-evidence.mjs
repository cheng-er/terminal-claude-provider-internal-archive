import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';
import {manifest,sha256} from './manifest.mjs';
const root=path.resolve(import.meta.dirname,'../..'),runs=path.join(root,'artifacts/runs'),logs=path.join(root,'logs');
const ledger=fs.readdirSync(runs).filter(n=>n.startsWith('m5-6-')).flatMap(name=>{const file=path.join(runs,name,'manifest.json');if(!fs.existsSync(file))return [];const m=JSON.parse(fs.readFileSync(file));return [{name,suite:m.suite,profile:m.profile,hash:m.beforeHash,afterHash:m.afterHash,testHash:m.testHash,command:m.command,cwd:m.cwd,exit:m.exitCode,counts:m.counts,validation:m.validation,cleanup:m.cleanup,failures:m.runs?.flatMap(r=>r.failures??[]),error:m.error,manifest:file,manifestSHA256:sha256(fs.readFileSync(file))}];});
fs.writeFileSync(path.join(logs,'m5-6-run-ledger.json'),JSON.stringify(ledger,null,2)+'\n');
fs.writeFileSync(path.join(logs,'m5-6-final-code-sha256.json'),JSON.stringify(manifest(path.join(root,'stage/terminal-chat')),null,2)+'\n');
const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:16*1024*1024});
fs.writeFileSync(path.join(logs,'m5-6-git-delivery.txt'),['git branch --show-current\n'+git(['branch','--show-current']),'git rev-parse HEAD\n'+git(['rev-parse','HEAD']),'git status --porcelain=v1 --untracked-files=all\n'+git(['status','--porcelain=v1','--untracked-files=all']),'git log --oneline b5c-live..polish\n'+git(['log','--oneline','b5c-live..polish']),'git diff --name-status b5c-live..polish\n'+git(['diff','--name-status','b5c-live..polish'])].join('\n'));
console.log(JSON.stringify({runs:ledger.length,hash:manifest(path.join(root,'stage/terminal-chat')).treeHash,failures:ledger.filter(x=>x.exit!==0).map(x=>x.name)}));
