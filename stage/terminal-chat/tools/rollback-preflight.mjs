// Read-only gate: no application imports, network calls, state repairs or writes.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export function inspectRegistry(directory){
 const root=path.resolve(directory),result={registry:root,closeTimeout:[],unfinishedTakeover:[],badJson:[],quarantinedEvidence:[]};
 const identity=(file,row)=>({file,acpSessionId:row.acpSessionId??row.key,agentId:row.agentId??row.source?.agentId,terminalId:row.terminalId??row.target?.terminalId??row.source?.terminalId,runId:row.runId??row.target?.runId??row.source?.runId,state:row.state});
 function walk(dir,quarantined=false){
  for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   const full=path.join(dir,entry.name),file=path.relative(root,full).split(path.sep).join('/');
   if(entry.isSymbolicLink()){result.badJson.push({file,error:'Symbolic path cannot be checked safely'});continue;}
   if(entry.isDirectory()){walk(full,quarantined||file==='interaction-corrupt');continue;}
   // Actual evidence writers: interactions.mjs cleanupInteractions and
   // coordinator.mjs bindings-corrupt recovery. Never exempt active directories.
   if(entry.isFile()&&(quarantined||/^bindings\.json\.corrupt-[a-f0-9-]+$/.test(file))){result.quarantinedEvidence.push({file});continue;}
   if(!entry.isFile()||!entry.name.endsWith('.json'))continue;
   let row;try{row=JSON.parse(fs.readFileSync(full,'utf8'));}catch(e){if(!(e instanceof SyntaxError))throw e;result.badJson.push({file,error:e.message});continue;}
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
 walk(root);result.counts={closeTimeout:result.closeTimeout.length,unfinishedTakeover:result.unfinishedTakeover.length,badJson:result.badJson.length,quarantinedEvidence:result.quarantinedEvidence.length};result.safe=[result.counts.closeTimeout,result.counts.unfinishedTakeover,result.counts.badJson].every(n=>n===0);return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 try{if(process.argv.length!==3)throw Error('Usage: node tools/rollback-preflight.mjs <registry-directory>');const result=inspectRegistry(process.argv[2]);console.log(JSON.stringify(result,null,2));process.exitCode=result.safe?0:1;}
 catch(e){console.error(JSON.stringify({safe:false,error:e.message}));process.exitCode=2;}
}
