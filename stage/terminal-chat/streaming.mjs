import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
export const streamMaxBytes=5*1024*1024;
export function streamFile(directory,terminalId,runId){return path.join(directory,'streams',terminalId+(runId?'.'+runId:'')+'.ndjson');}
export async function appendStream(directory,terminalId,runId,row){
 const dir=path.join(directory,'streams');await fs.promises.mkdir(dir,{recursive:true});const file=streamFile(directory,terminalId,runId);
 try{const st=await fs.promises.stat(file);if(st.size>streamMaxBytes){const old=file+'.1';await fs.promises.unlink(old).catch(()=>{});await fs.promises.rename(file,old);}}catch(e){if(e.code!=='ENOENT')throw e;}
 await fs.promises.appendFile(file,JSON.stringify(row)+'\n');
}
export class Streaming{
 constructor({directory,terminalId,runId,emit,activity,log=()=>{}}){Object.assign(this,{directory,terminalId,runId,emit,activity,log});const perRun=streamFile(directory,terminalId,runId),legacy=path.join(directory,'streams',terminalId+'.ndjson');this.file=fs.existsSync(perRun)||!fs.existsSync(legacy)?perRun:legacy;this.mapFile=path.join(directory,'streams','mapping-'+(runId??terminalId)+'.json');this.offset=undefined;this.identity=null;this.messages=new Map();this.suppressed=new Set();this.resume=0;
  try{const raw=JSON.parse(fs.readFileSync(this.mapFile,'utf8'));if(raw&&raw.v===2&&raw.mapping){this.mapping=raw.mapping;this.resumeIdentity=raw.identity;this.resume=Number.isFinite(raw.pendingStart)?raw.pendingStart:Number.isFinite(raw.checkpoint)?raw.checkpoint:0;}else this.mapping=raw??{};}catch(e){if(e.code!=='ENOENT')throw e;this.mapping={};}
  this.done=new Set();this.transcripts=new Map();this.turns=new Map();this.lifecycle=[];
 }
 rebind({terminalId,runId}){this.save();Object.assign(this,{terminalId,runId,file:streamFile(this.directory,terminalId,runId),mapFile:path.join(this.directory,'streams','mapping-'+runId+'.json'),offset:undefined,identity:null,resumeIdentity:null,resume:0});for(const m of this.messages.values())m.startOffset=0;this.save();}
 save(){fs.mkdirSync(path.dirname(this.mapFile),{recursive:true});const checkpoint=this.offset??this.resume??0;const pending=[...this.messages.values()].filter(m=>!m.confirmed).map(m=>m.startOffset).filter(Number.isFinite);const pendingStart=pending.length?Math.min(...pending):checkpoint;const tmp=this.mapFile+'.'+randomUUID()+'.tmp';fs.writeFileSync(tmp,JSON.stringify({v:2,mapping:this.mapping,checkpoint,pendingStart,identity:this.identity??this.resumeIdentity}));try{fs.renameSync(tmp,this.mapFile);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
 finishReplay(){for(const m of this.messages.values())if(m.replay){m.replay=false;if(!m.confirmed)this.update(m,m.replayed);}}
 hasPending(){return [...this.messages.values()].some(m=>!m.confirmed&&!m.failed&&(m.final===null||m.next<=m.final));}
 drainLifecycle(){
  for(const {event,scope} of this.lifecycle){
   if(event.hook_event_name!=='StopFailure'||event.turn_id&&scope?.turnId&&event.turn_id!==scope.turnId)continue;
   for(const m of this.messages.values())if(!m.confirmed&&m.submissionEpoch===scope?.epoch)m.failed=true;
  }
  if(this.hasPending())return;
  const events=this.lifecycle;
  this.lifecycle=[];
  for(const {event,scope} of events)this.activity.hook(event,scope);
 }
 recoveryActivity(){
  let latest;
  for(const file of [this.file+'.1',this.file]){
   let source;try{source=fs.readFileSync(file,'utf8');}catch(error){if(error.code==='ENOENT')continue;throw error;}
   for(const line of source.split('\n')){
    if(!line)continue;
    let event;try{event=JSON.parse(line);}catch{continue;}
    if(event.runId!==this.runId||!['UserPromptSubmit','Stop','StopFailure'].includes(event.hook_event_name))continue;
    latest={at:event.receivedAt??0,pending:event.hook_event_name==='UserPromptSubmit',turnId:'recovered-hook-'+this.runId+'-'+event.receivedAt};
   }
  }
  return latest;
 }
 update(m,text){if(text)this.emit({sessionUpdate:'agent_message_chunk',messageId:'stream-'+m.key,content:{type:'text',text}});m.emitted+=text;}
 process(line,lineOffset,replay){
  let e;try{e=JSON.parse(line);}catch{this.log.count?.('stream-bad-line','parse',{bytes:Buffer.byteLength(line)});return;}
  if(!e||typeof e!=='object'||e.runId!==this.runId)return;
  if(!replay){
   if(['Stop','StopFailure'].includes(e.hook_event_name))this.lifecycle.push({event:e,scope:this.activity.terminalHookScope?.()});
   else this.activity.hook(e);
  }
  if(e.hook_event_name!=='MessageDisplay')return;
  const key=e.session_id+':'+e.turn_id+':'+e.message_id;
  if(this.done.has(key))return;
  let m=this.messages.get(key);if(!m){m={key,turnId:e.turn_id,messageId:e.message_id,sessionId:e.session_id,submissionEpoch:this.activity.submissionEpoch,firstAt:e.receivedAt,startOffset:lineOffset,chunks:new Map(),next:0,emitted:'',final:null,replay,replayed:''};this.messages.set(key,m);}
  if(m.chunks.has(e.index)){if(m.chunks.get(e.index)!==e.delta)this.log.count?.('stream-conflicting-batch',key+':'+e.index,{index:e.index});return;}
  m.chunks.set(e.index,e.delta);if(e.final)m.final=e.index;
  while(m.chunks.has(m.next)){const delta=m.chunks.get(m.next);m.chunks.delete(m.next);m.next++;if(!m.confirmed){
   // A canonical transcript can be published before its display hook arrives.
   // Only an unoccupied, unique compatible record in the current transcript
   // turn may consume that late stream. Never replay already published text.
   if(!m.emitted&&!m.replayed&&delta.trim()){
    const used=new Set(Object.keys(this.mapping)),candidates=[...this.transcripts.values()].filter(r=>r.sessionId===m.sessionId&&!used.has(r.id)&&(!r.turnId||r.turnId===m.turnId));
    const exact=candidates.filter(r=>r.value===delta),prefix=candidates.filter(r=>r.value.startsWith(delta)),matches=exact.length?exact:prefix;
    if(matches.length===1){this.mapping[matches[0].id]=key;this.done.add(key);this.messages.delete(key);this.save();return;}
   }
   if(m.replay)m.replayed+=delta;else this.update(m,delta);
  }}
 }
 scanFile(file,start,replay){
  let st;try{st=fs.statSync(file);}catch(e){if(e.code==='ENOENT')return start;throw e;}
  if(st.size<=start)return start;
  const fd=fs.openSync(file,'r'),bytes=Buffer.alloc(st.size-start);let length;
  try{length=fs.readSync(fd,bytes,0,bytes.length,start);}finally{fs.closeSync(fd);}
  const end=bytes.subarray(0,length).lastIndexOf(10);if(end<0)return start;
  const lines=bytes.subarray(0,end).toString('utf8').split('\n');let pos=start;
  for(const line of lines){this.process(line,pos,replay);pos+=Buffer.byteLength(line)+1;}
  return pos;
 }
 poll({replay=false}={}){
  let st;try{st=fs.statSync(this.file);}catch(e){if(e.code==='ENOENT')return;throw e;}
  const size=st.size,identity=[st.dev,st.ino,st.birthtimeMs].join(':');
  if(this.offset===undefined){
   // Offsets belong to a file generation. Older checkpoints have no identity;
   // when a rotated sibling exists, conservatively replay from a whole line.
   const rotated=this.resumeIdentity?this.resumeIdentity!==identity:fs.existsSync(this.file+'.1');
   this.offset=rotated||this.resume>size?0:Math.max(0,this.resume??0);
   if(this.offset>0){const fd=fs.openSync(this.file,'r'),byte=Buffer.alloc(1);try{fs.readSync(fd,byte,0,1,this.offset-1);}finally{fs.closeSync(fd);}if(byte[0]!==10)this.offset=0;}
   this.identity=identity;this.checkpoint=this.offset;
  }
  if(size<this.offset||(this.identity&&identity!==this.identity)){
   this.log.count?.('stream-reset',identity!==this.identity?'rotated':'truncated',{offset:this.offset,size});
   // Rotation moves the previously polled file to .1. Read only the tail that
   // arrived after the last poll before starting over on the new current file.
   const old=this.file+'.1';try{const oldStat=fs.statSync(old);if(oldStat.size>this.offset)this.scanFile(old,this.offset,false);}catch(e){if(e.code!=='ENOENT')this.log.count?.('stream-rotate-tail-error',String(e.code??e.message));}
   for(const m of this.messages.values())m.startOffset=0;
   this.offset=0;
  }
  this.identity=identity;
  if(size<=this.offset)return;
  this.offset=this.scanFile(this.file,this.offset,replay);
 }
 transcript(r){
  if(!r.isSidechain&&(r.type==='user'&&!(Array.isArray(r.message?.content)&&r.message.content.every(b=>b.type==='tool_result'))||r.type==='attachment'&&r.attachment?.type==='queued_command'&&r.attachment?.origin?.kind==='human')){this.transcripts.clear();this.transcriptTurn=r.uuid??r.id;return false;}
  if(r.type!=='assistant'||r.isSidechain)return false;const blocks=r.message?.content;if(!Array.isArray(blocks))return false;const value=blocks.filter(b=>b.type==='text').map(b=>b.text??'').join('');if(!value)return false;
  const id=r.uuid??r.id,known=this.mapping[id];
  if(known&&this.done.has(known))return true;
  let m=known?this.messages.get(known):undefined;
  if(!m){const used=new Set(Object.values(this.mapping)),turn=r.turn_id??r.turnId??this.turns.get(this.transcriptTurn),candidates=[...this.messages.values()].filter(m=>m.sessionId===r.sessionId&&!used.has(m.key)&&(!turn||m.turnId===turn));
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
