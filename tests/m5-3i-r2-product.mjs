import fs from 'node:fs';import path from 'node:path';import {mRoot} from './support/snapshot.mjs';
const root=path.join(mRoot,'stage/terminal-chat');let owner=fs.readFileSync(path.join(mRoot,'artifacts/snapshots/dcc5b46d449ea341c7a1d8be49d20127e503135ea3b96ad3aab55033781357cc/terminal-chat/managed-owner.mjs'),'utf8');
const helpers=`export const STOP_RETRY_LIMIT=3,STOP_RETRY_MS=1000,STOP_DRAIN_MS=15000;
export const stopHandoffPath=(directory,sid)=>{managedPath(directory,sid);return path.join(directory,'terminal-writes','stop-'+sid+'.json');};
export async function readStopHandoff(directory,sid,b){const j=await readJson(stopHandoffPath(directory,sid));if(!j)return b;b??=await readJson(managedPath(directory,sid));return b&&j.v===1&&j.binding?.agentId===b.agentId&&j.binding.runId===b.runId&&j.binding.epoch===b.epoch?j.binding:b;}
`;
owner=owner.replace('export class ManagedOwner{',helpers.replaceAll('\n','\r\n')+'export class ManagedOwner{');
owner=owner.replace('this.stopRetries=new Map();','this.stopRetries=new Map();this.stopJobs=new Map();this.handoffSeen=new Set();');
const drain=` async drain(){
  this.draining=true;let takeoverDone=false;this.takeover.close().then(()=>takeoverDone=true,e=>{takeoverDone=true;this.log('managed-drain-takeover-error',{error:String(e)});});
  const end=Date.now()+STOP_DRAIN_MS;
  while((this.stops.size||!takeoverDone)&&Date.now()<end){this.retryStops();await Promise.race([...this.stops.values(),new Promise(r=>setTimeout(r,100))]);}
  this.closed=true;const pending=[...this.stopJobs.values()];
  if(pending.length){this.log('managed-stop-drain-deadline',{pending:pending.length,limitMs:STOP_DRAIN_MS});await Promise.race([Promise.all(pending.map(e=>e.handoff('协调器关闭，停止记录尚未完成'))),new Promise(r=>setTimeout(r,1000))]);}
 }
`;
owner=owner.replace(/^ async drain\(\).*\r?\n/m,drain.replaceAll('\n','\r\n'));
const body=` scheduleStop(client,b,terminals,state,save,intent,file,deactivate=true){
  const sid=b.acpSessionId;if(this.stops.has(sid)||this.closed)return;this.stopContext={client,terminals};
  const recoveryPending=!!b.recoveryStart||b.recoveryRestart?.status==='pending';delete b.recoveryStart;
  if(b.recoveryRestart?.status==='pending'){b.recoveryRestart.status='failed';b.recoveryRestart.error='Recovery startup interrupted by stop';}
  const controller=new AbortController(),journal=stopHandoffPath(this.directory,sid),leaseBusy=e=>e?.message==='Terminal write lease busy';
  const persistStop=()=>withTerminalLease(this.directory,'recovery-'+sid,async()=>{if(entry.finished||this.closed)return;const current=await readJson(file);if(current?.runId===b.runId&&!current.recoveryRestart&&b.recoveryRestart?.status!=='failed')delete b.recoveryRestart;await this.persist(file,b);},{signal:controller.signal});
  let resolve,prepared=!recoveryPending,stopFinished=false,actualStopped=false,needsSave=false,terminalAt,phase='receipt';
  const finish=()=>{entry.finished=true;this.stopRetries.delete(sid);this.stopJobs.delete(sid);this.stops.delete(sid);resolve();};
  const failure=error=>{b.state='close-timeout';b.error='退出失败：'+error;b.notice={id:randomUUID(),operationId:!deactivate?intent.restartRequest:undefined,text:b.error};};
  const entry={nextAt:0,attempt:0,finished:false,handoff:reason=>{
   if(entry.ending)return entry.ending;controller.abort(Error(reason));
   entry.ending=(async()=>{if(actualStopped){b.state='archived';b.nativeArchived=deactivate;b.terminalAt=terminalAt;b.lastActivation=intent.activateRequest;b.notice={id:randomUUID(),kind:'stop-persist-failed',text:'终端已停止，记录收尾失败：'+reason+'；待下一代协调器接手。'};}else failure(reason);
    try{await atomicJson(journal,{v:1,binding:{...b},intent:{...intent},deactivate,stopped:actualStopped,attempts:entry.attempt,reason,at:new Date().toISOString()});this.handoffSeen.add(journal);this.log('managed-stop-handoff',{sessionId:sid,runId:b.runId,state:b.state,journal,reason});}catch(e){this.log('managed-stop-handoff-error',{sessionId:sid,error:String(e)});}finally{finish();}
   })();return entry.ending;
  },run:()=>{
   entry.active=attempt().catch(async e=>{if(entry.ending||entry.finished)return;const eligible=leaseBusy(e)||actualStopped;
    if(!eligible||entry.attempt>=STOP_RETRY_LIMIT||this.closed){await entry.handoff(String(e));return;}
    entry.nextAt=this.now()+STOP_RETRY_MS;this.stopRetries.set(sid,entry);this.log('managed-stop-retry',{sessionId:sid,runId:b.runId,phase,attempt:++entry.attempt,retryMs:STOP_RETRY_MS,error:String(e)});
   });
  }};
  const attempt=async()=>{
   if(this.draining&&!stopFinished){await entry.handoff('协调器关闭，停止尚未完成');return;}
   if(!prepared){phase='receipt';try{await persistStop();}catch(e){if(entry.ending||entry.finished)return;this.log('managed-stop-receipt-deferred',{sessionId:sid,runId:b.runId,error:String(e)});if(b.terminalId)beginArchive(this.directory,b.terminalId,b.runId);}prepared=true;}
   if(entry.ending||entry.finished||this.closed)return;
   if(!stopFinished){
    if(this.draining){await entry.handoff('协调器关闭，停止尚未完成');return;}
    phase='stop';try{const current=this.stopContext;if(!current?.client)throw Error('Current client unavailable');await this.stop(current.client,b,current.terminals,{explicitRestart:!deactivate&&intent.restartExplicit===true,operationId:!deactivate?intent.restartRequest:undefined,signal:controller.signal});}
    catch(e){if(entry.ending||entry.finished)return;if(leaseBusy(e))throw e;failure(e.message??String(e));this.log('managed-stop-error',{sessionId:sid,error:b.error});}
    if(entry.ending||entry.finished||this.closed)return;stopFinished=true;actualStopped=b.state==='archived';terminalAt=new Date().toISOString();
    if(b.state==='close-timeout'&&!b.notice)b.notice={id:randomUUID(),operationId:!deactivate?intent.restartRequest:undefined,text:b.error??'退出失败，请检查终端'};
   }
   phase='finalize';if(actualStopped){cleanupInteractions(this.directory,b.runId);b.nativeArchived=deactivate;b.terminalAt=terminalAt;b.lastActivation=intent.activateRequest;if(needsSave){await save();needsSave=false;}await this.archiveBinding(b,state,async()=>{needsSave=true;await save();needsSave=false;});}
   phase='persist';await persistStop();if(entry.ending||entry.finished||this.closed)return;
   phase='deactivate';const current=await readJson(path.join(this.directory,'intents',sid+'.json'));if(actualStopped&&deactivate&&current&&current.activateRequest===intent.activateRequest&&current.resumeRequest===intent.resumeRequest)await this.deactivate(intent);
   try{await fs.unlink(journal);}catch(e){if(e.code!=='ENOENT')throw e;}finish();
  };
  const task=new Promise(done=>resolve=done);this.stops.set(sid,task);this.stopJobs.set(sid,entry);entry.run();
 }
 retryStops(client,terminals){if(client)this.stopContext={client,terminals};for(const [sid,entry]of this.stopRetries){if(this.now()<entry.nextAt)continue;this.stopRetries.delete(sid);this.log('managed-stop-retry-attempt',{sessionId:sid,attempt:entry.attempt});entry.run();}}
 async recoverStops(terminals,state,save){
  const dir=path.join(this.directory,'terminal-writes');let names;try{names=await fs.readdir(dir);}catch(e){if(e.code==='ENOENT')return;throw e;}
  for(const name of names.filter(n=>/^stop-terminal-[a-zA-Z0-9-]+\\.json$/.test(n)).slice(0,32)){
   const journal=path.join(dir,name);if(this.handoffSeen.has(journal))continue;this.handoffSeen.add(journal);
   try{const j=await readJson(journal),b=j?.binding;if(j?.v!==1||!b)throw Error('Invalid stop handoff');const file=managedPath(this.directory,b.acpSessionId);
    await withTerminalLease(this.directory,'recovery-'+b.acpSessionId,async()=>{const current=await readJson(file);if(!current||current.runId!==b.runId||current.epoch!==b.epoch||current.agentId!==b.agentId){await fs.unlink(journal);return;}
     if(!j.stopped&&!terminals.some(t=>t.id===b.terminalId)){b.state='archived';b.nativeArchived=j.deactivate;b.terminalAt=new Date().toISOString();b.lastActivation=j.intent.activateRequest;b.notice=null;b.error=null;}
     if(current.runId===b.runId&&!current.recoveryRestart&&b.recoveryRestart?.status!=='failed')delete b.recoveryRestart;
     if(b.state==='archived')await this.archiveBinding(b,state,save);await this.persist(file,b);const intent=await readJson(path.join(this.directory,'intents',b.acpSessionId+'.json'));if(b.state==='archived'&&j.deactivate&&intent?.activateRequest===j.intent.activateRequest&&intent?.resumeRequest===j.intent.resumeRequest)await this.deactivate(j.intent);await fs.unlink(journal);this.log('managed-stop-handoff-applied',{sessionId:b.acpSessionId,runId:b.runId,state:b.state});
    },{waitMs:0});
   }catch(e){this.log('managed-stop-handoff-pending',{journal,error:String(e)});}
  }
 }
`;
const start=owner.indexOf(' scheduleStop('),end=owner.indexOf(' async cleanup(',start);owner=owner.slice(0,start)+body.replaceAll('\n','\r\n')+owner.slice(end);
owner=owner.replace('  this.retryStops();\r\n','  this.stopContext={client,terminals};this.retryStops(client,terminals);await this.recoverStops(terminals,state,save);\r\n');
const ts=owner.indexOf(' async tick('),te=owner.indexOf(' async tickBinding(',ts);let tick=owner.slice(ts,te);tick=tick.replace('let b=await readJson(file);','let b=await readStopHandoff(this.directory,intent.acpSessionId,await readJson(file));').replace('b=await readJson(file);','b=await readStopHandoff(this.directory,intent.acpSessionId,await readJson(file));');owner=owner.slice(0,ts)+tick+owner.slice(te);
owner=owner.replace('async stop(client,b,terminals,{explicitRestart=false,operationId}={})','async stop(client,b,terminals,{explicitRestart=false,operationId,signal}={})');
owner=owner.replace("await pending.close();});}","await pending.close();},{signal});}");
owner=owner.replace('try{while(this.now()<end){','try{while(this.now()<end){if(signal?.aborted)throw signal.reason;');
owner=owner.replace('return f;});','return f;},{signal});');
const lines=owner.split(/(?<=\n)/);for(let i=0;i<lines.length;i++)if(lines[i].includes('const closeHidden=()=>withTerminalLease'))lines[i]=lines[i].replace('});});','});},{signal});');owner=lines.join('');
fs.writeFileSync(path.join(root,'managed-owner.mjs'),owner);
let lease=fs.readFileSync(path.join(root,'terminal-lease.mjs'),'utf8');lease=lease.replace('{waitMs=12000}={}','$SIGNAL_OPTIONS$').replace('$SIGNAL_OPTIONS$','{waitMs=12000,signal}={}').replace('while(!handle){try{','while(!handle){if(signal?.aborted)throw signal.reason;try{').replace('try{return await work();}','try{if(signal?.aborted)throw signal.reason;return await work();}');fs.writeFileSync(path.join(root,'terminal-lease.mjs'),lease);
let bridge=fs.readFileSync(path.join(root,'managed-bridge.mjs'),'utf8');bridge=bridge.replace('managedPath,readJson','managedPath,readJson,readStopHandoff');bridge=bridge.replace('if(this.unbound||!this.intent?.agentId)return null;','if(this.unbound||!this.intent?.agentId)return null;const handoff=await readStopHandoff(this.directory,this.sid);').replace('if(Date.now()-(this.lastTouch??0)>10000)','if(!handoff&&Date.now()-(this.lastTouch??0)>10000)').replace('this.committed=true;await this.save();','this.committed=true;if(!handoff)await this.save();').replace('  return b;\n','  return readStopHandoff(this.directory,this.sid,b);\n');fs.writeFileSync(path.join(root,'managed-bridge.mjs'),bridge);
