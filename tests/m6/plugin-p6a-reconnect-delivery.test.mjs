import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {PromptBinding} from '../../stage/terminal-chat/server/prompt-binding.mjs';

const bridgeSource=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8');

test('a lost daemon client is closed and recreated only once for concurrent inspections', async () => {
  const original={isConnected:false,closed:0,async close(){this.closed++;}};
  const ctx={terminalClient:original};
  const connected=[];
  class DaemonClient {
    async connect(){this.isConnected=true;connected.push(this);}
    async close(){this.isConnected=false;}
  }
  const start=bridgeSource.indexOf(' async function ensureTerminalClient()');
  const end=bridgeSource.indexOf(' ctx.delivery=new DeliveryQueue',start);
  assert.ok(start>=0&&end>start);
  const create=new Function('ctx','DaemonClient','currentRun','localEndpoint','boundTerminalId',`
    let connecting,retryAt=0;
    ${bridgeSource.slice(start,end)}
    return ensureTerminalClient;
  `);
  const ensure=create(ctx,DaemonClient,()=>true,()=> 'ws://127.0.0.1:9/','term');
  const [one,two]=await Promise.all([ensure(),ensure()]);
  assert.equal(one,two);
  assert.equal(ctx.terminalClient,one);
  assert.equal(original.closed,1);
  assert.equal(connected.length,1);
});

test('a cancel received before the queued prompt starts does not discard that prompt', async () => {
  const start=bridgeSource.indexOf('async function handleSessionRequest(');
  const end=bridgeSource.indexOf("if(process.argv.includes('--terminal-chat-read-catalog'))",start);
  assert.ok(start>=0&&end>start);
  const create=new Function('deps',`
    const {parseMessage,routeCommand,resumeGuard,promptRun,throwIfCancelled,forwardNotice,holdAnswer,finishForeground,log}=deps;
    const directory=null, cancelEpoch=9;
    let currentPrompt;
    ${bridgeSource.slice(start,end)}
    return handleSessionRequest;
  `);
  const delivered=[];
  const ctx={requests:{},delivery:{enqueue:input=>{delivered.push(input.prompt[0].text);return [];}},activity:{open(){}}};
  const handle=create({parseMessage:body=>({body}),routeCommand:()=>null,resumeGuard:{intercept:()=>false},
    promptRun:ctx=>ctx,throwIfCancelled:signal=>signal.throwIfAborted(),forwardNotice:()=>null,holdAnswer:()=>{},finishForeground:()=>{},log:()=>{}});
  const prompt={id:1,method:'session/prompt',params:{prompt:[{type:'text',text:'queued after load'}]}};
  await handle(ctx,prompt,prompt.params,8,()=>{});
  assert.deepEqual(delivered,['queued after load']);
});

test('a cancelled unwritten message can be retried with the same identity', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'p6a-delivery-'));
  const queue = new DeliveryQueue({directory, terminalId:'terminal', runId:'run',
    inspect:async()=>({ready:false}), write:async()=>assert.fail('unexpected write'), emit:()=>{}});
  t.after(async()=>{ await queue.close(); fs.rmSync(directory, {recursive:true, force:true}); });
  const prompt = {messageId:'one', prompt:[{type:'text', text:'message'}]};
  const [first] = queue.enqueue(prompt, 'turn-1');
  queue.cancel();
  assert.equal(first.state, 'cancelled');
  const [retried] = queue.enqueue(prompt, 'turn-2');
  assert.equal(retried.state, 'queued');
  assert.equal(retried.id, first.id);
  assert.equal(queue.state.entries.length, 1);
  assert.equal(queue.enqueue(prompt, 'turn-3')[0], retried);
});

test('a disconnect after the paste does not submit or replay the uncertain message', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'p6a-write-'));
  const transcriptPath = path.join(directory,'transcript.jsonl');
  fs.writeFileSync(transcriptPath, '');
  const writes=[];
  let connection=1;
  let currentBinding=1;
  const queue = new DeliveryQueue({directory,terminalId:'term',runId:'run',emit:()=>{},
    inspect:async()=>{currentBinding=connection;return {ready:true,sessionId:'claude',transcriptPath};},
    pause:async()=>{},inputInvalidated:()=>currentBinding!==connection,
    watchWriteConnection:()=>{const used=currentBinding;return ()=>used!==connection;},
    write:async(_,bytes)=>{writes.push(bytes);if(bytes.includes('first'))connection++;}});
  queue.kick=()=>{};
  t.after(async()=>{await queue.close();fs.rmSync(directory,{recursive:true,force:true});});
  const enqueue=(id,text)=>queue.enqueue({messageId:id,prompt:[{type:'text',text}]},'turn')[0];
  const first=enqueue('one','first');
  await queue.step();
  assert.equal(first.state,'unverified');
  assert.equal(enqueue('one','first'),first);
  const next=enqueue('two','second');
  await queue.step();
  assert.equal(next.state,'verifying');
  assert.equal(writes.filter(bytes=>bytes.includes('first')).length,1);
  assert.equal(writes.filter(bytes=>bytes==='\r').length,1);
  queue.settle(next,'delivered');
  assert.equal(enqueue('two','second'),next);
  await queue.step();
  assert.equal(writes.length,3);
});

test('recovered queued messages keep their card identity and terminal states are observed', () => {
  const entries=[{id:'queued',state:'queued'},{id:'verifying',state:'verifying'}];
  const emitted=[];
  const activity=new Activity({queue:{state:{entries},findEntry:id=>entries.find(e=>e.id===id)},emit:u=>emitted.push(u)});
  activity.trackRecoveredDelivery();
  assert.equal(activity.pending('queued'),true);
  assert.equal(activity.pending('verifying'),true);
  entries[0].state='delivered';entries[1].state='unverified';
  activity.checkDelivery();
  assert.equal(activity.pending('queued'),false);
  assert.equal(activity.pending('verifying'),false);
  assert.equal(emitted[0].params.level,'warning');
});

test('transport teardown rejects waiting admissions and preserves already serialized admission', async () => {
  const binding=new PromptBinding();
  await binding.admit('one',async()=>{
    const frame=binding.serialize({method:'session/prompt',id:1,params:{}});
    assert.equal(frame.params.messageId,'one');
    binding.close();
  });
  await assert.rejects(binding.admit('two',()=>assert.fail('closed transport wrote a prompt')),/transport is closed/);
});
