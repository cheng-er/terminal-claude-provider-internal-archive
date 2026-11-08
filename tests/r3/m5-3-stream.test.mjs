import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {Streaming,streamFile} from '../../stage/terminal-chat/streaming.mjs';
test('78-character short reply followed by 3285-character reply never steals the next transcript',()=>{
 const directory=path.join(import.meta.dirname,'fixture','m5-3-stream-'+randomUUID());fs.mkdirSync(path.join(directory,'streams'),{recursive:true});
 const out=[],at=Date.now(),s=new Streaming({directory,terminalId:'t',runId:'run',emit:u=>out.push(u),activity:{hook(){}}});
 const short='s'.repeat(78),long='L'.repeat(3285),f=streamFile(directory,'t','run');
 fs.writeFileSync(f,[{message_id:'short',delta:short},{message_id:'long',delta:long.slice(0,78)}].map((e,i)=>JSON.stringify({hook_event_name:'MessageDisplay',session_id:'session',runId:'run',turn_id:'turn-'+i,index:0,final:true,receivedAt:at+i,...e})).join('\n')+'\n');s.poll();
 // Both hooks arrive before transcript tail catches up; the long transcript
 // can be read before the short record when a rotation boundary is involved.
 const record=(id,text)=>({type:'assistant',uuid:id,sessionId:'session',timestamp:new Date(at+20).toISOString(),message:{id,content:[{type:'text',text}]}});
 assert.equal(s.transcript(record('long',long)),true);assert.equal(s.transcript(record('short',short)),true);
 assert.equal(out.filter(u=>u.messageId.includes(':long')).map(u=>u.content.text).join(''),long);
 assert.equal(out.filter(u=>u.messageId.includes(':short')).map(u=>u.content.text).join(''),short);
});
for(const [hookLength,transcriptLength] of [[38,33],[32,28]])test(`${hookLength}/${transcriptLength} unrelated same-turn records cannot consume each other`,()=>{
 const directory=path.join(import.meta.dirname,'fixture','m5-3-stream-'+randomUUID());fs.mkdirSync(path.join(directory,'streams'),{recursive:true});
 const out=[],at=Date.now(),s=new Streaming({directory,terminalId:'t',runId:'run',emit:u=>out.push(u),activity:{hook(){}}});
 const first='A'.repeat(hookLength),second='B'.repeat(transcriptLength);
 fs.writeFileSync(streamFile(directory,'t','run'),JSON.stringify({hook_event_name:'MessageDisplay',session_id:'s',runId:'run',turn_id:'turn',message_id:'first',index:0,final:true,receivedAt:at,delta:first})+'\n');s.poll();
 const record=(id,text)=>({type:'assistant',uuid:id,sessionId:'s',timestamp:new Date(at+20).toISOString(),message:{id,content:[{type:'text',text}]}});
 assert.equal(s.transcript(record('second',second)),false); // reader publishes this distinct transcript normally.
 assert.equal(s.transcript(record('first',first)),true);
 assert.equal(out.map(u=>u.content.text).join(''),first);assert.equal(new Set(out.map(u=>u.messageId)).size,1);
});
