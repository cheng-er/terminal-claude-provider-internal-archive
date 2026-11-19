import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inventory,plugin,sha} from './scan.mjs';
import {implementations} from './rules.mjs';

export const rules=Object.keys(implementations);
const ownRoot=fs.realpathSync(fileURLToPath(new URL('../../',import.meta.url)));
const registration=new URL('./registry.json',import.meta.url);
const authority=JSON.parse(fs.readFileSync(new URL('./approval-anchors.json',import.meta.url),'utf8'));
const legacyFiles=new Set(authority.legacyFiles);
const decisionSites=new Set(authority.decision1);
const preapproval='主会话 11-19 第二轮任务单预批（未改旧点）';
const decision='主会话 11-19 第二轮-裁定1（第0步已改点，逐点授权）';
const digest=tuple=>sha(JSON.stringify(tuple));
function authorized(entry){
  const {approval,baseline,rule,file,line,site,hash,reason,owner,deadline,rationale}=entry;
  if(approval===preapproval)return !Object.hasOwn(entry,'rationale') && ['7eaff84','b64b9ca'].includes(baseline) && legacyFiles.has(digest([baseline,file,hash]));
  return approval===decision && baseline==='f7af044' && owner==='主会话' && decisionSites.has(digest([rule,file,line,site,hash,reason,baseline,owner,deadline,rationale,approval]));
}
export function decisionRecord(finding,entries){
  return entries.find(entry=>entry.approval===decision && authorized(entry) &&
    ['rule','file','line','site','hash','reason'].every(key=>entry[key]===finding[key]));
}
const phases=['P1','T3','T4','T5'];
export function validateRegistry(entries,phase='P1') {
  if (!Array.isArray(entries) || !phases.includes(phase)) throw Error('registry');
  const keys=new Set();
  for(const entry of entries) {
    const fields=entry.approval===decision?'approval,baseline,deadline,file,hash,line,owner,rationale,reason,rule,site':'approval,baseline,deadline,file,hash,line,owner,reason,rule,site';
    if(Object.keys(entry).sort().join(',')!==fields || !Number.isSafeInteger(entry.line) || entry.line<1 ||
       !rules.includes(entry.rule) || !/^(?:stage\/terminal-chat\/|deploy\/)[\w./-]+$/.test(entry.file) || entry.file.split('/').some(part=>!part||part==='.'||part==='..') ||
       !/^[a-f0-9]{64}$/.test(entry.hash) || !/^[a-f0-9]{64}$/.test(entry.site) ||
       !entry.owner?.trim() || !entry.reason?.trim() || !authorized(entry) ||
       phases.indexOf(entry.deadline)<=phases.indexOf(phase)) throw Error('invalid registration');
    const key=entry.rule+':'+entry.file+':'+entry.site;
    if(keys.has(key)) throw Error('duplicate registration');
    keys.add(key);
  }
  return entries;
}
export function run(root,selected,options={}) {
  const sources=inventory(root);
  const registry=validateRegistry(options.registry ?? JSON.parse(fs.readFileSync(registration,'utf8')),options.phase ?? process.env.PLUGIN_P1_PHASE ?? 'P1');
  const apply=options.apply ?? fs.realpathSync(root)===ownRoot;
  const findings=[],rows=[];
  for(const rule of selected?[selected]:rules) {
    const entries=apply?registry.filter(entry=>entry.rule===rule):[];
    const matched=new Set(),seen=new Set(),sites=new Set();
    const issue=(file,pos,reason,chain=[file])=>{
      const item=sources.get(file);
      const bytes=item?null:fs.readFileSync(path.join(root,file));
      const hash=item?.hash??sha(bytes);
      const line=item?item.source.getLineAndCharacterOfPosition(pos).line+1:1;
      const site=sha(JSON.stringify([rule,file,pos,reason,chain]));
      if(sites.has(site))return;
      sites.add(site);
      const entry=entries.find(candidate=>candidate.site===site && candidate.file===file && candidate.hash===hash && candidate.line===line && candidate.reason===reason);
      if(entry){matched.add(entry);return;}
      findings.push({rule,file,line,reason,chain,site,hash});
    };
    const cover=name=>seen.add(name);
    implementations[rule]({root,sources,cover,issue,plugin});
    for(const entry of entries) if(!matched.has(entry)) findings.push({rule,file:entry.file,line:1,reason:'STALE_REGISTRATION',site:entry.site});
    rows.push({rule,covered:seen.size,registered:matched.size,violations:findings.filter(item=>item.rule===rule).length});
  }
  return {rows,findings,exit:rows.some(row=>!row.covered)?2:findings.length?1:0};
}
