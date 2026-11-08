import fs from 'node:fs';import path from 'node:path';import {mRoot} from './support/snapshot.mjs';
const base=path.join(mRoot,'artifacts/snapshots/18816c7a1bf44a8c53f4eb29d632addc4a0960c4a686d960f5b73354118af041/terminal-chat/managed-owner.mjs');let owner=fs.readFileSync(base,'utf8');
owner=owner.replace('this.stops=new Map();','this.stops=new Map();this.stopRetries=new Map();');
owner=owner.replace('async drain(){await this.takeover.close();await Promise.all(this.stops.values());}',`async drain(){await this.takeover.close();while(this.stops.size){this.retryStops();await Promise.race([...this.stops.values(),new Promise(r=>setTimeout(r,100))]);}}`);
const body=` scheduleStop(client,b,terminals,state,save,intent,file,deactivate=true){
  const sid=b.acpSessionId;if(this.stops.has(sid))return;
  const recoveryPending=!!b.recoveryStart||b.recoveryRestart?.status==='pending';delete b.recoveryStart;
  if(b.recoveryRestart?.status==='pending'){b.recoveryRestart.status='failed';b.recoveryRestart.error='Recovery startup interrupted by stop';}
  const persistStop=()=>recoveryLease(this.directory,sid,async()=>{const current=await readJson(file);if(current?.runId===b.runId&&!current.recoveryRestart&&b.recoveryRestart?.status!=='failed')delete b.recoveryRestart;await this.persist(file,b);});
  let resolve,prepared=!recoveryPending,stopped=false,needsSave=false,terminalAt,phase='receipt';
  const task=new Promise(done=>resolve=done),entry={nextAt:0,attempt:0,run:()=>{attempt().catch(e=>{entry.nextAt=this.now()+1000;this.stopRetries.set(sid,entry);this.log('managed-stop-retry',{sessionId:sid,runId:b.runId,phase,attempt:++entry.attempt,retryMs:1000,error:String(e)});});}};
  const attempt=async()=>{
   if(!prepared){
    phase='receipt';try{await persistStop();}catch(e){
     // A long recovery lease must not keep a requested stop from starting.
     // The existing run fence invalidates delivery/readiness before stop; the
     // failed receipt and removed marker are still retried under recoveryLease.
     this.log('managed-stop-receipt-deferred',{sessionId:sid,runId:b.runId,error:String(e)});
     if(b.terminalId)beginArchive(this.directory,b.terminalId,b.runId);
    }prepared=true;
   }
   if(!stopped){phase='stop';await this.stop(client,b,terminals,{explicitRestart:!deactivate&&intent.restartExplicit===true,operationId:!deactivate?intent.restartRequest:undefined});stopped=true;terminalAt=new Date().toISOString();}
   phase='finalize';if(b.state==='archived'){
    cleanupInteractions(this.directory,b.runId);b.nativeArchived=deactivate;b.terminalAt=terminalAt;b.lastActivation=intent.activateRequest;
    if(needsSave){await save();needsSave=false;}
    await this.archiveBinding(b,state,async()=>{needsSave=true;await save();needsSave=false;});
   }
   phase='persist';await persistStop();
   phase='deactivate';const current=await readJson(path.join(this.directory,'intents',sid+'.json'));
   if(b.state==='archived'&&deactivate&&current&&current.activateRequest===intent.activateRequest&&current.resumeRequest===intent.resumeRequest)await this.deactivate(intent);
   this.stopRetries.delete(sid);this.stops.delete(sid);resolve();
  };
  this.stops.set(sid,task);entry.run();
 }
 retryStops(){for(const [sid,entry]of this.stopRetries){if(this.now()<entry.nextAt)continue;this.stopRetries.delete(sid);this.log('managed-stop-retry-attempt',{sessionId:sid,attempt:entry.attempt});entry.run();}}
`;
const start=owner.indexOf(' scheduleStop('),end=owner.indexOf(' async cleanup(',start);if(start<0||end<0)throw Error('missing block');owner=owner.slice(0,start)+body.replaceAll('\n','\r\n')+owner.slice(end);
owner=owner.replace('async tick(client,terminals,state,save){\r\n','async tick(client,terminals,state,save){\r\n  this.retryStops();\r\n');
fs.writeFileSync(path.join(mRoot,'stage/terminal-chat/managed-owner.mjs'),owner);
