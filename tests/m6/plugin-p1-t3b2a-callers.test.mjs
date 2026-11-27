import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {registerHooks} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const stage = new URL('../../stage/terminal-chat/', import.meta.url);
const dataUrl = source => 'data:text/javascript,' + encodeURIComponent(source);

test('readiness awaits qualification before subscribing even when it resolves false', async () => {
  const calls = [];
  const sdk = dataUrl(`
    export class DaemonClient {async connect() {} async close() {}}
    export const calls = [];
    export const createPaseoApi = () => ({agents: {subscribe() {calls.push('subscribe');}, async list() {}}, async dispose() {}});
  `);
  const hook = registerHooks({resolve(name, context, next) {
    if (context.parentURL === new URL('readiness.mjs', stage).href && name === './sdk.mjs') return {url: sdk, shortCircuit: true};
    return next(name, context);
  }});
  try {
    const {observeOwnState} = await import(new URL('readiness.mjs', stage));
    const {calls: subscriptions} = await import(sdk);
    const entered = Promise.withResolvers(), decision = Promise.withResolvers();
    const observer = observeOwnState('agent', 'ws://127.0.0.1', () => {}, async () => {
      entered.resolve();
      calls.push(await decision.promise);
      return false;
    });
    try {
      await entered.promise;
      assert.deepEqual(subscriptions, []);
      decision.resolve('decided');
      await observer.ready;
      assert.deepEqual(calls, ['decided']);
      assert.deepEqual(subscriptions, ['subscribe']);
    } finally {decision.resolve(); await observer.close();}
  } finally {hook.deregister();}
});

function snapshot(root) {
  return Object.fromEntries(fs.readdirSync(root, {recursive: true, withFileTypes: true}).map(entry => {
    const file = path.join(entry.parentPath, entry.name);
    assert.ok(entry.isFile() || entry.isDirectory(), file);
    return [path.relative(root, file), entry.isFile() ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : 'directory'];
  }));
}

test('direct coordinator preserves business state when the asynchronous host check refuses it', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't3b2a-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const directory = path.join(root, 'registry'), privateRoot = path.join(root, 'private');
  const {prepareDirectOpen} = await import(new URL('direct-mcp.mjs', stage));
  prepareDirectOpen(privateRoot, 'fixture-session', {url: 'http://127.0.0.1:1/mcp', headers: {}});
  for (const sub of ['delivery', 'runs']) fs.mkdirSync(path.join(directory, sub), {recursive: true});
  fs.writeFileSync(path.join(directory, 'bindings.json'), '{"v":1,"bindings":{}}\n');
  fs.writeFileSync(path.join(directory, 'runs/old.json'), '{"v":1,"terminalId":"fixture","runId":"old","ended":true,"endReason":"done"}');
  const delivery = path.join(directory, 'delivery/old.json');
  fs.writeFileSync(delivery, '{"v":1,"entries":[]}');
  fs.utimesSync(delivery, new Date(0), new Date(0));
  const runtimeFile = path.join(root, 'runtime.json');
  fs.writeFileSync(runtimeFile, JSON.stringify({nativeMcpPrivateRoot: privateRoot}));
  const before = snapshot(directory), keysBefore = snapshot(privateRoot);
  const sdk = dataUrl(`
    import fs from 'node:fs';
    export class DaemonClient {
      subscribeConnectionStatus() {return () => {};}
      async connect() {}
      getLastServerInfoMessage() {return {version:'0.16.1'};}
      async getDaemonStatus() {return {};}
      constructor() {
        return new Proxy(this, {get(target, key) {
          if (key in target) return target[key];
          return () => {fs.appendFileSync(process.env.WRITE_PROBE, String(key) + '\\n'); throw Error('unexpected daemon call');};
        }});
      }
      async listTerminals() {fs.appendFileSync(process.env.WRITE_PROBE, 'listTerminals'); return {terminals: []};}
      async close() {}
    }
  `);
  const preload = dataUrl(`
    import {registerHooks} from 'node:module';
    registerHooks({resolve(name, ctx, next) {
      if (ctx.parentURL === ${JSON.stringify(new URL('coordinator.mjs', stage).href)}) {
        if (name === './sdk.mjs') return {url: ${JSON.stringify(sdk)}, shortCircuit:true};
        if (name === './vendor-version.mjs') return next('./sdk-artifact.mjs', ctx);
      }
      return next(name, ctx);
    }});
  `);
  const probe = path.join(root, 'unexpected-daemon-call');
  const child = spawnSync(process.execPath, ['--import', preload, fileURLToPath(new URL('coordinator.mjs', stage)),
    '--registry', directory, '--url', 'ws://127.0.0.1:1/ws', '--terminal-chat-direct-mcp', '--once'],
    {env: {...process.env, WRITE_PROBE: probe, TERMINAL_CHAT_RUNTIME: runtimeFile}, encoding: 'utf8', windowsHide: true, timeout: 30000});
  assert.equal(child.status, 0, String(child.error ?? child.stderr));
  assert.equal(fs.existsSync(probe), false);
  const log = 'terminal-chat-coordinator-' + child.pid + '.ndjson';
  const after = snapshot(directory);
  // Only this coordinator's journal is added. Its lease must be released.
  // No old coordinator logs need pruning and the healthy bindings cannot be quarantined.
  for (const name of ['coordinator.lock', 'native-mcp-context.json', 'native-mcp-status.json']) {
    assert.equal(Object.hasOwn(before, name) || Object.hasOwn(after, name), false, name);
  }
  assert.equal(after['bindings.json'], before['bindings.json']);
  assert.ok(Object.hasOwn(after, log));
  delete after[log];
  assert.deepEqual(after, before);
  assert.deepEqual(snapshot(privateRoot), keysBefore);
  const rows = fs.readFileSync(path.join(directory, log), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(row => row.event === 'host-unqualified' && row.decision === 'WRONG_IDENTITY'));
  assert.ok(rows.some(row => row.counters?.some(counter => counter.key === 'DAEMON_VERSION_UNVERIFIED')));
});
