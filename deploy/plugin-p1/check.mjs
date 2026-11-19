import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inventory,plugin,sha} from './scan.mjs';
import {implementations} from './rules.mjs';
import {auditFile, baselineHashes, currentPhase, history, phases, recordKey} from './git-authority.mjs';

export const rules=Object.keys(implementations);
const ownRoot=fs.realpathSync(fileURLToPath(new URL('../../',import.meta.url)));
const registration=new URL('./registry.json',import.meta.url);
const authority=JSON.parse(fs.readFileSync(new URL('./approval-anchors.json',import.meta.url),'utf8'));
const decisionSites=new Set(authority.decision1);
const additionalSites=new Set(authority.rework1);
const preapproval='主会话 11-19 第二轮任务单预批（未改旧点）';
const decision='主会话 11-19 第二轮-裁定1（第0步已改点，逐点授权）';
export const reworkDecision='主会话 11-19 第二轮-返工1（裁定1 同文件新增命中）';
const reworkDeadlines=new Map([
  ['deploy/engine.mjs','T5'],
  [plugin+'tools/plugin-files/vendor-sync.mjs','T4'],
  ...['sdk-artifact.mjs','tools/build-sdk.mjs','tools/plugin-files/provisional-title.mjs',
    'tools/plugin-files/sdk.mjs','tools/stage-plugin.mjs','paseo-plugin.json'].map(file=>[plugin+file,'T3'])
]);
const digest=tuple=>sha(JSON.stringify(tuple));
export function pointDigest(entry) {
  const {rule,file,line,site,hash,reason,baseline,owner,deadline,rationale,approval}=entry;
  return digest([rule,file,line,site,hash,reason,baseline,owner,deadline,rationale,approval]);
}
function authorized(entry,blobs){
  const {approval,baseline,file,hash,owner}=entry;
  if(approval===preapproval)return !Object.hasOwn(entry,'rationale') && blobs.get(baseline+':'+file)===hash;
  if(approval===reworkDecision)return baseline==='7facfff' && owner==='主会话' &&
    reworkDeadlines.get(file)===entry.deadline && additionalSites.has(pointDigest(entry));
  return approval===decision && baseline==='f7af044' && owner==='主会话' && decisionSites.has(pointDigest(entry));
}
export function validateRegistry(entries,phase) {
  const previous=history(ownRoot);
  const actualPhase=currentPhase(ownRoot,previous);
  phase=phase??actualPhase;
  if (!Array.isArray(entries) || !phases.includes(phase) || phases.indexOf(phase)<phases.indexOf(actualPhase)) throw Error('registry');
  const blobs=baselineHashes(ownRoot,entries);
  const keys=new Set();
  for(const entry of entries) {
    const fields=entry.approval===preapproval?'approval,baseline,deadline,file,hash,line,owner,reason,rule,site':'approval,baseline,deadline,file,hash,line,owner,rationale,reason,rule,site';
    if(Object.keys(entry).sort().join(',')!==fields || !Number.isSafeInteger(entry.line) || entry.line<1 ||
       !rules.includes(entry.rule) || !/^(?:stage\/terminal-chat\/|deploy\/)[\w./-]+$/.test(entry.file) || entry.file.split('/').some(part=>!part||part==='.'||part==='..') ||
       !/^[a-f0-9]{64}$/.test(entry.hash) || !/^[a-f0-9]{64}$/.test(entry.site) ||
       !entry.owner?.trim() || !entry.reason?.trim() || !authorized(entry,blobs) ||
       phases.indexOf(entry.deadline)<=phases.indexOf(phase)) throw Error('invalid registration');
    const key=recordKey(entry);
    if(phases.indexOf(entry.deadline)>(previous.deadlines.get(key)??Infinity) ||
       previous.owners.has(key) && previous.owners.get(key)!==entry.owner) throw Error('registration history conflict');
    if(keys.has(key)) throw Error('duplicate registration');
    keys.add(key);
  }
  return entries;
}
export function run(root,selected,options={}) {
  const recorded=JSON.parse(fs.readFileSync(registration,'utf8'));
  const audit={
    registry:{...auditFile(ownRoot,'registry.json',recorded.length),recordsSha256:digest(recorded.map(pointDigest).sort())},
    anchors:auditFile(ownRoot,'approval-anchors.json',decisionSites.size+additionalSites.size)
  };
  options.reportAuthority?.(audit);
  const registry=validateRegistry(options.registry ?? recorded,options.phase);
  const sources=inventory(root);
  const apply=options.apply ?? fs.realpathSync(root)===ownRoot;
  const findings=[],rows=[];
  let indeterminate=false;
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
    const uncertain=(file,pos,reason)=>{indeterminate=true;issue(file,pos,reason);};
    implementations[rule]({root,sources,cover,issue,uncertain,plugin});
    for(const entry of entries) if(!matched.has(entry)) findings.push({rule,file:entry.file,line:1,reason:'STALE_REGISTRATION',site:entry.site});
    rows.push({rule,covered:seen.size,registered:matched.size,violations:findings.filter(item=>item.rule===rule).length});
  }
  return {authority:audit,rows,findings,exit:indeterminate||rows.some(row=>!row.covered)?2:findings.length?1:0};
}
