import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {verifySdkArtifact} from '../../stage/terminal-chat/sdk-artifact.mjs';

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
