import assert from 'node:assert/strict';
import fs from 'node:fs';
import {registerHooks} from 'node:module';
import {projectToolResult} from '../../stage/terminal-chat/server/tool-detail-transformer.mjs';
import test from 'node:test';
import {argv, configOptions, defaults, providerCatalog, select, sessionModes} from '../../stage/terminal-chat/managed-contract.mjs';
import {incompleteNotice, ReadinessBarrier} from '../../stage/terminal-chat/readiness.mjs';
import {ApprovalCards} from '../../stage/terminal-chat/server/approval.mjs';
import {SubagentProgress} from '../../stage/terminal-chat/subagents.mjs';

test('tool output preserves the 16000-byte boundary and reports UTF-8 truncation', () => {
  const source = fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs', import.meta.url), 'utf8');
  const first = source.indexOf('function accept(ctx,record)');
  const last = source.indexOf('async function refresh(', first);
  assert.ok(first >= 0 && last > first);
  const accept = new Function('projectToolResult', source.slice(first, last) + '\nreturn accept;')(projectToolResult);
  const ctx = {inputs:new Map(), outputs:new Map(), messageIds:new Map(), reader:{extras:{observe:()=>[]}},
    normalizer:{version:0, accept(){this.version++;}}};
  const readOutput = content => {
    accept(ctx, {type:'user', message:{content:[{type:'tool_result', tool_use_id:'tool', content}]}});
    return ctx.outputs.get('tool').text;
  };
  const exact = '中'.repeat(5332) + '😀';
  assert.equal(Buffer.byteLength(exact), 16000);
  assert.equal(readOutput(exact), exact);
  assert.equal(readOutput('x'.repeat(9000)), 'x'.repeat(9000));

  const prefix = 'x'.repeat(15999);
  const raw = prefix + '中'.repeat(500);
  const suffix = `\n…（已截断，共 ${(Buffer.byteLength(raw) / 1024).toFixed(1)} KB，完整输出请看终端）`;
  assert.equal(readOutput([{type:'text', text:raw}]), prefix + suffix);
  assert.equal(readOutput(exact + 'x'), exact + '\n…（已截断，共 15.6 KB，完整输出请看终端）');
});

test('auto is selectable and exposed through Claude argv and provider mode lists', () => {
  const initial = defaults();
  const selected = select(initial, 'mode', 'auto');
  assert.equal(initial.mode, 'default');
  const ids = ['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions'];
  const args = argv(selected, undefined);
  assert.deepEqual(args.slice(args.indexOf('--permission-mode')), ['--permission-mode', 'auto']);
  const {currentModeId, availableModes} = sessionModes(selected);
  assert.equal(currentModeId, 'auto');
  assert.deepEqual(availableModes.map(mode => mode.id), ids);
  assert.deepEqual(availableModes[2], {id:'auto', name:'自动模式'});
  const option = configOptions(selected).find(option => option.id === 'mode');
  assert.equal(option.currentValue, 'auto');
  assert.deepEqual(option.options.map(mode => mode.value), ids);
  assert.deepEqual(option.options[2], {value:'auto', name:'自动模式'});
  const provider = providerCatalog();
  assert.equal(provider.defaultMode, 'default');
  assert.deepEqual(provider.modes.map(mode => mode.id), ids);
  assert.deepEqual(provider.modes[2], {id:'auto', label:'自动模式'});
});

test('subagent progress shows recent compact steps, errors and the latest reply', () => {
  const progress = new SubagentProgress();
  const observe = (uuid, type, ...content) => progress.observe({uuid, type, message:{content}},
    {agentId:'child', toolUseId:'parent'});
  let state = observe('thought', 'assistant', {type:'thinking', thinking:'THOUGHT\n' + 't'.repeat(5000)});
  assert.ok(progress.render(state).startsWith('思考：THOUGHT'));
  assert.ok(progress.render(state).length <= 123);
  assert.equal(progress.render(state).split('\n').length, 1);
  observe('old-reply', 'assistant', {type:'text', text:'stale reply'});
  for (let index = 0; index < 15; index++) {
    state = observe('call-' + index, 'assistant', {type:'tool_use', id:String(index), name:index === 14 ? '  ' : 'Read',
      input:index === 14 ? {command:'echo demo\nnext line'} : {file_path:`file-${index}/${'x'.repeat(4000)}`, body:'private bulk input'}});
    if (index < 14) observe('result-' + index, 'user', {type:'tool_result', tool_use_id:String(index),
      is_error:index === 13, content:[{type:'text', text:index === 13 ? 'Tool error ' + 'e'.repeat(4000) + '\nsecret stack' : 'bulk success'}]});
  }
  const reply = {type:'text', text:'SUBAGENT-MARKER'};
  observe('new-reply', 'assistant', reply);
  observe('new-reply', 'assistant', {type:'text', text:'duplicate record'});
  const summary = progress.render(state);
  assert.equal(state.toolUseId, 'parent');
  assert.equal(summary.split('\n')[0], '子智能体进度：已完成 13/15 步工具，1 步进行中（失败 1 步）');
  assert.match(summary, /省略 3 步/);
  assert.equal(summary.split('\n').filter(line => /^[⋯✓✗] /.test(line)).length, 12);
  assert.match(summary, /✓ Read · file-3\//);
  assert.match(summary, /✗ Read · file-13\//);
  assert.match(summary, /⋯ 工具 · echo demo next line/);
  assert.match(summary, /错误：Tool error/);
  assert.match(summary, /回复：SUBAGENT-MARKER$/);
  assert.doesNotMatch(summary, /file-0|THOUGHT|private bulk input|bulk success|secret stack|duplicate record|stale reply/);
  assert.ok(summary.length <= 4000);
});

test('subagent rendering and caches stay bounded under verbose failed tools', () => {
  const progress = new SubagentProgress();
  const record = (uuid, type, ...content) => progress.observe({uuid, type, agentId:'child', content});
  const state = record('reply', 'assistant', {type:'text', text:'latest ' + 'z'.repeat(12000)});
  for (let index = 0; index < 105; index++) {
    record('tool-' + index, 'assistant', {type:'tool_use', id:index, name:'tool'.repeat(100), input:{query:'q'.repeat(8000)}});
    record('result-' + index, 'user', {type:'tool_result', tool_use_id:index, is_error:true, content:'error '.repeat(8000)});
  }
  for (let index = 0; index < 4001; index++) record('seen-' + index, 'user');
  const summary = progress.render(state);
  assert.equal(state.items.size, 100);
  assert.equal(state.seen.size, 4000);
  assert.equal(summary.split('\n')[0], '子智能体进度：已完成 0/100 步工具（失败 100 步）');
  assert.ok(summary.length <= 4000);
  assert.equal(summary.split('\n').filter(line => line.startsWith('✗ ')).length, 12);
  assert.ok(summary.split('\n').filter(line => line.startsWith('错误：')).every(line => line.length <= 160));
  const reply = summary.split('\n').at(-1);
  assert.match(reply, /^回复：latest z/);
  assert.ok(reply.length <= 1203);
});

test('readiness immediately emits the incomplete notice when subscribing fails', async t => {
  for (const url of [undefined, 'ws://127.0.0.1:0/ws']) {
    const emitted = [];
    const barrier = new ReadinessBarrier({agentId:'fixture', url, emit:update => emitted.push(update), log(){},
      observe:() => ({ready:Promise.reject(Error('fixture unavailable')), close(){}})});
    t.after(() => barrier.close());
    await barrier.prepare();
    barrier.arm();
    assert.equal(barrier.phase, 'live');
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].params.message, incompleteNotice);
    const next = {sessionUpdate:'agent_message_chunk', content:{type:'text', text:'live'}};
    barrier.push(next);
    assert.equal(emitted.at(-1), next);
  }
});

test('successful readiness subscription waits for idle and reconciles before flushing', async t => {
  const emitted = [];
  let state, snapshots = 0;
  const replay = {sessionUpdate:'agent_message_chunk', messageId:'old', content:{type:'text', text:'snapshot'}};
  const live = {sessionUpdate:'agent_message_chunk', messageId:'new', content:{type:'text', text:'live'}};
  const barrier = new ReadinessBarrier({agentId:'fixture', url:'ws://127.0.0.1:0/ws', emit:update => emitted.push(update), log(){},
    observe(_agent, _url, onState) {
      state = onState;
      return {ready:Promise.resolve(), close(){}, async timeline() {
        snapshots++;
        return [{type:'assistant_message', messageId:'old', text:'snapshot'}];
      }};
    }});
  t.after(() => barrier.close());
  await barrier.prepare();
  barrier.push(replay);
  barrier.arm();
  barrier.push(live);
  assert.deepEqual(emitted, [replay]);
  assert.equal(barrier.phase, 'buffering');
  state({id:'fixture', status:'idle'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(snapshots, 1);
  assert.equal(barrier.phase, 'live');
  assert.deepEqual(emitted, [replay, live]);
});

test('approval cards suppress duplicate JSON only when structured detail exists', () => {
  const events = [];
  const cards = new ApprovalCards('boundary', event => events.push(event));
  const binding = {sessionId:'native', runId:'run'};
  cards.open(binding.sessionId, () => {});
  cards.receive('_terminal_chat/permission_bind', binding);
  function request(name, rawInput, ...preview) {
    cards.receive('_terminal_chat/permission_requested', {...binding, requestId:name, questionIndex:0,
      toolCall:{title:name, name, rawInput, content:preview.map(text => ({type:'content', content:{type:'text', text}}))},
      options:[{optionId:'allow', name:'Allow', kind:'allow_once'}]});
    return events.at(-1).request;
  }
  const bash = {command:'echo hello'};
  const rules = '总是允许将保存以下 1 条规则：\n1. Bash(echo:*)';
  const other = 'Additional approval context';
  const shell = request('Bash', bash, '$ echo hello\n\n' + JSON.stringify(bash, null, 2), rules, other);
  assert.deepEqual(shell.detail, {type:'shell', command:bash.command});
  assert.equal(shell.description, rules + '\n' + other);
  const edit = {file_path:'demo.mjs', old_string:'a', new_string:'b'};
  const file = request('Edit', edit, JSON.stringify(edit, null, 2));
  assert.deepEqual(file.detail, {type:'edit', filePath:'demo.mjs', oldString:'a', newString:'b'});
  assert.equal(file.description, undefined);
  const question = {questions:[{question:'Continue?'}]};
  const json = JSON.stringify(question, null, 2);
  const unknown = request('AskUserQuestion', question, json, other);
  assert.equal(unknown.detail, undefined);
  assert.equal(unknown.description, json + '\n' + other);
});

test('archiving uses a 12000ms execFile timeout and forwards archive failures', async () => {
  const transport = new URL('../../stage/terminal-chat/server/transport.mjs?p6c-archive', import.meta.url).href;
  const key = Symbol.for('p6c-archive-exec');
  const calls = [];
  let fail = false;
  globalThis[key] = (command, args, options, done) => {
    calls.push({command, args, options});
    done(fail ? Error('fixture timeout') : null);
  };
  const hook = registerHooks({resolve(specifier, context, next) {
    if (specifier === 'node:child_process' && context.parentURL === transport) {
      const stub = 'export const execFile=(...args)=>globalThis[Symbol.for("p6c-archive-exec")](...args);export function spawn(){}';
      return {url:'data:text/javascript,' + encodeURIComponent(stub), shortCircuit:true};
    }
    return next(specifier, context);
  }});
  try {
    const {archiveProviderSession} = await import(transport);
    const launch = {command:'fixture-cli', args:['fixture-entry'], env:{PASEO_HOME:'fixture'}};
    await archiveProviderSession(launch, 'fixture-session');
    assert.deepEqual(calls, [{command:launch.command, args:['fixture-entry', '--terminal-chat-direct-mcp',
      '--terminal-chat-archive', 'fixture-session'], options:{env:launch.env, windowsHide:true, timeout:12000}}]);
    fail = true;
    await assert.rejects(archiveProviderSession(launch, 'fixture-session'), /Terminal archive unavailable/);
  } finally {
    hook.deregister();
    delete globalThis[key];
  }
});
