import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';import {TranscriptReader} from '../../stage/terminal-chat/plugin/server/reader.mjs';import {register} from '../../stage/terminal-chat/hook/register.mjs';import {freezeRegistration} from '../../stage/terminal-chat/registration.mjs';import {ManagedOwner,managedPath} from '../../stage/terminal-chat/managed-owner.mjs';import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {observeTranscript} from '../../stage/terminal-chat/registration.mjs';import {Streaming,appendStream} from '../../stage/terminal-chat/streaming.mjs';
const tmp=()=>fs.mkdtempSync(path.join(import.meta.dirname,'tmp/hotfix-'));
test('new startup lazy transcript: first message submits, waits for file then confirms from offset zero',async()=>{
 const dir=tmp(),file=dir+'/lazy.jsonl',writes=[],errors=[];let now=1000;
 const q=new DeliveryQueue({directory:dir,terminalId:'t',runId:'r',inspect:async()=>({ready:true,sessionId:'s',transcriptPath:file,awaitingTranscript:true}),write:async(_id,data)=>writes.push(data),emit(){},log:(e)=>errors.push(e),pause:async()=>{},now:()=>now,verifyMs:100});
 const e=q.enqueue({messageId:'one',prompt:[{type:'text',text:'first'}]})[0];clearTimeout(q.timer);q.timer=null;
 try{await q.step();assert.deepEqual(writes,['\x1b[200~first\x1b[201~','\r']);assert.equal(e.state,'verifying');assert.equal(e.startOffset,0);await q.step();assert(!errors.includes('delivery-verify-error'));fs.writeFileSync(file,JSON.stringify({type:'user',uuid:'receipt',sessionId:'s',message:{content:'first'}})+'\n');now+=10;await q.step();assert.equal(e.state,'delivered');}finally{await q.close();}
});
test('reader waits only for certified new file; auto tails after creation; disappearance stays an error',async()=>{
 const dir=tmp(),r=new TranscriptReader(),reg={sessionId:'s',transcriptPath:dir+'/new.jsonl',awaitingTranscript:true};
 try{assert.equal((await r.poll(reg)).waiting,true);fs.writeFileSync(reg.transcriptPath,JSON.stringify({type:'user',uuid:'u',sessionId:'s',message:{content:'hello'}})+'\n');assert.equal((await r.poll(reg)).records.length,1);fs.unlinkSync(reg.transcriptPath);await assert.rejects(r.poll(reg),{code:'ENOENT'});}finally{await r.close();}
 const old=new TranscriptReader();await assert.rejects(old.poll({...reg,awaitingTranscript:false}),{code:'ENOENT'});await old.close();
});
test('startup registration/frozen empty transcript remains an empty replay, never snapshotUnavailable',async()=>{
 const dir=tmp(),file=dir+'/empty.jsonl',env={PASEO_TERMINAL_ID:'t',PASEO_WORKSPACE_ID:'w',TERMINAL_MIRROR_REGISTRY:dir};
 assert((await register(JSON.stringify({hook_event_name:'SessionStart',source:'startup',session_id:'s',transcript_path:file,cwd:dir}),env)).written);
 const reg=JSON.parse(fs.readFileSync(dir+'/t.json'));assert.equal(reg.sessions[0].awaitingTranscript,true);const frozen=await freezeRegistration(reg);assert.equal(frozen.sessions[0].endOffset,0);assert.equal(frozen.sessions[0].snapshotUnavailable,undefined);const r=new TranscriptReader();try{assert.equal((await r.poll(frozen.sessions[0])).records.length,0);}finally{await r.close();}
});
test('resume source never certifies a missing old transcript',async()=>{
 const dir=tmp();await register(JSON.stringify({hook_event_name:'SessionStart',source:'resume',session_id:'s',transcript_path:dir+'/missing.jsonl',cwd:dir}),{PASEO_TERMINAL_ID:'t',PASEO_WORKSPACE_ID:'w',TERMINAL_MIRROR_REGISTRY:dir});const reg=JSON.parse(fs.readFileSync(dir+'/t.json'));assert(!reg.sessions[0].awaitingTranscript);const frozen=await freezeRegistration(reg);assert.equal(frozen.sessions[0].snapshotUnavailable,'ENOENT');
});
test('ordinary missing file and subsequent missing file cannot get another offset-zero submission',async()=>{
 const dir=tmp(),file=dir+'/absent.jsonl',writes=[];let pending=false;
 const q=new DeliveryQueue({directory:dir,terminalId:'t',runId:'r',inspect:async()=>({ready:true,sessionId:'s',transcriptPath:file,awaitingTranscript:pending}),write:async(_id,data)=>writes.push(data),emit(){},pause:async()=>{}});
 const enqueue=t=>{const e=q.enqueue({prompt:[{type:'text',text:t}]})[0];clearTimeout(q.timer);q.timer=null;return e;};const e=enqueue('first');
 try{await q.step();assert.match(q.state.entries.find(x=>x.state==='queued').reason,/会话记录尚未出现/);assert.equal(writes.length,0);pending=true;await q.step();assert.equal(writes.length,2);fs.writeFileSync(file,JSON.stringify({type:'user',uuid:'u',sessionId:'s',message:{content:'first'}})+'\n');await q.step();assert.equal(e.state,'delivered');fs.unlinkSync(file);enqueue('second');await q.step();assert.match(q.state.entries.find(x=>x.state==='queued').reason,/会话记录尚未出现/);assert.equal(writes.length,2);}finally{await q.close();}
});
test('observing the new transcript durably revokes missing-file allowance across reader restarts',async()=>{
 const dir=tmp(),file=dir+'/new.jsonl';await register(JSON.stringify({hook_event_name:'SessionStart',source:'startup',session_id:'s',transcript_path:file,cwd:dir}),{PASEO_TERMINAL_ID:'t',PASEO_WORKSPACE_ID:'w',TERMINAL_MIRROR_REGISTRY:dir});const reg=JSON.parse(fs.readFileSync(dir+'/t.json'));fs.writeFileSync(file,'');await observeTranscript(dir,reg,reg.sessions[0]);const updated=JSON.parse(fs.readFileSync(dir+'/t.json'));assert.equal(updated.sessions[0].awaitingTranscript,false);fs.unlinkSync(file);const reader=new TranscriptReader();await assert.rejects(reader.poll(updated.sessions[0]),{code:'ENOENT'});await reader.close();
});
test('streaming works before transcript creation and maps the later assistant receipt once',async()=>{
 const dir=tmp(),emitted=[],s=new Streaming({directory:dir,terminalId:'t',runId:'r',emit:u=>emitted.push(u),activity:{hook(){}}});s.poll();assert(!fs.existsSync(dir+'/transcript.jsonl'));
 await appendStream(dir,'t','r',{runId:'r',hook_event_name:'MessageDisplay',session_id:'s',turn_id:'turn',message_id:'m',index:0,delta:'hello',final:true,receivedAt:Date.now()});s.poll();assert.equal(emitted.at(-1).content.text,'hello');assert(s.transcript({type:'assistant',uuid:'receipt',sessionId:'s',timestamp:new Date().toISOString(),message:{content:[{type:'text',text:'hello'}]}}));assert.equal(emitted.length,1);assert.equal(s.mapping.receipt,'s:turn:m');
});
test('archive-before-first-prompt restarts without resume and explains; attempted prompt prevents reset',async()=>{
 const dir=tmp(),sid='terminal-'+randomUUID(),claudeSessionId=randomUUID(),file=managedPath(dir,sid);fs.mkdirSync(path.dirname(file),{recursive:true});const reg={terminalId:'t',runId:'old',managedAgentId:'a',managedSessionId:sid,sessionId:claudeSessionId,transcriptPath:dir+'/empty.jsonl',sessions:[{sessionId:claudeSessionId,transcriptPath:dir+'/empty.jsonl',awaitingTranscript:true}]};fs.writeFileSync(dir+'/t.json',JSON.stringify(reg));
 const o=new ManagedOwner({directory:dir,runtime:{claudePath:process.execPath},log(){}}),client={createTerminal:async()=>({terminal:{id:'new'}}),renameTerminal:async()=>({})},b={agentId:'a',acpSessionId:sid,terminalId:'t',runId:'old',claudeSessionId,cwd:dir,workspaceId:'w',epoch:1,pendingOptions:defaults()};await o.start(client,b,file);let job=JSON.parse(fs.readFileSync(dir+'/launch/'+b.runId+'.json'));assert(!job.args.includes('--resume'));assert(b.notice?.text.includes('第一条消息'));
 b.terminalId='t';b.runId='old';b.claudeSessionId=claudeSessionId;fs.mkdirSync(dir+'/delivery',{recursive:true});fs.writeFileSync(dir+'/delivery/old.json',JSON.stringify({entries:[{body:'attempted',state:'verifying',startOffset:0,sessionId:claudeSessionId}]}));await o.start(client,b,file);job=JSON.parse(fs.readFileSync(dir+'/launch/'+b.runId+'.json'));assert(job.args.includes('--resume'));
});
