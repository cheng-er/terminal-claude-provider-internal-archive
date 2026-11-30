import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
export const streamMaxBytes=5*1024*1024;
export function streamFile(directory,terminalId,runId){return path.join(directory,'streams',terminalId+(runId?'.'+runId:'')+'.ndjson');}
const windowsStreamContention=new Set(['EPERM','EACCES','EBUSY']);
const streamContention=error=>process.platform==='win32'&&windowsStreamContention.has(error.code);
const streamBackoff=()=>new Promise(resolve=>setTimeout(resolve,10));
async function retryStreamContention(work){
 for(let attempt=0;;attempt++){
  try{return work();}
  catch(error){if(!streamContention(error)||attempt>=8)throw error;await streamBackoff();}
 }
}
function unlinkStreamLock(file){
 try{fs.unlinkSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}
}
function streamLockOwner(file){
 try{
  const owner=JSON.parse(fs.readFileSync(file,'utf8'));
  if(Number.isInteger(owner?.pid)&&owner.pid>0&&typeof owner.token==='string'&&/^[a-zA-Z0-9_-]+$/.test(owner.token))return owner;
 }catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
}
function staleStreamLock(file){
 const stat=fs.statSync(file,{bigint:true,throwIfNoEntry:false});
 if(stat?.isFile()&&Date.now()-Number(stat.mtimeNs/1000000n)>15000)return [stat.dev,stat.ino,stat.birthtimeNs,stat.mtimeNs,stat.size].join('-');
}
function releaseStreamLock(file,token){
 if(streamLockOwner(file)?.token===token)unlinkStreamLock(file);
}
function streamOwnerDead(owner){
 if(!owner)return false;
 try{process.kill(owner.pid,0);}catch(error){if(error.code==='ESRCH')return true;if(error.code!=='EPERM')throw error;}
 return false;
}
async function claimStreamLock(lock,ticket,base,token){
 try{
  try{fs.linkSync(ticket,lock);return true;}catch(error){if(error.code!=='EEXIST')throw error;}
  const owner=streamLockOwner(lock),stale=owner?undefined:staleStreamLock(lock);
  if(stale||streamOwnerDead(owner)){
   const recovery=base+(stale?'.reap-corrupt-'+stale:'.reap-'+owner.token);
   if(await claimStreamLock(recovery,ticket,base,token)){
    try{
     const current=streamLockOwner(lock);
     if(owner?current?.token===owner.token:!current&&staleStreamLock(lock)===stale)unlinkStreamLock(lock);
    }finally{await retryStreamContention(()=>releaseStreamLock(recovery,token));}
   }
  }
 }catch(error){if(!streamContention(error))throw error;}
 return false;
}
export async function appendStream(directory,terminalId,runId,row){
 const file=streamFile(directory,terminalId,runId),lock=file+'.write.lock';
 const token=randomUUID(),ticket=lock+'.'+token,deadline=performance.now()+12000;
 await fs.promises.mkdir(path.dirname(file),{recursive:true});
 let acquired=false,failed=false;
 try{
  fs.writeFileSync(ticket,JSON.stringify({pid:process.pid,token}),{flag:'wx'});
  while(!(acquired=await claimStreamLock(lock,ticket,lock,token))){
   if(performance.now()>=deadline)throw Error('Stream write lock busy');
   await streamBackoff();
  }
  const stat=await retryStreamContention(()=>fs.statSync(file,{throwIfNoEntry:false}));
  if(stat?.size>streamMaxBytes)await retryStreamContention(()=>fs.renameSync(file,file+'.1'));
  fs.appendFileSync(file,JSON.stringify(row)+'\n');
 }catch(error){failed=true;throw error;}
 finally{
  let cleanupError;
  if(acquired)try{await retryStreamContention(()=>releaseStreamLock(lock,token));}catch(error){cleanupError=error;}
  try{await retryStreamContention(()=>unlinkStreamLock(ticket));}catch(error){cleanupError??=error;}
  if(cleanupError&&!failed)throw cleanupError;
 }
}
function readStream(file,read){
 let fd;
 try{fd=fs.openSync(file,'r');}catch(error){if(error.code==='ENOENT')return;throw error;}
 try{
  const {size,dev,ino,birthtimeMs}=fs.fstatSync(fd);
  return read({fd,size,identity:[dev,ino,birthtimeMs].join(':')});
 }finally{fs.closeSync(fd);}
}
function scanRows({fd,size},start,consume){
 if(size<=start)return start;
 const bytes=Buffer.alloc(Math.min(size-start,65536));
 let pos=start,lineStart=start,parts=[];
 while(pos<size){
  const count=fs.readSync(fd,bytes,0,Math.min(bytes.length,size-pos),pos);
  if(!count)break;
  let from=0;
  for(let end=bytes.indexOf(10,from);end>=0&&end<count;end=bytes.indexOf(10,from)){
   const tail=bytes.subarray(from,end);
   const line=parts.length?Buffer.concat([...parts,tail]):tail;
   consume(line.toString('utf8'),lineStart);
   lineStart=pos+end+1;from=end+1;parts=[];
  }
  if(from<count)parts.push(Buffer.from(bytes.subarray(from,count)));
  pos+=count;
 }
 return lineStart;
}
function lineBoundary(fd,start){
 if(start===0)return true;
 const byte=Buffer.alloc(1);
 return fs.readSync(fd,byte,0,1,start-1)===1&&byte[0]===10;
}
export class Streaming{
 constructor({directory,terminalId,runId,emit,activity,log=()=>{}}){Object.assign(this,{directory,terminalId,runId,emit,activity,log});const perRun=streamFile(directory,terminalId,runId),legacy=path.join(directory,'streams',terminalId+'.ndjson');this.file=fs.existsSync(perRun)||fs.existsSync(perRun+'.1')||(!fs.existsSync(legacy)&&!fs.existsSync(legacy+'.1'))?perRun:legacy;this.mapFile=path.join(directory,'streams','mapping-'+(runId??terminalId)+'.json');this.offset=undefined;this.identity=null;this.messages=new Map();this.suppressed=new Set();this.resume=0;
  try{const raw=JSON.parse(fs.readFileSync(this.mapFile,'utf8'));if(raw&&raw.v===2&&raw.mapping){this.mapping=raw.mapping;this.resumeIdentity=raw.identity;this.resume=Number.isFinite(raw.pendingStart)?raw.pendingStart:Number.isFinite(raw.checkpoint)?raw.checkpoint:0;}else this.mapping=raw??{};}catch(e){if(e.code!=='ENOENT')throw e;this.mapping={};}
  this.done=new Set();this.transcripts=new Map();this.turns=new Map();this.lifecycle=[];
 }
 rebind({terminalId,runId}){this.save();Object.assign(this,{terminalId,runId,file:streamFile(this.directory,terminalId,runId),mapFile:path.join(this.directory,'streams','mapping-'+runId+'.json'),offset:undefined,identity:null,resumeIdentity:null,resume:0});for(const m of this.messages.values())m.startOffset=0;this.save();}
 save(){fs.mkdirSync(path.dirname(this.mapFile),{recursive:true});const checkpoint=this.offset??this.resume??0;const pending=[...this.messages.values()].filter(m=>!m.confirmed).map(m=>m.startOffset).filter(Number.isFinite);const pendingStart=pending.length?Math.min(...pending):checkpoint;const tmp=this.mapFile+'.'+randomUUID()+'.tmp';fs.writeFileSync(tmp,JSON.stringify({v:2,mapping:this.mapping,checkpoint,pendingStart,identity:this.identity??this.resumeIdentity}));try{fs.renameSync(tmp,this.mapFile);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
 finishReplay(){for(const m of this.messages.values())if(m.replay){m.replay=false;if(!m.confirmed)this.update(m,m.replayed);}}
 hasPending(scope,event){
  return [...this.messages.values()].some(m=>!m.confirmed&&!m.failed&&(m.final===null||m.next<=m.final)&&(!event||this.sameScope(m,scope,event)));
 }
 sameScope(message,scope,event){
  const turnId=event.turn_id??scope?.turnId;
  return !message.historical&&!message.agentScoped&&message.scope?.epoch===scope?.epoch&&
   message.scope?.target===scope?.target&&message.scope?.submission===scope?.submission&&(!turnId||message.turnId===turnId);
 }
 drainLifecycle(){
  this.lifecycle=this.lifecycle.filter(({event,scope,pendingUntil})=>{
   const failure=event.hook_event_name==='StopFailure';
   if(failure||performance.now()>=pendingUntil){
    for(const message of this.messages.values())if(!message.confirmed&&this.sameScope(message,scope,event))message.failed=true;
   }
   if(!failure&&this.hasPending(scope,event))return true;
   this.activity.hook(event,scope);
   return false;
  });
 }
 recoveryActivity(){
  let latest;
  for(const file of [this.file+'.1',this.file])readStream(file,stream=>{
   const start=Math.max(0,stream.size-streamMaxBytes);
   const complete=lineBoundary(stream.fd,start);
   scanRows(stream,start,(line,offset)=>{
    if(offset===start&&!complete)return;
    let event;try{event=JSON.parse(line);}catch{return;}
    if(event?.runId!==this.runId||event.agent_id||event.agent_type||!['UserPromptSubmit','Stop','StopFailure'].includes(event.hook_event_name))return;
    latest={at:event.receivedAt??0,pending:event.hook_event_name==='UserPromptSubmit',turnId:'recovered-hook-'+this.runId+'-'+event.receivedAt};
   });
  });
  return latest;
 }
 update(m,text){if(text)this.emit({sessionUpdate:'agent_message_chunk',messageId:'stream-'+m.key,content:{type:'text',text}});m.emitted+=text;}
 process(line,lineOffset,replay){
  let e;try{e=JSON.parse(line);}catch{this.log.count?.('stream-bad-line','parse',{bytes:Buffer.byteLength(line)});return;}
  if(!e||typeof e!=='object'||e.runId!==this.runId)return;
  if(!replay){
   if(['Stop','StopFailure'].includes(e.hook_event_name)){
    if(!e.agent_id&&!e.agent_type)this.lifecycle.push({event:e,scope:this.activity.terminalHookScope?.(),pendingUntil:performance.now()+1000});
   }else if(e.hook_event_name!=='SubagentStop'&&!e.agent_id&&!e.agent_type)this.activity.hook(e);
  }
  if(e.hook_event_name!=='MessageDisplay')return;
  const agentScoped=!!(e.agent_id||e.agent_type),key=e.session_id+':'+e.turn_id+':'+e.message_id+(agentScoped?':'+(e.agent_id??e.agent_type):'');
  if(this.done.has(key))return;
  let m=this.messages.get(key);if(!m){m={key,turnId:e.turn_id,messageId:e.message_id,sessionId:e.session_id,scope:this.activity.terminalHookScope?.(),agentScoped,historical:replay,firstAt:e.receivedAt,startOffset:lineOffset,chunks:new Map(),next:0,emitted:'',final:null,replay,replayed:''};this.messages.set(key,m);}
  if(m.chunks.has(e.index)){if(m.chunks.get(e.index)!==e.delta)this.log.count?.('stream-conflicting-batch',key+':'+e.index,{index:e.index});return;}
  m.chunks.set(e.index,e.delta);if(e.final)m.final=e.index;
  while(m.chunks.has(m.next)){const delta=m.chunks.get(m.next);m.chunks.delete(m.next);m.next++;if(!m.confirmed){
   // A canonical transcript can be published before its display hook arrives.
   // Only an unoccupied, unique compatible record in the current transcript
   // turn may consume that late stream. Never replay already published text.
   if(!m.agentScoped&&!m.emitted&&!m.replayed&&delta.trim()){
    const used=new Set(Object.keys(this.mapping)),candidates=[...this.transcripts.values()].filter(r=>r.sessionId===m.sessionId&&!used.has(r.id)&&(!r.turnId||r.turnId===m.turnId));
    const exact=candidates.filter(r=>r.value===delta),prefix=candidates.filter(r=>r.value.startsWith(delta)),matches=exact.length?exact:prefix;
    if(matches.length===1){this.mapping[matches[0].id]=key;this.done.add(key);this.messages.delete(key);this.save();return;}
   }
   if(m.replay)m.replayed+=delta;else this.update(m,delta);
  }}
 }
 scanFile(file,start,replay){
  const scan=stream=>scanRows(stream,start,(line,offset)=>this.process(line,offset,replay));
  return typeof file==='string'?readStream(file,scan)??start:scan(file);
 }
 poll({replay=false}={}){
  const read=(stream,allowLegacyResume=false)=>{
   const identity=this.identity??this.resumeIdentity,start=this.offset??this.resume;
   const sameGeneration=identity===stream.identity||!identity&&allowLegacyResume;
   const offset=sameGeneration&&start<=stream.size&&lineBoundary(stream.fd,start)?start:0;
   if(identity!==stream.identity||start>stream.size){for(const m of this.messages.values())m.startOffset=0;}
   this.identity=stream.identity;
   this.offset=this.scanFile(stream,offset,replay);
  };
  const current=readStream(this.file,stream=>{
   const identity=this.identity??this.resumeIdentity;
   if(identity!==stream.identity)readStream(this.file+'.1',previous=>{
    if(previous.identity===identity||readStream(this.file,latest=>latest.identity===stream.identity))read(previous);
   });
   read(stream,true);
   return true;
  });
  if(!current)readStream(this.file+'.1',read);
 }
 transcript(r){
  if(!r.isSidechain&&(r.type==='user'&&!(Array.isArray(r.message?.content)&&r.message.content.every(b=>b.type==='tool_result'))||r.type==='attachment'&&r.attachment?.type==='queued_command'&&r.attachment?.origin?.kind==='human')){this.transcripts.clear();this.transcriptTurn=r.uuid??r.id;return false;}
  if(r.type!=='assistant'||r.isSidechain)return false;const blocks=r.message?.content;if(!Array.isArray(blocks))return false;const value=blocks.filter(b=>b.type==='text').map(b=>b.text??'').join('');if(!value)return false;
  const id=r.uuid??r.id,known=this.mapping[id];
  if(known&&this.done.has(known))return true;
  let m=known?this.messages.get(known):undefined;
  if(!m){const used=new Set(Object.values(this.mapping)),turn=r.turn_id??r.turnId??this.turns.get(this.transcriptTurn),candidates=[...this.messages.values()].filter(m=>!m.agentScoped&&m.sessionId===r.sessionId&&!used.has(m.key)&&(!turn||m.turnId===turn));
   // Prefer exact hook/transcript identity. Time alone cannot distinguish two
   // nearby replies, and used to discard the long reply after a short one.
   m=candidates.find(m=>m.messageId===r.message?.id||m.messageId===id);
   if(!m){const exact=candidates.filter(m=>(m.replay?m.replayed:m.emitted)===value);const compatible=exact.length?exact:candidates.filter(m=>{const streamed=m.replay?m.replayed:m.emitted;return streamed.trim().length>0&&value.startsWith(streamed);});if(compatible.length===1)m=compatible[0];}
  }
  if(!m){if(id){this.transcripts.set(id,{id,sessionId:r.sessionId,turnId:r.turn_id??r.turnId,value});while(this.transcripts.size>2000)this.transcripts.delete(this.transcripts.keys().next().value);}return false;}
  if(this.transcriptTurn){this.turns.set(this.transcriptTurn,m.turnId);while(this.turns.size>2000)this.turns.delete(this.turns.keys().next().value);}
  if(m.confirmed)return true;
  this.mapping[id]=m.key;const keys=Object.keys(this.mapping);if(keys.length>2000)for(const k of keys.slice(0,keys.length-2000))delete this.mapping[k];this.save();
  if(m.replay){this.update(m,value);m.replay=false;}
  else if(value.startsWith(m.emitted))this.update(m,value.slice(m.emitted.length));
  else{let firstDifference=0;while(firstDifference<Math.min(value.length,m.emitted.length)&&value[firstDifference]===m.emitted[firstDifference])firstDifference++;const details={count:1,streamLength:m.emitted.length,transcriptLength:value.length,firstDifference};if(this.log.count)this.log.count('stream-transcript-mismatch','non-prefix',details);else this.log('stream-transcript-mismatch',details);}
  m.confirmed=true;m.chunks.clear();this.done.add(m.key);this.messages.delete(m.key);this.suppressed.add(id);
  if(this.done.size>4000)this.done.delete(this.done.values().next().value);
  if(this.suppressed.size>4000)this.suppressed.delete(this.suppressed.values().next().value);
  return true;
 }
 suppress(rowId){return this.suppressed.has(rowId.replace(/:\d+$/,''));}
}
