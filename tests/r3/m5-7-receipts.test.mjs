import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
function harness(t){
 const directory=path.join(import.meta.dirname,'fixture','m5-7-'+randomUUID());fs.mkdirSync(directory,{recursive:true});
 const file=path.join(directory,'fake.jsonl');fs.writeFileSync(file,'');let time=1000;
 const updates=[],writes=[];const options={directory,terminalId:'t',runId:'r',now:()=>time,pause:async()=>{},verifyMs:20000,inspect:async()=>({ready:true,sessionId:'s',transcriptPath:file}),write:async(...args)=>writes.push(args),emit:u=>updates.push(u)};
 let q=new DeliveryQueue(options);
 t.after(async()=>{await q.close();});
 const enqueue=(body='hello',id=randomUUID(),extra={})=>{const e=q.enqueue({prompt:[{type:'text',text:body}],messageId:id,...extra})[0];clearTimeout(q.timer);q.timer=null;return e;};
 return {get q(){return q;},updates,writes,file,enqueue,advance:ms=>time+=ms,cards:()=>updates.filter(u=>u.toolCallId),record:(e,type='user')=>fs.appendFileSync(file,JSON.stringify(type==='queue-operation'?{type,operation:'enqueue',content:e.body,sessionId:'s',timestamp:new Date(time).toISOString()}:{type,uuid:randomUUID(),sessionId:'s',message:{content:e.body}})+'\n'),reload:async()=>{await q.close();q=new DeliveryQueue(options);updates.length=0;q.replay();}};
}
test('M5-7 B quick verified text emits no receipt through replay duplicate and reload',async t=>{
 const h=harness(t),e=h.enqueue();assert.equal(h.cards().length,0);await h.q.step();h.advance(2999);h.record(e);await h.q.step();assert.equal(e.state,'delivered');assert.equal(h.cards().length,0);assert.ok(e.recordId);h.q.replay();h.enqueue('hello',e.id);assert.equal(h.cards().length,0);await h.reload();assert.equal(h.cards().length,0);assert.ok(h.q.findEntry(e.id).recordId);
});
test('M5-7 B threshold inclusive slow receipt completes in place and survives reload',async t=>{
 const h=harness(t),e=h.enqueue();await h.q.step();h.advance(3000);await h.q.step();assert.equal(h.cards().at(-1)?.status,'in_progress');h.record(e);await h.q.step();assert.equal(h.cards().at(-1).status,'completed');assert.equal(new Set(h.cards().map(u=>u.toolCallId)).size,1);await h.reload();assert.equal(h.cards().length,1);assert.equal(h.cards()[0].status,'completed');
});
test('M5-7 B real Claude queue immediately visible and late match reconciles same card',async t=>{
 const h=harness(t),e=h.enqueue();await h.q.step();h.record(e,'queue-operation');await h.q.step();assert.ok(h.cards().at(-1)?.rawInput.claudeQueued);h.advance(1800001);await h.q.step();assert.equal(e.state,'unverified');h.record(e);h.q.match(e);assert.equal(e.state,'delivered');assert.equal(h.cards().at(-1).status,'completed');assert.equal(new Set(h.cards().map(u=>u.toolCallId)).size,1);
});
test('M5-7 B interleaving queue failure cancellation and legacy card preserve evidence',async t=>{
 const h=harness(t),a=h.enqueue('a'),b=h.enqueue('b');assert.ok(h.cards().some(u=>u.toolCallId==='delivery-'+b.id));await h.q.step();h.record(a);await h.q.step();await h.q.step();h.record(b);await h.q.step();assert.equal(a.state,'delivered');assert.equal(b.state,'delivered');assert.equal(h.cards().filter(u=>u.toolCallId==='delivery-'+a.id).length,0);
 h.q.write=async()=>{throw Error('fake write failure');};const fail=h.enqueue('fail');await h.q.step();assert.equal(fail.state,'unverified');assert.equal(h.cards().at(-1).status,'failed');const cancel=h.enqueue('cancel');h.q.cancelEntries([cancel.id]);assert.equal(h.cards().at(-1).status,'completed');
 delete b.receiptPolicy;delete b.receiptVisible;h.q.save();await h.reload();assert.ok(h.cards().some(u=>u.toolCallId==='delivery-'+b.id));
});
test('M5-7 B commands attachments and blocked terminal keep immediate status',async t=>{
 const h=harness(t);h.enqueue('/compact');assert.ok(h.cards().length);const before=h.cards().length;h.enqueue('image',undefined,{attachmentPaths:['C:/fake/image.png']});assert.ok(h.cards().length>before);h.q.cancel();const e=h.enqueue('blocked');h.q.inspect=async()=>({ready:false,reason:'menu'});await h.q.step();assert.ok(h.cards().some(u=>u.toolCallId==='delivery-'+e.id));
});
test('M5-7 B deadline timer exposes stalled write and quick success reversal remains auditable',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=harness(t),e=h.enqueue();await h.q.step();h.advance(3000);t.mock.timers.tick(3000);assert.equal(h.cards().at(-1).status,'in_progress');h.record(e);await h.q.step();assert.equal(h.cards().at(-1).status,'completed');
 const fast=h.enqueue('fast');await h.q.step();h.record(fast);await h.q.step();assert.equal(h.cards().filter(u=>u.toolCallId==='delivery-'+fast.id).length,0);
 h.q.settle(fast,'unverified','fake reversal');assert.equal(h.cards().at(-1).status,'failed');h.q.settle(fast,'delivered');assert.equal(h.cards().at(-1).status,'completed');await h.reload();assert.equal(h.cards().filter(u=>u.toolCallId==='delivery-'+fast.id).length,1);
});
