import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inventory,plugin,sha,ts} from './scan.mjs';
import {s2 as historicalVersions} from './historical-versions.mjs';
import {s3 as historicalDiagnostics} from './historical-diagnostics.mjs';
import cliTools from './cli-tools.json' with {type:'json'};
import {pluginGraph} from './plugin-graph.mjs';
import {implementations} from './rules.mjs';
import {approvedFiles,auditFile,blobId,changedLineRanges,currentPhase,history,phases,recordKey,pointKey,withApprovedTree} from './git-authority.mjs';
import {findingSpan,siteFingerprint} from './finding-site.mjs';

import {inspectContract,requiredContracts} from './export-contracts.mjs';

export const rules = Object.keys(implementations);
const ownRoot = fs.realpathSync(fileURLToPath(new URL('../../',import.meta.url)));
const listName = 'must-clear.json';
const cliPaths=new Set(cliTools.map(item=>item.file));

const siteListName='approved-sites.json';
const approvableRules=new Set(['A2','A3','A4','A5']);
const contractReasons=new Set(Object.values(requiredContracts).map(contract=>contract.reason));

function validPoint(entry) {
  return typeof entry?.file==='string' && /^(?:stage\/terminal-chat\/|deploy\/)[\w./-]+$/.test(entry.file) &&
    entry.file.split('/').every(part=>part && part!=='.' && part!=='..') &&
    Number.isSafeInteger(entry.line) && entry.line>0 && typeof entry.reason==='string' && entry.reason.trim() &&
    typeof entry.source==='string' && entry.source.trim() && typeof entry.fingerprint==='string' && /^[\da-f]{64}$/.test(entry.fingerprint);
}

function validateApprovedSites(entries,debts) {
  if(!Array.isArray(entries))throw Error('invalid approved-sites list');
  const seen=new Set(debts.map(pointKey));
  for(const entry of entries){
    if(!validPoint(entry) || !approvableRules.has(entry.rule) || contractReasons.has(entry.reason) ||
        entry.reason.startsWith('UNKNOWN_') || entry.reason==='MISSING_SDK_LOADER' ||
        (entry.occurrences!==undefined && (!Number.isSafeInteger(entry.occurrences) || entry.occurrences<1)) ||
        seen.has(pointKey(entry)))throw Error('invalid approved-sites item');
    seen.add(pointKey(entry));
  }
}

export function validateList(entries,prior) {
  const seen = new Set();
  if (!Array.isArray(entries)) throw Error('invalid must-clear list');
  for (const entry of entries) {
    const key = recordKey(entry);
    if (!rules.includes(entry.rule) || !validPoint(entry) || !phases.slice(1).includes(entry.deadline) ||
        phases.indexOf(entry.deadline)>(prior.deadlines.get(key)??Infinity) ||
        seen.has(key+entry.fingerprint)) throw Error('invalid must-clear item or deadline');
    seen.add(key+entry.fingerprint);
  }
}

function fingerprint(source,pos,reason,bytes) {
  if (!source) return sha(JSON.stringify([reason,JSON.parse(bytes).requirements?.paseo]));
  let node = ts.getTokenAtPosition(source,pos);
  while (node.parent && node.parent.getStart(source)===pos && !ts.isStatement(node.parent)) {
    node=node.parent;
    if (ts.isCallExpression(node) || ts.isBinaryExpression(node) || ts.isElementAccessExpression(node)) break;
  }
  return sha(JSON.stringify([reason,node.getText(source)]));
}

function indexCurrentBlobs(root,sources){
  const paths=new Map();
  function walk(relative){
    const dir=path.join(root,relative);
    if(!fs.existsSync(dir))return;
    for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
      const name=relative+'/'+ent.name;
      if(ent.isDirectory())walk(name);
      else if(ent.isFile()){
        const id=sources.get(name)?.blob??blobId(fs.readFileSync(path.join(root,name)));
        if(!paths.has(id))paths.set(id,[]);
        paths.get(id).push(name);
      }
    }
  }
  walk('stage/terminal-chat');walk('deploy');
  return paths;
}

function movedPoint(root,sources,file,item){
  const bytes=fs.readFileSync(path.join(root,file));
  if(item.file.endsWith('.json'))return fingerprint(undefined,0,item.reason,bytes)===item.fingerprint;
  const source=ts.createSourceFile(item.file,bytes.toString('utf8'),ts.ScriptTarget.Latest,true);
  const overlay=new Map(sources);
  overlay.delete(file);
  overlay.set(item.file,{source,blob:blobId(bytes)});
  const check=item.reason==='EXACT_HOST_SDK_COUPLING'?historicalVersions:implementations[item.rule];
  let present=false;
  const issue=(name,pos,reason)=>{
    if(name===item.file && reason===item.reason && fingerprint(source,pos,reason)===item.fingerprint)present=true;
  };
  check({root,sources:overlay,cover(){},issue,uncertain:issue,unchanged:()=>false,plugin});
  return present;
}

const approvedHits=new Map();
function keyFor(root,sources,file,pos,reason,end){
  const source=sources.get(file)?.source,target=path.join(root,file);
  const text=source?.text??(pos!==null&&fs.existsSync(target)?fs.readFileSync(target,'utf8'):'');
  const span=findingSpan(source,text,pos,end);
  return {text,span,key:JSON.stringify([file,span.normalized||reason])};
}
function loadApprovedHits(baselines,wanted){
  const missing=wanted.filter(rule=>!approvedHits.has(rule));
  if(!missing.length)return;
  withApprovedTree(ownRoot,root=>{
    const sources=inventory(root,()=>{});
    const operatorCli=file=>cliPaths.has(file)&&!pluginGraph(root,sources,{runtimeOnly:true}).reached.has(file);
    for(const rule of missing){
      const counts=new Map(),sites=new Set();
      const issue=(file,pos,reason,chain=[file],end)=>{
        if(!baselines.has(file))return;
        const site=JSON.stringify([file,pos,reason,chain,end]);
        if(sites.has(site))return;
        sites.add(site);
        const {key}=keyFor(root,sources,file,pos,reason,end);
        counts.set(key,(counts.get(key)??0)+1);
      };
      implementations[rule]({root,sources,operatorCli,cover(){},issue,uncertain:issue,plugin,approved:file=>baselines.has(file),unchanged:()=>false});
      if(rule==='S2')historicalVersions({root,sources,cover(){},issue:(file,pos,reason)=>{if(reason==='EXACT_HOST_SDK_COUPLING')issue(file,pos,reason);}});
      approvedHits.set(rule,counts);
    }
  });
}

export function run(root,selected,options={}) {
  const prior = history(ownRoot);
  const actual = currentPhase(ownRoot,prior);
  const phase = options.phase??actual;
  if (!phases.includes(phase) || phases.indexOf(phase)<phases.indexOf(actual)) throw Error('invalid phase');
  const entries = options.entries??JSON.parse(fs.readFileSync(new URL('./must-clear.json',import.meta.url)));
  validateList(entries,prior);
  const authority = {mustClear:auditFile(ownRoot,listName,entries.length),
    cliTools:auditFile(ownRoot,'cli-tools.json',cliTools.length)};
  let approvedSites=[];
  if(!options.historical){
    approvedSites=JSON.parse(fs.readFileSync(path.join(ownRoot,'deploy/plugin-p1',siteListName)));
    validateApprovedSites(approvedSites,entries);
    authority.approvedSites=auditFile(ownRoot,siteListName,approvedSites.length);
  }
  options.reportAuthority?.(authority);
  const baselines = approvedFiles(ownRoot);
  const wanted=selected?[selected]:rules;
  const missing=[];
  const productFiles=[];
  const sources = inventory(root,name=>missing.push(name),name=>productFiles.push(name));
  const operatorCli=file=>cliPaths.has(file) && !pluginGraph(root,sources,{runtimeOnly:true}).reached.has(file);
  const findings=[], notices=[], rows=[], statuses=[];
  const lineRanges=new Map();
  if(!options.historical&&[...sources.keys(),...productFiles].some(file=>baselines.has(file)))loadApprovedHits(baselines,wanted);
  let indeterminate=false,blobPaths;
  for (const rule of wanted) {
    const required=requiredContracts[rule];
    const items=options.historical?[]:entries.filter(entry=>entry.rule===rule && entry.reason!==required?.reason);
    const approvals=approvedSites.filter(entry=>entry.rule===rule);
    const uses=new Map();
    const active=new Set(items.map(pointKey));
    const removed=options.historical?[]:[...prior.records.values()].filter(({entry})=>entry.rule===rule&&entry.reason!==required?.reason&&!active.has(pointKey(entry)));
    const monitored=[...items,...removed.map(record=>record.entry)];
    const matched=new Set(), seen=new Set(), sites=new Set(), counts=new Map();
    const start=findings.length;
    const issue=(file,pos,reason,chain=[file],end,node,isUncertain=false)=>{
      const source=sources.get(file);
      const bytes=source||!fs.existsSync(path.join(root,file))?undefined:fs.readFileSync(path.join(root,file));
      const candidates=monitored.filter(entry=>entry.file===file && entry.reason===reason);
      const line=pos===null?1:source?source.source.getLineAndCharacterOfPosition(pos).line+1:
        bytes?bytes.toString('utf8').slice(0,pos).split(/\r\n|[\r\n]/).length:1;
      let due,removedLive=false,matchesDebt=false;
      if (candidates.length) {
        const mark=fingerprint(source?.source,pos,reason,bytes);
        for (const item of candidates) if (item.fingerprint===mark) {
          matchesDebt=true;
          matched.add(item);
          if(!active.has(pointKey(item)))removedLive=true;
          if (phases.indexOf(phase)>=phases.indexOf(item.deadline)) due=item.deadline;
        }
      }
      if(removedLive)reason='LIVE_MUST_CLEAR_REMOVED';
      const unique=JSON.stringify([file,pos,reason,chain,end]);
      if(sites.has(unique))return false;
      sites.add(unique);
      if (!options.historical && !due && !removedLive && baselines.has(file)) {
        const approved=baselines.get(file),current=source?.blob??(bytes&&blobId(bytes));
        const {text,span,key}=keyFor(root,sources,file,pos,reason,end);
        let overlaps=false;
        if(current&&!approved.has(current)&&pos!==null){
          if(!lineRanges.has(file))lineRanges.set(file,changedLineRanges(ownRoot,root,file,[...approved][0],current));
          const first=text.slice(0,span.start).split('\n').length,last=text.slice(0,Math.max(span.start,span.end-1)).split('\n').length;
          overlaps=lineRanges.get(file).some(([begin,end])=>begin<=last&&first<end);
        }
        if(!overlaps){
          if(!approvedHits.has(rule))loadApprovedHits(baselines,[rule]);
          const occurrence=(counts.get(key)??0)+1;
          counts.set(key,occurrence);
          if(occurrence<=(approvedHits.get(rule).get(key)??0))return false;
        }
      }
      if(node && !isUncertain && !matchesDebt){
        const eligible=approvals.filter(entry=>entry.file===file && entry.reason===reason);
        if(eligible.length){
          const mark=siteFingerprint(rule,reason,node);
          const entry=eligible.find(item=>item.fingerprint===mark);
          if(entry && (uses.get(entry)??0)<(entry.occurrences??1)){
            uses.set(entry,(uses.get(entry)??0)+1);
            return false;
          }
        }
      }
      const site=sha(JSON.stringify([rule,file,pos,reason,chain,...(end===undefined?[]:[end])]));
      findings.push({rule,file,line,reason,chain,site,...(due?{deadline:due}:{})});
      return true;
    };
    const context={root,sources,operatorCli,cover:file=>seen.add(file),issue,plugin,approved:file=>baselines.has(file),historical:options.historical,
      unchanged:()=>false,
      uncertain:(file,pos,reason,chain,end,node)=>{if(issue(file,pos,reason,chain,end,node,true))indeterminate=true;}};
    if(required && !options.historical){
      const {kind,file,reason,fixture}=required;
      const fail=(name,code)=>{
        indeterminate=true;
        findings.push({rule,file:name,line:1,reason:code});
      };
      const stem=path.basename(file,'.ts');
      for(const name of productFiles){
        if(name!==file && (path.parse(name).name===stem || path.basename(name)===stem+'.d.ts'))fail(name,'WRONG_CONTRACT_PATH');
      }
      const registered=entries.some(entry=>entry.rule===rule && entry.file===file && entry.reason===reason && entry.deadline==='T3');
      if(sources.has(file)){
        inspectContract(root,kind,(name,pos,code)=>{
          issue(name,pos,code);
          if(name===file && !registered)fail(file,'LIVE_MUST_CLEAR_REMOVED');
        },sources);
      }else {
        if(!registered)fail(file,'LIVE_MUST_CLEAR_REMOVED');
        if(phase!=='P1')fail(file,'MISSING_REQUIRED_CONTRACT');
        else {
          statuses.push({rule,file,pending:'T3'});
          const fixtureFile=path.join(options.fixtureRoot??path.join(ownRoot,'tests/m6/fixtures/plugin-p1-contracts'),fixture);
          if(!fs.existsSync(fixtureFile))fail(file,'MISSING_CONTRACT_FIXTURE');
          else inspectContract(root,kind,()=>fail(file,'INVALID_CONTRACT_FIXTURE'),sources,fixtureFile);
        }
      }
    }
    if(options.historical && rule==='S3')historicalDiagnostics(context);
    else if(options.historical && rule==='S2')historicalVersions(context);
    else implementations[rule](context);
    if(!options.historical && rule==='S2'){
      const exact=new Set(monitored.filter(item=>item.reason==='EXACT_HOST_SDK_COUPLING').map(item=>item.file));
      if(exact.size)historicalVersions({...context,sources:new Map([...sources].filter(([name])=>exact.has(name))),cover(){},
        issue:(file,pos,reason)=>{if(reason==='EXACT_HOST_SDK_COUPLING')issue(file,pos,reason);}});
    }
    for(const record of options.historical?[]:prior.records.values()){
      const item=record.entry;
      if(item.rule!==rule||item.reason===required?.reason||fs.existsSync(path.join(root,item.file)))continue;
      const versions=prior.fileHistory.get(item.file);
      if(!versions?.size && !record.blobs.size)continue;
      blobPaths??=indexCurrentBlobs(root,sources);
      const moved=[];
      for(const id of new Set([...record.blobs,...(versions??[])])){
        for(const name of blobPaths.get(id)??[]){
          if(record.blobs.has(id)||movedPoint(root,sources,name,item))moved.push(name);
        }
      }
      for(const file of moved){
        if(active.has(pointKey(item))){
          const entry=items.find(v=>pointKey(v)===pointKey(item));
          matched.add(entry);
          if(phases.indexOf(phase)<phases.indexOf(entry.deadline))continue;
        }
        findings.push({rule,file,line:item.line,reason:active.has(pointKey(item))?'MUST_CLEAR_MOVED':'LIVE_MUST_CLEAR_REMOVED',original:item.file});
      }
    }
    for (const item of items) if (!matched.has(item)) notices.push({action:'REMOVE_RESOLVED_ITEM',...item});
    for(const entry of approvals){
      const occurrences=entry.occurrences??1,used=uses.get(entry)??0;
      if(used<occurrences)notices.push({...entry,action:'REMOVE_APPROVED_SITE',occurrences,used});
    }
    rows.push({rule,covered:seen.size,violations:findings.length-start});
  }
  if(missing.some(name=>!findings.some(hit=>hit.original===name && hit.reason==='LIVE_MUST_CLEAR_REMOVED')))
    throw Error('missing candidate source');
  return {authority,rows,findings,notices,statuses,exit:indeterminate||rows.some(row=>!row.covered)?2:findings.length?1:0};
}
