import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
const zw='\u200B', body='A'+zw+'B', secondBody='AB'+zw;
const user=(uuid,content,ms)=>({type:'user',sessionId:'session',uuid,message:{role:'user',content},
  ...(ms===undefined?{}:{timestamp:new Date(ms).toISOString()})});
const meta={type:'progress',sessionId:'session',uuid:'marker'};
function fixture(t,{fresh=false}={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r1-'));
  const file=path.join(dir,'synthetic.jsonl');
  if(!fresh)fs.writeFileSync(file,'');
  let now=1000;
  const log=[];
  const q=new DeliveryQueue({directory:dir,terminalId:'t',runId:'r',verifyMs:20000,
    now:()=>now,pause:async()=>{},write:async()=>{},emit:()=>{},
    inspect:async()=>({ready:true,reason:'ready',sessionId:'session',transcriptPath:file,awaitingTranscript:fresh}),
    log:(event,detail)=>log.push([now,event,detail])});
  q.kick=()=>{};
  t.after(async()=>{await q.close();fs.rmSync(dir,{recursive:true,force:true});});
  const queue=(text,id)=>q.enqueue({prompt:[{type:'text',text}],messageId:id})[0];
  return {q,file,dir,log,queue,time:ms=>{assert(ms>=now);now=ms;},
    send:async(text,id='one')=>{const e=queue(text,id);await q.step();assert.equal(e.state,'verifying');return e;},
    append:(...rows)=>fs.appendFileSync(file,rows.map(r=>JSON.stringify(r)+'\n').join(''))};
}
function pending(e){assert.equal(e.state,'verifying');assert.equal(e.recordId,undefined);}
function unclaimed(e){assert.equal(e.recordId,undefined);assert.equal(e.state,'unverified');}
async function weakSeen(h,e) {
  h.time(1400); h.append(user('weak-old','AB',1400)); await h.q.step();pending(e);
}
test('B1 two distinct user UUIDs look alike before closure; neither is claimed',async t=>{
  const h=fixture(t),e=await h.send(body);await weakSeen(h,e);
  h.time(20999); h.append(user('typed-again','AB',20999));await h.q.step();pending(e);
  h.time(21000);await h.q.step();h.time(22001);await h.q.step();unclaimed(e);
  assert.deepEqual(h.q.state.recordMap,{});
});
test('B2 identical-looking second submission enqueued before closure waits its turn',async t=>{
  const h=fixture(t),a=await h.send(body,'one');await weakSeen(h,a);
  h.time(20999);const b=h.queue(secondBody,'two');await h.q.step();
  assert.equal(b.state,'queued'); h.time(21000);await h.q.step();h.time(22001);await h.q.step();
  assert.equal(a.recordId,'weak-old');if(b.state==='queued')await h.q.step();pending(b);
  h.append(user('second-exact',secondBody,22001));await h.q.step();assert.equal(b.recordId,'second-exact');
});
for(const order of ['write-first','scan-first'])test('B3 exact at deadline millisecond / '+order,async t=>{
  const h=fixture(t),e=await h.send(body);await weakSeen(h,e);
  h.time(e.verifyDeadline);
  if(order==='scan-first')await h.q.step();
  const exact=user('exact-at-deadline',body,e.verifyDeadline);
  h.append(exact);h.q.displayRecord(exact);await h.q.step();
  h.time(22001);await h.q.step();
  assert.equal(e.recordId,'exact-at-deadline');
});
test('B4 pending weak row disappears on truncate below nonzero offset; ends on time',async t=>{
  const h=fixture(t);h.append(meta);
  const e=await h.send(body);assert(e.startOffset>0);await weakSeen(h,e);
  fs.truncateSync(h.file,0);h.time(21000);await h.q.step();h.time(22001);await h.q.step();
  unclaimed(e);assert.deepEqual(h.q.state.recordMap,{});
});
for(const mode of ['rename-create','observed-truncate-regrow'])test('B5 replacement history must not inherit pending weak ownership / '+mode,async t=>{
  const h=fixture(t);h.append(meta);const e=await h.send(body);await weakSeen(h,e);
  h.time(1700);
  if(mode==='rename-create') {fs.renameSync(h.file,h.file+'.old');fs.writeFileSync(h.file,'');}
  else {fs.truncateSync(h.file,0);await h.q.step();assert(h.log.some(([,event])=>event==='delivery-verify-error'));}
  h.append(meta,user('replacement-file-user','AB',1700));
  h.time(21000);await h.q.step();h.time(22001);await h.q.step();
  unclaimed(e);assert.deepEqual(h.q.state.recordMap,{});
});
test('B6 competing weak owners at the same byte anchor expire without a claim',async t=>{
  const h=fixture(t),a=await h.send(body,'one');
  h.time(21001);await h.q.step();unclaimed(a);
  const b=await h.send(secondBody,'two');assert.equal(a.startOffset,b.startOffset);
  const crossed=[user('late-one','AB',21500),user('late-two','AB',21600)];
  h.time(22000);h.append(...crossed);
  for(const row of crossed)h.q.displayRecord(row);
  h.time(42002);await h.q.step();unclaimed(a);unclaimed(b);assert.deepEqual(h.q.state.recordMap,{});
});
for(const timing of ['absent','tied-with-new-submit'])test('B7 crossed late receipt: stronger unresolved old owner / '+timing,async t=>{
  const h=fixture(t),a=await h.send('AB','one');h.append(meta);
  h.time(21001);await h.q.step();unclaimed(a);
  const b=await h.send(body,'two');assert(b.startOffset>a.startOffset);
  const fromFirst=user('from-outstanding-first','AB',timing==='absent'?undefined:b.attemptAt);
  h.append(fromFirst);await h.q.step();pending(b);
  h.time(42002);await h.q.step();unclaimed(b);
});
test('B9 two simultaneously verifying restored entries, interleaved lossy human and queued receipts',async t=>{
  const h=fixture(t),a=await h.send(body,'one'),b=h.queue(secondBody,'two');
  Object.assign(b,{state:'verifying',attemptAt:1100,startOffset:a.startOffset,
    sessionId:a.sessionId,transcriptPath:h.file,verifyDeadline:21100});
  h.q.save();await h.q.close();
  let now=2000;
  const q=new DeliveryQueue({directory:h.dir,terminalId:'t',runId:'r',now:()=>now,verifyMs:20000,
    pause:async()=>{},write:async()=>{},emit:()=>{},inspect:async()=>({reason:'ready',ready:true,sessionId:'session',transcriptPath:h.file})});
  q.kick=()=>{};t.after(()=>q.close());
  const ra=q.findEntry('one'),rb=q.findEntry('two');
  pending(ra);pending(rb);
  const row1=user('from-two','AB',2000),row2={type:'attachment',sessionId:'session',uuid:'from-one',
    timestamp:new Date(2001).toISOString(),attachment:{type:'queued_command',origin:{kind:'human'},prompt:'AB'}};
  h.append(row1);q.displayRecord(row1);now=2001;h.append(row2);q.displayRecord(row2);
  pending(ra);pending(rb);
  now=Math.max(ra.verifyDeadline,rb.verifyDeadline)+1;
  await q.step();await q.step();unclaimed(ra);unclaimed(rb);assert.deepEqual(q.state.recordMap,{});
});
test('B8 ordinary raw text settles on first observation in each entry point',async t=>{
  for(const how of ['step','display']){
    const h=fixture(t),e=await h.send('hello '+how);h.time(1001);
    const r=user('exact-ordinary',e.body,1001);h.append(r);
    if(how==='step')await h.q.step();else assert.equal(h.q.displayRecord(r),e);
    assert.equal(e.recordId,r.uuid);assert.equal(e.finishedAt,1001);
    assert.equal(e.finishedAt-e.attemptAt,1);assert.equal(e.verifyDeadline,21000);
    assert.equal(h.log.filter(([,event,x])=>event==='delivery-state'&&x.state==='delivered').length,1);
  }
});

function reopen(t,h,now) {
  const q=new DeliveryQueue({directory:h.dir,terminalId:'t',runId:'r',now,verifyMs:20000,
    pause:async()=>{},write:async()=>{},emit:()=>{},inspect:async()=>({reason:'ready',ready:true,sessionId:'session',transcriptPath:h.file})});
  q.kick=()=>{};
  t.after(()=>q.close());
  return q;
}

test('R2 observed shrink above the start offset stays invalidated across restart',async t=>{
  const h=fixture(t);h.append(meta);
  const e=await h.send(body);await weakSeen(h,e);
  const shorter=e.startOffset+1;
  assert.ok(fs.statSync(h.file).size>shorter);
  fs.truncateSync(h.file,shorter);await h.q.step();pending(e);
  assert.ok(h.log.some(([,event])=>event==='delivery-verify-error'));
  fs.truncateSync(h.file,e.startOffset);
  h.append(user('replacement-exact',body,1700));
  await h.q.close();

  let now=2000;
  const q=reopen(t,h,()=>now),restored=q.findEntry(e.id);
  pending(restored);
  assert.equal(q.displayRecord(user('replacement-exact',body,1700)),undefined);
  now=restored.verifyDeadline+1;
  await q.step();unclaimed(restored);
  assert.deepEqual(q.state.recordMap,{});
});

test('R2 first transcript appearance permits a weak receipt in a newly bound file',async t=>{
  const h=fixture(t,{fresh:true}),e=await h.send(body);
  assert.equal(e.awaitingTranscript,true);
  await weakSeen(h,e);
  assert.equal(e.awaitingTranscript,false);
  h.time(21001);await h.q.step();
  assert.equal(e.recordId,'weak-old');
  assert.equal(e.state,'delivered');
});

test('R2 restored ledgers missing write-time identity require a raw receipt',async t=>{
  const h=fixture(t),e=await h.send(body);
  delete e.transcriptIdentity;h.q.save();await h.q.close();
  let now=1000;
  const q=reopen(t,h,()=>now),restored=q.findEntry(e.id);
  h.append(user('weak-old','AB',1400));
  now=restored.verifyDeadline+1;await q.step();unclaimed(restored);
  const exact=user('raw-new',body,now);
  h.append(exact);assert.equal(q.displayRecord(exact),restored);
  assert.equal(restored.recordId,'raw-new');
});

test('R3 a prior unconfirmed raw match remains plausible across transcript rotation',async t=>{
  const h=fixture(t),a=await h.send('AB','one');
  h.append(meta);h.time(21001);await h.q.step();unclaimed(a);
  fs.renameSync(h.file,h.file+'.old');fs.writeFileSync(h.file,'');
  const b=await h.send(body,'two');
  h.append(user('from-outstanding-first','AB',b.attemptAt));
  h.time(b.verifyDeadline+1);await h.q.step();unclaimed(b);
  assert.deepEqual(h.q.state.recordMap,{});
});
