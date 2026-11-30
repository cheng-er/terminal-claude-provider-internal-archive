import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {noticeUpdate} from '../../stage/terminal-chat/server/notice-transformer.mjs';
import {managedNoticeEvent} from '../../stage/terminal-chat/managed-notice.mjs';

const stage = fileURLToPath(new URL('../../stage/terminal-chat/', import.meta.url));

function compileHandleSessionRequest(deps) {
  const source = fs.readFileSync(path.join(stage, 'bridge.mjs'), 'utf8');
  const take = (from, to) => {
    const first = source.indexOf(from), last = source.indexOf(to, first);
    assert.ok(first >= 0 && last > first, from);
    return source.slice(first, last);
  };
  const create = new Function('deps', `
    const {send,result,noticeUpdate,readyManaged,saveImages,path,parseMessage,routeCommand,resumeGuard,promptRun,
      throwIfCancelled,pendingInteraction,announceMcpWait,log,missingRecoveryNotice,forwardNotice,holdAnswer,
      showBlockedMode,deliverManagedNotice,configOptions}=deps;
    const directory='fixture', process={env:{}}, transportClosed=true;
    let currentPrompt;
    ${take('const emitUpdate=', 'function flushTools(')}
    ${take('async function handleSessionRequest(', "if(process.argv.includes('--terminal-chat-read-catalog'))")}
    return handleSessionRequest;
  `);
  return create(deps);
}

test('v1.0.3: UI option/mode switches do not emit routine info notices into chat', async () => {
  const frames = [];
  const calls = [];
  const managed = {
    runtime: {},
    async set(id, value) {
      calls.push([id, value]);
      return {
        configOptions: [{id, currentValue: value}],
        notice: `${id}：${value}（下一条消息生效，当前 old）`,
      };
    },
  };
  const ctx = {requests: {}, managed};
  const handle = compileHandleSessionRequest({
    send: (_ctx, frame) => frames.push(frame),
    result: (_ctx, id, r) => frames.push({jsonrpc: '2.0', id, result: r}),
    noticeUpdate,
    path,
    readyManaged: async c => ({ctx: c}),
    saveImages: async () => ({paths: [], rejected: []}),
    parseMessage: body => ({body}),
    routeCommand: () => null,
    resumeGuard: {intercept: () => false},
    promptRun: c => c,
    throwIfCancelled: s => s.throwIfAborted(),
    pendingInteraction: () => false,
    announceMcpWait() {},
    log() {},
    missingRecoveryNotice: 'missing',
    forwardNotice: () => '',
    holdAnswer() {},
    showBlockedMode() {},
    update() {},
    deliverManagedNotice: async () => false,
    configOptions: () => [],
  });

  await handle(ctx, {id: 1, method: 'session/set_config_option', params: {sessionId: 's1', configId: 'effort', value: 'high'}}, {sessionId: 's1', configId: 'effort', value: 'high'}, 0, () => {});
  await handle(ctx, {id: 2, method: 'session/set_mode', params: {sessionId: 's1', modeId: 'acceptEdits'}}, {sessionId: 's1', modeId: 'acceptEdits'}, 0, () => {});

  assert.deepEqual(calls, [['effort', 'high'], ['mode', 'acceptEdits']]);
  assert.equal(frames.filter(f => f.method === '_terminal_chat/notice').length, 0);
  assert.deepEqual(frames.map(f => f.id), [1, 2]);
  assert.equal(frames[0].result.notice, undefined);
  assert.equal(frames[1].result.notice, undefined);
});

test('v1.0.3: next prompt after option switch silently reopens terminal without info notice', async () => {
  const frames = [];
  let restarts = 0;
  let enqueued = 0;
  let opened = 0;
  let held = 0;
  const managed = {
    runtime: {},
    async binding() { return {state: 'running'}; },
    async hasPendingOptions() { return true; },
    async discardBlockedMode() { return null; },
    async finishPrompt() {},
  };
  const ctx = {
    requests: {},
    managed,
    boundAgentId: 'agent-1',
    activity: {
      active: false,
      open() { opened++; },
    },
    delivery: {
      async inspect() { return {busy: false}; },
      enqueue() { enqueued++; return [{id: 'e1'}]; },
    },
  };
  const handle = compileHandleSessionRequest({
    send: (_ctx, frame) => frames.push(frame),
    result: (_ctx, id, r) => frames.push({jsonrpc: '2.0', id, result: r}),
    noticeUpdate,
    path,
    readyManaged: async (c, restart) => { if (restart) restarts++; return {ctx: c}; },
    saveImages: async () => ({paths: [], rejected: []}),
    parseMessage: body => ({body}),
    routeCommand: () => null,
    resumeGuard: {intercept: () => false},
    promptRun: c => c,
    throwIfCancelled: s => s.throwIfAborted(),
    pendingInteraction: () => false,
    announceMcpWait() {},
    log() {},
    missingRecoveryNotice: 'missing',
    forwardNotice: () => '',
    holdAnswer() { held++; },
    showBlockedMode() {},
    update() {},
    deliverManagedNotice: async () => false,
    configOptions: () => [],
  });

  const params = {sessionId: 'terminal-1', messageId: 'm1', prompt: [{type: 'text', text: 'continue'}]};
  await handle(ctx, {id: 7, method: 'session/prompt', params}, params, 0, () => {});

  assert.equal(restarts, 1);
  assert.equal(enqueued, 1);
  assert.equal(opened, 1);
  assert.equal(held, 1);
  assert.equal(frames.filter(f => f.method === '_terminal_chat/notice').length, 0);
});

test('v1.0.3: empty-session notice is silenced while errors and blocked-option warnings remain visible', () => {
  assert.equal(managedNoticeEvent({
    state: 'running',
    runId: 'r1',
    epoch: 2,
    notice: {id: 'empty-1', kind: 'empty-session', text: '上次会话还没有发送第一条消息，没有可恢复的记录，已重新启动一个空会话。'},
  }), null);

  const errEvent = managedNoticeEvent({
    state: 'start-failed',
    runId: 'r1',
    epoch: 2,
    error: '启动失败',
    notice: {id: 'empty-1', kind: 'empty-session', text: 'empty'},
  });
  assert.equal(errEvent?.level, 'error');

  const blockedEvent = managedNoticeEvent({
    state: 'running',
    runId: 'r1',
    epoch: 2,
    notice: {id: 'blk-1', operationId: 'op-1', kind: 'options-restart-blocked', text: '有后台任务在运行，本次未切换选项'},
  });
  assert.equal(blockedEvent?.level, 'warning');
  assert.equal(blockedEvent?.commandResult, true);
});
