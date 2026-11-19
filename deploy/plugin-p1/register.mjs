import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {run,rules,validateRegistry} from './check.mjs';
import {createHash} from 'node:crypto';

const root=path.resolve(import.meta.dirname,'../..');
const git=(args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024,windowsHide:true});
const refs=['7eaff84','b64b9ca'].map(ref=>[ref,new Map(git(['ls-tree','-rz',ref,'--','stage/terminal-chat','deploy']).split('\0').filter(Boolean).map(row=>{const [meta,file]=row.split('\t');return [file,meta.split(' ')[2]];}))]);
const entries=[],pending=[];
const registry=validateRegistry(JSON.parse(fs.readFileSync(new URL('./registry.json',import.meta.url),'utf8')));
for(const rule of rules){
  const checked=run(root,rule,{registry:[]});
  if(checked.exit===2)throw Error('coverage');
  for(const {file,site,hash,line,reason} of checked.findings){
    const existing=registry.find(row=>row.file===file && row.site===site && row.hash===hash &&
      row.rule===rule && row.line===line && row.reason===reason);
    if(existing){entries.push(existing);continue;}
    const bytes=fs.readFileSync(path.join(root,file));
    const blob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
    const baseline=refs.find(([,map])=>map.get(file)===blob)?.[0];
    if(!baseline){
      pending.push({rule,file,line,reason,site,hash});
      continue;
    }
    const deadline=file.startsWith('deploy/')||/migration|rollback|deployment/.test(file)?'T5':rule==='A3' && reason==='RETIRED_COMMAND'||/takeover|traditional|viewer|native-mcp|plugin\/server\/registry/.test(file)?'T4':'T3';
    entries.push({rule,file,line,site,hash,reason,baseline,owner:deadline+' 实施方',deadline,approval:'主会话 11-19 第二轮任务单预批（未改旧点）'});
  }
}
const mode=process.argv[2];
if(mode==='--eligible')process.stdout.write('[\n'+entries.map(entry=>'  '+JSON.stringify(entry)).join(',\n')+'\n]\n');
else if(mode==='--pending')pending.forEach(row=>console.log(JSON.stringify(row)));
else throw Error('usage: --eligible | --pending (review only)');
