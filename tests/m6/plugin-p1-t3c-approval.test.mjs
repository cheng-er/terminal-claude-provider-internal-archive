import assert from 'node:assert/strict';
import test from 'node:test';

const root = new URL('../../stage/terminal-chat/', import.meta.url);
const card = {sessionId: 'native', runId: 'run-a', requestId: 'ask', questionIndex: 0};
const toolCall = {title: 'AskUserQuestion', rawInput: {question: 'Pick one'}};
const options = [{optionId: 'yes', name: 'Yes', kind: 'allow_once'}];
const show = '_terminal_chat/permission_requested';
const withdraw = '_terminal_chat/permission_resolved';

test('closing one session withdraws only its cards', async () => {
  const first = await fixture(), second = await fixture();
  first.cards.close();
  assert.deepEqual(first.events.map(e => e.type), ['session.permission','session.permission_resolved']);
  assert.deepEqual(second.events.map(e => e.type), ['session.permission']);
  const accepting = second.cards.answer({sessionId:'boundary', permissionId:second.events[0].request.id, response:{behavior:'allow',selectedActionId:'yes'}});
  await Promise.resolve();
  assert.equal(second.events.length, 1);
  second.cards.receive(withdraw, card);
  await accepting;
  assert.equal(first.replies.length, 0);
  assert.equal(second.replies.length, 1);
});

async function fixture(capabilities = {confirmResolution:true}, overrides) {
  const {ApprovalCards} = await import(new URL('server/approval.mjs', root));
  const events = [], replies = [], diagnostics = [];
  const cards = new ApprovalCards('boundary', event => events.push(event), code => diagnostics.push(code), overrides);
  cards.open('native', message => replies.push(message));
  cards.receive('_terminal_chat/permission_bind', {...card, ...capabilities});
  cards.receive(show, {...card, toolCall, options});
  return {cards, events, replies, diagnostics};
}

for (const [label, capabilities, overrides, waits] of [
  ['legacy bind', {}, undefined, false],
  ['confirming bind', {confirmResolution:true}, undefined, true],
  ['legacy override', {confirmResolution:true}, {confirmResolution:false}, false],
  ['confirming override', {}, {confirmResolution:true}, true],
]) {
  test(label + ' settles once at the negotiated boundary', async () => {
    const {cards, events, replies} = await fixture(capabilities, overrides);
    const id = events[0].request.id;
    const answering = cards.answer({sessionId:'boundary', permissionId:id, response:{behavior:'allow'}});
    await new Promise(setImmediate);
    assert.equal(replies.length, 1);
    assert.equal(cards.pending.has(id), waits);
    assert.equal(events.length, waits ? 1 : 2);
    cards.receive(withdraw, card);
    await answering;
    assert.equal(cards.pending.size, 0);
    assert.equal(events.length, 2);
  });
}

for (const [name, action, replyCount] of [
  ['normal choice and duplicate click', async ({cards, events}) => {
    const answer = {sessionId:'boundary', permissionId:events[0].request.id, response:{behavior:'allow',selectedActionId:'yes'}};
    const accepting = Promise.all([cards.answer(answer), cards.answer(answer)]);
    await Promise.resolve();
    assert.equal(events.length, 1);
    cards.receive(withdraw, card);
    await accepting;
  }, 1],
  ['timeout and late click', async ({cards, events}) => {
    cards.receive(withdraw, card);
    await cards.answer({sessionId:'boundary', permissionId:events[0].request.id,response:{behavior:'allow'}});
  }, 0],
  ['late answer after run replacement', async ({cards,events}) => {
    const permissionId=events[0].request.id;
    cards.receive('_terminal_chat/permission_bind',{...card,runId:'run-b'});
    await cards.answer({sessionId:'boundary',permissionId,response:{behavior:'allow',selectedActionId:'yes'}});
  }, 0],
  ['transport exit including duplicate cleanup', ({cards}) => {cards.close(); cards.close();}, 0],
]) {
  test(name, async () => {
    const state = await fixture();
    await action(state);
    assert.deepEqual(state.events.map(e => e.type), ['session.permission','session.permission_resolved']);
    assert.equal(state.events[1].permissionId, state.events[0].request.id);
    assert.equal(state.replies.length, replyCount);
    if (replyCount) assert.deepEqual(state.replies[0].params, {
      ...card, result:{outcome:{outcome:'selected',optionId:'yes'}},
    });
  });
}

test('wrong session, run, request or revision cannot withdraw or answer a card', async () => {
  const {cards, events, replies, diagnostics} = await fixture();
  for (const changed of [{sessionId:'another'},{runId:'run-b'},{requestId:'other'},{questionIndex:1}]) {
    cards.receive(withdraw, {...card,...changed});
  }
  await assert.rejects(cards.answer({sessionId:'boundary',permissionId:'bad',response:{behavior:'allow'}}),/Unknown ACP permission/);
  await assert.rejects(cards.answer({sessionId:'foreign',permissionId:events[0].request.id,response:{behavior:'allow'}}),/Unknown ACP permission/);
  assert.equal(events.length,1);
  assert.equal(replies.length,0);
  assert.ok(diagnostics.length > 0);
});

test('retired run and settled-card replays leave distinct diagnostic codes', async () => {
  // Takeover changes run IDs, and the hook allocates a new revision for every card.
  const {cards,events,diagnostics}=await fixture();
  const permissionId=events[0].request.id;
  cards.receive(withdraw,card);
  cards.receive(show,{...card,toolCall,options});
  cards.receive('_terminal_chat/permission_bind',{...card,runId:'run-b'});
  cards.receive('_terminal_chat/permission_bind',card);
  await cards.answer({sessionId:'boundary',permissionId,response:{behavior:'allow'}});
  assert.deepEqual(diagnostics,['APPROVAL_SETTLED_REPLAY','APPROVAL_RETIRED_RUN']);
  assert.equal(events.length,2);
});

test('deny cancels the original question and invalid actions leave it pending', async () => {
  const {cards, events, replies} = await fixture();
  const input = {sessionId:'boundary', permissionId:events[0].request.id};
  await cards.answer({...input,response:{behavior:'deny',selectedActionId:'yes'}});
  assert.equal(events.length,1);
  const accepting = cards.answer({...input,response:{behavior:'deny'}});
  await Promise.resolve();
  assert.deepEqual(replies[0].params.result,{outcome:{outcome:'cancelled'}});
  assert.equal(events.length,1);
  cards.receive(withdraw,card);
  await accepting;
  assert.equal(events[1].type,'session.permission_resolved');
});

test('an interrupted bridge stream withdraws every published card', async () => {
  const {ApprovalCards,approvalConnector}=await import(new URL('server/approval.mjs',root));
  const events = [];
  const cards = new ApprovalCards('boundary', event=>events.push(event));
  let incoming;
  const connect=async()=>({
    readable:new ReadableStream({start(controller){incoming=controller;}}),
    writable:new WritableStream(),
  });
  const connection=await approvalConnector(connect,cards)();
  const sink=connection.writable.getWriter();
  const source=connection.readable.getReader();
  await sink.write({id:1,method:'session/new'});
  incoming.enqueue({method:'_terminal_chat/permission_bind',params:card});
  incoming.enqueue({id:1,result:{sessionId:'native'}});
  assert.equal((await source.read()).value.id,1);
  incoming.enqueue({method:show,params:{...card,toolCall,options}});
  incoming.enqueue({method:show,params:{...card,requestId:'second',toolCall,options}});
  incoming.enqueue({method:'session/update'});
  assert.equal((await source.read()).value.method,'session/update');
  incoming.error(Error('bridge terminated'));
  await assert.rejects(source.read(),/bridge terminated/);
  assert.deepEqual(events.map(event=>event.type),[
    'session.permission','session.permission','session.permission_resolved','session.permission_resolved',
  ]);
});

test('a forced process exit withdraws cards over the production connector', {timeout:15000}, async t => {
  const {ApprovalCards,approvalConnector}=await import(new URL('server/approval.mjs',root));
  const {bridgeConnector}=await import(new URL('server/transport.mjs',root));
  const {PromptBinding}=await import(new URL('server/prompt-binding.mjs',root));
  const notices=[
    {method:'_terminal_chat/permission_bind',params:card},
    {method:show,params:{...card,toolCall,options}},
    {method:show,params:{...card,requestId:'second',toolCall,options}},
    {method:'session/update'},
  ];
  const script = `
    const notices=${JSON.stringify(notices)};
    const {createInterface}=require('node:readline');
    createInterface({input:process.stdin}).once('line',line=>{
      const request=JSON.parse(line);
      for(const row of [notices[0],{id:request.id,result:{sessionId:'native',fixturePid:process.pid}},...notices.slice(1)]){
        console.log(JSON.stringify(row));
      }
    });`;
  const events=[];
  const cards=new ApprovalCards('boundary',event=>events.push(event));
  const transport=approvalConnector(bridgeConnector(
    {command:process.execPath,args:['-e',script,'--'],env:{...process.env,NODE_OPTIONS:''}}, {}, new PromptBinding(),
  ),cards);
  t.after(()=>transport.shutdown().catch(()=>{}));
  const stream=await transport();
  const source=stream.readable.getReader();
  await stream.writable.getWriter().write({id:1,method:'session/new'});
  const {value:opened}=await source.read();
  assert.ok(opened.result.fixturePid>0);
  assert.equal((await source.read()).value.method,'session/update');
  process.kill(opened.result.fixturePid,'SIGKILL');
  assert.equal((await source.read()).done,true);
  assert.deepEqual(events.map(event=>event.type),[
    'session.permission','session.permission','session.permission_resolved','session.permission_resolved',
  ]);
});
