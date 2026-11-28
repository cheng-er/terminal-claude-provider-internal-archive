import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';

const sdk018Root = path.resolve(
  process.env.P32_PLUGIN_ROOT
    ?? path.resolve(import.meta.dirname, '../../../runs/p3-2/sdk018'),
);
const req = createRequire(path.join(sdk018Root, 'package.json'));
const sdkVersion = JSON.parse(
  fs.readFileSync(path.join(sdk018Root, 'node_modules/@getpaseo/plugin/package.json'), 'utf8'),
).version;

const hostModules = new Map(
  ['@getpaseo/plugin', 'zod', '@getpaseo/plugin/server/acp', '@getpaseo/plugin/server/provider']
    .map(name => [name, pathToFileURL(req.resolve(name)).href]),
);

const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (hostModules.has(name)) return {url: hostModules.get(name), shortCircuit: true};
    const mocks = {
      './server/host-settings': 'export function registerHostSettings(){}',
      './server/trusted-bootstrap': 'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>globalThis.p4SteerRoots;',
    };
    if (Object.hasOwn(mocks, name)) {
      return {url: 'data:text/javascript,' + encodeURIComponent(mocks[name]), shortCircuit: true};
    }
    return next(name, ctx);
  },
});

const {default: contribute} = await import('../../stage/terminal-chat/index.server.ts');
hooks.deregister();

const mockBridgeScript = String.raw`
import fs from 'node:fs';
import readline from 'node:readline';

const traceFile = process.env.P4_TRACE;
const mode = process.env.P4_MODE || 'accept';
const log = (event, data = {}) => fs.appendFileSync(traceFile, JSON.stringify({event, pid: process.pid, ...data}) + '\n');
const write = msg => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...msg}) + '\n');

log('start');
let pendingPromptId;
let nativeSessionId = 'terminal-steer-fixture';
const rl = readline.createInterface({input: process.stdin});
rl.on('line', line => {
  const m = JSON.parse(line);
  log(m.method ?? 'response', {id: m.id, params: m.params});
  if (m.method === 'initialize') {
    write({id: m.id, result: {protocolVersion: 1, agentCapabilities: {loadSession: true, promptCapabilities: {image: true}}}});
  } else if (m.method === 'session/new') {
    write({id: m.id, result: {sessionId: nativeSessionId}});
    write({method: '_terminal_chat/permission_bind', params: {sessionId: nativeSessionId, runId: 'run-1'}});
  } else if (m.method === 'session/load') {
    nativeSessionId = m.params.sessionId;
    write({id: m.id, result: {}});
    write({method: '_terminal_chat/permission_bind', params: {sessionId: nativeSessionId, runId: 'run-1'}});
  } else if (m.method === 'session/prompt') {
    pendingPromptId = m.id;
    const text = (m.params?.prompt ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');
    if (text.includes('__TRIGGER_PERMISSION__')) {
      write({
        method: '_terminal_chat/permission_requested',
        params: {
          sessionId: nativeSessionId,
          runId: 'run-1',
          requestId: 'req-1',
          questionIndex: 0,
          toolCall: {title: 'Bash', rawInput: {command: 'echo hi'}},
          options: [{optionId: 'allow', name: 'Allow', kind: 'allow_once'}],
        },
      });
    }
    if (text.includes('__FINISH_IMMEDIATELY__')) {
      write({id: pendingPromptId, result: {stopReason: 'end_turn'}});
      pendingPromptId = undefined;
    }
  } else if (m.method === '_terminal_chat/permission_reply') {
    log('permission_reply', m.params);
  } else if (m.method === '_terminal_chat/steer') {
    if (mode === 'accept') {
      write({
        method: '_terminal_chat/steer_result',
        params: {
          sessionId: m.params.sessionId,
          clientMessageId: m.params.clientMessageId,
          accepted: true,
          reason: '',
        },
      });
      if ((m.params?.prompt ?? []).some(b => b.type === 'text' && b.text.includes('__COMPLETE_TURN__'))) {
        if (pendingPromptId !== undefined) {
          write({id: pendingPromptId, result: {stopReason: 'end_turn'}});
          pendingPromptId = undefined;
        }
      }
    } else if (mode === 'reject') {
      write({
        method: '_terminal_chat/steer_result',
        params: {
          sessionId: m.params.sessionId,
          clientMessageId: m.params.clientMessageId,
          accepted: false,
          reason: '桥接拒绝插入',
        },
      });
    } else if (mode === 'silent_then_late') {
      setTimeout(() => {
        write({
          method: '_terminal_chat/steer_result',
          params: {
            sessionId: m.params.sessionId,
            clientMessageId: m.params.clientMessageId,
            accepted: true,
            reason: '',
          },
        });
      }, 300);
    } else if (mode === 'crash_on_steer') {
      process.exit(1);
    }
  } else if (m.method === 'session/cancel') {
    if (pendingPromptId !== undefined) {
      write({id: pendingPromptId, result: {stopReason: 'cancelled'}});
      pendingPromptId = undefined;
    }
  } else if (m.method === 'session/close') {
    write({id: m.id, result: {}});
  }
});
rl.on('close', () => {
  log('exit');
  process.exit(0);
});
`;

async function until(fn, label, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = fn();
    if (value) return value;
    await delay(20);
  }
  assert.fail(label);
}

function readTrace(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

async function createHarness(t, {capabilities, mode = 'accept'} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-steer-host-'));
  const script = path.join(root, 'mock-bridge.mjs');
  const trace = path.join(root, 'trace.ndjson');
  fs.writeFileSync(script, mockBridgeScript);
  globalThis.p4SteerRoots = {runtimeFile: path.join(root, 'runtime.json'), registry: root};
  let provider;
  const dispose = contribute({handle() {}, registerProvider(p) {provider = p;}});
  const connection = await provider.connect({
    versions: [1],
    capabilities,
    clientInfo: {name: 'p4-steer-test', version: sdkVersion},
    launch: {command: process.execPath, args: [script], env: {...process.env, P4_TRACE: trace, P4_MODE: mode}},
  });
  const events = [];
  connection.onEvent(event => events.push(event));
  t.after(async () => {
    try {
      await connection?.close();
      await dispose?.();
    } finally {
      delete globalThis.p4SteerRoots;
      fs.rmSync(root, {recursive: true, force: true});
    }
  });
  const cfg = {cwd: root, env: {}, settings: {}, mcpServers: {}, persist: true};
  const openSession = async sessionId => {
    await connection.send({type: 'session.open', sessionId, requestId: 'open-' + sessionId, history: 'skip', config: cfg});
    await until(() => events.find(e => e.type === 'session.ready' && e.sessionId === sessionId), 'session.ready ' + sessionId);
  };
  return {root, trace, connection, events, openSession, rows: () => readTrace(trace)};
}

const CAP_018 = [
  'prompt.message', 'prompt.command', 'prompt.image', 'prompt.steer',
  'session.configure', 'session.persistence', 'permission', 'permission.tool_policy', 'request.cancel',
];
const CAP_0174 = [
  'prompt.message', 'prompt.command', 'prompt.image',
  'session.configure', 'session.persistence', 'permission',
];

test('P1/D: 0.18.0 negotiates prompt.steer on connection and session.opened; 0.17.4 omits it', {timeout: 30000}, async t => {
  t.diagnostic('sdk=' + sdkVersion);
  assert.ok(sdkVersion.startsWith('0.18.'), 'must run against real 0.18.x SDK, got ' + sdkVersion);

  const h18 = await createHarness(t, {capabilities: CAP_018});
  assert.ok(h18.connection.capabilities.includes('prompt.steer'), '0.18.0 connection must negotiate prompt.steer');
  assert.ok(!h18.connection.capabilities.includes('permission.tool_policy'));
  assert.ok(!h18.connection.capabilities.includes('request.cancel'));
  await h18.openSession('s18');
  const opened18 = h18.events.find(e => e.type === 'session.opened' && e.sessionId === 's18');
  assert.ok(opened18, 'session.opened missing');
  assert.ok(opened18.capabilities.includes('prompt.steer'), '0.18.0 session.opened must include prompt.steer');
  assert.ok(
    opened18.capabilities.every(cap => h18.connection.capabilities.includes(cap)),
    'session.opened capabilities must be a subset of connection capabilities: ' + JSON.stringify(opened18.capabilities),
  );

  const h17 = await createHarness(t, {capabilities: CAP_0174});
  assert.ok(!h17.connection.capabilities.includes('prompt.steer'), '0.17.4 connection must NOT negotiate prompt.steer');
  await h17.openSession('s17');
  const opened17 = h17.events.find(e => e.type === 'session.opened' && e.sessionId === 's17');
  assert.ok(opened17, 'session.opened missing on 0.17.4');
  assert.ok(!opened17.capabilities.includes('prompt.steer'), '0.17.4 session.opened must NOT include prompt.steer');
});

test('A & A2: steer while busy injects into active turn without cancel, echo, or new turn, preserves order and dedups', {timeout: 30000}, async t => {
  const h = await createHarness(t, {capabilities: CAP_018, mode: 'accept'});
  await h.openSession('s-busy');

  await h.connection.send({
    type: 'session.prompt',
    sessionId: 's-busy',
    prompt: {clientMessageId: 'msg-1', delivery: 'auto', input: {type: 'message', content: [{type: 'text', text: '主任务'}]}},
  });
  const started = await until(() => h.events.find(e => e.type === 'session.turn' && e.sessionId === 's-busy' && e.state === 'started'), 'turn started');
  await until(() => h.rows().find(r => r.event === 'session/prompt'), 'initial session/prompt');

  await Promise.all([
    h.connection.send({
      type: 'session.prompt',
      sessionId: 's-busy',
      prompt: {clientMessageId: 'steer-1', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: '跟进一'}]}},
    }),
    h.connection.send({
      type: 'session.prompt',
      sessionId: 's-busy',
      prompt: {clientMessageId: 'steer-2', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: '跟进二'}]}},
    }),
    h.connection.send({
      type: 'session.prompt',
      sessionId: 's-busy',
      prompt: {clientMessageId: 'steer-3', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: '跟进三 __COMPLETE_TURN__'}]}},
    }),
  ]);

  for (const id of ['steer-1', 'steer-2', 'steer-3']) {
    const res = await until(() => h.events.find(e => e.type === 'session.prompt_result' && e.clientMessageId === id), 'steer result ' + id);
    assert.deepEqual(res.result, {type: 'steer', turnId: started.turnId});
  }

  // Duplicate clientMessageId after settlement must not write again or emit a second prompt_result.
  await h.connection.send({
    type: 'session.prompt',
    sessionId: 's-busy',
    prompt: {clientMessageId: 'steer-1', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: '跟进一'}]}},
  });
  await delay(80);

  const completed = await until(() => h.events.find(e => e.type === 'session.turn' && e.sessionId === 's-busy' && e.state === 'completed'), 'turn completed');
  assert.equal(completed.turnId, started.turnId);

  const trace = h.rows();
  assert.equal(trace.filter(r => r.event === 'session/cancel').length, 0, 'must NOT send session/cancel');
  assert.equal(trace.filter(r => r.event === 'session/prompt').length, 1, 'must NOT send extra session/prompt');
  const steers = trace.filter(r => r.event === '_terminal_chat/steer');
  assert.deepEqual(steers.map(r => r.params.clientMessageId), ['steer-1', 'steer-2', 'steer-3']);
  assert.ok(steers.every(r => r.params.expectedTurnId === started.turnId));

  for (const id of ['steer-1', 'steer-2', 'steer-3']) {
    const results = h.events.filter(e => e.type === 'session.prompt_result' && e.clientMessageId === id);
    assert.equal(results.length, 1, 'exactly one prompt_result for ' + id);
    const echoes = h.events.filter(e => e.type === 'timeline.item' && e.item?.type === 'user_message' && (e.item.clientMessageId === id || e.item.id === id));
    assert.equal(echoes.length, 0, 'must NOT echo user_message for steered ' + id);
  }
  const startedTurns = h.events.filter(e => e.type === 'session.turn' && e.sessionId === 's-busy' && e.state === 'started');
  assert.equal(startedTurns.length, 1, 'must NOT start a new turn');
});

test('B1: steer while idle (before start and after completion) fails with STEER_UNAVAILABLE and zero bridge sends', {timeout: 30000}, async t => {
  const h = await createHarness(t, {capabilities: CAP_018, mode: 'accept'});
  await h.openSession('s-idle');

  await h.connection.send({
    type: 'session.prompt',
    sessionId: 's-idle',
    prompt: {clientMessageId: 'idle-1', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: '空闲插入'}]}},
  });
  const res1 = await until(() => h.events.find(e => e.type === 'session.prompt_result' && e.clientMessageId === 'idle-1'), 'idle-1 result');
  assert.equal(res1.result.type, 'failed');
  assert.equal(res1.result.error.code, 'STEER_UNAVAILABLE');
  assert.equal(h.rows().filter(r => r.event === '_terminal_chat/steer').length, 0);

  await h.connection.send({
    type: 'session.prompt',
    sessionId: 's-idle',
    prompt: {clientMessageId: 'quick-1', delivery: 'auto', input: {type: 'message', content: [{type: 'text', text: '__FINISH_IMMEDIATELY__'}]}},
  });
  await until(() => h.events.find(e => e.type === 'session.turn' && e.state === 'completed'), 'quick-1 completed');

  await h.connection.send({
    type: 'session.prompt',
    sessionId: 's-idle',
    prompt: {clientMessageId: 'idle-2', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: '结束后插入'}]}},
  });
  const res2 = await until(() => h.events.find(e => e.type === 'session.prompt_result' && e.clientMessageId === 'idle-2'), 'idle-2 result');
  assert.equal(res2.result.type, 'failed');
  assert.equal(res2.result.error.code, 'STEER_UNAVAILABLE');
  assert.equal(h.rows().filter(r => r.event === '_terminal_chat/steer').length, 0);
});

test('B4 & B5: server rejects steer during pending permission card, command input, or unsupported attachment with zero bridge sends', {timeout: 30000}, async t => {
  const h = await createHarness(t, {capabilities: CAP_018, mode: 'accept'});
  await h.openSession('s-guard');

  await h.connection.send({
    type: 'session.prompt',
    sessionId: 's-guard',
    prompt: {clientMessageId: 'msg-perm', delivery: 'auto', input: {type: 'message', content: [{type: 'text', text: '__TRIGGER_PERMISSION__'}]}},
  });
  const perm = await until(() => h.events.find(e => e.type === 'session.permission' && e.sessionId === 's-guard'), 'permission card');

  await h.connection.send({
    type: 'session.prompt',
    sessionId: 's-guard',
    prompt: {clientMessageId: 'steer-perm', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: '有权限卡时插入'}]}},
  });
  const resPerm = await until(() => h.events.find(e => e.type === 'session.prompt_result' && e.clientMessageId === 'steer-perm'), 'steer-perm result');
  assert.equal(resPerm.result.type, 'failed');
  assert.equal(resPerm.result.error.code, 'STEER_UNAVAILABLE');
  assert.equal(h.rows().filter(r => r.event === '_terminal_chat/steer').length, 0);

  await h.connection.send({
    type: 'session.permission',
    sessionId: 's-guard',
    permissionId: perm.request.id,
    response: {behavior: 'allow', selectedActionId: 'allow'},
  });
  await until(() => h.events.find(e => e.type === 'session.permission_resolved'), 'permission resolved');

  await h.connection.send({
    type: 'session.prompt',
    sessionId: 's-guard',
    prompt: {clientMessageId: 'steer-cmd', delivery: 'steer', input: {type: 'command', name: 'compact', arguments: ''}},
  });
  const resCmd = await until(() => h.events.find(e => e.type === 'session.prompt_result' && e.clientMessageId === 'steer-cmd'), 'steer-cmd result');
  assert.equal(resCmd.result.type, 'failed');
  assert.equal(resCmd.result.error.code, 'STEER_UNAVAILABLE');

  await h.connection.send({
    type: 'session.prompt',
    sessionId: 's-guard',
    prompt: {
      clientMessageId: 'steer-file',
      delivery: 'steer',
      input: {
        type: 'message',
        content: [{type: 'uploaded_file', id: 'f1', fileName: 'a.pdf', mimeType: 'application/pdf', size: 10, path: 'C:/tmp/a.pdf'}],
      },
    },
  });
  const resFile = await until(() => h.events.find(e => e.type === 'session.prompt_result' && e.clientMessageId === 'steer-file'), 'steer-file result');
  assert.equal(resFile.result.type, 'failed');
  assert.equal(resFile.result.error.code, 'STEER_UNAVAILABLE');
  assert.equal(h.rows().filter(r => r.event === '_terminal_chat/steer').length, 0);
});

test('B7: bridge reject, crash, and timeout with late steer_result each emit exactly one failed/STEER_UNAVAILABLE', {timeout: 30000}, async t => {
  const hReject = await createHarness(t, {capabilities: CAP_018, mode: 'reject'});
  await hReject.openSession('s-rej');
  await hReject.connection.send({
    type: 'session.prompt',
    sessionId: 's-rej',
    prompt: {clientMessageId: 'm-rej', delivery: 'auto', input: {type: 'message', content: [{type: 'text', text: 'start'}]}},
  });
  await until(() => hReject.events.find(e => e.type === 'session.turn' && e.state === 'started'), 'turn started');
  await hReject.connection.send({
    type: 'session.prompt',
    sessionId: 's-rej',
    prompt: {clientMessageId: 'st-rej', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: 'follow'}]}},
  });
  const rejRes = await until(() => hReject.events.find(e => e.type === 'session.prompt_result' && e.clientMessageId === 'st-rej'), 'st-rej result');
  assert.equal(rejRes.result.type, 'failed');
  assert.equal(rejRes.result.error.code, 'STEER_UNAVAILABLE');
  assert.match(rejRes.result.error.message, /桥接拒绝插入/);

  const hCrash = await createHarness(t, {capabilities: CAP_018, mode: 'crash_on_steer'});
  await hCrash.openSession('s-crash');
  await hCrash.connection.send({
    type: 'session.prompt',
    sessionId: 's-crash',
    prompt: {clientMessageId: 'm-crash', delivery: 'auto', input: {type: 'message', content: [{type: 'text', text: 'start'}]}},
  });
  await until(() => hCrash.events.find(e => e.type === 'session.turn' && e.state === 'started'), 'crash turn started');
  await hCrash.connection.send({
    type: 'session.prompt',
    sessionId: 's-crash',
    prompt: {clientMessageId: 'st-crash', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: 'follow'}]}},
  });
  const crashRes = await until(() => hCrash.events.find(e => e.type === 'session.prompt_result' && e.clientMessageId === 'st-crash'), 'st-crash result');
  assert.equal(crashRes.result.type, 'failed');
  assert.equal(crashRes.result.error.code, 'STEER_UNAVAILABLE');

  // Unit-verify SteerSession timeout and late steer_result suppression with short timeout.
  const {SteerSession} = await import('../../stage/terminal-chat/server/steer.mjs');
  const unitEvents = [];
  const sent = [];
  const steer = new SteerSession('s-to', e => unitEvents.push(e), {enabled: true, timeoutMs: 60});
  steer.open('native-to', async msg => {sent.push(msg);});
  steer.observeTurn({type: 'session.turn', sessionId: 's-to', turnId: 'acp:t1', state: 'started'});
  await steer.submit({
    type: 'session.prompt',
    sessionId: 's-to',
    prompt: {clientMessageId: 'st-to', delivery: 'steer', input: {type: 'message', content: [{type: 'text', text: 'timeout-msg'}]}},
  });
  assert.equal(sent.length, 1);
  assert.equal(unitEvents.length, 1);
  assert.equal(unitEvents[0].result.type, 'failed');
  assert.equal(unitEvents[0].result.error.code, 'STEER_UNAVAILABLE');

  // Late steer_result after timeout must be completely ignored.
  const consumed = steer.receive('_terminal_chat/steer_result', {
    sessionId: 'native-to',
    clientMessageId: 'st-to',
    accepted: true,
    reason: '',
  });
  assert.equal(consumed, true);
  assert.equal(unitEvents.length, 1, 'late steer_result must not emit a second prompt_result');
});

test('RW1-4 / P2 & B6: deduplicate same clientMessageId steer while session close is pending', {timeout: 30000}, async t => {
  const h = await createHarness(t, {capabilities: CAP_018});
  const sessionId = 'rw1-close-dedup';
  await h.openSession(sessionId);

  // Settle one steer while idle before closing, then resend it + a duplicate new id while closing.
  await h.connection.send({
    type: 'session.prompt',
    sessionId,
    prompt: {delivery: 'steer', clientMessageId: 'pre-close-id', input: {type: 'message', content: [{type: 'text', text: '先结算'}]}},
  });
  await until(() => h.events.find(e => e.type === 'session.prompt_result' && e.clientMessageId === 'pre-close-id'), 'pre-close-id result');

  const close = h.connection.send({type: 'session.close', sessionId, requestId: 'close-rw1'});
  const dupPrompt = {
    type: 'session.prompt',
    sessionId,
    prompt: {delivery: 'steer', clientMessageId: 'same-close-id', input: {type: 'message', content: [{type: 'text', text: 'never write this'}]}},
  };
  const replayPrompt = {
    type: 'session.prompt',
    sessionId,
    prompt: {delivery: 'steer', clientMessageId: 'pre-close-id', input: {type: 'message', content: [{type: 'text', text: '先结算'}]}},
  };
  await Promise.all([
    h.connection.send(dupPrompt),
    h.connection.send(dupPrompt),
    h.connection.send(replayPrompt),
    close,
  ]);

  const dupResults = h.events.filter(e => e.type === 'session.prompt_result' && e.clientMessageId === 'same-close-id');
  const replayResults = h.events.filter(e => e.type === 'session.prompt_result' && e.clientMessageId === 'pre-close-id');
  const bridgeSends = h.rows().filter(row => row.event === '_terminal_chat/steer' || row.event === 'session/prompt');
  assert.deepEqual(bridgeSends, [], 'closing window must send zero steer/prompt to bridge');
  assert.equal(dupResults.length, 1, 'duplicate clientMessageId during close must emit exactly one prompt_result');
  assert.equal(dupResults[0].result.type, 'failed');
  assert.equal(dupResults[0].result.error.code, 'STEER_UNAVAILABLE');
  assert.equal(replayResults.length, 1, 'already-settled clientMessageId resent during close must emit zero additional prompt_result');
});
