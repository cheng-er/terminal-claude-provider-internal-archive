import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
function fixture(t,{live=500,archive=300}={}){
 const directory=path.join(import.meta.dirname,'fixture','rw1-replay-'+randomUUID());fs.mkdirSync(path.join(directory,'delivery'),{recursive:true});fs.mkdirSync(path.join(directory,'delivery-replay'),{recursive:true});
 const entry=i=>({id:'m'+i,display:'text '+i,body:'text '+i,createdAt:1000,finishedAt:2000,state:'delivered',recordId:'record'+i,receiptPolicy:'defer-text-v1'});
 const state={v:1,terminalId:'t',runId:'r',entries:Array.from({length:live},(_,i)=>entry(i)),recordMap:{},rate:{events:[],pausedUntil:0}};
 const archived={v:1,entries:Array.from({length:archive},(_,i)=>entry(live+i))};for(const e of [...state.entries,...archived.entries])state.recordMap[e.recordId]=e.id;
 const file=path.join(directory,'delivery/r.json'),archiveFile=path.join(directory,'delivery-replay/r.json');fs.writeFileSync(file,JSON.stringify(state));fs.writeFileSync(archiveFile,JSON.stringify(archived));const updates=[];
 const options={directory,terminalId:'t',runId:'r',now:()=>100000,emit:u=>updates.push(u),inspect:async()=>({ready:false}),write:async()=>{throw Error('replay cannot write terminal');},retainCount:live,archiveCount:archive};
 const q=new DeliveryQueue(options);q.kick=()=>{};t.after(()=>q.close());q.save();q.saveArchive();let saves=0,archives=0;
 const save=q.save.bind(q),saveArchive=q.saveArchive.bind(q);q.save=(...args)=>{saves++;return save(...args);};q.saveArchive=(...args)=>{archives++;return saveArchive(...args);};
 return {q,updates,options,counts:()=>({saves,archives}),bytes:()=>[fs.readFileSync(file,'utf8'),fs.readFileSync(archiveFile,'utf8')]};
}
for(const archive of [300,2000])test('M5-7 RW1 R2 replay no-card live and archive zero writes '+archive,async t=>{
 const h=fixture(t,{archive}),before=h.bytes(),rounds=[];
 for(let round=0;round<2;round++){
  h.updates.length=0;const start=h.counts();h.q.replay();
  const after=h.counts();rounds.push({saves:after.saves-start.saves,archives:after.archives-start.archives});assert.deepEqual(h.bytes(),before,'complete ledgers unchanged');
  const users=h.updates.filter(u=>u.sessionUpdate==='user_message_chunk');assert.equal(users.length,500+archive);assert.equal(new Set(users.map(u=>u.messageId)).size,users.length);assert.equal(h.updates.filter(u=>u.toolCallId).length,0);
 }
 console.log(JSON.stringify({history:500+archive,replays:2,rounds}));assert.deepEqual(rounds,[{saves:0,archives:0},{saves:0,archives:0}]);
});
test('M5-7 RW1 R2 new replay card persists once visible card replays unchanged and errors propagate',async t=>{
 const h=fixture(t,{live:1,archive:1});const visible={sessionUpdate:'tool_call_update',toolCallId:'delivery-m0',status:'completed',title:'legacy snapshot',content:[]};h.q.state.entries[0].cardSnapshot=visible;delete h.q.state.entries[0].receiptPolicy;
 h.q.replay();assert.deepEqual(h.updates.find(u=>u.toolCallId),visible);assert.deepEqual(h.counts(),{saves:0,archives:0});
 const pending=h.q.archived[0];pending.state='unverified';h.q.replayEntry(pending);assert.equal(h.counts().archives,1);assert.equal(pending.cardSnapshot.status,'failed');h.q.replayEntry(pending);assert.equal(h.counts().archives,1);
 const fresh=new DeliveryQueue(h.options);t.after(()=>fresh.close());assert.equal(fresh.archived[0].cardSnapshot.status,'failed');
 const e=h.q.state.entries[0];delete e.cardSnapshot;e.receiptPolicy='defer-text-v1';e.state='unverified';h.q.save=()=>{throw Error('injected persistence failure');};assert.throws(()=>h.q.replayEntry(e),/injected persistence failure/);
});
