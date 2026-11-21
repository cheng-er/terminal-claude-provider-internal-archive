// Read-only gate: no application imports, network calls, state repairs or writes.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export function inspectRegistry(directory,frozenEvidence=new Map()){
 const root=path.resolve(directory),result={registry:root,closeTimeout:[],unfinishedTakeover:[],badJson:[],quarantinedEvidence:[]};
 const identity=(file,row)=>({file,acpSessionId:row.acpSessionId??row.key,agentId:row.agentId??row.source?.agentId,terminalId:row.terminalId??row.target?.terminalId??row.source?.terminalId,runId:row.runId??row.target?.runId??row.source?.runId,state:row.state});
 const bindings=new Map(),canonical=new Map(),runs=new Map(),unsettled=new Set(),unsettledDelivery=[];
 let bindingsDigest;
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 function walk(dir,quarantined=false){
  for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   const full=path.join(dir,entry.name),file=path.relative(root,full).split(path.sep).join('/');
   if(entry.isSymbolicLink()){result.badJson.push({file,error:'Symbolic path cannot be checked safely'});continue;}
   if(entry.isDirectory()){walk(full,quarantined||file==='interaction-corrupt');continue;}
   if(entry.isFile()&&(quarantined||/^bindings\.json\.corrupt-[a-f0-9-]+$/.test(file))){result.quarantinedEvidence.push({file});continue;}
   if(!entry.isFile()||!entry.name.endsWith('.json'))continue;
   let row,bytes;try{bytes=fs.readFileSync(full);row=JSON.parse(bytes);}catch(e){if(!(e instanceof SyntaxError))throw e;result.badJson.push({file,error:e.message});continue;}
   if(file==='bindings.json'){
    if(row?.v!==1||!row.bindings||typeof row.bindings!=='object'||Array.isArray(row.bindings)){
     result.badJson.push({file,error:'Invalid bindings record shape'});continue;
    }
    bindingsDigest=hash(bytes);
    for(const [id,b] of Object.entries(row?.bindings??{}))if(b?.managed!==true)bindings.set(id,b);
   }else if(row?.terminalId&&file===row.terminalId+'.json'&&!row.managedAgentId&&!row.managedSessionId){
    canonical.set(row.terminalId,{row,digest:hash(bytes)});
   }else if(row?.runId&&file==='runs/'+row.runId+'.json')runs.set(row.runId,{row,digest:hash(bytes)});
   if(/^(delivery|delivery-replay)\/[^/]+\.json$/.test(file)&&
      (!Array.isArray(row?.entries)||row.entries.some(item=>!['delivered','expired','cancelled'].includes(item?.state)))){
    const runId=path.basename(file,'.json');
    unsettled.add(runId);
    unsettledDelivery.push({file,runId,terminalId:row?.terminalId,
     states:Array.isArray(row?.entries)?[...new Set(row.entries.filter(item=>!['delivered','expired','cancelled'].includes(item?.state)).map(item=>typeof item?.state==='string'?item.state:'invalid'))]:['invalid-entries']});
   }
   if(row?.pendingSessionStart)result.unfinishedTakeover.push({...identity(file,row),reasons:['pending-session-start']});
   if(!file.startsWith('managed/')&&!file.startsWith('takeover/'))continue;
   if(!row||typeof row!=='object'||Array.isArray(row)||typeof row.state!=='string'){result.badJson.push({file,error:'Invalid managed/takeover record shape'});continue;}
   if(file.startsWith('managed/')&&row.state==='close-timeout')result.closeTimeout.push(identity(file,row));
   if(file.startsWith('takeover/')){
    const recovery=row.recovery??{},restored=recovery.inPlaceRestored===true||recovery.hiddenRestartCompleted===true,reasons=[];
    if(row.state!=='done'&&!restored)reasons.push('not-done-or-restored');
    if(row.pendingVisibleExit===true)reasons.push('pending-visible-exit');
    if(recovery.mode==='preparing-hidden-restart')reasons.push('preparing-hidden-restart');
    if(recovery.hiddenRestartReady===true&&recovery.hiddenRestartCompleted!==true)reasons.push('hidden-restart-not-completed');
    if(row.terminalVisible===true&&row.visibleExited!==true&&!restored)reasons.push('active-visible-run');
    if(row.currentVisible?.sessionId&&row.currentVisible.sessionId!==row.source?.sessionId)reasons.push('current-visible-session-differs-from-source');
    if(recovery.restoredSource?.sessionId&&recovery.restoredSource.sessionId!==row.source?.sessionId)reasons.push('restored-session-differs-from-source');
    if(reasons.length)result.unfinishedTakeover.push({...identity(file,row),reasons});
   }
  }
 }
 if(fs.lstatSync(root).isSymbolicLink()||!fs.statSync(root).isDirectory())throw Error('Registry must be an ordinary directory');
 walk(root);
 const blocked=[],frozen=[];
 for(const id of new Set([...bindings.keys(),...canonical.keys()])){
  const b=bindings.get(id),reg=canonical.get(id),run=runs.get(b?.runId),proof=frozenEvidence.get(id);
  if(b?.archived===true&&reg?.row.ended===true&&run?.row.ended===true&&reg.row.runId===b.runId&&
     run.row.terminalId===id&&reg.row.sessionId&&run.row.sessionId===reg.row.sessionId&&!run.row.managedAgentId&&!run.row.managedSessionId&&
     !unsettled.has(b.runId)&&proof?.ownerActive===false&&proof.terminalPresent===false&&
     typeof b.agentId==='string'&&b.agentId&&proof.agentId===b.agentId&&proof.runId===b.runId&&
     proof.bindingsDigest===bindingsDigest&&proof.registrationDigest===reg.digest&&proof.runDigest===run.digest)frozen.push(id);
  else blocked.push(id);
 }
 for(const [runId,{row}] of runs){
  if(!row.managedAgentId&&!row.managedSessionId&&bindings.get(row.terminalId)?.runId!==runId)blocked.push('runs/'+runId+'.json');
 }
 if(frozen.length)result.frozenLegacy=frozen;
 if(blocked.length)result.unverifiedLegacy=blocked;
 if(unsettledDelivery.length)result.unsettledDelivery=unsettledDelivery;
 result.counts={closeTimeout:result.closeTimeout.length,unfinishedTakeover:result.unfinishedTakeover.length,
  badJson:result.badJson.length,quarantinedEvidence:result.quarantinedEvidence.length};
 if(blocked.length)result.counts.unverifiedLegacy=blocked.length;
 if(unsettledDelivery.length)result.counts.unsettledDelivery=unsettledDelivery.length;
 result.safe=!blocked.length&&!unsettledDelivery.length&&!result.closeTimeout.length&&!result.unfinishedTakeover.length&&!result.badJson.length;
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 try{if(process.argv.length!==3)throw Error('Usage: node tools/rollback-preflight.mjs <registry-directory>');const result=inspectRegistry(process.argv[2]);console.log(JSON.stringify(result,null,2));process.exitCode=result.safe?0:1;}
 catch(e){console.error(JSON.stringify({safe:false,error:e.message}));process.exitCode=2;}
}
