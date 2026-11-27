import assert from 'node:assert/strict';
import test from 'node:test';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
function make(t,{formal=false,state='delivered'}={}){
 const calls=[],answers=[],failures=[];
 const queue={state:{entries:[{id:'entry-1',state}]},card(){},resumeQueue(){},async pauseQueue(){},async inspect(){return {busy:true};},async escape(){return true;},save(){}};
 queue.closeCards=ids=>{calls.push(ids);return DeliveryQueue.prototype.closeCards.call(queue,ids);};
 const activity=new Activity({queue,formal,pollMs:60000,result:(id,s)=>answers.push([id,s]),fail:(id,e)=>failures.push([id,e.type]),emit(){},lifecycle(){}});
 t.after(()=>activity.close());
 activity.open(1,[{id:'entry-1'}]);
 const release=()=>{if(typeof activity.release==='function')activity.release(1);};
 return {activity,queue,calls,answers,failures,release,closed:()=>queue.state.entries[0].cardClosed===true};
}
const out=(name,r)=>console.log(JSON.stringify({case:name,closeCalls:r.calls,cardClosed:r.closed(),answers:r.answers,failures:r.failures}));
for(const formal of [false,true]){
 const tag=formal?'formal':'plain';
 test(tag+' C1 delivered + matching Stop after release closes once',async t=>{
  const r=make(t,{formal});
  r.activity.hook({hook_event_name:'UserPromptSubmit',turn_id:'T1'});
  r.release();
  r.activity.hook({hook_event_name:'Stop',turn_id:'T1'});
  r.activity.hook({hook_event_name:'Stop',turn_id:'T1'});
  r.activity.checkDelivery();
  await r.activity.close();
  out(tag+' C1',r);
  assert.deepEqual(r.calls,[['entry-1']]);
  assert.equal(r.closed(),true);
 });
 for(const hook of ['Stop','StopFailure'])test(tag+' C2 '+hook+' arrives before delivery is confirmed, delivery confirmed before close',async t=>{
  const r=make(t,{formal,state:'verifying'});
  r.activity.hook({hook_event_name:'UserPromptSubmit',turn_id:'T1'});
  r.release();
  r.activity.hook({hook_event_name:hook,turn_id:'T1'});
  assert.deepEqual(r.calls,[]);
  assert.equal(r.closed(),false);
  r.queue.state.entries[0].state='delivered';
  r.activity.checkDelivery();
  await r.activity.close();
  out(tag+' C2 '+hook,r);
  assert.deepEqual(r.calls,formal?[['entry-1']]:[]);
  assert.equal(r.closed(),formal);
 });
 test(tag+' C3 non-matching Stop leaves card open, then matching Stop closes once',async t=>{
  const r=make(t,{formal});
  r.activity.hook({hook_event_name:'UserPromptSubmit',turn_id:'T1'});
  r.release();
  r.activity.hook({hook_event_name:'Stop',turn_id:'OTHER'});
  const afterOther=r.calls.length;
  r.activity.hook({hook_event_name:'StopFailure',turn_id:'T1',error:'x'});
  await r.activity.close();
  out(tag+' C3',r);
  assert.equal(afterOther,0);
  assert.deepEqual(r.calls,[['entry-1']]);
 });
 test(tag+' C4 normal path without EOF: matching Stop closes exactly once and answers once',async t=>{
  const r=make(t,{formal});
  r.activity.hook({hook_event_name:'UserPromptSubmit',turn_id:'T1'});
  r.activity.hook({hook_event_name:'Stop',turn_id:'T1'});
  r.activity.hook({hook_event_name:'Stop',turn_id:'T1'});
  r.activity.checkDelivery();
  await r.activity.close();
  out(tag+' C4',r);
  assert.deepEqual(r.calls,[['entry-1']]);
  assert.deepEqual(r.answers,[[1,'end_turn']]);
 });
 for(const hook of ['Stop','StopFailure'])test(tag+' C5 '+hook+' after activity.close closes the delivered card',async t=>{
  const r=make(t,{formal});
  r.activity.hook({hook_event_name:'UserPromptSubmit',turn_id:'T1'});
  r.release();
  await r.activity.close();
  r.activity.hook({hook_event_name:hook,turn_id:'T1'});
  out(tag+' C5 '+hook,r);
  assert.deepEqual(r.calls,[['entry-1']]);
  assert.equal(r.closed(),true);
 });
}
