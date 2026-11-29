import test from 'node:test';
import assert from 'node:assert/strict';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {appendStream,Streaming} from '../../stage/terminal-chat/streaming.mjs';
import {withTerminalLease} from '../../stage/terminal-chat/terminal-lease.mjs';
function fixture() {
  const events = [], results = [], failures=[];
  const queue = {state: {entries: [{id: 'message', state: 'delivered'}]}, inspect: async () => ({busy: true}), escape: async () => true, pauseQueue: async () => {}, resumeQueue() {}, freezeWritten() {}, closeCards() {}};
  const activity = new Activity({queue, formal: true, lifecycle: event => events.push(event), result: (...args) => results.push(args), fail: (...args)=>failures.push(args), emit() {}, pollMs: 60000});
  return {activity, queue, events, results, failures};
}

function streamFixture(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'m6-activity-stream-'));
  const terminalId='terminal',runId='run',sessionId='session';
  const transcriptPath=path.join(directory,'transcript.jsonl');
  fs.writeFileSync(transcriptPath,'');
  let now=1000;
  const results=[],failures=[],events=[];
  const queue=new DeliveryQueue({directory,terminalId,runId,now:()=>now,emit(){},
    inspect:async()=>({busy:true,ready:true,sessionId,transcriptPath}),write:async()=>{},pause:async()=>{}});
  queue.kick=()=>{};
  const activity=new Activity({queue,formal:true,now:()=>now,pollMs:60000,emit(){},
    result:(...args)=>results.push(args),fail:(...args)=>failures.push(args),lifecycle:event=>events.push(event)});
  const streaming=new Streaming({directory,terminalId,runId,activity,emit(){}});
  t.after(async()=>{await activity.close();await queue.close();fs.rmSync(directory,{recursive:true,force:true});});
  const submit=(id)=>({hook_event_name:'UserPromptSubmit',...(id?{turn_id:id}:{})});
  const stop=(id,hook_event_name='Stop')=>({hook_event_name,...(id?{turn_id:id}:{})});
  const display=(id)=>({hook_event_name:'MessageDisplay',turn_id:id,message_id:id,index:0,delta:'partial',final:false});
  const reply=(id)=>({type:'assistant',turn_id:id,message:{id,content:[{type:'text',text:'partial and complete'}]}});
  const hooks=async(...rows)=>{for(const row of rows)await appendStream(directory,terminalId,runId,{runId,session_id:sessionId,receivedAt:++now,...row});};
  const accept=(record)=>{
    const row={sessionId,timestamp:new Date(++now).toISOString(),...record};
    fs.appendFileSync(transcriptPath,JSON.stringify(row)+'\n');
    const delivered=queue.displayRecord(row);
    activity.record(row);
    streaming.transcript(row);
    return delivered;
  };
  const send=async(id,{initial=false}={})=>{
    const [entry]=queue.enqueue({prompt:[{type:'text',text:id}],messageId:id});
    if(initial)activity.open('rpc',[entry],'foreground');
    else assert.equal(activity.append([entry]),true);
    await queue.step();
    assert.equal(entry.state,'verifying');
    if(!initial){
      accept({type:'queue-operation',operation:'enqueue',content:id});
      assert.ok(entry.claudeQueuedAt);
    }
    return entry;
  };
  const deliver=(entry)=>{
    assert.equal(accept({type:'user',uuid:'receipt-'+entry.id,message:{role:'user',content:entry.body}}),entry);
    assert.equal(entry.state,'delivered');
  };
  return {activity,queue,streaming,results,failures,events,submit,stop,display,reply,hooks,accept,send,deliver};
}

for(const mode of ['same poll without turn_id','next poll after a pending message','same poll with turn_id']){
  test('F1 preserves steering after an older Stop in the '+mode,async t=>{
    const f=streamFixture(t),{activity,streaming}=f;
    const a=await f.send('A',{initial:true});
    await f.hooks(f.submit('cli-first'));
    streaming.poll();
    f.deliver(a);
    const b=await f.send('B');
    const turnB=mode==='same poll with turn_id'?'cli-second':undefined;
    const oldStop=f.stop('cli-first');
    if(mode==='next poll after a pending message'){
      await f.hooks(f.display('cli-first'),oldStop);
      streaming.poll();
      streaming.drainLifecycle();
      assert.equal(streaming.hasPending(),true);
      assert.equal(streaming.lifecycle.length,1);
      await f.hooks(f.submit());
    }else await f.hooks(oldStop,f.submit(turnB));
    streaming.poll();
    f.deliver(b);
    if(mode==='next poll after a pending message')f.accept(f.reply('cli-first'));
    streaming.drainLifecycle();
    await activity.poll();
    assert.ok(activity.active);
    assert.deepEqual(f.results,[]);
    assert.equal(activity.canSteer('foreground'),true);
    if(turnB){
      await f.hooks(f.stop('cli-first'));
      streaming.poll();
      streaming.drainLifecycle();
      assert.equal(activity.canSteer('foreground'),true);
    }
    await f.hooks(f.stop(turnB??'cli-second'));
    streaming.poll();
    streaming.drainLifecycle();
    await activity.poll();
    streaming.drainLifecycle();
    assert.equal(activity.active,null);
    assert.deepEqual(f.results,[['rpc','end_turn']]);
    assert.deepEqual(f.failures,[]);
  });
}

test('F1 ignores a StopFailure before a second consecutive steering submission',async t=>{
  const f=streamFixture(t),{activity,streaming}=f;
  const a=await f.send('A',{initial:true});
  await f.hooks(f.submit('cli-first'));
  streaming.poll();
  f.deliver(a);
  const b=await f.send('B');
  f.deliver(b);
  const c=await f.send('C');
  await f.hooks(f.stop('cli-first'),f.submit(),f.stop(undefined,'StopFailure'),f.submit('cli-third'));
  streaming.poll();
  f.deliver(c);
  streaming.drainLifecycle();
  await activity.poll();
  assert.equal(activity.canSteer('foreground'),true);
  assert.deepEqual(f.results,[]);
  assert.deepEqual(f.failures,[]);
  await f.hooks(f.stop('cli-third','StopFailure'));
  streaming.poll();
  streaming.drainLifecycle();
  assert.equal(activity.active,null);
  assert.deepEqual(f.failures.map(([id,error])=>[id,error.type]),[['rpc','StopFailure']]);
});

test('F1 closes the released card and preserves the later external submission and stream',async t=>{
  const f=streamFixture(t),{activity,streaming}=f;
  const a=await f.send('A',{initial:true});
  await f.hooks(f.submit('cli-first'));
  streaming.poll();
  f.deliver(a);
  assert.equal(activity.release('rpc'),true);
  await f.hooks(f.stop('cli-first'),f.submit('external-first'),f.display('external-first'),
    f.stop('external-first','StopFailure'),f.submit(),f.display('external-second'));
  streaming.poll();
  streaming.drainLifecycle();
  assert.ok(activity.external);
  assert.equal(streaming.hasPending(),true);
  assert.deepEqual(f.events.map(event=>event.state),['started']);
  assert.deepEqual(f.results,[['rpc','cancelled']]);
  f.accept(f.reply('external-second'));
  streaming.drainLifecycle();
  assert.equal(a.cardClosed,true);
  assert.equal(activity.released,null);
  assert.ok(activity.external);
  await f.hooks(f.stop('external-second'));
  streaming.poll();
  streaming.drainLifecycle();
  assert.equal(activity.external,null);
  assert.deepEqual(f.events.map(event=>event.state),['started','completed']);
});

for(const release of ['kept active','released before poll','released after poll']){
  test('F1 a current hook confirms an explicit Stop with the foreground '+release,async t=>{
    const f=streamFixture(t),{activity,queue,streaming}=f;
    const a=await f.send('A',{initial:true});
    await f.hooks(f.submit());
    streaming.poll();
    f.deliver(a);
    const inspecting=Promise.withResolvers(),frame=Promise.withResolvers();
    queue.inspect=()=>{inspecting.resolve();return frame.promise;};
    t.after(()=>frame.resolve({busy:true}));
    activity.stopTimeoutMs=500;
    const stopped=activity.cancel();
    void stopped.catch(()=>{});
    await Promise.race([inspecting.promise,stopped]);
    assert.ok(activity.stopConfirmation);
    await f.hooks(f.stop('cli-first'));
    if(release==='released before poll')assert.equal(activity.release('rpc'),true);
    streaming.poll();
    if(release==='released after poll')assert.equal(activity.release('rpc'),true);
    streaming.drainLifecycle();
    await stopped;
    assert.equal(activity.stopConfirmation,null);
    assert.equal(a.cardClosed,true);
    assert.deepEqual(f.results,[['rpc',release==='kept active'?'end_turn':'cancelled']]);
  });
}

test('F1 a Stop can close autonomous activity first projected by the same transcript batch',async t=>{
  const f=streamFixture(t),{activity,streaming}=f;
  await f.hooks(f.stop());
  streaming.poll();
  f.accept({type:'user',uuid:'notification',origin:{kind:'task-notification'},
    message:{role:'user',content:'<task-notification><task-id>task</task-id></task-notification>'}});
  assert.ok(activity.external);
  streaming.drainLifecycle();
  assert.equal(activity.external,null);
  assert.deepEqual(f.events.map(event=>event.state),['started','completed']);
});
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
 assert.equal(f.failures[0][1].type,'worker_lost');assert.equal(f.results.length,0);await f.activity.close();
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
