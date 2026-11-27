import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
const root=path.resolve(import.meta.dirname,'../..');
const source=fs.readFileSync(path.join(root,'stage/terminal-chat/bridge.mjs'),'utf8').replaceAll('\r\n','\n');
function slice(text,from,to){
 const start=text.indexOf(from),end=text.indexOf(to,start);
 assert.ok(start>=0&&end>start,from);
 return text.slice(start,end);
}
const deliveryUpdateSource=slice(source,'const deliveryUpdate=','const text=');
const card=(id,title,status)=>({sessionUpdate:'tool_call_update',toolCallId:'delivery-'+id,title,kind:'other',status,rawInput:{messageId:id,source:'acp'}});
function released(t,entries){
 const calls=[],answers=[],forwarded=[];
 const state={entries:entries.map(id=>({id,state:'queued'}))};
 const queue={state,card(){calls.push('card');},closeCards(ids){calls.push(['closeCards',ids]);},resumeQueue(){calls.push('resume');},
  async pauseQueue(){calls.push('pause');},async inspect(){return {busy:true};},async escape(){calls.push('escape');return true;}};
 const activity=new Activity({queue,pollMs:60000,result:(id,stopReason)=>answers.push([id,stopReason]),fail(){calls.push('fail');},emit(){calls.push('emit');}});
 t.after(()=>activity.close());
 activity.open(1,entries.map(id=>({id})));
 const opened=calls.length;
 const ctx={activity};
 const deliveryUpdate=vm.runInNewContext(deliveryUpdateSource+'\ndeliveryUpdate',{forward:(_ctx,u)=>forwarded.push(u)});
 return {calls,answers,forwarded,state,activity,opened,update:u=>deliveryUpdate(ctx,u)};
}


test('live Activity leaves partially ended cards open and closes a replaced turn only once',async t=>{
 const r=released(t,['entry-1','entry-2']);
 r.state.entries[0].state='cancelled';
 const first=card('entry-1','结束','completed');
 r.update(first);
 assert.deepEqual(r.forwarded,[first]);
 assert.deepEqual(r.calls.slice(r.opened),[]);
 assert.deepEqual(r.answers,[]);
 r.state.entries.push({id:'entry-3',state:'queued'});
 r.activity.open(2,[{id:'entry-3'}]);
 const closed=()=>r.calls.filter(call=>Array.isArray(call)&&call[0]==='closeCards');
 assert.deepEqual(closed(),[['closeCards',['entry-1','entry-2']]]);
 r.update(card('entry-1','late old','completed'));
 assert.deepEqual(closed(),[['closeCards',['entry-1','entry-2']]]);
 assert.deepEqual(r.answers,[[1,'cancelled']]);
 assert.equal(r.activity.active.id,2);
});
test('EOF after delivery while waiting for Stop leaves the card disposition unchanged',async t=>{
 const r=released(t,['entry-1']);
 r.state.entries[0].state='delivered';
 if(typeof r.activity.release==='function')r.activity.release(1);
 r.activity.checkDelivery();
 await r.activity.close();
 const closeCalls=r.calls.filter(call=>Array.isArray(call)&&call[0]==='closeCards');
 console.log(JSON.stringify({case:'delivered with no Stop',closedCards:closeCalls,entryState:r.state.entries[0].state,answers:r.answers}));
 assert.deepEqual(closeCalls,[]);
 assert.equal(r.state.entries[0].state,'delivered');
});

for(const hook of ['Stop','StopFailure']){
 test('a '+hook+' arriving after EOF still closes delivered cards while shutdown is pending',async t=>{
  const r=released(t,['entry-1']);
  r.state.entries[0].state='delivered';
  const queue=r.activity.queue, watchClose=queue.closeCards;
  queue.save=()=>{};queue.closeCards=ids=>{watchClose(ids);return DeliveryQueue.prototype.closeCards.call(queue,ids);};
  r.activity.hook({hook_event_name:'UserPromptSubmit',turn_id:'fixture-turn'});
  if(typeof r.activity.release==='function')r.activity.release(1);
  r.activity.hook({hook_event_name:hook,turn_id:'fixture-turn'});
  await r.activity.close();
  const closed=r.calls.filter(call=>Array.isArray(call)&&call[0]==='closeCards');
  console.log(JSON.stringify({case:'delivered receives '+hook+' before close',closed,cardClosed:r.state.entries[0].cardClosed===true,answers:r.answers,failures:r.calls.filter(call=>call==='fail')}));
  assert.deepEqual(closed,[['closeCards',['entry-1']]],'a matching terminal checkpoint still closes the delivered card');
  assert.equal(r.state.entries[0].cardClosed,true);
 });
}