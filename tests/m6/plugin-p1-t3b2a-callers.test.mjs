import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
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

test('coordinator refuses an asynchronous rejection before downstream registry writes', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 't3b2a-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const sdk = dataUrl(`
    import fs from 'node:fs';
    export class DaemonClient {
      subscribeConnectionStatus() {return () => {};}
      async connect() {}
      getLastServerInfoMessage() {return {version:'0.17.0'};}
      async getDaemonStatus() {return {};}
      async listTerminals() {fs.writeFileSync(process.env.WRITE_PROBE, 'entered'); return {terminals: []};}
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
  const probe = path.join(directory, 'unexpected-write');
  execFileSync(process.execPath, ['--import', preload, fileURLToPath(new URL('coordinator.mjs', stage)),
    '--registry', directory, '--url', 'ws://127.0.0.1:1/ws', '--once'],
    {env: {...process.env, WRITE_PROBE: probe, TERMINAL_CHAT_RUNTIME: path.join(directory, 'runtime.json')}, windowsHide: true, timeout: 15000});
  assert.equal(fs.existsSync(probe), false);
  const log = fs.readdirSync(directory).find(name => name.endsWith('.ndjson'));
  const rows = fs.readFileSync(path.join(directory, log), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(row => row.event === 'host-unqualified' && row.decision === 'INCOMPATIBLE'));
  assert.ok(rows.some(row => row.counters?.some(counter => counter.key === 'DAEMON_VERSION_UNVERIFIED')));
});
