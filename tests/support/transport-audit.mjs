import fs from 'node:fs';import path from 'node:path';
import {mRoot} from './snapshot.mjs';import {readJson,sha256} from './manifest.mjs';
for(const id of process.argv.slice(2)){
 const root=path.join(mRoot,'artifacts/runs',id),proofFile=path.join(root,'manifest.json'),proof=readJson(proofFile),groups={},kills=new Map(),writeValues={};
 for(const name of fs.readdirSync(root).filter(n=>/^boundary-\d+\.ndjson$/.test(n)))for(const [i,line]of fs.readFileSync(path.join(root,name),'utf8').trim().split('\n').entries()){
  if(!line)continue;const e=JSON.parse(line);if(e.type!=='transport')continue;
  const scene=proof.runs.find(r=>e.at>=r.start&&e.at<=r.end),phase=scene?path.basename(scene.log):'environment-or-cleanup',g=groups[phase]??={write:0,Enter:0,kill:0,create:0};
  if(e.method==='sendTerminalInput'){g.write++;g.Enter+=(e.args?.[1]?.data?.match(/\r/g)??[]).length;const key=e.args?.[1]?.data??'<non-input>';writeValues[key]=(writeValues[key]??0)+1;}if(e.method==='createTerminal')g.create++;
  if(e.method==='killTerminal'){g.kill++;const terminal=e.args[0],list=kills.get(terminal)??[];list.push({phase,at:e.at,trace:name,line:i+1,args:e.args});kills.set(terminal,list);}
 }
 const out={run:id,inputManifest:proofFile,inputSha256:sha256(fs.readFileSync(proofFile)),groups,writeValues,repeatedKillAttempts:[...kills].filter(([,calls])=>calls.length>1).map(([terminal,calls])=>({terminal,calls}))};
 fs.writeFileSync(path.join(mRoot,'logs','s1t-transport-analysis-'+id.replace(/^s1t-/,'')+'.json'),JSON.stringify(out,null,2));console.log(JSON.stringify(out,null,2));
}
