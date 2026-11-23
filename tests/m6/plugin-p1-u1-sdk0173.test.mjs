import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {ChildProcess, spawnSync} from 'node:child_process';
import {verifySdkArtifact} from '../../stage/terminal-chat/sdk-artifact.mjs';

import {wrapFakeCli} from '../m6-cli-admission-fixture.mjs';
import {runObservedNativeCli} from '../../stage/terminal-chat/native-cli-admission.mjs';

const stage = path.resolve(import.meta.dirname, '../../stage/terminal-chat');
const sdk = path.join(stage, 'sdk');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

test('0.17.3 runtime closure contains only registry-pinned product dependencies', () => {
  const manifest = verifySdkArtifact({root: sdk, fresh: true});
  assert.equal(manifest.clientVersion, '0.17.3');
  const packages = read(path.join(sdk, 'manifest.json')).packages;
  for (const item of packages) {
    assert.equal(new URL(item.resolved).origin, 'https://registry.npmjs.org');
    assert.match(item.integrity, /^sha512-/);
  }
  assert.deepEqual(packages.filter(p => p.name.startsWith('@getpaseo/')).map(p => [p.name, p.version]), [
    ['@getpaseo/client', '0.17.3'], ['@getpaseo/protocol', '0.17.3'], ['@getpaseo/relay', '0.17.3'],
  ]);
  assert.ok(!packages.some(p => p.name === 'typescript' || p.name === '@getpaseo/plugin'));
});

test('0.17.3 modified client is rejected by runtime and build check', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'u1-sdk-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.cpSync(sdk, root, {recursive: true});
  assert.equal(verifySdkArtifact({root, fresh: true}).clientVersion, '0.17.3');
  fs.appendFileSync(path.join(root, 'node_modules/@getpaseo/client/dist/daemon-client.js'), '\n// modified\n');
  assert.throws(() => verifySdkArtifact({root, fresh: true}), /modified/);
  const check = spawnSync(process.execPath, [path.join(stage, 'tools/build-sdk.mjs'), '--check', '--out', root], {encoding: 'utf8'});
  assert.equal(check.status, 1);
  assert.match(check.stderr, /artifact file modified/);
});

test('0.17.3 checker declaration inventory preserves runtime version APIs', () => {
  const checker = path.resolve(stage, '../../deploy/plugin-p1');
  assert.deepEqual(read(path.join(checker, 'sdk-version-apis.json')), {
    version: '0.17.3', methods: ['getDaemonStatus', 'getLastServerInfoMessage'],
    events: ['daemon.get_status.response', 'status'], subscriptions: ['on', 'subscribe', 'subscribeRawMessages'],
  });
});

test('extended SDK receipt preserves admitted IPC and the persisted CLI journal', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'u1-admission-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const cli = await wrapFakeCli({program: process.execPath, args: ['-e', 'void 0']}, directory);
  const pin = cli.admissionPin;
  const implementation = fs.readFileSync(pin.clientModule, 'utf8');
  const fixtureReturn = 'return {deliveryStatus:p.deliveryStatus};';
  assert.ok(implementation.includes(fixtureReturn));
  fs.writeFileSync(pin.clientModule, implementation.replace(fixtureReturn,
    'return {deliveryStatus:p.deliveryStatus, ...JSON.parse(process.env.RECEIPT_EXTRAS)};'));
  const messages = [];
  const emit = ChildProcess.prototype.emit;
  t.mock.method(ChildProcess.prototype, 'emit', function(event, ...args) {
    if (event === 'message' && args[0]?.type === 'admitted') messages.push(args[0]);
    return Reflect.apply(emit, this, [event, ...args]);
  });

  const sessionId = 'terminal-u1-receipts';
  const snapshots = [];
  for (const extras of [{}, {activeTurnBehavior: 'queue', guidance: 'queued guidance'}]) {
    const result = await runObservedNativeCli({
      directory, sessionId, identity: {agentId: 'source', runId: 'test-run', epoch: 1},
      assertCurrent: () => {}, pin, command: {program: cli.program, prefixArgs: cli.args, userArgs: ['send','target','--no-wait']},
      cwd: directory, stdio: 'ignore', env: {...process.env, NODE_OPTIONS: '', PASEO_AGENT_ID: 'source', RECEIPT_EXTRAS: JSON.stringify(extras)},
    });
    assert.equal(result.code, 0);
    const row = read(path.join(directory, 'native-send-receipts', sessionId, result.receipt.attemptId + '.json'));
    assert.deepEqual(row, result.receipt);
    assert.equal(row.deliveryStatus, 'queued');
    assert.equal(row.result, 'admitted');
    assert.equal(messages.length, 1);
    const {nonce, ...message} = messages.pop();
    assert.match(nonce, /^[0-9a-f]{64}$/);
    assert.deepEqual(message, {protocol: 'paseo-native-admission-v1', type: 'admitted', status: 'queued',
      pid: row.childPid, attemptId: row.attemptId, requestId: row.requestId, messageId: row.clientMessageId});
    const {attemptId, childPid, requestId, clientMessageId, startedAt, finishedAt, ...stable} = row;
    snapshots.push(stable);
  }
  assert.deepEqual(snapshots[1], snapshots[0]);
});
