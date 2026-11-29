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
function fixture(t,{fresh=false,inputInvalidated=()=>false}={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r1-'));
  const file=path.join(dir,'synthetic.jsonl');
  if(!fresh)fs.writeFileSync(file,'');
  let now=1000;
  const log=[],writes=[];
  const q=new DeliveryQueue({directory:dir,terminalId:'t',runId:'r',verifyMs:20000,
    now:()=>now,inputInvalidated,pause:async()=>{},write:async(_id,data)=>{writes.push(data);},emit:()=>{},
    inspect:async()=>({ready:true,reason:'ready',sessionId:'session',transcriptPath:file,awaitingTranscript:fresh}),
    log:(event,detail)=>log.push([now,event,detail])});
  q.kick=()=>{};
  t.after(async()=>{await q.close();fs.rmSync(dir,{recursive:true,force:true});});
  const queue=(text,id)=>q.enqueue({prompt:[{type:'text',text}],messageId:id})[0];
  return {q,file,dir,log,writes,queue,time:ms=>{assert(ms>=now);now=ms;},
    send:async(text,id='one')=>{const e=queue(text,id);await q.step();assert.equal(e.state,'verifying');return e;},
    append:(...rows)=>fs.appendFileSync(file,rows.map(r=>JSON.stringify(r)+'\n').join(''))};
}
function pending(e){assert.equal(e.state,'verifying');assert.equal(e.recordId,undefined);}
function unclaimed(e){assert.equal(e.recordId,undefined);assert.equal(e.state,'unverified');}

function watchTranscriptReads(t,file,{maxRead=Infinity}={}){
  const fds=new Set(),reads=[],whole=[];
  const {openSync,closeSync,readSync,readFileSync}=fs;
  t.mock.method(fs,'openSync',(name,...args)=>{
    const fd=openSync(name,...args);
    if(name===file)fds.add(fd);
    return fd;
  });
  t.mock.method(fs,'closeSync',fd=>{fds.delete(fd);return closeSync(fd);});
  t.mock.method(fs,'readSync',(fd,buffer,offset,length,position)=>{
    if(!fds.has(fd))return readSync(fd,buffer,offset,length,position);
    const bytes=readSync(fd,buffer,offset,Math.min(length,maxRead),position);
    reads.push({position,bytes});
    return bytes;
  });
  t.mock.method(fs,'readFileSync',(source,...args)=>{
    const contents=readFileSync(source,...args);
    if(source===file||fds.has(source))whole.push(Buffer.byteLength(contents));
    return contents;
  });
  return {reads,whole};
}

test('F5 skips 50 assistant records in a long history and confirms a late user by position',async t=>{
  const h=fixture(t);
  const history=(JSON.stringify({...meta,pad:'x'.repeat(1024)})+'\n').repeat(8192);
  fs.writeFileSync(h.file,history);
  const e=await h.send('late confirmation');
  assert.ok(e.startOffset>=8*1024*1024);
  h.time(e.verifyDeadline+1);
  await h.q.step();
  unclaimed(e);
  const {reads,whole}=watchTranscriptReads(t,h.file);
  const later=Array.from({length:50},(_,i)=>({type:'assistant',sessionId:'session',uuid:'assistant-'+i}));
  h.append(...later);
  const scans=t.mock.method(h.q,'match');
  for(const row of later)assert.equal(h.q.displayRecord(row),undefined);
  assert.equal(h.q.displayRecord(meta),undefined);
  assert.equal(h.q.displayRecord({type:'system',subtype:'turn_duration'}),undefined);
  assert.equal(scans.mock.callCount(),0);
  assert.deepEqual(whole,[]);
  assert.deepEqual(reads,[]);
  const receipt=user('late-user',e.body,e.verifyDeadline+1);
  h.append(receipt);
  assert.equal(h.q.displayRecord(receipt),e);
  assert.equal(e.state,'delivered');
  assert.equal(h.q.state.recordMap[receipt.uuid],e.id);
  assert.deepEqual(whole,[]);
  assert.equal(reads[0].position,e.startOffset-1);
  assert.equal(reads.reduce((sum,read)=>sum+read.bytes,0),fs.statSync(h.file).size-e.startOffset+1);
});

test('F5 bounded partial reads keep absolute offsets through half lines, CRLF and UTF-8',async t=>{
  const h=fixture(t),e=await h.send(body);
  const head=JSON.stringify({...meta,note:'前缀😀'})+'\r\n';
  const row=user('unicode','内容😀',1400), line=JSON.stringify(row)+'\n';
  const partial=JSON.stringify(user('unclosed','尾部',1401));
  fs.writeFileSync(h.file,head+line+partial);
  const {reads,whole}=watchTranscriptReads(t,h.file,{maxRead:17});
  const firstEnd=Buffer.byteLength(head), secondEnd=Buffer.byteLength(head+line), fileEnd=Buffer.byteLength(head+line+partial);
  assert.deepEqual(h.q.receipts(e,{start:0,end:Infinity}),[
    {record:{...meta,note:'前缀😀'},offset:0,end:firstEnd},
    {record:row,offset:firstEnd,end:secondEnd},
  ]);
  assert.equal(reads[0].position,0);
  assert.equal(reads.reduce((sum,read)=>sum+read.bytes,0),fileEnd);
  reads.length=0;
  const start=firstEnd-5;
  assert.deepEqual(h.q.receipts(e,{start,end:secondEnd}),[{record:row,offset:firstEnd,end:secondEnd}]);
  assert.equal(reads[0].position,start-1);
  assert.equal(reads.reduce((sum,read)=>sum+read.bytes,0),secondEnd-start+1);
  reads.length=0;
  assert.deepEqual(h.q.receipts(e,{start:fileEnd,end:Infinity}),[]);
  assert.deepEqual(reads,[]);
  assert.deepEqual(whole,[]);
});

test('F5 reuses unchanged transcript bytes but settles a weak receipt when the window closes',async t=>{
  const h=fixture(t),e=await h.send(body);
  const {reads,whole}=watchTranscriptReads(t,h.file);
  const weak=user('weak','AB',1400);
  h.time(1400);h.append(weak);
  assert.equal(h.q.displayRecord(weak),undefined);
  pending(e);
  assert.ok(reads.length>0);
  reads.length=0;
  assert.equal(h.q.displayRecord(weak),undefined);
  assert.equal(h.q.displayRecord(user('absent','other',1400)),undefined);
  h.time(e.verifyDeadline+1);
  await h.q.step();
  assert.equal(e.state,'delivered');
  assert.equal(h.q.state.recordMap[weak.uuid],e.id);
  assert.deepEqual(reads,[]);
  assert.deepEqual(whole,[]);
});

for(const change of ['replacement','truncation','disappearance','same-size rewrite']){
  test('F5 revalidates a cached window on '+change,async t=>{
    const h=fixture(t),e=await h.send(body);
    await weakSeen(h,e);
    const replacement=user('weak-new','AB',1400);
    if(change==='replacement'){
      fs.renameSync(h.file,h.file+'.old');
      h.append(replacement);
    }else if(change==='truncation')fs.truncateSync(h.file,0);
    else if(change==='disappearance')fs.unlinkSync(h.file);
    else {
      assert.equal(Buffer.byteLength(JSON.stringify(replacement)+'\n'),fs.statSync(h.file).size);
      fs.writeFileSync(h.file,JSON.stringify(replacement)+'\n');
      fs.utimesSync(h.file,new Date(1000),new Date(1000));
    }
    assert.equal(h.q.displayRecord(replacement),undefined);
    assert.equal(Boolean(e.transcriptInvalidated),change!=='same-size rewrite');
    h.time(e.verifyDeadline+1);
    await h.q.step();
    if(change==='same-size rewrite')assert.equal(e.recordId,'weak-new');
    else {unclaimed(e);assert.deepEqual(h.q.state.recordMap,{});}
  });
}

test('F5 validates the file even when a later send bounds the earlier window to zero bytes',async t=>{
  const h=fixture(t),e=await h.send(body);
  h.time(e.verifyDeadline+1);
  await h.q.step();unclaimed(e);
  const next=await h.send('second','two');
  assert.equal(e.startOffset,next.startOffset);
  fs.renameSync(h.file,h.file+'.old');
  h.append(user('raw',e.body,e.verifyDeadline+1));
  const {reads,whole}=watchTranscriptReads(t,h.file);
  assert.equal(h.q.match(e),false);
  assert.equal(e.transcriptInvalidated,true);
  assert.deepEqual(reads,[]);
  assert.deepEqual(whole,[]);
});

for(const started of [{type:'assistant'},meta,{type:'system',subtype:'turn_duration'}]){
  test('F5 closeDirectMenu recognizes model activity from '+(started.subtype??started.type),async t=>{
    const h=fixture(t);
    h.append({type:'assistant',sessionId:'session'});
    const e=await h.send('/compact keep notes');
    h.q.managed=true;
    h.q.inspect=async()=>{assert.fail('model already started');};
    h.append({...started,sessionId:'session'});
    const writeCount=h.writes.length;
    const {reads,whole}=watchTranscriptReads(t,h.file);
    assert.equal(await h.q.closeDirectMenu(e),false);
    assert.equal(e.modelStarted,true);
    assert.equal(h.writes.length,writeCount);
    assert.deepEqual(whole,[]);
    assert.equal(reads[0].position,e.startOffset-1);
  });
}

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
    sessionId:a.sessionId,transcriptPath:h.file,transcriptIdentity:a.transcriptIdentity,
    verifyDeadline:21100,writtenVerifyDeadline:21100});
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

test('T1 zero PTY writes after pre-paste disconnect stay queued and prevent a weak claim after reconnect and restart',async t=>{
  let invalidated=true;
  const h=fixture(t,{inputInvalidated:()=>invalidated}),e=h.queue(body,'send');
  await h.q.step();
  assert.deepEqual(h.writes,[]);
  assert.equal(e.state,'queued');
  assert.equal(e.startOffset,undefined);
  assert.equal(e.attemptAt,undefined);
  invalidated=false;
  h.time(10000);
  const retry=user('manual-retry','AB',10000);
  h.append(retry);
  assert.equal(h.q.displayRecord(retry),undefined);
  h.time(21001);
  const activity={type:'assistant',sessionId:'session',uuid:'next-record',timestamp:new Date(21001).toISOString()};
  h.append(activity);
  h.q.displayRecord(activity);
  assert.equal(e.state,'queued');
  assert.deepEqual(h.q.state.recordMap,{});
  await h.q.close();
  const q=reopen(t,h,()=>61000);
  assert.equal(q.displayRecord(retry),undefined);
  assert.equal(q.findEntry('send').state,'queued');
  assert.deepEqual(q.state.recordMap,{});
});

test('T2 closed no-evidence window leaves a post-deadline manual retry independent',async t=>{
  const h=fixture(t),e=await h.send(body,'send');
  assert.deepEqual(h.writes,['\x1b[200~'+body+'\x1b[201~','\r']);
  assert.equal(e.verifyDeadline,21000);
  h.time(21001);await h.q.step();unclaimed(e);
  h.time(61000);
  const retry=user('manual-after-timeout','AB',61000);
  h.append(retry);
  assert.equal(h.q.displayRecord(retry),undefined);
  unclaimed(e);
  assert.deepEqual(h.q.state.recordMap,{});
});

test('T3 a receipt generated inside the window still binds when first read after timeout',async t=>{
  for(const recordedAt of [1400,21000]){
    const h=fixture(t),e=await h.send(body,'send');
    h.time(21001);await h.q.step();unclaimed(e);
    h.time(61000);
    const reply=user('actually-from-send','AB',recordedAt);
    h.append(reply);
    assert.equal(h.q.displayRecord(reply),e);
    assert.equal(e.state,'delivered');
    assert.equal(e.recordId,reply.uuid);
    assert.equal(e.cardSnapshot.rawInput.reconciled,true);
    assert.deepEqual(h.q.state.recordMap,{'actually-from-send':'send'});
  }
});

test('T2 a missing timestamp leaves weak text unconfirmed and permits a raw receipt',async t=>{
  const h=fixture(t),e=await h.send(body);
  h.append(user('untimed-weak','AB'));
  h.time(21001);await h.q.step();unclaimed(e);
  const exact=user('untimed-exact',body);
  h.append(exact);
  assert.equal(h.q.displayRecord(exact),e);
  assert.equal(e.recordId,exact.uuid);
  assert.deepEqual(h.q.state.recordMap,{'untimed-exact':e.id});
});

test('T2 restart can renew polling without widening the written receipt time window',async t=>{
  const h=fixture(t),e=await h.send(body);
  assert.equal(e.verifyDeadline,21000);
  await h.q.close();
  let now=10000;
  const q=reopen(t,h,()=>now),restored=q.findEntry(e.id);
  assert.equal(restored.verifyDeadline,30000);
  now=25000;
  h.append(user('during-recovery-only','AB',25000));
  await q.step();pending(restored);
  now=30001;
  await q.step();unclaimed(restored);
  assert.deepEqual(q.state.recordMap,{});
});

test('T2 revoking a queue extension also revokes time eligibility in the same scan',async t=>{
  const h=fixture(t),e=await h.send(body);
  const event=(uuid,time)=>({type:'queue-operation',operation:'enqueue',sessionId:'session',
    uuid,timestamp:new Date(time).toISOString(),content:'AB'});
  h.time(1400);
  h.append(event('first-enqueue',1400));
  await h.q.step();pending(e);
  assert.equal(e.verifyDeadline,1801400);
  h.time(25000);
  h.append(event('second-enqueue',1500),user('past-original-cutoff','AB',25000));
  await h.q.step();unclaimed(e);
  assert.equal(e.verifyDeadline,21000);
  assert.deepEqual(h.q.state.recordMap,{});
});

const queueOperation=(content,time)=>({
  type:'queue-operation',operation:'enqueue',sessionId:'session',content,
  ...(time===undefined?{}:{timestamp:new Date(time).toISOString()}),
});
const queuedCommand=(uuid,time)=>({
  type:'attachment',sessionId:'session',uuid,timestamp:new Date(time).toISOString(),
  attachment:{type:'queued_command',origin:{kind:'human'},prompt:'AB'},
});

for(const enqueueTime of [1500,21000,60000,undefined]){
  const qualifies=enqueueTime!==undefined&&enqueueTime<=21000;
  test('queue extension after recovery uses written window for enqueue at '+(enqueueTime??'no timestamp'),async t=>{
    const h=fixture(t),entry=await h.send(body,'original-send');
    assert.equal(entry.writtenVerifyDeadline,21000);
    assert.equal(entry.claudeQueuedAt,undefined);
    assert.deepEqual(h.writes,['\x1b[200~'+body+'\x1b[201~','\r']);
    await h.q.close();

    const uuid=qualifies?'genuine-queued-user':'manual-retry-uuid';
    const event=queueOperation(enqueueTime===undefined?body:'AB',enqueueTime);
    const receipt=queuedCommand(uuid,60100);
    h.append(event,receipt);
    let now=61000;
    const q=reopen(t,h,()=>now),restored=q.findEntry(entry.id);
    assert.equal(restored.writtenVerifyDeadline,21000);
    assert.equal(restored.verifyDeadline,81000);
    q.freezeWritten([restored.id]);
    q.displayRecord(event);
    q.displayRecord(receipt);
    await q.step();pending(restored);
    assert.equal(restored.verifyDeadline,qualifies?1861000:81000);
    assert.equal(restored.claudeQueuedAt,qualifies?61000:undefined);
    now=restored.verifyDeadline+1;await q.step();
    if(qualifies){
      assert.equal(restored.state,'delivered');
      assert.equal(restored.recordId,uuid);
      assert.deepEqual(q.state.recordMap,{[uuid]:'original-send'});
    }else{
      unclaimed(restored);
      assert.deepEqual(q.state.recordMap,{});
    }
  });
}

for(const wasUnverified of [false,true])test(
  'persisted unqualified queue evidence cannot extend weak admission after '+(wasUnverified?'timeout':'recovery'),
  async t=>{
    const h=fixture(t),entry=await h.send(body,'original-send');
    // A ledger previously written by the unbounded queue extension.
    Object.assign(entry,{originalVerifyDeadline:81000,claudeQueuedAt:61000,verifyDeadline:1861000});
    if(wasUnverified)h.q.settle(entry,'unverified');
    else h.q.save();
    await h.q.close();

    const manual=queuedCommand('manual-retry-uuid',60100);
    h.append(queueOperation('AB',60000),manual);
    let now=wasUnverified?1861001:61000;
    const q=reopen(t,h,()=>now),restored=q.findEntry(entry.id);
    assert.equal(q.displayRecord(manual),undefined);
    if(!wasUnverified){
      pending(restored);
      assert.equal(restored.verifyDeadline,81000);
      assert.equal(restored.claudeQueuedAt,undefined);
      now=81001;
      await q.step();
    }
    unclaimed(restored);
    assert.deepEqual(q.state.recordMap,{});
  },
);

test('a valid queue extension still admits a timely queued receipt first read after timeout',async t=>{
  const h=fixture(t),entry=await h.send(body);
  h.time(1500);
  h.append(queueOperation('AB',1500));
  await h.q.step();pending(entry);
  assert.equal(entry.verifyDeadline,1801500);
  h.time(1801501);await h.q.step();unclaimed(entry);
  await h.q.close();

  const row=queuedCommand('genuine-queued-user',60100);
  h.append(row);
  const q=reopen(t,h,()=>1801501),restored=q.findEntry(entry.id);
  assert.equal(q.displayRecord(row),restored);
  assert.equal(restored.state,'delivered');
  assert.equal(restored.recordId,row.uuid);
});
