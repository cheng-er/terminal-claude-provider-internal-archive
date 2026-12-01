import test from 'node:test';
import assert from 'node:assert/strict';
import * as parser from '../../stage/terminal-chat/plugin/server/parser.mjs';

test('three parallel subagent cards keep progress, failures and terminal notifications with their parent', () => {
  const n = new parser.Normalizer();
  const card = key => n.toolRows.get('tool:' + key);
  function child(key, uuid, type, content) {
    n.acceptSubagent({uuid, type, message: {content}}, {agentId: 'child-' + key, toolUseId: key});
  }
  function notify(key, status, summary, uuid = summary) {
    n.accept({type: 'user', uuid, origin: {kind: 'task-notification'}, content:
      '<task-notification><task-id>child-' + key + '</task-id>' +
      (status ? '<status>' + status + '</status>' : '') +
      '<summary>' + summary + '</summary><result>detail ' + key + '</result></task-notification>'});
  }
  child('b', 'early', 'assistant', [{type: 'tool_use', id: 'read', name: 'Read', input: {}}]);
  for (const key of ['a', 'b', 'c']) {
    n.accept({type: 'assistant', uuid: 'parent-' + key, content: [{type: 'tool_use',
      id: key, name: 'Agent', input: {description: 'task ' + key, run_in_background: true}}]});
    n.accept({type: 'user', uuid: 'launch-' + key, toolUseResult: {agentId: 'child-' + key, isAsync: true},
      content: [{type: 'tool_result', tool_use_id: key, content: 'launched'}]});
  }
  child('b', 'failed', 'user', [{type: 'tool_result', tool_use_id: 'read', is_error: true, content: 'missing B'}]);
  for (let i = 0; i < 16; i++) child('b', 'later-' + i, 'assistant', [{type: 'tool_use', id: 'read-' + i, name: 'Read', input: {}}]);
  child('b', 'answer', 'assistant', [{type: 'text', text: 'reply B'}]);
  notify('a', 'running', 'still A');
  notify('b', null, 'waiting B');
  notify('c', 'failed', 'failed C');
  assert.equal(n.toolRows.size, 3);
  for (const key of ['a', 'b']) {
    assert.equal(card(key).state, 'running');
    assert.equal(card(key).endedAt, null);
    assert.ok(n.active.has(key));
    assert.match(card(key).description, new RegExp('task ' + key + ' · .+'));
  }
  assert.match(card('b').subagentText, /missing B/);
  assert.match(card('b').subagentText, /reply B/);
  assert.doesNotMatch(JSON.stringify(card('a')), /missing B|reply B/);
  assert.equal(card('c').state, 'failed');
  assert.match(card('c').notificationText, /failed C/);
  assert.match(card('c').notificationText, /detail c/);
  assert.doesNotMatch(card('c').notificationText, /<\/?[\w-]+>/);
  notify('a', 'completed', 'done A');
  notify('a', 'completed', 'done A');
  notify('a', 'running', 'stale A');
  assert.equal(card('a').state, 'complete');
  assert.match(card('a').description, /task a.*完成/);
  assert.match(card('a').notificationText, /done A/);
  assert.equal(n.active.has('a'), false);
  assert.equal(n.toolRows.size, 3);
});

test('local command batch prefers clean rich output within the matching command', () => {
  const command = (id, name) => ({type: 'system', subtype: 'local_command', uuid: id, content: '<command-name>' + name + '</command-name>'});
  const stdout = {type: 'system', content: '<local-command-stdout>plain</local-command-stdout>'};
  const rich = {type: 'user', isMeta: true, content: '\x1b[32m## Rich 🧑‍💻\x1b[0m'};
  const records = [command('one', '/usage'), rich, stdout, command('two', '/context'), stdout,
    {type: 'user', content: 'new prompt'}, rich, command('three', '/compact'), stdout];
  const outputs = parser.collectLocalCommandOutputs(records);
  assert.deepEqual([...outputs.keys()], ['one', 'two']);
  assert.equal(outputs.get('one').text, '## Rich 🧑‍💻');
  assert.equal(outputs.get('two').format, 'plain');
});

test('usage queries share ten callers per endpoint, account and refresh intent, including errors and close', async t => {
  const {registerHooks} = await import('node:module');
  const hook = registerHooks({resolve(name, context, next) {
    return name === 'zod' ? next(name, {...context, parentURL: new URL('../../deploy/plugin-p1/package.json', import.meta.url).href}) : next(name, context);
  }});
  let createTerminalClaudeUsageSource;
  try { ({createTerminalClaudeUsageSource} = await import('../../stage/terminal-chat/server/usage-source.ts')); }
  finally { hook.deregister(); }
  const requests = [], closed = [];
  let endpoint = 'ws://127.0.0.1:1/ws', now = 0;
  const api = createTerminalClaudeUsageSource(() => ({runtimeFile: 'fixture'}), {
    now: () => now,
    readRuntimeFile: () => JSON.stringify({url: endpoint}),
    createSocket(url) {
      const listeners = new Map();
      const emit = obj => listeners.get('message')({data: JSON.stringify(obj)});
      queueMicrotask(() => listeners.get('open')());
      return {
        addEventListener: (name, fn) => listeners.set(name, fn),
        close: () => closed.push(url),
        send(raw) {
          const frame = JSON.parse(raw);
          if (frame.type === 'hello') return emit({type: 'status'});
          const {requestId, reportIds: [id], forceRefresh = false} = frame.message;
          requests.push({url, id, forceRefresh, reply(report, error) {
            if (report) emit({type: 'usage.list_reports.update', payload: {requestId, report: {sourceId: 'claude', id, report}}});
            emit({type: 'usage.list_reports.response', payload: {requestId, error}});
          }});
        },
      };
    },
  });
  t.after(api.close);
  const fetchTen = (id = 'claude:a') => Promise.all(Array.from({length: 10}, () => api.source.fetch({reportId: id})));
  const report = {status: 'available', details: [{id: 'extra_usage', label: 'Extra usage', value: 'Disabled'}]};
  const normal = fetchTen();
  const otherAccount = fetchTen('claude:b');
  endpoint = 'ws://127.0.0.1:2/ws';
  const otherEndpoint = fetchTen();
  await Promise.resolve();
  assert.equal(requests.length, 3);
  assert.deepEqual(requests.map(r => [r.url, r.id, r.forceRefresh]), [
    ['ws://127.0.0.1:1/ws', 'claude:a', false],
    ['ws://127.0.0.1:1/ws', 'claude:b', false],
    ['ws://127.0.0.1:2/ws', 'claude:a', false],
  ]);
  requests[0].reply(report);
  requests[1].reply(null, 'account failure');
  requests[2].reply(null, 'endpoint failure');
  assert.deepEqual(await normal, Array(10).fill(report));
  assert.deepEqual(await otherAccount, Array(10).fill({status: 'error', error: 'account failure'}));
  assert.deepEqual(await otherEndpoint, Array(10).fill({status: 'error', error: 'endpoint failure'}));
  const retry = fetchTen();
  endpoint = 'ws://127.0.0.1:1/ws';
  const force = fetchTen();
  now = 300000;
  const periodic = fetchTen();
  await Promise.resolve();
  assert.deepEqual(requests.slice(3).map(r => r.forceRefresh), [false, true, false]);
  api.close();
  for (const group of [retry, force, periodic]) {
    const results = await group;
    assert.equal(results[0].status, 'error');
    assert.match(results[0].error, /取消/);
    assert.deepEqual(results, Array(10).fill(results[0]));
  }
  assert.equal(closed.length, 6);
});

test('context capacity follows transcript evidence, effective extended model and compaction post-count', async () => {
  const {UsageMapper} = await import('../../stage/terminal-chat/usage.mjs');
  let bound = 'claude-opus-4-6[1m]';
  const mapper = new UsageMapper({getModel: () => bound});
  const observe = (id, model) => mapper.observe({type: 'assistant', message: {id, model, usage: {input_tokens: 101, output_tokens: 7}}});
  const compact = (uuid, postTokens) => mapper.observe({type: 'system', subtype: 'compact_boundary', uuid, compactMetadata: {postTokens}});
  assert.equal(observe('same-model', 'claude-opus-4-6').size, 1000000);
  const actual = observe('other-model', 'claude-haiku-4-5-20251001');
  assert.deepEqual([actual.used, actual.size], [108, 200000]);
  assert.equal(observe('same-model', 'claude-opus-4-6'), null);
  assert.equal(compact('boundary', undefined), null);
  assert.deepEqual(mapper.snapshot(), actual._meta['terminal-chat/usage']);
  const counted = compact('boundary', 81);
  assert.deepEqual([counted.used, counted.size], [81, 200000]);
  assert.equal(compact('boundary', 81), null);
  assert.equal(observe('bound-fallback', 'unknown').size, 1000000);
  bound = 'another-unknown';
  assert.equal(observe('unknown-model', 'unknown'), null);
  assert.equal(observe('unknown-version', 'claude-opus-5-99'), null);
  assert.equal(compact('unknown-capacity', 51), null);
  mapper.observe({type: 'user', message: {content: 'new prompt'}});
  bound = 'claude-opus-4-6[1m]';
  assert.equal(compact('next-turn', 19).size, 1000000);
  bound = 'claude-haiku-4-5';
  mapper.reset();
  assert.equal(compact('new-run', 17).size, 200000);
});

import {ApprovalCards, approvalConnector} from '../../stage/terminal-chat/server/approval.mjs';
import {createPermissionRequest} from '../../stage/terminal-chat/permission.mjs';
import {createQuestionRequest} from '../../stage/terminal-chat/question.mjs';

const bindPermission = '_terminal_chat/permission_bind';
const showPermission = '_terminal_chat/permission_requested';
const resolvePermission = '_terminal_chat/permission_resolved';

test('a replacement stream reprojects live rows and rejects late revisions and old-stream receipts', async () => {
  const binding = {sessionId:'native', runId:'run', requestId:'p', questionIndex:0};
  const params = {...binding, toolCall:{title:'Q'}, options:[{name:'OK', optionId:'ok', kind:'allow_once'}]};
  const events = [], replies = [], controllers = [];
  const cards = new ApprovalCards('session', row => events.push(row));
  const connect = approvalConnector(async () => ({
    readable:new ReadableStream({start(ctrl){ controllers.push(ctrl); }}),
    writable:new WritableStream({write(message){ replies.push(message); }}),
  }), cards);
  async function open(capabilities = {confirmResolution:true}, questionIndex = 0) {
    const connection = await connect();
    const reader = connection.readable.getReader(), writer = connection.writable.getWriter();
    await writer.write({method:'session/load', params:{sessionId:'native'}});
    const controller = controllers.at(-1);
    async function deliver(...messages) {
      for (const [method, params] of messages) controller.enqueue({method, params});
      controller.enqueue({method:'session/update'});
      assert.equal((await reader.read()).value.method, 'session/update');
    }
    await deliver([bindPermission, {...binding, ...capabilities}], [showPermission, {...params, questionIndex}]);
    return {deliver, stop:() => reader.cancel()};
  }
  const old = await open();
  const input = {sessionId:'session', permissionId:events[0].request.id, response:{behavior:'allow'}};
  const first = assert.rejects(cards.answer(input), /transport closed/);
  await Promise.resolve();
  const current = await open();
  await first;
  assert.equal(events[2].request.id, input.permissionId);
  const second = cards.answer(input);
  await old.deliver([resolvePermission, binding], [showPermission, {...params, questionIndex:9}]);
  await old.stop();
  assert.equal(cards.pending.size, 1);
  assert.equal(events.length, 3);
  await current.deliver([showPermission, {...params, questionIndex:1}]);
  await second;
  await current.deliver([showPermission, params], [resolvePermission, binding]);
  assert.equal(cards.pending.size, 1);
  assert.equal(events.at(-1).request.id, 'permission:run:p:1');
  await cards.answer(input);
  assert.equal(replies.filter(message => message.method === '_terminal_chat/permission_reply').length, 2);
  await current.stop();
  const legacy = await open({}, 1);
  const last = events.at(-1).request.id;
  await cards.answer({...input, permissionId:last});
  assert.equal(cards.pending.size, 0);
  assert.equal(events.at(-1).permissionId, last);
  assert.equal(replies.filter(message => message.method === '_terminal_chat/permission_reply').length, 3);
  await legacy.stop();
});

test('empty rule updates keep their action and scope outside the numbered rules', async () => {
  const context = {sessionId:'s', claudeSessionId:'c', terminalId:'t', runEpoch:'r'};
  const empty = {type:'replaceRules', behavior:'allow', destination:'localSettings', rules:[]};
  const add = {type:'addRules', behavior:'allow', destination:'session', rules:[{toolName:'Read',ruleContent:'./docs/**'}]};
  for (const suggestions of [[empty], [empty, add]]) {
    const request = createPermissionRequest({context, managed:true, hookTimeoutSeconds:20,
      hook:{hook_event_name:'PermissionRequest', session_id:'c', tool_name:'Read', tool_input:{}, permission_suggestions:suggestions}},
      {getContext:() => context});
    try {
      const {toolCall, options} = request.params;
      const detail = toolCall.content.at(-1).content.text;
      for (const text of [toolCall.title, detail, options.find(o => o.optionId === 'allow_always').name]) {
        assert.match(text, /1 项空列表操作/);
        assert.doesNotMatch(text, /0 条规则/);
      }
      assert.match(detail, /^替换允许规则：.*\.claude\/settings\.local\.json/m);
      const numbered = detail.split('\n').filter(line => /^\d+\./.test(line));
      assert.equal(numbered.length, suggestions.length - 1);
      if (numbered.length) assert.match(numbered[0], /^1\. 添加允许规则：Read\(\.\/docs\/\*\*\)/);
      request.answer({outcome:{outcome:'selected', optionId:'allow_always'}}, context);
      assert.deepEqual((await request.result).body.hookSpecificOutput.decision.updatedPermissions, suggestions);
    } finally { request.cancel(); }
  }
});

test('question progress and fallback tell the user where to reply', async () => {
  const context = {sessionId:'s', claudeSessionId:'c', terminalId:'t', runEpoch:'r'};
  const options = {context, managed:true, hookTimeoutSeconds:20};
  const q = {question:'Pick', options:[{label:'A'},{label:'B'}], multiSelect:true};
  const make = questions => createQuestionRequest({...options, hook:{session_id:'c',
    hook_event_name:'PreToolUse', tool_name:'AskUserQuestion', tool_input:{questions}}}, {getContext:() => context});
  const request = make([q, {...q, question:'Next'}]);
  try {
    assert.match(request.params.toolCall.title, /1.*2/);
    request.answer({outcome:{outcome:'selected', optionId:request.params.options[0].optionId}}, context, 0);
    assert.match(request.params.toolCall.title, /已选.*A/);
    assert.ok(request.params.options.some(o => /提交本题/.test(o.name)));
  } finally { request.cancel(); }
  const completion = await make([{...q, allowFreeText:true}]).result;
  assert.match(JSON.stringify(completion.notice), /对话输入框/);
  assert.doesNotMatch(JSON.stringify(completion), /去终端|到终端/);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {HookInteractions} from '../../stage/terminal-chat/hook-interactions.mjs';
import {InteractionBridge, interactionRows} from '../../stage/terminal-chat/interactions.mjs';

async function untilWorkflow(check) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(5);
  }
  assert.fail('timed out waiting for workflow evidence');
}

test('writer success, failed mailbox publication, durable answer and consumed revision settle separately', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-u5-'));
  const sid = 'terminal-u5', reg = {terminalId:'term', runId:'run', sessionId:'claude',
    managedAgentId:'agent', managedSessionId:sid, workspaceId:'workspace'};
  fs.mkdirSync(path.join(directory, 'managed'));
  fs.writeFileSync(path.join(directory, 'managed', sid+'.json'), JSON.stringify({
    acpSessionId:sid, agentId:'agent', terminalId:'term', runId:'run', workspaceId:'workspace',
  }));
  fs.writeFileSync(path.join(directory, 'term.json'), JSON.stringify(reg));
  const hook = new HookInteractions({directory, recover:false, pollMs:15, hookTimeoutSeconds:20});
  const suggestions = [{type:'addRules', rules:[{toolName:'Bash',ruleContent:'echo:*'},
    {toolName:'Read',ruleContent:'./private/**'}], behavior:'allow', destination:'projectSettings'}];
  const event = {session_id:'claude', hook_event_name:'PermissionRequest', tool_name:'Bash',
    tool_input:{command:'echo hello'}, permission_suggestions:suggestions};
  const response = Object.assign(new EventEmitter(), {writeHead() {}, end(body) {
    this.writableFinished = true; this.body = JSON.parse(body); this.emit('finish');
  }});
  const events = [], states = [], replies = [], attempts = [], notices = [];
  const cards = new ApprovalCards('host', row => events.push(row));
  let inbox, permission;
  const transport = approvalConnector(async () => ({
    readable:new ReadableStream({start(ctrl) { inbox = ctrl; }}),
    writable:new WritableStream({write(message) {
      if (message.method === '_terminal_chat/permission_reply') {
        replies.push(message); permission.resolve(message.params.result);
      }
    }}),
  }), cards);
  const stream = await transport(), reader = stream.readable.getReader();
  const pump = reader.read();
  await stream.writable.getWriter().write({method:'session/load', params:{sessionId:sid}});
  inbox.enqueue({method:bindPermission, params:{sessionId:sid, runId:'run', confirmResolution:true}});
  const binding = row => ({sessionId:sid, runId:'run', requestId:row.id, questionIndex:row.questionIndex});
  const bridge = new InteractionBridge({directory, terminalId:'term', runId:'run', sessionId:sid,
    emit:row => notices.push(row), requestPermission(params) {
      permission = Promise.withResolvers();
      inbox.enqueue({method:showPermission, params:{sessionId:sid, runId:'run',
        requestId:params._meta['terminal-chat/request-id'], questionIndex:params._meta['terminal-chat/question-index'],
        toolCall:params.toolCall, options:params.options}});
      return permission.promise;
    }, onDecisionState(row, state) {
      states.push(state);
      if (state === 'consumed') inbox.enqueue({method:resolvePermission, params:binding(row)});
    }});
  const link = fs.linkSync;
  t.mock.method(fs, 'linkSync', (from, to) => {
    if (String(to).endsWith('.answer')) {
      attempts.push(Date.now());
      if (attempts.length <= 4) throw Object.assign(Error('fixture busy'), {code:'EBUSY'});
    }
    return link(from,to);
  });
  const handling = hook.handle(null, response, event, reg, Date.now());
  try {
    await untilWorkflow(async () => { await bridge.poll(); return events.length > 0; });
    const card = events[0].request;
    assert.match(card.title, /2/);
    assert.match(card.title + card.description, /共享|本项目/);
    assert.match(card.description, /Read\(\.\/private\/\*\*\)/);
    const [row] = interactionRows(directory, 'run');
    const answerPath = path.join(directory, 'interactions', 'run', row.id+'.answer');
    const decision = {outcome:{outcome:'selected', optionId:'allow_always'}};
    for (const changed of [{ownerToken:'foreign'}, {questionIndex:1},
      {context:{...row.context, claudeSessionId:'foreign'}}, {context:{...row.context, terminalId:'foreign'}}]) {
      fs.writeFileSync(answerPath, JSON.stringify({id:row.id, ownerToken:row.owner.token,
        context:row.context, questionIndex:row.questionIndex, response:decision, ...changed}));
      await untilWorkflow(() => !fs.existsSync(answerPath));
      assert.equal(interactionRows(directory, 'run')[0].state, 'pending');
      assert.equal(response.writableFinished, undefined);
    }
    const answer = {sessionId:'host', permissionId:card.id, response:{behavior:'allow', selectedActionId:'allow_always'}};
    const failed = assert.rejects(cards.answer(answer), /重试/);
    await untilWorkflow(() => replies.length === 1);
    assert.equal(events.length, 1);
    await untilWorkflow(async () => { await bridge.poll(); return states.includes('failed') && !cards.pending.get(card.id)?.answering; });
    await failed;
    assert.equal(attempts.length, 3);
    assert.equal(interactionRows(directory, 'run')[0].state, 'pending');
    assert.equal(cards.pending.size, 1);
    assert.ok(notices.some(row => /失败|未能|未提交/.test(JSON.stringify(row))));
    const accepting = cards.answer(answer);
    await untilWorkflow(() => states.includes('durable'));
    assert.equal(attempts.length, 5);
    assert.equal(events.length, 1);
    await handling;
    assert.deepEqual(response.body.hookSpecificOutput.decision.updatedPermissions, suggestions);
    await untilWorkflow(async () => { await bridge.poll(); return states.includes('consumed'); });
    await accepting;
    assert.equal(states.filter(state => state === 'consumed').length, 1);
    assert.equal(events.filter(row => row.type === 'session.permission_resolved').length, 1);
    assert.equal(cards.pending.size, 0);
    assert.equal(replies.length, 2);
  } finally {
    bridge.close(); hook.close(); await handling;
    inbox.close(); await pump;
    fs.rmSync(directory, {recursive:true, force:true});
  }
});

test('closing the bridge or changing revision during retry preserves the live mailbox', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-fence-'));
  const dir = path.join(directory, 'interactions', 'run');
  fs.mkdirSync(dir, {recursive:true});
  const context = {sessionId:'native', claudeSessionId:'claude', terminalId:'terminal', runEpoch:'run'};
  const link = fs.linkSync;
  const blocked = new Map();
  t.mock.method(fs, 'linkSync', (from, to) => {
    const stopped = blocked.get(path.basename(to));
    if (!stopped) return link(from,to);
    stopped.resolve();
    throw Object.assign(Error('fixture busy'), {code:'EBUSY'});
  });
  try {
    for (const mode of ['disconnect', 'revision', 'claude', 'deadline']) {
      const file = path.join(dir, mode+'.json');
      const row = {id:mode, state:'pending', context, questionIndex:0, deadline:Date.now()+10000,
        params:{toolCall:{title:'Q'}, options:[]}};
      fs.writeFileSync(file, JSON.stringify(row));
      const attempt = Promise.withResolvers();
      blocked.set(mode+'.answer', attempt);
      const writes = [], response = {outcome:{outcome:'selected', optionId:'choice'}};
      const bridge = new InteractionBridge({directory, terminalId:'terminal', runId:'run', sessionId:'native',
        emit() {}, requestPermission:async p => p._meta['terminal-chat/request-id'] === mode ? response : new Promise(()=>{}),
        onDecisionState(_row,state){writes.push(state);}});
      try {
        await bridge.poll();
        await attempt.promise;
        if (mode === 'disconnect') bridge.close();
        if (mode === 'revision') row.questionIndex++;
        if (mode === 'claude') row.context = {...context, claudeSessionId:'replacement'};
        if (mode === 'deadline') row.deadline = Date.now()-1;
        fs.writeFileSync(file, JSON.stringify(row));
        blocked.delete(mode+'.answer');
        await delay(100);
        assert.deepEqual(writes, ['pending']);
        assert.equal(fs.existsSync(path.join(dir,mode+'.answer')), false);
        assert.deepEqual(JSON.parse(fs.readFileSync(file)), row);
      } finally { bridge.close(); fs.unlinkSync(file); }
    }
  } finally { fs.rmSync(directory, {recursive:true, force:true}); }
});

function approvalMailbox(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-mailbox-'));
  const folder = path.join(directory, 'interactions', 'run');
  fs.mkdirSync(folder, {recursive:true});
  const context = {sessionId:'native', claudeSessionId:'claude', terminalId:'terminal', runEpoch:'run'};
  const row = {id:'request', state:'pending', context, questionIndex:1, deadline:Date.now()+20000,
    params:{toolCall:{title:'Question'}, options:[{optionId:'pick', kind:'allow_once', name:'Select'}]}};
  const publish = value => fs.writeFileSync(path.join(folder,'request.json'), JSON.stringify(value));
  publish(row);
  const requests = [], decisions = [], notices = [];
  const bridge = new InteractionBridge({directory, terminalId:'terminal', runId:'run', sessionId:'native',
    emit:notice => notices.push(notice), onDecisionState:(...evidence) => decisions.push(evidence),
    requestPermission(params) {
      const deferred = Promise.withResolvers();
      requests.push({params, reply:() => deferred.resolve({outcome:{outcome:'selected', optionId:'pick'}})});
      return deferred.promise;
    }});
  t.after(() => { bridge.close(); fs.rmSync(directory, {recursive:true, force:true}); });
  return {row, publish, bridge, requests, decisions, notices, answer:path.join(folder,'request.answer')};
}

for (const code of ['EPERM','EBUSY','EAGAIN']) test('existing answer delete-pending read retries '+code, async t => {
  const f = approvalMailbox(t), link = fs.linkSync, read = fs.readFileSync;
  await f.bridge.poll();
  fs.writeFileSync(f.answer, JSON.stringify({...f.row,questionIndex:0}));
  let linkAttempts = 0, readAttempts = 0;
  t.mock.method(fs, 'linkSync', (from,to) => {
    if (to === f.answer) linkAttempts++;
    return link(from,to);
  });
  t.mock.method(fs, 'readFileSync', (file,...args) => {
    if (file === f.answer && readAttempts++ === 0) {
      fs.unlinkSync(file);
      throw Object.assign(Error('delete pending'), {code});
    }
    return read(file,...args);
  });
  f.requests[0].reply();
  await untilWorkflow(() => f.decisions.some(([,state]) => state === 'durable'));
  assert.equal(linkAttempts, 2);
  assert.equal(readAttempts, 1);
  assert.deepEqual(f.decisions.map(([,state]) => state), ['pending','durable']);
  assert.equal(JSON.parse(read(f.answer)).questionIndex, 1);
  assert.equal(f.requests.length, 1);
});

test('corrupt existing answer reprojects a retryable card without overwriting the mailbox', async t => {
  const f = approvalMailbox(t);
  await f.bridge.poll();
  fs.writeFileSync(f.answer, '{broken');
  f.requests[0].reply();
  await untilWorkflow(() => f.requests.length === 2);
  assert.deepEqual(f.decisions.map(([,state]) => state), ['pending','failed']);
  assert.ok(f.decisions.at(-1)[2] instanceof SyntaxError);
  assert.ok(f.requests[1].params.toolCall._meta['terminal-chat/answer-failure']);
  assert.deepEqual(f.requests[0].params._meta, f.requests[1].params._meta);
  assert.ok(f.notices.some(n => /未能提交/.test(JSON.stringify(n))));
  assert.equal(fs.readFileSync(f.answer,'utf8'), '{broken');
  fs.unlinkSync(f.answer);
  f.requests[1].reply();
  await untilWorkflow(() => f.decisions.some(([,state]) => state === 'durable'));
  assert.equal(JSON.parse(fs.readFileSync(f.answer)).response.outcome.optionId, 'pick');
});

for (const [state, reason, outcome] of [
  ['pending', null, 'consumed'], ['answered','user_answer','consumed'],
  ['cancelled','chooser_cancelled','consumed'], ['expired','deadline','withdrawn'],
  ['cancelled','terminal_handled','withdrawn'],
]) test('decision callback carries evidence for '+(reason ?? 'new revision'), async t => {
  const f = approvalMailbox(t);
  await f.bridge.poll();
  const evidence = state === 'pending' ? {...f.row, questionIndex:2} :
    {...f.row, state, httpFinished:true, completion:{reason,update:{title:state}}};
  f.publish(evidence);
  await f.bridge.poll();
  await f.bridge.poll();
  assert.equal(f.decisions.length, 1);
  const [previous, event, , observed] = f.decisions[0];
  assert.equal(event, outcome);
  assert.deepEqual(previous, f.row);
  assert.deepEqual(observed, evidence);
});
