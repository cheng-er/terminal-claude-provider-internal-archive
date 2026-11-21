import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const stage = new URL('../../stage/terminal-chat/', import.meta.url);
const dataUrl = source => 'data:text/javascript,' + encodeURIComponent(source);

test('direct coordinator reconnects and recovers after disconnect following host qualification', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-direct-reconnect-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const directory = path.join(root, 'registry');
  const privateRoot = path.join(root, 'private');
  const callsFile = path.join(root, 'calls.ndjson');
  const runtimeFile = path.join(root, 'runtime.json');
  const bindingsFile = path.join(directory, 'bindings.json');
  const bindingsOriginal = '{"v":1,"bindings":{}}\n';

  fs.mkdirSync(directory, {recursive: true});
  fs.writeFileSync(bindingsFile, bindingsOriginal);
  const {prepareDirectOpen} = await import(new URL('direct-mcp.mjs', stage));
  prepareDirectOpen(privateRoot, 'terminal-ts-reconnect', {url: 'http://127.0.0.1:1/mcp', headers: {}});
  fs.writeFileSync(runtimeFile, JSON.stringify({
    hiddenTerminal: true,
    managedEnabled: true,
    nativeMcpPrivateRoot: privateRoot,
  }));

  const sdk = dataUrl(`
    import fs from 'node:fs';
    import path from 'node:path';
    const callsFile = process.env.TS_CALLS_FILE;
    const directory = process.env.TS_REGISTRY_DIR;
    const record = (event, details = {}) => fs.appendFileSync(callsFile, JSON.stringify({event, ...details}) + '\\n');
    const requestStop = () => {
      const lock = JSON.parse(fs.readFileSync(path.join(directory, 'coordinator.lock'), 'utf8'));
      fs.writeFileSync(path.join(directory, 'stop-request.json'), JSON.stringify({token: lock.token}));
    };
    let nextId = 0;
    export class DaemonClient {
      constructor() {
        this.id = ++nextId;
        this.isConnected = false;
        this.listCount = 0;
        record('construct', {id: this.id});
      }
      subscribeConnectionStatus() {return () => {};}
      async connect() {
        this.isConnected = true;
        record('connect', {id: this.id});
      }
      getLastServerInfoMessage() {
        return {version: '0.16.2', serverId: 'ts-host-one', permissions: ['daemon.read'], protocolVersion: 1};
      }
      async getDaemonStatus() {
        return {serverId: 'ts-host-one'};
      }
      async listTerminals() {
        this.listCount++;
        if (this.id === 1 && this.listCount === 1) {
          const lock = JSON.parse(fs.readFileSync(path.join(directory, 'coordinator.lock'), 'utf8'));
          record('list-initial', {id: this.id, directMcpReady: lock.directMcpReady === true});
          return {terminals: []};
        }
        if (this.id === 1 && this.listCount === 2) {
          this.isConnected = false;
          record('disconnect', {id: this.id});
          throw Object.assign(Error('synthetic daemon disconnect'), {code: 'DAEMON_DISCONNECTED'});
        }
        if (this.id === 1 && this.listCount >= 3) {
          record('stale-client-reused', {id: this.id, listCount: this.listCount});
          requestStop();
          throw Object.assign(Error('stale disconnected client'), {code: 'DAEMON_DISCONNECTED'});
        }
        record('list-after-reconnect', {id: this.id, listCount: this.listCount});
        requestStop();
        return {terminals: []};
      }
      async close() {
        this.isConnected = false;
        record('close', {id: this.id});
      }
    }
  `);

  const preload = dataUrl(`
    import {registerHooks} from 'node:module';
    registerHooks({resolve(name, ctx, next) {
      if (ctx.parentURL === ${JSON.stringify(new URL('coordinator.mjs', stage).href)}) {
        if (name === './sdk.mjs') return {url: ${JSON.stringify(sdk)}, shortCircuit: true};
        if (name === './vendor-version.mjs') return next('./sdk-artifact.mjs', ctx);
      }
      return next(name, ctx);
    }});
  `);

  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|NODE_CHANNEL_)/.test(k)));
  Object.assign(env, {
    NODE_OPTIONS: '',
    TERMINAL_CHAT_RUNTIME: runtimeFile,
    TS_CALLS_FILE: callsFile,
    TS_REGISTRY_DIR: directory,
  });

  const child = spawnSync(process.execPath, [
    '--import', preload,
    fileURLToPath(new URL('coordinator.mjs', stage)),
    '--registry', directory,
    '--url', 'ws://127.0.0.1:1/ws',
    '--terminal-chat-direct-mcp',
  ], {env, encoding: 'utf8', windowsHide: true, timeout: 30000});

  assert.equal(child.status, 0, String(child.error ?? child.stderr));
  assert.equal(child.stderr, '');

  const calls = fs.readFileSync(callsFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls.filter(row => row.event === 'connect').map(row => row.id), [1, 2]);
  assert.equal(calls.find(row => row.event === 'list-initial')?.directMcpReady, true);
  assert.equal(calls.some(row => row.event === 'disconnect' && row.id === 1), true);
  assert.equal(calls.some(row => row.event === 'stale-client-reused'), false);
  assert.equal(calls.some(row => row.event === 'list-after-reconnect' && row.id === 2), true);
  assert.deepEqual(calls.filter(row => row.event === 'close').map(row => row.id), [1, 2]);

  const logFile = path.join(directory, 'terminal-chat-coordinator-' + child.pid + '.ndjson');
  const rows = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(row => row.event === 'host-qualified' && row.decision === 'AVAILABLE').length, 2);
  const errorRows = rows.filter(row => row.event === 'error');
  assert.equal(errorRows.length, 1);
  assert.equal(errorRows[0].error, 'Error: synthetic daemon disconnect');
  assert.equal(errorRows[0].count, 1);
  const errorCounters = rows.flatMap(row => row.counters ?? []).filter(counter => counter.event === 'error');
  assert.equal(errorCounters.length > 0, true);
  assert.equal(errorCounters.every(counter => counter.key === 'DAEMON_DISCONNECTED' && counter.count === 1), true);
  assert.equal(rows.some(row => row.event === 'daemon-recovered'), true);
  assert.equal(fs.existsSync(path.join(directory, 'coordinator.lock')), false);
  assert.equal(fs.readFileSync(bindingsFile, 'utf8'), bindingsOriginal);
});
