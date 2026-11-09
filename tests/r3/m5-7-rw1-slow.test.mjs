import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
function fixture(t){
 t.mock.timers.enable({apis:['setTimeout']});const directory=path.join(import.meta.dirname,'fixture','rw1-slow-'+randomUUID());fs.mkdirSync(directory,{recursive:true});const file=path.join(directory,'fake.jsonl');fs.writeFileSync(file,'');let now=1000;const updates=[];
 const options={directory,terminalId:'t',runId:'r',now:()=>now,emit:u=>updates.push(u),inspect:async()=>({ready:true,sessionId:'s',transcriptPath:file}),write:async()=>{},pause:async()=>{}};
 const q=new DeliveryQueue(options);q.kick=()=>{};t.after(()=>q.close());const [e]=q.enqueue({messageId:'m',prompt:[{type:'text',text:'ordinary'}]});
 return {q,e,options,updates,advance:ms=>now+=ms,record:()=>{const r={type:'user',uuid:randomUUID(),sessionId:'s',message:{content:'ordinary'}};fs.appendFileSync(file,JSON.stringify(r)+'\n');return r;}};
}
for(const elapsed of [2999,3000,3100])test('M5-7 RW1 R3 displayRecord confirms before timer at '+elapsed,async t=>{
 const h=fixture(t);await h.q.step();h.advance(elapsed);const record=h.record();assert.equal(h.q.displayRecord(record),h.e);assert.equal(h.e.state,'delivered');const cards=h.updates.filter(u=>u.toolCallId);
 assert.equal(cards.length,elapsed<3000?0:1);if(cards.length){assert.equal(cards[0].status,'completed');assert.equal(cards[0].toolCallId,'delivery-m');}
 assert.equal(h.q.receiptTimers.size,0);h.updates.length=0;await h.q.close();const fresh=new DeliveryQueue(h.options);t.after(()=>fresh.close());fresh.replay();assert.equal(h.updates.filter(u=>u.toolCallId).length,elapsed<3000?0:1);assert.equal(h.updates.filter(u=>u.sessionUpdate==='user_message_chunk').length,1);
});
test('M5-7 RW1 R3 slow confirm updates existing ID and old quiet success stays quiet',async t=>{
 const h=fixture(t);await h.q.step();h.advance(3000);t.mock.timers.tick(3000);assert.equal(h.e.cardSnapshot.status,'in_progress');const r=h.record();h.q.displayRecord(r);assert.equal(h.e.cardSnapshot.status,'completed');assert.equal(new Set(h.updates.filter(u=>u.toolCallId).map(u=>u.toolCallId)).size,1);
 delete h.e.cardSnapshot;delete h.e.receiptVisible;h.q.save();h.updates.length=0;h.advance(100000);h.q.replay();assert.equal(h.updates.filter(u=>u.toolCallId).length,0);
});
