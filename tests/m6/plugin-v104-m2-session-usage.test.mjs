import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {registerHooks, syncBuiltinESMExports} from 'node:module';
import {setImmediate as flush} from 'node:timers/promises';
import {wrapTerminalConnection} from '../../stage/terminal-chat/server/lifecycle.mjs';
import {PromptBinding} from '../../stage/terminal-chat/server/prompt-binding.mjs';
import {bridgeConnector} from '../../stage/terminal-chat/server/transport.mjs';
import {SteerSession} from '../../stage/terminal-chat/server/steer.mjs';
import {ApprovalCards} from '../../stage/terminal-chat/server/approval.mjs';

const doubles = new Map(Object.entries({
  '@getpaseo/plugin/server/acp': 'export const runAcpProvider = options => ({connect: () => globalThis.m2.sdk(options)});',
  '@getpaseo/plugin/server/provider': 'export const PROVIDER_PROTOCOL_VERSION = 1, negotiateProviderCapabilities = () => [];',
  './server/host-settings': 'export const registerHostSettings = () => ({settings:{read:async()=>({status:"ready",values:{}})}});',
  './server/trusted-bootstrap': 'export const runtime = {protectedRoots:[]}, resolveTrustedRuntime = () => globalThis.m2.trusted;',
  './server/transport.mjs': 'export const bridgeConnector = (...args) => globalThis.m2.connector(...args); export function readProviderCatalog(){} export async function archiveProviderSession(){}',
  './server/coordinator-handoff.mjs': 'export const handoffCoordinatorIfNeeded = options => globalThis.m2.handoff(options);',
  './server/usage-source.ts': 'export const createTerminalClaudeUsageSource = () => ({warmup:async()=>{}, close(){}});',
}));
const hooks = registerHooks({resolve(specifier, context, next) {
  if (specifier === './trusted-path.mjs' && context.parentURL?.endsWith('/server/plugin-shims.mjs')) {
    return {url:'data:text/javascript,export function assertNoReparsePoint(){}', shortCircuit:true};
  }
  if (doubles.has(specifier)) return {url:'data:text/javascript,' + encodeURIComponent(doubles.get(specifier)), shortCircuit:true};
  if (specifier === '@getpaseo/plugin' || specifier === 'zod') {
    return next(specifier, {...context, parentURL:new URL('../../deploy/plugin-p1/package.json', import.meta.url).href});
  }
  return next(specifier, context);
}});
const {default:contribute} = await import('../../stage/terminal-chat/index.server.ts');
const {createTerminalClaudeUsageSource} = await import('../../stage/terminal-chat/server/usage-source.ts');
const {commitCurrentPlugin} = await import('../../stage/terminal-chat/server/plugin-shims.mjs');
hooks.deregister();

test('stop timeout and late terminals cannot settle the next session generation', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let emit;
  const sent = [];
  const events = [];
  const {connection, receive} = wrapTerminalConnection({
    onEvent(listener) {emit = listener; return () => {};},
    async send(input) {
      sent.push(input);
      if (input.type === 'session.open') {
        if (input.requestId === 'duplicate') throw Error('Session already open');
        emit({type:'session.ready', sessionId:'s', requestId:input.requestId});
      }
    },
    async close() {},
  });
  t.after(() => connection.close());
  connection.onEvent(event => events.push(event));
  const open = requestId => connection.send({type:'session.open', sessionId:'s', requestId, config:{env:{}}});
  const stop = requestId => connection.send({type:'session.interrupt', sessionId:'s', requestId});
  const terminal = (type, requestId) => emit({type, requestId});
  const generationOf = id => sent.find(input => input.requestId === id).config.env.TERMINAL_CHAT_LIFECYCLE_GENERATION;
  const turn = (generation, turnId, sequence, state) => receive({sessionId:'s', generation, turnId, sequence, state});
  const replies = id => events.filter(event => event.requestId === id);

  await open('first');
  t.mock.timers.tick(1);
  const first = generationOf('first');
  turn(first, 'A', 1, 'started');
  await assert.rejects(open('duplicate'), /already open/);
  await stop('a');
  turn(first, 'B', 2, 'started');
  terminal('request.completed', 'a');
  turn(first, 'A', 3, 'completed');
  assert.deepEqual(replies('a').map(event => event.type), ['request.completed']);
  await stop('b');
  t.mock.timers.tick(15000);
  terminal('request.completed', 'b');
  terminal('request.failed', 'b');
  assert.deepEqual(replies('b').map(event => event.error?.code), ['STOP_UNCONFIRMED']);
  await stop('disconnect');
  emit({type:'session.closed', sessionId:'s'});
  await open('second');
  t.mock.timers.tick(1);
  const second = generationOf('second');
  turn(second, 'B', 1, 'started');
  turn(first, 'B', 4, 'completed');
  terminal('request.completed', 'disconnect');
  await stop('next');
  terminal('request.completed', 'next');
  assert.equal(replies('next').length, 0);
  turn(second, 'B', 2, 'completed');
  assert.deepEqual(replies('next').map(event => event.type), ['request.completed']);
  assert.deepEqual(replies('disconnect').map(event => event.error?.code), ['STOP_UNCONFIRMED']);
  await stop('b');
  const reusedWireId = sent.at(-1).requestId;
  terminal('request.failed', 'b');
  terminal('request.completed', reusedWireId);
  terminal('request.failed', reusedWireId);
  assert.deepEqual(replies('b').map(event => event.type), ['request.failed','request.completed']);
});

for (const serialized of [false, true]) {
  test(`a hanging prompt fails before a second write (serialized=${serialized})`, async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const binding = new PromptBinding({timeoutMs:50});
    const frame = {id:1, method:'session/prompt', params:{}};
    const first = binding.admit('first', () => {
      if (serialized) binding.serialize(frame);
      return new Promise(() => {});
    });
    const secondSend = t.mock.fn();
    const second = binding.admit('second', secondSend);
    const outcomes = Promise.allSettled([first, second]);
    await flush();
    t.mock.timers.tick(50);
    assert.deepEqual((await outcomes).map(item => item.status), ['rejected','rejected']);
    assert.equal(secondSend.mock.callCount(), 0);
    assert.throws(() => binding.serialize(frame), /closed/);
  });
}

test('steer deadlines cover a stuck send and reject acknowledgements from its old owner', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'], now:1000});
  const events = [];
  const steer = new SteerSession('s', event => events.push(event), {enabled:true, timeoutMs:50});
  const lost = t.mock.fn();
  const oldSend = t.mock.fn(() => new Promise(() => {}));
  const result = '_terminal_chat/steer_result';
  const submit = clientMessageId => steer.submit({prompt:{clientMessageId, input:{type:'message', content:[{type:'text', text:'follow-up'}]}}});
  steer.open('native', oldSend, lost);
  steer.observeTurn({type:'session.turn', sessionId:'s', state:'started', turnId:'turn'});
  const first = submit('first');
  const second = submit('second');
  await flush();
  steer.receive(result, {sessionId:'native', clientMessageId:'first', accepted:true}, oldSend);
  assert.equal(events.length, 0);
  t.mock.timers.tick(50);
  await Promise.all([first, second]);
  assert.equal(oldSend.mock.callCount(), 1);
  assert.equal(lost.mock.callCount(), 1);
  assert.deepEqual(events.map(event => event.result.type), ['failed','failed']);
  const newSend = t.mock.fn(async () => {});
  steer.open('native', newSend);
  const third = submit('third');
  await flush();
  steer.receive(result, {sessionId:'native', clientMessageId:'third', accepted:true}, oldSend);
  assert.equal(events.length, 2);
  steer.receive(result, {sessionId:'native', clientMessageId:'third', accepted:true}, newSend);
  await third;
  assert.equal(events.at(-1).result.type, 'steer');
});

test('transport timeout fences stdin and suppresses stale stdout while issuing one detach', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'], now:1000});
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin.write = t.mock.fn(() => true);
  child.stdin.end = t.mock.fn();
  child.kill = t.mock.fn();
  t.mock.method(cp, 'spawn', () => child);
  syncBuiltinESMExports();
  t.after(() => {t.mock.restoreAll(); syncBuiltinESMExports();});
  const binding = new PromptBinding({timeoutMs:50});
  const lost = t.mock.fn();
  const connector = bridgeConnector({command:'fixture', args:[], env:{}}, {}, binding, {onTransportLost:lost});
  const stream = await connector();
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const first = binding.admit('m1', () => writer.write({id:1, method:'session/prompt', params:{}}));
  await flush();
  const queued = writer.write({id:2, method:'other'});
  const writes = Promise.allSettled([first, queued]);
  const read = assert.rejects(reader.read(), /timed out/);
  await flush();
  assert.equal(child.stdin.write.mock.callCount(), 1);
  t.mock.timers.tick(50);
  await read;
  assert.deepEqual((await writes).map(item => item.status), ['rejected','rejected']);
  child.stdin.write.mock.calls[0].arguments[1]();
  child.stdout.write('{"id":1,"result":{}}\n');
  assert.equal(child.stdin.write.mock.callCount(), 1);
  assert.equal(child.stdin.end.mock.callCount(), 1);
  assert.match(child.stdin.end.mock.calls[0].arguments[0], /_terminal_chat\/detach/);
  assert.equal(child.kill.mock.callCount(), 0);
  assert.equal(lost.mock.callCount(), 1);
  child.emit('close', 0, null);
  await connector.waitForExit();
});

test('disconnect settles an in-flight approval and withdraws its card once', async () => {
  const events = [];
  const cards = new ApprovalCards('s', event => events.push(event));
  const write = Promise.withResolvers();
  cards.open('native', () => write.promise);
  const params = {sessionId:'native', runId:'run', requestId:'p', questionIndex:0};
  cards.receive('_terminal_chat/permission_bind', params);
  cards.receive('_terminal_chat/permission_requested', {...params, toolCall:{title:'Tool'},
    options:[{optionId:'yes', name:'Yes', kind:'allow_once'}]});
  const permissionId = events[0].request.id;
  const card = cards.pending.get(permissionId);
  const accepting = cards.answer({sessionId:'s', permissionId, response:{behavior:'allow'}});
  await flush();
  const rejected = assert.rejects(accepting, /transport closed/);
  cards.close();
  assert.equal(card.answering, null);
  await rejected;
  write.resolve();
  assert.equal(events.filter(event => event.type === 'session.permission_resolved').length, 1);
});

function contributeM2() {
  let provider;
  const dispose = contribute({handle(){}, registerProvider(value) {provider = value;}});
  return {provider, dispose};
}

test('concurrent open reserves one bridge and late detach exit unblocks a retry without force', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:100});
  t.after(() => {delete globalThis.m2;});
  const gate = Promise.withResolvers();
  const exiting = Promise.withResolvers();
  let connects = 0;
  let observed = null;
  const detached = t.mock.fn(async () => exiting.promise);
  const force = t.mock.fn();
  const diagnostics = t.mock.method(process.stderr, 'write', () => true);
  globalThis.m2 = {
    trusted:{runtimeFile:'fixture', registry:'fixture'},
    connector:() => Object.assign(async () => {}, {
      shutdown:async detach => {
        if (connects === 2) return detached(detach);
      },
      forceShutdown:force,
      waitForExit:() => exiting.promise,
      exitStatus:() => observed,
    }),
    async sdk() {
      ++connects;
      if (connects === 1) await gate.promise;
      let emit;
      return {
        onEvent(listener) {emit = listener; return () => {};},
        async send(input) {emit({type:'session.ready', sessionId:input.sessionId, requestId:input.requestId});},
        async close() {},
      };
    },
  };
  const {provider, dispose} = contributeM2();
  const connection = await provider.connect({versions:[1], capabilities:[], launch:{command:process.execPath, args:[], env:{}}});
  const events = [];
  connection.onEvent(event => events.push(event));
  const send = (type, requestId) => connection.send({type, requestId, sessionId:'s', config:{env:{},settings:{}}});
  const first = assert.rejects(send('session.open', 'connect-fail'), /connect failed/);
  await assert.rejects(send('session.open','duplicate'), /already open/);
  assert.equal(connects, 1);
  gate.reject(Error('connect failed'));
  await first;
  await send('session.open','first');
  await send('session.can_stop_runtime','idle');
  const closing = send('session.close','close');
  await flush();
  assert.deepEqual(detached.mock.calls.map(call => call.arguments), [[true]]);
  t.mock.timers.tick(17000);
  await closing;
  for (const requestId of ['pending-1','pending-2']) {
    await send('session.open',requestId);
    assert.equal(events.find(event => event.requestId === requestId).error.code, 'DIRECT_MCP_EXIT_UNCONFIRMED');
  }
  assert.equal(connects, 2);
  assert.equal(events.filter(event => event.requestId === 'close').length, 1);
  assert.equal(events.find(event => event.requestId === 'close').error.code, 'DIRECT_MCP_EXIT_UNCONFIRMED');
  await send('session.close','close-while-fenced');
  assert.equal(events.find(event => event.requestId === 'close-while-fenced').error.code, 'DIRECT_MCP_EXIT_UNCONFIRMED');
  assert.equal(detached.mock.callCount(), 1);
  assert.equal(diagnostics.mock.callCount(), 1);
  observed = {code:0};
  exiting.resolve(observed);
  await flush();
  assert.equal(events.filter(event => event.type === 'session.closed').length, 1);
  await send('session.open','after-exit');
  assert.equal(events.find(event => event.requestId === 'after-exit').type, 'session.ready');
  await dispose();
  assert.equal(force.mock.callCount(), 0);
});

test('managed release publishes only after successful handoff and awaits startup on dispose', {timeout:30000}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm2-publish-'));
  const paseoHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = path.join(root, 'home');
  t.after(() => {
    if (paseoHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = paseoHome;
    delete globalThis.m2;
    fs.rmSync(root, {recursive:true, force:true});
  });
  const stateRoot = path.join(root, 'state');
  const pluginRoot = path.join(process.env.PASEO_HOME, 'plugins', 'terminal-claude-provider', 'release');
  const runtimeFile = path.join(root, 'runtime.json');
  const pointer = path.join(stateRoot, 'current-plugin.json');
  fs.mkdirSync(stateRoot);
  fs.mkdirSync(path.join(pluginRoot, 'sdk'), {recursive:true});
  fs.writeFileSync(path.join(pluginRoot, 'sdk', 'manifest.json'), '{}');
  fs.writeFileSync(path.join(pluginRoot, 'bridge.mjs'), '');
  const trusted = {pluginRoot, pluginCommit:'G1', stateRoot, runtimeFile, registry:root};
  const current = () => JSON.parse(fs.readFileSync(pointer, 'utf8')).commit;
  const handoff = t.mock.fn();
  globalThis.m2 = {trusted, handoff};
  await commitCurrentPlugin(stateRoot, pluginRoot, 'previous');
  for (const malformed of ['null','{}','{"url":" "}']) {
    fs.writeFileSync(runtimeFile, malformed);
    const {dispose} = contributeM2();
    await flush();
    await dispose();
    assert.equal(current(), 'previous');
    assert.equal(handoff.mock.callCount(), 0);
    assert.equal(fs.existsSync(path.join(stateRoot, 'shims')), false);
  }
  fs.writeFileSync(runtimeFile, '{"url":"ws://127.0.0.1:1/ws"}');
  for (const code of ['COORDINATOR_HANDOFF_TIMEOUT','COORDINATOR_PROTOCOL_INCOMPATIBLE']) {
    const entered = Promise.withResolvers();
    globalThis.m2.handoff = async () => {entered.resolve(); return {code};};
    const {dispose, provider} = contributeM2();
    await entered.promise;
    await flush();
    assert.equal(current(), 'previous');
    globalThis.m2.handoff = async () => ({status:'current'});
    globalThis.m2.sdk = async () => ({
      onEvent(listener) {this.emit = listener;return () => {};},
      async send(input) {this.emit({type:'session.ready', sessionId:input.sessionId, requestId:input.requestId});},
      async close() {},
    });
    globalThis.m2.connector = () => Object.assign(async () => {}, {
      exitStatus:() => ({code:0}),
      async shutdown() {},
    });
    const connection = await provider.connect({versions:[1], capabilities:[], launch:{command:process.execPath, args:[], env:{}}});
    const events = [];
    connection.onEvent(event => events.push(event));
    await connection.send({type:'session.open', sessionId:'s', requestId:'retry', config:{env:{},settings:{}}});
    const retry = events.find(event => event.requestId === 'retry');
    assert.equal(retry?.type, 'session.ready', JSON.stringify(retry));
    assert.equal(current(), 'G1');
    await dispose();
    await commitCurrentPlugin(stateRoot, pluginRoot, 'previous');
  }
  const entered = Promise.withResolvers();
  const held = Promise.withResolvers();
  globalThis.m2.handoff = ({signal}) => {entered.resolve(signal); return held.promise;};
  const old = contributeM2();
  const signal = await entered.promise;
  assert.ok(fs.existsSync(path.join(stateRoot, 'shims', 'native-cli-shim.mjs')));
  assert.equal(current(), 'previous');
  let disposed = false;
  const stopping = old.dispose().then(() => {disposed = true;});
  await flush();
  assert.equal(signal.aborted, true);
  assert.equal(disposed, false);
  trusted.pluginCommit = 'G2';
  const latest = Promise.withResolvers();
  globalThis.m2.handoff = async () => {latest.resolve(); return {status:'current'};};
  const next = contributeM2();
  await latest.promise;
  for (let attempt = 0; current() !== 'G2' && attempt < 500; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(current(), 'G2');
  held.resolve({status:'handed-off'});
  await stopping;
  await next.dispose();
  assert.equal(current(), 'G2');
  await assert.rejects(commitCurrentPlugin(stateRoot, pluginRoot, 'late', {signal}), /abort/i);
  assert.equal(current(), 'G2');
});

const claudeScope = {kind:'session', provider:'terminal-claude', env:{}};
const validUsage = {id:'claude:account', sourceId:'claude', report:{status:'available'}};

function usageFixture() {
  let now = 1000;
  const requests = [];
  const closedSockets = [];
  const api = createTerminalClaudeUsageSource(() => ({runtimeFile:'fixture'}), {
    now:() => now,
    readRuntimeFile:() => '{"url":"ws://127.0.0.1:1/ws"}',
    createSocket(url) {
      assert.equal(url, 'ws://127.0.0.1:1/ws');
      const listeners = new Map();
      const message = value => listeners.get('message')({data:JSON.stringify(value)});
      queueMicrotask(() => listeners.get('open')());
      return {
        addEventListener(name, listener) {listeners.set(name, listener);},
        send(data) {
          const frame = JSON.parse(data);
          if (frame.type === 'hello') {
            assert.deepEqual(frame.capabilities,{});
            assert.equal('token' in frame, false);
            message({type:'status'});
            return;
          }
          const {requestId, reportIds} = frame.message;
          requests.push({reportIds, complete(reports = []) {
            for (const report of reports) message({type:'usage.list_reports.update',payload:{requestId,report}});
            message({type:'usage.list_reports.response',payload:{requestId}});
          }});
        },
        close() {closedSockets.push(url);},
      };
    },
  });
  return {...api, requests, closedSockets, setNow:value => {now = value;}};
}

test('usage discovery shares cold warmup, serves hot cache and validates report provenance', async t => {
  const {source, warmup, close, requests, setNow} = usageFixture();
  t.after(close);
  assert.equal(source.defaultEnabled, false);
  assert.deepEqual(await source.discover({kind:'global'}), []);
  assert.deepEqual(await source.discover({...claudeScope, env:{CLAUDE_CODE_USE_BEDROCK:'1'}}), []);
  assert.equal(requests.length, 0);
  const warming = warmup();
  const cold = source.discover(claudeScope);
  await flush();
  assert.equal(requests.length, 1);
  const wrongId = {...validUsage, id:'other:impostor'};
  const wrongSource = {...validUsage, sourceId:'other'};
  requests[0].complete([wrongId, wrongSource, validUsage]);
  await warming;
  assert.deepEqual((await cold).map(account => account.input.reportId), [validUsage.id]);
  setNow(301001);
  const refreshing = source.discover(claudeScope);
  await flush();
  assert.equal(requests.length, 2);
  assert.deepEqual((await source.discover(claudeScope)).map(account => account.input.reportId), [validUsage.id]);
  requests[1].complete([wrongId, wrongSource]);
  assert.deepEqual(await refreshing, []);
  assert.equal((await source.fetch({reportId:wrongId.id})).status, 'error');
  assert.equal(requests.length, 2);
  const fetching = source.fetch({reportId:validUsage.id});
  await flush();
  requests[2].complete([wrongSource]);
  assert.equal((await fetching).status, 'error');
});

test('cold discover times out at 1500 ms and close releases another wait', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'], now:1000});
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  const {source, warmup, close, requests, closedSockets} = usageFixture();
  const warming = warmup();
  await flush();
  let result;
  const reentrant = source.discover(claudeScope).then(accounts => {result = accounts;});
  t.mock.timers.tick(1499);
  await flush();
  assert.equal(result, undefined);
  t.mock.timers.tick(1);
  await reentrant;
  assert.deepEqual(result, []);
  assert.equal(closedSockets.length, 0);
  assert.equal(requests.length, 1);
  const waiting = source.discover(claudeScope);
  close();
  assert.deepEqual(await waiting, []);
  assert.equal(await warming, null);
  assert.equal(closedSockets.length, 1);
  assert.equal(cleared.mock.callCount(), 3);
});
