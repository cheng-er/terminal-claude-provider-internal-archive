import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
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

test('R7-2 a turn released at EOF keeps forwarding its delivery cards and closes them once every entry is settled',{timeout:5000},async t=>{
 const r=released(t,['entry-1','entry-2']);
 assert.equal(r.activity.release(1),true);
 assert.deepEqual(r.answers,[[1,'cancelled']]);
 assert.deepEqual(r.calls.slice(r.opened),[]);
 assert.equal(r.activity.active,null);
 r.state.entries[0].state='cancelled';
 const first=card('entry-1','送入终端 · 已取消（对话已归档）','completed');
 r.update(first);
 assert.deepEqual(r.forwarded,[first]);
 assert.deepEqual(r.calls.slice(r.opened),[],'cards close only after every released entry is settled');
 r.state.entries[1].state='cancelled';
 const second=card('entry-2','送入终端 · 已取消（对话已归档）','completed');
 r.update(second);
 console.log(JSON.stringify({case:'released turn cards',forwarded:r.forwarded.map(u=>u.toolCallId),calls:r.calls.slice(r.opened),answers:r.answers}));
 assert.deepEqual(r.forwarded,[first,second]);
 assert.deepEqual(r.calls.slice(r.opened),[['closeCards',['entry-1','entry-2']]]);
 assert.deepEqual(r.answers,[[1,'cancelled']]);
 r.update(card('entry-1','送入终端 · 已取消（对话已归档）','completed'));
 assert.deepEqual(r.forwarded,[first,second],'after its cards are closed the released turn no longer forwards');
 assert.deepEqual(r.calls.slice(r.opened),[['closeCards',['entry-1','entry-2']]]);
});

test('R7-2 cards of unrelated entries stay filtered after a release',{timeout:5000},async t=>{
 const r=released(t,['entry-1']);
 assert.equal(r.activity.release(1),true);
 r.update(card('entry-9','送入终端 · 已取消（对话已归档）','completed'));
 assert.deepEqual(r.forwarded,[]);
 assert.deepEqual(r.calls.slice(r.opened),[]);
 assert.deepEqual(r.answers,[[1,'cancelled']]);
});

test('R7-2 a later turn opened after a release closes the released cards the way a replaced turn would',{timeout:5000},async t=>{
 const r=released(t,['entry-1']);
 assert.equal(r.activity.release(1),true);
 r.state.entries.push({id:'entry-2',state:'queued'});
 const before=r.calls.length;
 r.activity.open(2,[{id:'entry-2'}]);
 console.log(JSON.stringify({case:'open after release',calls:r.calls.slice(before)}));
 assert.deepEqual(r.calls.slice(before,before+1),[['closeCards',['entry-1']]]);
 assert.equal(r.activity.releasedId('entry-1'),false);
 assert.equal(r.activity.active.id,2);
 assert.deepEqual(r.answers,[[1,'cancelled']]);
});
