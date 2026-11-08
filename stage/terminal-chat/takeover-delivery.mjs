import fs from 'node:fs/promises';import path from 'node:path';
import {atomicJson} from './registration.mjs';import {withTerminalLease} from './terminal-lease.mjs';
const read=async file=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
export async function migrateDelivery(directory,{source,target,originalSource,mode,cancelQueued=false},assertCurrent=async()=>{}){
 const sources=[...new Map([source,originalSource].filter(Boolean).map(s=>[s.runId,s])).values()];
 const ids=[...new Set([...sources.map(s=>s.terminalId),target.terminalId])].sort();
 const lock=async i=>i===ids.length?work():withTerminalLease(directory,ids[i],()=>lock(i+1));
 async function work(){
  await assertCurrent();if(mode==='restore-in-place')return {cancelled:0};
  const file=s=>path.join(directory,'delivery',s.runId+'.json'),archive=s=>path.join(directory,'delivery-replay',s.runId+'.json');
  let dest=await read(file(target));if(dest&&(dest.runId!==target.runId||dest.terminalId!==target.terminalId))throw Error('目标队列身份无效');
  dest??={v:1,terminalId:target.terminalId,runId:target.runId,entries:[],recordMap:{},transcriptStarted:{},rate:{events:[],pausedUntil:0}};
  const replay=await read(archive(target))??{v:1,entries:[]},cancelled=new Set();
  const mergeEntries=(into,entries)=>{for(const e of entries??[]){const old=into.find(x=>x.id===e.id);if(old&&old.body&&e.body&&old.body!==e.body)throw Error('迁移消息编号内容冲突');if(!old)into.push(structuredClone(e));}};
  for(const s of sources){
   const old=await read(file(s)),past=await read(archive(s));if(old&&(old.terminalId!==s.terminalId||old.runId!==s.runId))throw Error('来源队列身份无效');
   if(old){mergeEntries(dest.entries,old.entries);for(const [uuid,id]of Object.entries(old.recordMap??{})){if(dest.recordMap[uuid]&&dest.recordMap[uuid]!==id)throw Error('迁移 transcript 映射冲突');dest.recordMap[uuid]=id;}dest.transcriptStarted={...old.transcriptStarted,...dest.transcriptStarted};}
   if(past)mergeEntries(replay.entries,past.entries);
  }
  const cancel=entries=>{for(const e of entries??[])if(e.state==='queued'&&cancelQueued){e.state='cancelled';e.reason='终端已重启，未送出的消息已取消，请重新发送';e.finishedAt=Date.now();e.cardSnapshot={sessionUpdate:'tool_call_update',toolCallId:'delivery-'+e.id,title:'送入终端 · 已取消',status:'completed',kind:'other',rawInput:{messageId:e.id,source:e.source},content:[{type:'content',content:{type:'text',text:e.reason}}]};cancelled.add(e.id);}};
  cancel(dest.entries);cancel(replay.entries);
  await atomicJson(file(target),dest);await atomicJson(archive(target),replay);
  // While a takeover gate is closed, old writers cannot persist. The transfer
  // marker keeps that fence in place after the durable takeover gate reopens.
  for(const s of sources){if(s.runId===target.runId)continue;const old=await read(file(s));if(old){cancel(old.entries);old.migratedTo={terminalId:target.terminalId,runId:target.runId};await atomicJson(file(s),old);}const past=await read(archive(s));if(past){cancel(past.entries);await atomicJson(archive(s),past);}await atomicJson(path.join(directory,'delivery-transfers',s.runId+'.json'),{source:s,target,preserveMessageIds:true});}
  await assertCurrent();return {cancelled:cancelled.size};
 }
 return lock(0);
}
