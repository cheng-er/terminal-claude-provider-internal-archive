import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {inventory,plugin,sha,ts} from './scan.mjs';
import {protectedTypes} from './protected-types.mjs';
import {s2 as historicalVersions} from './historical-versions.mjs';
import {s3 as historicalDiagnostics} from './historical-diagnostics.mjs';
import cliTools from './cli-tools.json' with {type:'json'};
import {pluginGraph} from './plugin-graph.mjs';
import {implementations} from './rules.mjs';
import {approvedFiles,auditFile,batchChangedLineRanges,blobId,changedLineRanges,currentPhase,history,objectSizes,phases,recordKey,pointKey,readApprovedBlobs} from './git-authority.mjs';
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

function indexCurrentBlobs(root,sources,wantedSizes){
  const paths=new Map();
  for(const [name,{blob}] of sources){
    if(!paths.has(blob))paths.set(blob,[]);
    paths.get(blob).push(name);
  }
  function walk(relative){
    const dir=path.join(root,relative);
    if(!fs.existsSync(dir))return;
    for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
      const name=relative+'/'+ent.name;
      if(ent.isDirectory())walk(name);
      else if(ent.isFile()){
        if(sources.has(name))continue;
        const full=path.join(root,name);
        if(wantedSizes){
          const size=fs.lstatSync(full).size;
          if(!wantedSizes.has(size))continue;
        }
        const id=blobId(fs.readFileSync(full));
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
const sourceExt=/\.[cm]?[jt]sx?$/;
const parserSourceSet=new Set(Object.keys(JSON.parse(fs.readFileSync(new URL('./parser-sources.json',import.meta.url),'utf8'))));
const utf8Fatal=new TextDecoder('utf-8',{fatal:true});
let approvedContextCache=null;
function getApprovedContext(preloadedBaselines,preloadedBlobs){
  if(approvedContextCache)return approvedContextCache;
  const all=[...(preloadedBaselines??approvedFiles(ownRoot)).keys()].filter(name=>!name.startsWith('deploy/plugin-p1/node_modules/'));
  const sourceNames=all.filter(name=>{
    if(!sourceExt.test(name))return false;
    if(name.startsWith(plugin)){
      const rel=name.slice(plugin.length);
      return !rel.startsWith('sdk/node_modules/')&&!rel.startsWith('vendor/node_modules/');
    }
    if(name.startsWith('deploy/'))return !parserSourceSet.has(name);
    return false;
  }).sort();
  const blobs=preloadedBlobs??readApprovedBlobs(ownRoot,sourceNames);
  const sources=new Map();
  for(const name of sourceNames){
    const bytes=blobs.get(name);
    if(!bytes)continue;
    const source=ts.createSourceFile(name,utf8Fatal.decode(bytes),ts.ScriptTarget.Latest,true);
    if(source.parseDiagnostics.length)throw Error('syntax');
    sources.set(name,{source,blob:blobId(bytes)});
  }
  let dir=null,materialized=new Set(),runtimeReached=null;
  const ensureDir=pred=>{
    if(!dir){
      dir=fs.mkdtempSync(path.join(os.tmpdir(),'p1-approved-'));
      process.once('exit',()=>{try{fs.rmSync(dir,{recursive:true,force:true});}catch{}});
    }
    const need=all.filter(name=>!materialized.has(name)&&pred(name));
    if(need.length){
      const missingFromPreloaded=preloadedBlobs?need.filter(n=>!preloadedBlobs.has(n)):need;
      const loaded=missingFromPreloaded.length?readApprovedBlobs(ownRoot,missingFromPreloaded):preloadedBlobs;
      for(const name of need){
        const output=path.join(dir,name);
        fs.mkdirSync(path.dirname(output),{recursive:true});
        fs.writeFileSync(output,(preloadedBlobs?.get(name))??loaded.get(name));
        materialized.add(name);
      }
    }
    return dir;
  };
  const operatorCli=file=>cliPaths.has(file)&&!(runtimeReached??=pluginGraph(dir??ownRoot,sources,{runtimeOnly:true}).reached).has(file);
  approvedContextCache={sources,ensureDir,operatorCli};
  return approvedContextCache;
}
function keyFor(root,sources,file,pos,reason,end){
  const source=sources.get(file)?.source,target=path.join(root,file);
  const text=source?.text??(pos!==null&&fs.existsSync(target)?fs.readFileSync(target,'utf8'):'');
  const span=findingSpan(source,text,pos,end);
  return {text,span,key:JSON.stringify([file,span.normalized||reason])};
}
function loadApprovedHits(baselines,wanted,preloadedBlobs,precomputedProvider){
  const missing=wanted.filter(rule=>!approvedHits.has(rule));
  if(!missing.length)return;
  if(precomputedProvider){
    const supplied=precomputedProvider(missing);
    if(supplied){
      for(const [rule,counts] of supplied)approvedHits.set(rule,counts);
      if(wanted.every(rule=>approvedHits.has(rule)))return;
    }
  }
  const stillMissing=wanted.filter(rule=>!approvedHits.has(rule));
  if(!stillMissing.length)return;
  const ctx=getApprovedContext(baselines,preloadedBlobs);
  const sources=ctx.sources;
  for(const rule of stillMissing){
    const root=ctx.ensureDir(name=>{
      if(rule==='S5')return name.startsWith(plugin+'vendor/');
      if(rule==='S1')return name.startsWith(plugin+'sdk/')||name===plugin+'package-lock.json';
      if(rule==='A1')return name.endsWith('/paseo-plugin.json')||name==='deploy/candidate-manifest.json'||(name.startsWith(plugin)&&!sourceExt.test(name)&&!name.startsWith(plugin+'sdk/')&&!name.startsWith(plugin+'vendor/'));
      if(rule==='S2')return name.endsWith('/paseo-plugin.json')||name.startsWith(plugin+'vendor/');
      return name.endsWith('.json');
    });
    const counts=new Map(),sites=new Set();
    const issue=(file,pos,reason,chain=[file],end)=>{
      if(!baselines.has(file))return;
      const site=JSON.stringify([file,pos,reason,chain,end]);
      if(sites.has(site))return;
      sites.add(site);
      const {key}=keyFor(root,sources,file,pos,reason,end);
      counts.set(key,(counts.get(key)??0)+1);
    };
    implementations[rule]({root,sources,operatorCli:ctx.operatorCli,cover(){},issue,uncertain:issue,plugin,approved:file=>baselines.has(file),unchanged:()=>false});
    if(rule==='S2')historicalVersions({root,sources,cover(){},issue:(file,pos,reason)=>{if(reason==='EXACT_HOST_SDK_COUPLING')issue(file,pos,reason);}});
    approvedHits.set(rule,counts);
  }
}

function executeRules({root,wanted,options,prior,phase,entries,approvedSites,baselines,sources,productFiles,lineRanges,blobPaths,preloadedBlobs,precomputedProvider}){
  let runtimeReached;
  const operatorCli=file=>cliPaths.has(file) && !(runtimeReached??=pluginGraph(root,sources,{runtimeOnly:true}).reached).has(file);
  const findings=[], notices=[], rows=[], statuses=[];
  let batchDiffLoaded=lineRanges.size>0;
  const loadBatchDiff=()=>{
    if(batchDiffLoaded)return;
    batchDiffLoaded=true;
    const changed=[];
    for(const [name,{blob}] of sources){
      const approved=baselines.get(name);
      if(approved&&!approved.has(blob))changed.push({file:name,expectedBlob:blob});
    }
    if(changed.length>=1){
      for(const [name,ranges] of batchChangedLineRanges(ownRoot,root,changed))lineRanges.set(name,ranges);
    }
  };
  let indeterminate=false;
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
          if(!lineRanges.has(file)){
            loadBatchDiff();
            if(!lineRanges.has(file))lineRanges.set(file,changedLineRanges(ownRoot,root,file,[...approved][0],current));
          }
          const first=text.slice(0,span.start).split('\n').length,last=text.slice(0,Math.max(span.start,span.end-1)).split('\n').length;
          overlaps=lineRanges.get(file).some(([begin,end])=>begin<=last&&first<end);
        }
        if(!overlaps){
          if(!approvedHits.has(rule))loadApprovedHits(baselines,[rule],preloadedBlobs,precomputedProvider);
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
      if(!blobPaths){
        const wantedIds=[];
        for(const rec of prior.records.values()){
          if(fs.existsSync(path.join(root,rec.entry.file)))continue;
          for(const id of rec.blobs)wantedIds.push(id);
          for(const id of prior.fileHistory.get(rec.entry.file)??[])wantedIds.push(id);
        }
        const sizes=objectSizes(ownRoot,wantedIds);
        const wantedSizes=sizes.size===new Set(wantedIds).size?new Set(sizes.values()):null;
        blobPaths=indexCurrentBlobs(root,sources,wantedSizes);
      }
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
  return {findings,notices,rows,statuses,indeterminate};
}

function createAsyncWorkerPool(timeoutMs=60000){
  const workers=[];
  let disposed=false;
  function spawn(payload,workerUrl=new URL('./check.mjs',import.meta.url)){
    if(disposed)throw Error('worker pool disposed');
    const worker=new Worker(workerUrl,{execArgv:[],workerData:{...payload,p1Worker:true}});
    workers.push(worker);
    const promise=new Promise((resolve,reject)=>{
      let settled=false;
      const finish=(fn,value)=>{
        if(settled)return;
        settled=true;
        clearTimeout(timer);
        fn(value);
      };
      const timer=setTimeout(()=>{
        finish(reject,Error('worker timed out'));
      },timeoutMs);
      timer.unref?.();
      worker.on('message',msg=>{
        if(msg?.error)finish(reject,Error(msg.error));
        else finish(resolve,msg);
      });
      worker.on('error',error=>{
        finish(reject,error);
      });
      worker.on('exit',code=>{
        finish(reject,Error('worker exited unexpectedly with code '+code));
      });
    });
    promise.catch(()=>{});
    return {worker,promise};
  }
  async function dispose(){
    if(disposed)return;
    disposed=true;
    await Promise.allSettled(workers.map(worker=>worker.terminate()));
  }
  return {workers,spawn,dispose,isDisposed:()=>disposed};
}

async function runParallelAsync(root,prior,phase,entries,approvedSites,baselines,sources,productFiles,earlyApproved,pool){
  const changed=[];
  for(const [name,{blob}] of sources){
    const approved=baselines.get(name);
    if(approved&&!approved.has(blob))changed.push({file:name,expectedBlob:blob});
  }
  const lineRanges=changed.length?batchChangedLineRanges(ownRoot,root,changed):new Map();
  let blobPaths=null;
  const missingPrior=[...prior.records.values()].filter(rec=>!fs.existsSync(path.join(root,rec.entry.file)));
  if(missingPrior.length){
    const wantedIds=[];
    for(const rec of missingPrior){
      for(const id of rec.blobs)wantedIds.push(id);
      for(const id of prior.fileHistory.get(rec.entry.file)??[])wantedIds.push(id);
    }
    const sizes=objectSizes(ownRoot,wantedIds);
    const wantedSizes=sizes.size===new Set(wantedIds).size?new Set(sizes.values()):null;
    blobPaths=indexCurrentBlobs(root,sources,wantedSizes);
  }
  const {allApprovedArr,nonSdkApprovedArr,pluginApprovedArr,s2Task,getS2Error}=earlyApproved;
  const earlyErr=getS2Error();
  if(earlyErr)throw earlyErr;
  const allLiveSourcesArr=[...sources.entries()].map(([name,{source,blob}])=>[name,source.text,blob]);
  const pluginLiveSourcesArr=allLiveSourcesArr.filter(([name])=>name.startsWith(plugin));
  const priorSer={
    deadlines:[...prior.deadlines],
    priorPhase:prior.priorPhase,
    records:[...prior.records.entries()].map(([k,v])=>[k,{entry:v.entry,blobs:[...v.blobs]}]),
    fileHistory:[...prior.fileHistory.entries()].map(([k,v])=>[k,[...v]])
  };
  const baselinesArr=[...baselines.entries()].map(([k,v])=>[k,[...v]]);
  const lineRangesArr=[...lineRanges.entries()];
  const blobPathsArr=blobPaths?[...blobPaths.entries()]:null;
  const workerShards=[
    {rules:['S1','A1','UNCLASSIFIED_MODULE'],live:pluginLiveSourcesArr,approved:allApprovedArr,awaitApproved:false},
    {rules:['A4','A5'],live:allLiveSourcesArr,approved:nonSdkApprovedArr,awaitApproved:false},
    {rules:['A3','A2','S5'],live:allLiveSourcesArr,approved:nonSdkApprovedArr,awaitApproved:false},
    {rules:['S2','S3','IMPLICIT_ANY'],live:pluginLiveSourcesArr,approved:pluginApprovedArr,awaitApproved:true}
  ];
  const shardTasks=workerShards.map(shard=>({
    shard:shard.rules,
    awaitApproved:shard.awaitApproved,
    task:pool.spawn({
      p1Shard:true,root,wanted:shard.rules,phase,entries,approvedSites,productFiles,
      prior:priorSer,baselines:baselinesArr,liveSources:shard.live,
      lineRanges:lineRangesArr,blobPaths:blobPathsArr,approvedBlobs:shard.approved,
      awaitApproved:shard.awaitApproved
    })
  }));
  const mainShardTask=shardTasks.find(item=>item.awaitApproved).task;
  const forwardS2=s2Task.promise.then(res=>{
    if(!pool.isDisposed())mainShardTask.worker.postMessage({entries:res.entries});
    return res;
  });
  const settled=await Promise.all([forwardS2,...shardTasks.map(item=>item.task.promise)]);
  const byRule=new Map();
  for(let i=0;i<shardTasks.length;i++){
    const res=settled[i+1];
    for(const r of shardTasks[i].shard){
      byRule.set(r,{
        row:res.rows.find(x=>x.rule===r),
        findings:res.findings.filter(x=>x.rule===r),
        notices:res.notices.filter(x=>x.rule===r),
        statuses:res.statuses.filter(x=>x.rule===r),
        indeterminate:res.indeterminate
      });
    }
  }
  const findings=[],notices=[],rows=[],statuses=[];
  let indeterminate=false;
  for(const rule of rules){
    const part=byRule.get(rule);
    rows.push(part.row);
    findings.push(...part.findings);
    notices.push(...part.notices);
    statuses.push(...part.statuses);
    if(part.indeterminate)indeterminate=true;
  }
  return {findings,notices,rows,statuses,indeterminate};
}

function prepareRun(root,selected,options,baselines){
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
  const wanted=selected?[selected]:rules;
  const missing=[];
  const productFiles=[];
  const sources = inventory(root,name=>missing.push(name),name=>productFiles.push(name));
  return {prior,phase,entries,authority,approvedSites,wanted,missing,productFiles,sources,baselines};
}

function finalizeRun(authority,outcome,missing){
  const {findings,notices,rows,statuses,indeterminate}=outcome;
  if(missing.some(name=>!findings.some(hit=>hit.original===name && hit.reason==='LIVE_MUST_CLEAR_REMOVED')))
    throw Error('missing candidate source');
  return {authority,rows,findings,notices,statuses,exit:indeterminate||rows.some(row=>!row.covered)?2:findings.length?1:0};
}

export function run(root,selected,options={}) {
  const baselines = approvedFiles(ownRoot);
  const prep = prepareRun(root,selected,options,baselines);
  const outcome=executeRules({root,wanted:prep.wanted,options,prior:prep.prior,phase:prep.phase,entries:prep.entries,approvedSites:prep.approvedSites,baselines:prep.baselines,sources:prep.sources,productFiles:prep.productFiles,lineRanges:new Map(),blobPaths:null});
  return finalizeRun(prep.authority,outcome,prep.missing);
}

export async function runAsync(root,selected,options={}) {
  const canParallel=isMainThread&&!selected&&!options.historical&&!options.entries&&!options.fixtureRoot&&!options.phase&&fs.realpathSync(root)===ownRoot;
  if(!canParallel)return run(root,selected,options);
  const pool=createAsyncWorkerPool(options.workerTimeoutMs);
  try{
    const baselines = approvedFiles(ownRoot);
    const allApprovedNames=[...baselines.keys()].filter(name=>!name.startsWith('deploy/plugin-p1/node_modules/'));
    const approvedBlobCache=readApprovedBlobs(ownRoot,allApprovedNames);
    const nonSdkApprovedArr=[],allApprovedArr=[],pluginApprovedArr=[];
    for(const name of allApprovedNames){
      const buf=approvedBlobCache.get(name);
      if(!buf)continue;
      allApprovedArr.push([name,buf]);
      if(!name.startsWith(plugin+'sdk/'))nonSdkApprovedArr.push([name,buf]);
      if(name.startsWith(plugin)&&!name.startsWith(plugin+'sdk/'))pluginApprovedArr.push([name,buf]);
    }
    const baselinesArr=[...baselines.entries()].map(([k,v])=>[k,[...v]]);
    const s2Task=pool.spawn({
      p1ApprovedOnly:true,wanted:['S2','S3','IMPLICIT_ANY'],baselines:baselinesArr,
      approvedBlobs:pluginApprovedArr
    });
    let s2Error=null;
    s2Task.promise.catch(error=>{s2Error=error;});
    const earlyApproved={approvedBlobCache,allApprovedArr,nonSdkApprovedArr,pluginApprovedArr,s2Task,getS2Error:()=>s2Error};
    const prep = prepareRun(root,selected,options,baselines);
    const outcome=await runParallelAsync(root,prep.prior,prep.phase,prep.entries,prep.approvedSites,prep.baselines,prep.sources,prep.productFiles,earlyApproved,pool);
    return finalizeRun(prep.authority,outcome,prep.missing);
  }finally{
    await pool.dispose();
  }
}

export async function runWorkerTask(task){
  if(task?.p1ApprovedOnly){
    const {wanted,baselines:baselinesArr,approvedBlobs:abArr}=task;
    try{
      const baselines=new Map(baselinesArr.map(([k,v])=>[k,new Set(v)]));
      const preloadedBlobs=new Map(abArr.map(([k,v])=>[k,Buffer.from(v.buffer,v.byteOffset,v.byteLength)]));
      loadApprovedHits(baselines,wanted,preloadedBlobs);
      parentPort.postMessage({entries:wanted.map(r=>[r,[...(approvedHits.get(r)??[])]])});
    }catch(error){
      try{parentPort.postMessage({error:error?.stack??String(error)});}catch{}
    }finally{
      parentPort?.unref?.();
    }
    return;
  }
  if(task?.p1Shard){
    const {root,wanted,phase,entries,approvedSites,productFiles,prior:priorSer,baselines:baselinesArr,liveSources,lineRanges:lrArr,blobPaths:bpArr,approvedBlobs:abArr,awaitApproved}=task;
    try{
      const approvedReady=awaitApproved?new Promise(resolve=>parentPort.once('message',resolve)):null;
      const prior={
        deadlines:new Map(priorSer.deadlines),
        priorPhase:priorSer.priorPhase,
        records:new Map(priorSer.records.map(([k,v])=>[k,{entry:v.entry,blobs:new Set(v.blobs)}])),
        fileHistory:new Map(priorSer.fileHistory.map(([k,v])=>[k,new Set(v)]))
      };
      const baselines=new Map(baselinesArr.map(([k,v])=>[k,new Set(v)]));
      const sources=new Map();
      for(const [name,text,blob] of liveSources){
        sources.set(name,{source:ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true),blob});
      }
      const lineRanges=new Map(lrArr);
      const blobPaths=bpArr?new Map(bpArr):null;
      const preloadedBlobs=new Map(abArr.map(([k,v])=>[k,Buffer.from(v.buffer,v.byteOffset,v.byteLength)]));
      if(awaitApproved){
        protectedTypes(sources,root);
        const supplied=await approvedReady;
        for(const [r,list] of supplied.entries)approvedHits.set(r,new Map(list));
      }
      const result=executeRules({root,wanted,options:{},prior,phase,entries,approvedSites,baselines,sources,productFiles,lineRanges,blobPaths,preloadedBlobs});
      parentPort.postMessage(result);
    }catch(error){
      try{parentPort.postMessage({error:error?.stack??String(error)});}catch{}
    }finally{
      parentPort?.unref?.();
    }
  }
}

if(!isMainThread&&workerData?.p1Worker){
  Promise.resolve(runWorkerTask(workerData)).catch(error=>{
    try{parentPort?.postMessage({error:error?.stack??String(error)});}catch{}
    parentPort?.unref?.();
  });
}
