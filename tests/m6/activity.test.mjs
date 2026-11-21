import test from 'node:test';
import assert from 'node:assert/strict';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {withTerminalLease} from '../../stage/terminal-chat/terminal-lease.mjs';
function fixture() {
  const events = [], results = [], failures=[];
  const queue = {state: {entries: [{id: 'message', state: 'delivered'}]}, inspect: async () => ({busy: true}), escape: async () => true, pauseQueue: async () => {}, resumeQueue() {}, freezeWritten() {}, closeCards() {}};
  const activity = new Activity({queue, formal: true, lifecycle: event => events.push(event), result: (...args) => results.push(args), fail: (...args)=>failures.push(args), emit() {}, pollMs: 60000});
  return {activity, queue, events, results, failures};
}
test('direct input publishes an unsolicited turn with terminal outcome', async () => {
  const f = fixture();
  f.activity.hook({hook_event_name: 'UserPromptSubmit', turn_id: 'direct'});
  assert.equal(f.events[0]?.state, 'started');
  f.activity.hook({hook_event_name: 'Stop'});
  assert.equal(f.events.at(-1)?.state, 'completed');
  await f.activity.close();
});
test('failed Escape preserves current turn and reports failure', async () => {
 const f=fixture();f.activity.open('prompt',[{id:'message'}]);f.queue.escape=async()=>false;
 await assert.rejects(f.activity.cancel(),/stop unconfirmed/);
 assert.equal(f.results.length,0);assert.equal(f.activity.active.id,'prompt');await f.activity.close();
});
test('terminal exit fails the foreground and old hook cannot close a newer turn',async()=>{
 const f=fixture();f.activity.open('prompt',[{id:'message'}]);
 f.activity.hook({hook_event_name:'UserPromptSubmit',turn_id:'new'});
 f.activity.hook({hook_event_name:'Stop',turn_id:'old'});assert.equal(f.results.length,0);
 f.queue.inspect=async()=>({reason:'ended'});await f.activity.poll();
 assert.equal(f.failures[0][1].type,'TerminalExited');assert.equal(f.results.length,0);await f.activity.close();
});
test('replayed interruption does not stop a current foreground', async () => {
  const f = fixture();
  f.activity.open('prompt', [{id: 'message'}]);
  f.activity.record({type: 'user', message: {content: '[Request interrupted by user]'}}, {replay: true});
  assert.equal(f.results.length, 0);
  await f.activity.close();
});
test('formal cancellation waits for actual terminal interruption', async () => {
  const f = fixture();
  f.activity.open('prompt', [{id: 'message'}]);
  const cancellation = f.activity.cancel();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.results.length, 0);
  f.activity.record({type: 'user', message: {content: '[Request interrupted by user]'}});
  await cancellation;
  assert.equal(f.results.at(-1)?.[1], 'cancelled');
  await f.activity.close();
});
for(const fault of ['slow inspect','inspect rejection','escape rejection'])test('stop fault '+fault+' restores queue and preserves process',async()=>{
 const f=fixture();let resumed=0;f.activity.stopTimeoutMs=5;f.queue.resumeQueue=()=>resumed++;
 f.activity.open('prompt',[{id:'message'}]);
 if(fault==='slow inspect')f.queue.inspect=async()=>{await new Promise(resolve=>setTimeout(resolve,20));return {busy:true};};
 if(fault==='inspect rejection')f.queue.inspect=async()=>{throw Error('inspect failed');};
 if(fault==='escape rejection')f.queue.escape=async()=>{throw Error('escape failed');};
 await assert.rejects(f.activity.cancel(),error=>error.code==='STOP_UNCONFIRMED');
 assert.equal(f.results.length,0);assert(resumed>0);await f.activity.close();
});
for(const phase of ['inspect','escape'])test('stop deadline settles even when '+phase+' never returns',async()=>{
 const f=fixture();let resumed=0;f.activity.stopTimeoutMs=5;f.queue.resumeQueue=()=>resumed++;
 f.activity.open('prompt',[{id:'message'}]);f.queue[phase]=()=>new Promise(()=>{});
 const observed=await Promise.race([f.activity.cancel().then(()=>({completed:true}),error=>({code:error.code})),new Promise(resolve=>setTimeout(()=>resolve({hung:true}),80))]);
 await f.activity.close();assert.equal(observed.code,'STOP_UNCONFIRMED');assert(resumed>0);assert.equal(f.results.length,0);
});
test('timed out Escape cannot write after terminal lease releases into a new turn',async()=>{
 const f=fixture(),writes=[],directory=fs.mkdtempSync(path.join(os.tmpdir(),'m6-late-escape-'));
 const delivery=new DeliveryQueue({directory,terminalId:'terminal-stop',runId:'run',inspect:async()=>({ready:false}),write:async(_,data)=>writes.push(data),emit(){}});
 let release,entered;const locked=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const holder=withTerminalLease(directory,'terminal-stop',async()=>{entered();await gate;});await locked;
 f.queue.inspect=async()=>({box:true,busy:true});f.queue.escape=(...args)=>delivery.escape(...args);f.activity.stopTimeoutMs=10;
 try{
  f.activity.open('old',[{id:'message'}]);await assert.rejects(f.activity.cancel(),error=>error.code==='STOP_UNCONFIRMED');
  f.activity.open('new',[{id:'message'}]);release();await holder;await new Promise(resolve=>setTimeout(resolve,35));
  assert.deepEqual(writes,[]);assert.equal(f.activity.active.id,'new');assert.equal(delivery.state.lastEscAt,undefined);
 }finally{release();await holder;await f.activity.close();await delivery.close();fs.rmSync(directory,{recursive:true,force:true});}
});
test('completed history creates no turn, unfinished history requires live running evidence',async()=>{
 const f=fixture();
 f.activity.record({type:'user',uuid:'old',timestamp:'2026-01-01T00:00:00Z',message:{content:'prior'}},{replay:true});
 f.activity.record({type:'assistant',timestamp:'2026-01-01T00:00:01Z',message:{stop_reason:'end_turn'}},{replay:true});
 f.activity.recover(undefined,{busy:false,box:true});assert.equal(f.events.length,0);
 f.activity.record({type:'user',uuid:'working',timestamp:'2026-01-01T00:00:02Z',message:{content:'current'}},{replay:true});
 f.activity.recover(undefined,{busy:true});assert.equal(f.events[0].state,'started');await f.activity.close();
});
test('a fast terminal failure survives delayed delivery acknowledgement',async()=>{
 const f=fixture();f.queue.state.entries[0].state='verifying';f.activity.open('prompt',[{id:'message'}]);
 f.activity.hook({hook_event_name:'StopFailure',error:'instant failure'});
 assert.equal(f.failures.length,0);f.queue.state.entries[0].state='delivered';f.activity.checkDelivery();
 assert.equal(f.failures.length,1);await f.activity.close();
});
